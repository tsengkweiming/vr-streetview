# 立體街景 VR

這個專案的目標是用 360° 街景影像重建一到三個街區，在 VR 中呈現頭部移動產生的視差，並用深度重投影在相鄰全景之間連續移動。目前的開發重點是建立可重現的資料取得流程。

## 取得 Mapillary 全景

下載工具需要 Python 3.10 以上。登入 Mapillary，在開發者控制台註冊應用程式並取得 Client Token。從倉庫根目錄執行下列 PowerShell 指令，依提示輸入 token。 [Mapillary 開發者控制台](https://www.mapillary.com/dashboard/developers) · [Mapillary API 說明](https://help.mapillary.com/hc/en-us/articles/360010234680-Accessing-imagery-and-data-through-the-Mapillary-API)

```powershell
$env:MAPILLARY_ACCESS_TOKEN = Read-Host 'Mapillary Client Token'
python scripts/fetch_mapillary.py --bbox 139.764 35.678 139.774 35.686
```

`--bbox` 依序填入西側經度、南側緯度、東側經度、北側緯度。範例使用東京市中心的一小塊查詢範圍。輸出預設儲存在本機 `data/mapillary/`，可用 `--output` 指定路徑。加上 `--list-only` 可先將球形全景清單寫入 `candidates.json`。

一般下載會在 `panos/<id>/` 儲存 `image.jpg` 與 `pose.json`。有 SfM 點雲時，`clusters/` 收錄解壓後的 JSON 和轉出的 PLY，`manifest.json` 彙整下載結果。

離線測試可執行 `python -m unittest discover -s tests`。

## 授權

- 程式碼採用 [MIT 授權](LICENSE)。
- 街景影像署名為 **© Mapillary contributors, CC BY-SA 4.0**。公開使用時，隨素材列出各影像的來源連結、貢獻者帳號及個人頁面，並標明修改內容。專案公開釋出的影像衍生全景包，包括深度圖與網格，採用相同授權。 [Mapillary 署名指引](https://help.mapillary.com/hc/en-us/articles/115001770409-CC-BY-SA-license-for-open-data) · [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/deed.zh-hant)
