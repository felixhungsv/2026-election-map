#!/usr/bin/env bash
# 定時抓取中選會資料，有變動就推送到 GitHub 的 data 分支（只含 results.json），
# 網站（GitHub Pages）每分鐘從該分支讀取最新資料。直到截止時間（台灣時間）為止，
# 結束時把最終資料 commit 回 main，讓網站內建的快照也是最新的。
# 用法: scripts/publish_loop.sh ["2026-11-29 02:00"]     間隔秒數可用 INTERVAL=120 調整
set -u
cd "$(dirname "$0")/.."
DEADLINE="${1:-2026-11-29 02:00}"
INTERVAL="${INTERVAL:-120}"
WT=.data-branch
end=$(TZ=Asia/Taipei date -d "$DEADLINE" +%s)
tw() { TZ=Asia/Taipei date "$@"; }

if [ ! -d "$WT" ]; then
  if git ls-remote --exit-code --heads origin data >/dev/null 2>&1; then
    git fetch -q origin data && git worktree add -q "$WT" -B data origin/data
  else
    git worktree add -q --detach "$WT" && (cd "$WT" && git checkout -q --orphan data && git rm -rq --cached . && git clean -fdq)
  fi
fi

echo "自動更新至台灣時間 $DEADLINE，每 ${INTERVAL} 秒一次"
while [ "$(date +%s)" -lt "$end" ]; do
  now=$(tw '+%m/%d %H:%M:%S')
  python3 scripts/fetch_cec.py 2>&1 | tail -1 | sed "s|^|[$now] |"
  cp data/results.json "$WT/results.json"
  (
    cd "$WT"
    git add results.json
    if ! git diff --cached --quiet 2>/dev/null || ! git rev-parse -q --verify HEAD >/dev/null; then
      git commit -q -m "開票資料 $(tw '+%m/%d %H:%M')" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
      if git push -q origin data; then echo "[$now] 已推送 data 分支"; else echo "[$now] 推送失敗，下輪再試"; fi
    fi
  )
  sleep "$INTERVAL"
done

echo "已到截止時間，停止更新；將最終資料 commit 到 main"
git add data/results.json data/results.js
git commit -q -m "最終開票資料 $(tw '+%m/%d %H:%M')" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>" && git push -q origin main
echo "完成"
