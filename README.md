# 立體街景 VR

這個專案的目標是用 360° 街景影像重建一到三個街區，在 VR 中呈現頭部移動產生的視差，並用深度重投影在相鄰全景之間連續移動。離線管線已包含全景下載、連通導航圖、深度推論與 SfM 尺度校正。

## 取得 Mapillary 全景

下載工具需要 Python 3.10 以上。登入 Mapillary，在開發者控制台註冊應用程式並取得 Client Token。從倉庫根目錄執行下列 PowerShell 指令，依提示輸入 token。 [Mapillary 開發者控制台](https://www.mapillary.com/dashboard/developers) · [Mapillary API 說明](https://help.mapillary.com/hc/en-us/articles/360010234680-Accessing-imagery-and-data-through-the-Mapillary-API)

```powershell
$env:MAPILLARY_ACCESS_TOKEN = Read-Host -MaskInput 'Mapillary Client Token'
python scripts/fetch_mapillary.py --bbox 139.764 35.678 139.774 35.686
```

`--bbox` 依序填入西側經度、南側緯度、東側經度、北側緯度。範例使用東京市中心的一小塊查詢範圍。輸出預設儲存在本機 `data/mapillary/`，可用 `--output` 指定路徑。加上 `--list-only` 可先將球形全景清單寫入 `candidates.json`。

一般下載會在 `panos/<id>/` 儲存 `image.jpg` 與 `pose.json`。有 SfM 點雲時，`clusters/` 收錄解壓後的 JSON 和轉出的 PLY，`manifest.json` 彙整下載結果。

導航圖、座標約定與尺度校正指令見 [全景資料格式](docs/data-contract.md)。

東京實測路線提供全景 ID、重建指令與校正結果。 [東京路線重建](docs/demo-route.md)

安裝 `python -m pip install -r pipeline/requirements.txt` 後，可執行 `python -m unittest discover -s tests` 做離線驗證。

## Unity 桌面預覽

使用 Unity **6000.0.53f1** 開啟 `unity/` 專案。從倉庫根目錄執行下列指令，把三個合成全景寫入 Unity 預設讀取的資料夾。

```powershell
python -m pip install -r pipeline/requirements.txt
python -m pipeline.demo_scene --output unity/Assets/StreamingAssets/Panoramas
```

在 Unity 開啟 `Assets/Scenes/StreetView.unity` 並點選 Play。若場景尚未產生，先執行 **Street View > Set up desktop scene**。在 Game 視窗按住滑鼠右鍵拖曳旋轉，使用 WASD 水平移動、Q 和 E 垂直移動，點選畫面上的 **Walk** 前往相鄰節點。

若要建置 Windows 獨立預覽，關閉目前開啟的 Unity 專案，再從倉庫根目錄執行以下指令。Unity 安裝在其他位置時，請調整 `$editor`。

```powershell
$editor = 'C:\Program Files\Unity\Hub\Editor\6000.0.53f1\Editor\Unity.exe'
$buildArgs = @('-batchmode', '-quit', '-force-d3d11', '-projectPath', "`"$PWD\unity`"",
    '-executeMethod', 'VrStreetView.PanoramaProject.BuildDesktopSmoke', '-logFile', "`"$PWD\data\unity-build.log`"")
$build = Start-Process -FilePath $editor -ArgumentList $buildArgs -WindowStyle Hidden -Wait -PassThru
if ($build.ExitCode -ne 0) { throw 'Unity 建置失敗，請檢查 data/unity-build.log。' }
& .\data\unity-smoke\StreetView.exe -panoBundle "$PWD\unity\Assets\StreamingAssets\Panoramas"
```

已有實際街景時，將 `-panoBundle` 指向包含 `graph.json` 和 `panos/` 的資料根目錄，例如 `data/mapillary`。每個節點需要原始 JPG 與尺度校正後的 `depth.exr`，也可以提供 `sky.png`。 [全景資料格式](docs/data-contract.md)

## 本機 Web 預覽

從倉庫根目錄安裝管線套件，取得固定版本的瀏覽器相依套件，然後產生三個合成全景及 16-bit PNG 深度。

```powershell
python -m pip install -r pipeline/requirements.txt
python scripts/prepare_web.py
python -m pipeline.demo_scene
python -m pipeline.export_web --graph data/synthetic/graph.json --output web/data
python -m http.server 4183 --bind 127.0.0.1 --directory web
```

在瀏覽器開啟 [本機預覽](http://127.0.0.1:4183/)，拖曳旋轉視角，聚焦畫面後使用 WASD 在原點附近移動。選擇道路上的圓點或下方的相鄰節點以切換全景。支援 WebXR 的瀏覽器會顯示 VR 按鈕。Cardboard 模式以方向感測器控制視角，並左右分割畫面。若手機要求方向感測器權限，從 Cardboard 按鈕啟用。公開靜態站需要 HTTPS。

已有含公尺深度的實際全景時，把匯出指令的 `--graph` 改為實際的 `graph.json`。匯出器限制每包大小為 2,000,000 bytes，並保留來源與授權欄位。瀏覽器初次載入起點與相鄰全景。

## 授權

- 程式碼採用 [MIT 授權](LICENSE)。
- DAP 權重採 CC BY-NC 4.0。各模型版本、權重授權與校驗值見 [模型授權紀錄](docs/models.md)。
- 街景影像署名為 **© Mapillary contributors, CC BY-SA 4.0**。公開使用時，隨素材列出各影像的來源連結、貢獻者帳號及個人頁面，並標明修改內容。專案公開釋出的影像衍生全景包，包括深度圖與網格，採用相同授權。 [Mapillary 署名指引](https://help.mapillary.com/hc/en-us/articles/115001770409-CC-BY-SA-license-for-open-data) · [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/deed.zh-hant)
