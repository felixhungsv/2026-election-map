# 115年（2026）直轄市長及縣市長選舉地圖

以台灣鄉鎮市區地圖呈現中選會開票結果。

- **鄉鎮市區模式**：368 個鄉鎮市區各自依領先候選人的政黨上色，滑鼠移上去該區會浮起並顯示各候選人得票。
- **縣市模式**：22 縣市依縣市長選舉結果上色；點選縣市會在右側（手機在下方）顯示該縣市的候選人得票與政黨得票數。模式只由上方按鈕切換。
- **顏色**：藍＝中國國民黨、綠＝民主進步黨、灰＝其他（含無黨籍）。與第二名的得票率差距越大顏色越深（<5、5–10、10–20、20–30、≥30 個百分點五級）；斜線＝尚未開出票數。
- **手機（觸控）**：點一下＝浮起並顯示，拖曳／縮放地圖時保留，點另一區換顯示，再點同一區或點空白處收起；按住（約 0.15 秒）＝立即顯示，拖曳時保留，手指離開才收起。
- 金門縣、連江縣以左上插圖呈現；烏坵鄉畫在台灣海峽中的實際位置。

## 使用

直接用瀏覽器開啟 `index.html` 即可（資料以 `.js` 載入，不需要伺服器）。

更新開票資料：

```bash
python3 scripts/fetch_cec.py
```

開票期間持續更新（每 60 秒重抓），並用本機伺服器開啟，網頁會自動刷新：

```bash
python3 scripts/fetch_cec.py --watch
```

```bash
python3 -m http.server 8765
```

然後開啟 http://localhost:8765 。

## 線上版與自動更新

網站：https://felixhungsv.github.io/2026-election-map/ （GitHub Pages，從 `main` 分支部署）

`scripts/publish_loop.sh` 每 2 分鐘抓一次中選會資料，有變動就推送到 `data` 分支（只含 `results.json`）；
線上網頁每分鐘從 `raw.githubusercontent.com` 讀取該分支的最新資料，因此資料更新不需要重新部署網站。
到截止時間（預設台灣時間 2026-11-29 02:00）後停止，並把最終資料 commit 回 `main`。

```bash
scripts/publish_loop.sh "2026-11-29 02:00"
```

## 資料

| 檔案 | 內容 |
|---|---|
| `data/results.json` / `results.js` | 由 `scripts/fetch_cec.py` 產生：全國與各縣市政黨得票數、各縣市及鄉鎮市區候選人得票（含推薦政黨、開票所數） |
| `data/towns.json` / `towns.js` | 鄉鎮市區界 TopoJSON（[taiwan-atlas](https://github.com/dkaoster/taiwan-atlas) 2021.9.20，源自內政部國土測繪中心） |

來源頁面（中選會 `vote.cec.gov.tw/2026-local`）：

- `zh-TW/TC/{區域碼}.html`：候選人得票數（含「推薦之政黨」欄）
- `zh-TW/PC/{區域碼}.html`：政黨得票數
- 區域碼 17 碼＝縣市碼(5)＋`00`＋鄉鎮市區碼(3)＋`0000000`，與地圖的 `TOWNCODE` 相同

開票結果以中選會公告為準。
