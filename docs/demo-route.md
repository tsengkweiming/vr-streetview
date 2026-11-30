# 東京路線重建

本次導航圖包含同一 SfM 群集 `484559816084539` 的 19 個全景節點及 20 條雙向邊。邊長介於 6.57–14.05 公尺。

先設定 `MAPILLARY_ACCESS_TOKEN`，按資料契約準備 Python、DAP 程式碼與權重，再從倉庫根目錄執行。 [全景資料格式](data-contract.md)

```powershell
$panoramaIds = @(
    '177686610903880', '213973876933052', '214654066850258', '220570402827607',
    '2606625839638409', '2855815534732470', '2936742606642276', '311391217329101',
    '312282833753967', '475519333781107', '498305771317618', '511857159940884',
    '522747272070468', '5471160326259215', '611695419790656', '681116842636050',
    '761199671425717', '777284872929112', '929541914534380'
)
python scripts/fetch_mapillary.py --bbox 139.7709451 35.6969089 139.7728964 35.6976281 --ids @panoramaIds
python -m pipeline.build_graph --manifest data/mapillary/manifest.json
python -m pipeline.infer_depth --model dap --repo data/upstream/DAP --checkpoint data/checkpoints/DAP.pth --graph data/mapillary/graph.json --device cuda
python -m pipeline.scale_fit --graph data/mapillary/graph.json
```

這批資料以 DA360 處理時，直接尺度擬合成功 0 個節點。DAP 成功直接擬合 1 個節點，12,749 個有效樣本中有 4,528 個內點，RMSE 為 1.116 公尺。其餘 18 個節點沿導航圖借用該節點的參數，在 `scale_fits.json` 標記為 `low_confidence: true`。

全景影像署名為 **© Mapillary contributors, CC BY-SA 4.0**。 [Mapillary 署名指引](https://help.mapillary.com/hc/en-us/articles/115001770409-CC-BY-SA-license-for-open-data)
