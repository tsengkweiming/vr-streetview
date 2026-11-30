# 全景深度模型與權重

## 授權查核

查核日期為 2026-11-30。權重由使用者向作者提供的來源下載，放在本機資料目錄。

| 模型 | 官方權重 | 授權與適用範圍 |
| --- | --- | --- |
| DA360（Depth Anything in 360°） | `DA360_small.pth`、`DA360_base.pth`、`DA360_large.pth` | 官方程式碼採 MIT，作者的權重倉庫標示 Apache-2.0。原始 Depth Anything V2 的權重授權依版本而異，見下文。 [程式碼授權](https://github.com/antigravity-tech/DA360/blob/main/LICENSE) · [官方下載說明](https://github.com/antigravity-tech/DA360#pre-trained-weights) · [官方權重](https://huggingface.co/hljiang/DA360/tree/main) |
| DAP（Depth Any Panoramas） | `model.pth`（DINOv3-Large） | 官方程式碼與權重倉庫的主分支均提供 CC BY-NC 4.0 授權。使用限非商業用途。DINOv3 元件另適用 Meta 的 DINOv3 License。 [程式碼授權](https://github.com/Insta360-Research-Team/DAP/blob/main/LICENSE) · [官方權重](https://huggingface.co/Insta360-Research/DAP-weights/blob/main/model.pth) · [權重授權](https://huggingface.co/Insta360-Research/DAP-weights/blob/main/LICENSE) · [DINOv3 授權](https://github.com/facebookresearch/dinov3/blob/main/LICENSE.md) |
| PanDA | `panda_small.pth`、`panda_base.pth`、`panda_large.pth` | 官方程式碼採 Apache-2.0，作者的權重倉庫也標示 Apache-2.0。論文的教師模型沿用 Depth Anything V2 權重，見下文。 [程式碼授權](https://github.com/caozidong/PanDA/blob/main/LICENSE) · [官方下載說明](https://github.com/caozidong/PanDA#pre-trained-models) · [官方權重](https://huggingface.co/ZidongC/PanDA/tree/main) |

Depth Anything V2 的 Small 權重採 Apache-2.0，Base、Large、Giant 權重採 CC BY-NC 4.0。DA360 和 PanDA 的權重倉庫各提供一個涵蓋全庫的授權標籤。兩個模型的 Base、Large 檔案各自使用的上游權重版本與額外許可仍待作者釐清。 [Depth Anything V2 授權](https://github.com/DepthAnything/Depth-Anything-V2#license) · [DA360 論文](https://arxiv.org/html/2512.22819) · [PanDA 論文](https://openaccess.thecvf.com/content/CVPR2025/papers/Cao_PanDA_Towards_Panoramic_Depth_Anything_with_Unlabeled_Panoramas_and_Mobius_CVPR_2025_paper.pdf)

DAP 權重倉庫的 CC BY-NC 4.0 授權由作者發布於主分支。搜尋結果若顯示 Apache-2.0，該標示出自一個尚未合併的模型卡提案。 [正式授權檔](https://huggingface.co/Insta360-Research/DAP-weights/blob/main/LICENSE) · [模型卡提案](https://huggingface.co/Insta360-Research/DAP-weights/discussions/1)

## 比對用權重版本

| 權重 | Hugging Face Git 版本 | 官方公布的檔案 SHA-256 |
| --- | --- | --- |
| DA360 Small | `b3bebecef1237c088b66034f5033ef628de5dc0a` | `cba5dfeeb2199b4a7089a98ce08c7506c1e5ea12b22c3e4ad51cbdb15150dd74` [檔案頁](https://huggingface.co/hljiang/DA360/blob/main/DA360_small.pth) |
| DAP | `841dee1c335dd1b835903cfd2051cdcf3262eeda`（包含權重和授權檔） | `247f33754976cae1f76cb9a3b9737f336575e8cbd121c382ab1bff18387bc7d3` [檔案頁](https://huggingface.co/Insta360-Research/DAP-weights/blob/main/model.pth) |
| PanDA Small | `d9bad91fd13b3a7db40d2719b7309a63da7d3997` | `2e21ad36025f070959765ea31b9056cc8639d1a80d0344d785506f3ff6100c0d` [檔案頁](https://huggingface.co/ZidongC/PanDA/blob/main/panda_small.pth) |
