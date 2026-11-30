# 全景資料格式

## 建立資料與導航圖

設定 [README](../README.md) 所述的 `MAPILLARY_ACCESS_TOKEN` 後，在倉庫根目錄執行。將範例座標換成要查詢的範圍，順序為西側經度、南側緯度、東側經度、北側緯度。

```powershell
python scripts/fetch_mapillary.py --bbox 139.764 35.678 139.774 35.686
python -m pipeline.build_graph --manifest data/mapillary/manifest.json
```

下載器保留 Mapillary 的 `spherical` 與 `equirectangular` 全景。資料根目錄預設為 `data/mapillary/`，可透過 `--output` 修改。加 `--list-only` 會將候選全景寫到 `candidates.json`。選好候選後，可用 `--ids ID1 ID2 ...` 直接取得指定的全景，仍須提供 `--bbox`。下載後，`manifest.json` 的 `images` 陣列索引全景，`panos/<id>/` 內有原圖 `image.jpg` 和 `pose.json`。位姿檔保留 `computed_geometry`、`computed_altitude`、`computed_rotation`、群集 ID、影像來源與創作者。

`clusters/<id>.json` 保存 SfM 群集解壓後的原始 JSON。若回傳的是重建結果陣列，彩色 PLY 匯出與深度校正都使用陣列第 0 筆。若回傳單一重建物件，兩者直接使用該物件。點座標以所用重建的 `reference_lla` 為原點，使用 ENU 公尺。

`graph.json` 會寫入 manifest 所在的資料目錄。圖選出同一 SfM 群集內最大的連通子圖，預設至少 10 個節點。節點必須有有效經度、緯度、高度、旋轉及可用的 SfM 群集。邊可雙向通行，紀錄 `from`、`to` 和 `distance_m`，預設連接相距 5 公尺以上且小於 15 公尺的節點。`start_id` 指定起點，`image_path` 相對於資料根目錄。

## 座標與影像方向

- `origin` 為圖的 WGS84 原點。每個節點的 `longitude`、`latitude` 以度表示，`altitude` 以公尺表示，`enu` 依序為相對於圖原點的東、北、上三軸公尺座標。
- `rotation` 保留 Mapillary 的角軸向量，向量長度是旋轉角（弧度）。旋轉將相機位置的局部 ENU 射線轉到 OpenCV 相機座標，軸向為 +X 向右、+Y 向下、+Z 向前。渲染時，從相機射線回到圖的 ENU 需先取旋轉的反向，再轉換兩個 ENU 基底。
- ERP 的中心對準 +Z，影像右方往 +X，影像下方往 +Y，左右邊界在 −Z 接合。深度代表相機光心到表面的徑向距離。

## 本機 GPU 深度推論

下例使用 Python 3.12 與支援 CUDA 12.8 的 NVIDIA 驅動程式。可依驅動程式選用相容的 PyTorch 安裝指令。 [PyTorch CUDA 安裝選項](https://pytorch.org/get-started/previous-versions/#v271)

```powershell
python -m pip install -r pipeline/requirements.txt
python -m pip install torch==2.7.1 torchvision==0.22.1 --index-url https://download.pytorch.org/whl/cu128
python -m pip install einops torchmetrics==1.8.2 termcolor omegaconf
python -c "import torch; print(torch.cuda.is_available())"

git clone https://github.com/antigravity-tech/DA360.git data/upstream/DA360
git -C data/upstream/DA360 checkout --detach a0e9d33d9bcfabd6842b255e4ce0ba728db52853
git clone https://github.com/Insta360-Research-Team/DAP.git data/upstream/DAP
git -C data/upstream/DAP checkout --detach 595492dba4eabf741aaa549f87c767facb82275b
```

依 [模型與權重授權](models.md) 下載權重。將 DA360 Small 放在 `data/checkpoints/DA360_small.pth`。如需非商業比較，再將 DAP 的 `model.pth` 儲存為 `data/checkpoints/DAP.pth`。

批次處理導航圖時，省略 `--output` 可讓預測檔寫到各節點的全景圖旁。

```powershell
python -m pipeline.infer_depth --model da360 --repo data/upstream/DA360 --checkpoint data/checkpoints/DA360_small.pth --graph data/mapillary/graph.json --device cuda
```

以下選用同三張全景比較天空、地面及遠景。以全景 ID 命名比對用的影像，讓每張預覽與報告能對應原本的節點。兩次執行各自輸出 `preview.png` 與 `inference.json`，報告記下前向推論時間和 CUDA 峰值記憶體。

```powershell
$graph = Get-Content -Raw data/mapillary/graph.json | ConvertFrom-Json
$inputDirectory = New-Item -ItemType Directory -Force -Path data/comparison/input
$samples = @($graph.nodes | Select-Object -First 3 | ForEach-Object {
    $destination = Join-Path $inputDirectory.FullName "$($_.id).jpg"
    Copy-Item -LiteralPath (Join-Path data/mapillary $_.image_path) -Destination $destination
    $destination
})
python -m pipeline.infer_depth --model da360 --repo data/upstream/DA360 --checkpoint data/checkpoints/DA360_small.pth --images @samples --output data/comparison/da360 --device cuda --previews
python -m pipeline.infer_depth --model dap --repo data/upstream/DAP --checkpoint data/checkpoints/DAP.pth --images @samples --output data/comparison/dap --device cuda --previews
```

## 校正深度與天空遮罩

先在每個圖節點的 `panos/<id>/` 放置模型輸出的 `predicted.exr`。輸入為與原圖同方向的單通道 float32 ERP 徑向深度，目標輸出解析度為 2048×1024。若模型有天空遮罩，可在同一目錄加入同尺寸的 `predicted_sky.png`，非零像素代表天空。

```powershell
python -m pip install -r pipeline/requirements.txt
python -m pipeline.scale_fit --graph data/mapillary/graph.json
```

校正將 SfM 點投影到 ERP，使用 RANSAC 及最小平方擬合 `公尺深度 = scale × 預測深度 + shift`。輸出的 `depth.exr` 是不壓縮的單通道 float32，`sky.png` 為對應的 8-bit 遮罩，255 代表天空。預設將模型辨識的天空、非有限深度，以及校正後達 80 公尺的像素放到 120 公尺遠平面。可用 `--sky-distance` 和 `--far-plane` 調整。

`scale_fits.json` 彙整校正結果。直接擬合的節點附有效樣本數、內點數、RMSE 與絕對殘差中位數。擬合失敗時記錄原因，並沿鄰接圖借用可靠參數，標記 `low_confidence: true` 和來源節點 `source_ids`。圖中缺少可用的校正來源時，命令會回報失敗。
