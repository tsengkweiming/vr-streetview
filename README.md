# 立體街景 VR

這個專案用 360° 街景影像重建可在瀏覽器探索的立體街區。Python 管線下載全景與 SfM 點雲、離線推論並校正深度，再匯出影像、16-bit 深度 PNG 和導航圖。three.js 由深度建立位移網格，呈現視點平移的視差，並用相鄰全景的深度重投影做連續過渡。

可在瀏覽器查找實景 360° 全景，或從合成測試點 1 依序移動到測試點 2、3。 [Find Panoramas](https://tsengkweiming.github.io/vr-streetview/explore.html) · [Three-Node Demo](https://tsengkweiming.github.io/vr-streetview/)

## 技術特色

- 單目深度搭配 Mapillary SfM 點雲擬合公尺尺度，讓視點平移時近景與遠景呈現不同幅度的視差。
- 相鄰節點同時用兩張深度網格重投影，依視點與節點的距離混合，並在視點移動使原本被遮住的區域露出時，利用另一張全景補洞。
- 16-bit 深度 PNG 搭配 JPG 和位姿輸出，瀏覽器初次載入起點及相鄰節點，離開相鄰範圍就釋放紋理。

## 架構

```mermaid
flowchart LR
    input["360° 全景、位姿、SfM 點雲"] --> offline["離線深度推論、尺度校正、建圖"]
    offline --> bundle["全景 JPG、32-bit ERP 深度 EXR、pose.json、graph.json"]
    bundle --> export["Web 匯出 JPG、16-bit 深度 PNG 與導航圖"]
    export --> viewer["three.js 位移網格與雙全景重投影"]
    viewer --> devices["桌面、iPhone Cardboard、Quest WebXR"]
```

座標、位姿與深度格式的詳細約定見 [全景資料格式](docs/data-contract.md)。

## 本機 Web 預覽

使用 Python 3.10 以上版本，從倉庫根目錄安裝相依套件、取得固定版本的瀏覽器相依套件，並產生三個合成全景。

```powershell
python -m pip install -r pipeline/requirements.txt
python scripts/prepare_web.py
python -m pipeline.demo_scene
python -m pipeline.export_web --graph data/synthetic/graph.json --output web/data
python -m http.server 4183 --bind 127.0.0.1 --directory web
```

開啟本機預覽，拖曳旋轉視角。點選畫面取得焦點後，按住 `A` 或 `D` 在目前節點向左或向右平移，觀察近處物體與較遠立面的相對位移。點選路面標記或下方的相鄰節點按鈕可沿導航圖移動。 [本機預覽](http://127.0.0.1:4183/)

### 地圖找全景

準備瀏覽器相依套件後，從倉庫根目錄執行 `python -m scripts.serve_local --port 4186`。從首頁選擇 **Find Panoramas** 或直接開啟查詢頁。四個已驗證的試看地點為 **Taipei 101 Area**（`25.035273, 121.563127`）、**Tokiwa-so Memorial, Tokyo**（`35.724675, 139.686388`）、**Times Square, New York**（`40.758032, -73.985538`）和 **San Diego Trail**（`32.990515, -117.135615`）。 [本機全景查詢](http://127.0.0.1:4186/explore.html)

**Find Panoramas** 採用 OpenStreetMap 底圖，顯示來源提供的當地地名，操作介面維持英文。縮小地圖時，鄰近的已知 360° 拍攝點會合併為顯示點數的群組。放大到街道尺度後，藍色標記顯示個別拍攝位置。移動或縮放地圖會立即重用已取得的拍攝點資料，只有達到查詢尺度且範圍內缺乏有效查詢結果時才向來源查詢。刷新時仍會顯示快取中的拍攝點。大範圍視圖顯示已知拍攝點。 [OpenStreetMap 授權](https://www.openstreetmap.org/copyright)

點地圖、選藍色拍攝點或輸入經緯度時，頁面會依距離嘗試載入 150 公尺內最近可開啟的全景。畫面顯示實際拍攝座標、與選點的距離及來源署名。

查詢來源包括 KartaView、Wikimedia Commons 和 Panoramax，並可由後端加入 Mapillary。本機伺服器讀取環境中的 `MAPILLARY_ACCESS_TOKEN`。GitHub Pages 部署設定 HTTPS 後端後，訪客開啟頁面即可查詢 Mapillary。介面以英文區分查無全景、上游查詢失敗及影像無法開啟。 [東京與台北拍攝點抽樣](docs/metrics.md#explore-150-公尺全景候選抽樣)

水平拖曳全景時，影像會跟隨指標。選到具有拍攝序列與朝向的 Mapillary 或 Panoramax 全景時，畫面內的方向箭頭可前往同一序列的近距離拍攝點。點箭頭，或先將焦點移到全景畫布，再按 `W`／`S` 前進或後退。全景依拍攝點逐站切換。

在 iPhone Safari 透過 HTTPS 開啟線上全景後，選擇 **Cardboard** 並允許方向感測器，橫放手機即可在觀景器內觀看左右分割畫面。每個拍攝點用單張 360° 影像提供 3DoF 旋轉瀏覽。頭部追蹤啟用時，將視線對準方向箭頭約 1.5 秒即可切換拍攝點。螢幕可直接觸控時，也可點箭頭。方向資料無法取得時可拖曳旋轉。使用者在 iPhone 17 確認線上全景會隨手機旋轉，瀏覽器的分頁列與頁首仍可見。 [iPhone 實機回報](docs/metrics.md#iphone-17-線上-cardboard)

若要從 iPhone 主畫面觀看，在 Safari 依序點 **Share**、**Add to Home Screen**，開啟 **Open as Web App** 後點 **Add**。從主畫面的 **Street View** 圖示開啟網頁 App，載入全景後選擇 **Cardboard**。觀看完畢可點畫面上的 **Exit Cardboard**。 [Apple 的安裝步驟](https://support.apple.com/en-az/guide/iphone/iphea86e5236/26/ios/26)

支援元素全螢幕的瀏覽器會在進入 Cardboard 時收到原生全螢幕請求。iPhone Safari 普通分頁的瀏覽器列由 Safari 控制，網頁 App 啟動後的實機顯示與退出操作仍待驗收。 [WebKit 元素全螢幕追蹤](https://bugs.webkit.org/show_bug.cgi?id=206854)

### 秋葉原三節點路線

依重建文件取得 Mapillary 全景、推論深度並完成公尺尺度校正。已有 `data/mapillary/graph.json` 與該圖各節點的校正深度時，執行以下命令將實景資料匯出到 Web 預覽。 [東京路線重建](docs/demo-route.md)

```powershell
python scripts/prepare_web.py
python -m pipeline.export_web --graph data/mapillary/graph.json --output web/data
python -m http.server 4183 --bind 127.0.0.1 --directory web
```

從 `177686610903880` 出發，依序選擇 `498305771317618`（約 9.5 m）與 `5471160326259215`（約 8.7 m）。匯出器限制每個全景包大小為 2 MB，並保留來源與授權欄位。瀏覽器初次載入起點及相鄰節點。

小地圖依本機導航圖中的 Mapillary 拍攝點經緯度繪出路線，抵達下一個節點時同步更新目前位置。可從 **View Current Location on Map** 開啟該拍攝點。全景影像、深度與導航資料留在本機。連線時會載入 MIERUNE 底圖，圖磚無法載入時仍會顯示路線、節點與目前位置。 [MIERUNE](https://mierune.co.jp/)

桌面 Chrome 已驗證三節點可連續導航。 [轉場量測](docs/metrics.md#web-三節點連續過渡) · [已知失敗案例](docs/failures.md#實景轉場中的移動物體)

### 裝置模式

- **桌面瀏覽器**使用滑鼠旋轉和鍵盤平移，檢查單全景視差與節點過渡。
- **iPhone Safari**的 Cardboard 模式透過網頁按鈕請求方向感測器權限，以 3DoF 旋轉觀看左右分割畫面。
- **Quest Browser**的 WebXR 模式以 **Enter VR** 按鈕啟動，支援相容裝置提供的頭部位置追蹤。

### GitHub Pages 打包與部署

執行以下指令產生 `web/dist/`。預設重新渲染三節點合成場景的色彩全景至 4096×2048，深度維持 1024×512 的 16-bit PNG。固定版本的瀏覽器套件與授權也會放在同一個靜態目錄。

```powershell
python -m pip install -r pipeline/requirements.txt
python -m scripts.build_pages
```

打包已取得公開使用許可的實景時，可加上 `--graph <校正後的 graph.json> --output <新的打包目錄>`。打包器會再匯出 Web 用的影像、深度和必要的位姿資料。

本倉庫透過 GitHub Actions 發布 GitHub Pages。要重新部署，在 **Actions → Deploy Web demo to GitHub Pages** 從預設分支手動執行工作流程。工作流程會執行 Python 和 JavaScript 測試、產生三節點合成場景，並發布含地圖查詢頁的 `web/dist/`。秋葉原實景資料可依本機預覽步驟重建。 [本倉庫的 GitHub Pages](https://tsengkweiming.github.io/vr-streetview/)

若要讓 GitHub Pages 預設查詢 Mapillary，使用 Cloudflare Workers Free。在倉庫根目錄執行 `npx wrangler deploy`，依 `wrangler.jsonc` 部署 `workers/mapillary-proxy.mjs`，再用 `npx wrangler secret put MAPILLARY_ACCESS_TOKEN` 在 Worker 儲存憑證。將完整 HTTPS 端點 `https://vr-streetview-mapillary.<account-subdomain>.workers.dev/api/mapillary/panoramas` 設為 GitHub repository variable `MAPILLARY_PROXY_URL`，再執行 Pages 工作流程。靜態打包只帶入端點網址，Mapillary 憑證由 Worker 使用。 [Cloudflare Workers 免費方案限制](https://developers.cloudflare.com/workers/platform/limits/) · [Worker 密鑰設定](https://developers.cloudflare.com/workers/configuration/secrets/)

獨立展示倉庫曾通過公開 HTTPS 的合成測試點 1 → 2 → 3 驗收，頁面顯示 `Synthetic test scene`，瀏覽器主控台未出現錯誤。 [獨立合成展示](https://tsengkweiming.github.io/vr-streetview-demo/)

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

## 選做的 Unity 桌面預覽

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

## 量測摘要

離線管線預設使用 DA360 Small。下表的秋葉原實景使用 DAP，桌面渲染數據為歷史基準，測試使用 Windows 的 Chrome 158.0.8127.38、Intel Arc 和 1280×646 畫布。推論環境、Web 渲染取樣方法及模型版本另見詳細紀錄。 [實測紀錄](docs/metrics.md) · [模型版本與來源](docs/models.md)

| 場景 | 量測項目 | 結果 |
| --- | --- | --- |
| 合成展示（原 1024×512 色彩基準） | 每景 JPG、深度 PNG 與位姿檔總大小 | 89,554–95,326 bytes |
| 合成展示（4096×2048 色彩） | 每景 JPG、深度 PNG 與位姿檔總大小 | 344,884–371,193 bytes |
| 本機秋葉原 | DAP 尺度擬合 | 19 個節點中 1 個直接擬合，該點 RMSE 1.116 m；其餘 18 個借用參數並標記低信心 |
| 本機秋葉原（桌面基準） | 單景提交網格與幀間隔 | 65,024 個三角形，幀間隔中位數 8.3 ms、第 95 百分位 8.5 ms |
| 本機秋葉原（桌面基準） | 三節點過渡 | 兩段各約 0.8 秒，236 幀取樣中未見黑屏，另一次 GPU 取樣峰值 18.22 ms |
| 本機秋葉原（桌面遠景優化） | 深度網格提交量 | 三景各為 62,928–64,176 個三角形，比基準少約 1.3%–3.2%；GPU 時間因轉場而異。 [前後比較](docs/metrics.md#web-桌面遠景網格優化) |

## 限制與後續驗收

- 秋葉原的欄杆和行人輪廓在側移時會露出破洞，取自不同時間的車輛和行人在轉場中可能同時出現。
- 樹冠葉片之間的空隙容易被深度模型填平，天空和植被邊界可能破碎。含玻璃立面的平移截圖已記錄招牌遮擋缺口，玻璃反射與透射的視差誤差仍待受控驗證。
- iPhone 網頁 App 的 Cardboard 顯示、退出與逐軸追蹤，以及 iPhone 三節點轉場和 Quest Browser 的 6DoF 與轉場，仍待實機驗收。兩種裝置的效能預算將在相同場景上量測。

已知問題的復現步驟及影像證據見 [失敗案例](docs/failures.md)。

## 授權

- 程式碼採用 [MIT 授權](LICENSE)。
- DAP 權重採 CC BY-NC 4.0。各模型版本、權重授權與校驗值見 [模型授權紀錄](docs/models.md)。
- 街景影像署名為 **© Mapillary contributors, CC BY-SA 4.0**。公開使用時，隨素材列出各影像的來源連結、貢獻者帳號及個人頁面，並標明修改內容。專案公開釋出的影像衍生全景包，包括深度圖與網格，採用相同授權。 [Mapillary 署名指引](https://help.mapillary.com/hc/en-us/articles/115001770409-CC-BY-SA-license-for-open-data) · [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/deed.zh-hant)
