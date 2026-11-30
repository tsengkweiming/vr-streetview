# 已知失敗案例

秋葉原案例使用實際 Mapillary 全景，影像署名為 **© Mapillary contributors, CC BY-SA 4.0**。先重建路線並在桌面瀏覽器開啟，由頁面底部確認全景 ID。文中列出的截圖位於本機 `data/`，重建後可用相同步驟重新擷取。 [東京路線重建](demo-route.md) · [實景 Web 預覽](../README.md#秋葉原三節點路線)

## 單張全景的遠距點雲

Mapillary 全景 `106695758167014` 的原始尺寸為 6912×3456，所屬 SfM 群集提供 448 個三維點，其中有些點遠超出全景的校正範圍。使用未限制距離的點雲時，RANSAC 找到 88 個內點，至少需要 147 個。以相機光心為中心限制在 80 公尺內重新檢查後，RANSAC 找到 86 個內點，至少需要 135 個，仍無法擬合。

校正器目前在投影階段排除距光心達 `--sky-distance` 的點，預設為 80 公尺。篩選後，RANSAC 仍須達到最低內點數與比例門檻。

## 兩條東京路線的尺度擬合

| 路線 | DA360 Small 直接擬合 | DAP 直接擬合 | 結果 |
| --- | ---: | ---: | --- |
| 同一 SfM 群集的 19 節點路線 | 0／19 | 1／19 | DAP 其餘 18 個節點借用唯一成功節點的參數，標記為 `low_confidence: true`。 |
| 另一條 17 節點連通路線 | 0／17 | 0／17 | 使用相同門檻，兩個模型都沒有可供借用的直接擬合結果。 |

19 節點路線中唯一成功的 DAP 擬合有 4,528 個內點、12,749 個有效樣本，RMSE 為 1.116 公尺。這筆殘差屬於該節點的直接擬合。 [東京路線重建](demo-route.md)

## 實景單全景的遮擋邊緣

1. 停在秋葉原全景 `177686610903880`，拖曳畫面朝向人行道，使金屬欄杆從畫面下方延伸往中央。
2. 先記錄中央視點，再分別按住 `A`、`D` 平移至各約 0.5 公尺，對照近處欄杆的輪廓和右側行人。

平移後，欄杆和行人的輪廓可見三角形缺口或重影。渲染器會剔除橫跨深度斷層的三角形，缺口露出背景球上的全景原圖。原圖看不到的表面在平移後露出時，背景仍可能畫出原本擋在前面的物體。 [桌面量測](metrics.md#web-單全景視差)

本機截圖為 `data/web-qa/single/center.png`、`left.png`、`right.png`，分別對應中央、左移和右移視點。

## 實景轉場中的移動物體

1. 開始桌面錄影，依序點選 `177686610903880` → `498305771317618` → `5471160326259215`。
2. 逐格查看每段約 0.8 秒的轉場。第一段觀察左側道路上的車輛，兩段都觀察右側人行道上的行人。

轉場中，兩張不同時間拍攝的全景同時重投影，車輛或行人可能出現在兩個位置。轉場首尾漸變網格覆蓋率可以減少物體突現，中段的重影仍可見。 [轉場量測](metrics.md#web-三節點連續過渡)

本機逐格對照圖為 `data/web-qa/transitions/transitions-fixed.jpg`，上列是第一段轉場，下列是第二段。

## 花園樹冠的深度輪廓

已用 DA360 官方 ERP 樣張 `pano_afivakapegvuar_rgb.jpg` 比較 DA360 Small 與 DAP 的深度預覽。依下列指令重跑，再比較兩個輸出目錄內的 `pano_afivakapegvuar_rgb/preview.png`。 [GPU 與模型設定](data-contract.md#本機-gpu-深度推論)

```powershell
$sample = 'data/upstream/DA360/data/images/pano_afivakapegvuar_rgb.jpg'
python -m pipeline.infer_depth --model da360 --repo data/upstream/DA360 --checkpoint data/checkpoints/DA360_small.pth --images $sample --output data/failures/da360 --device cuda --previews
python -m pipeline.infer_depth --model dap --repo data/upstream/DAP --checkpoint data/checkpoints/DAP.pth --images $sample --output data/failures/dap --device cuda --previews
```

兩張預覽都勾勒出大片樹冠與天空，葉片間的小空隙卻容易被填滿，樹冠邊緣也有零碎的深度區塊。本機比較圖 `data/benchmark/comparison.png` 的中列依序為原圖、DA360 Small 和 DAP；上方兩條重跑指令也已各產出一張預覽。各圖依各自的深度分位數著色，樣張缺少深度真值，觀察以輪廓為主。 [推論量測](metrics.md#da360-small-與-dap-深度推論)

## 含玻璃立面的視點平移

到秋葉原全景 `498305771317618`，向右上方觀察灰色直立招牌後方的玻璃立面。保持視角，以 `A`、`D` 從中央左右平移約 0.5 公尺。畫面可見招牌輪廓與後方立面交界的鋸齒狀缺口。Windows 的 Chrome 158.0.8127.38 已重現，本機截圖為 `data/web-qa/glass-real/center.png`、`left.png`、`right.png`。

透明或反射的材質可能在同一視線上疊加玻璃表面、反射物與玻璃後方的物體。位移網格每個方向只使用一個深度值，這些成分無法分別重投影。本次拍攝可重現招牌沿玻璃立面移動時的遮擋缺口；玻璃反射與透射的視差誤差，仍需有清楚前後層次與對照視點的場景來驗證。
