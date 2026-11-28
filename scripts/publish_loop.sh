#!/usr/bin/env bash
# 定時抓取中選會資料並推送到 GitHub 的 data 分支（results.json、council.json），
# 網站（GitHub Pages）每分鐘從該分支讀取最新資料。直到截止時間（台灣時間）為止，
# 結束時把最終資料 commit 回 main，讓網站內建的快照也是最新的。
#   縣市長：每 INTERVAL 秒抓一次（數秒完成）
#   議員：另一個背景迴圈逐頁慢慢抓，全部抓到才一次更新 council.json，抓完一輪休息 COUNCIL_PAUSE 秒
# 用法: scripts/publish_loop.sh ["2026-11-29 02:00"]
set -u
cd "$(dirname "$0")/.."
DEADLINE="${1:-2026-11-29 02:00}"
INTERVAL="${INTERVAL:-120}"
COUNCIL_PAUSE="${COUNCIL_PAUSE:-180}"
WT=.data-branch
FILES="results.json council.json"
end=$(TZ=Asia/Taipei date -d "$DEADLINE" +%s)
tw() { TZ=Asia/Taipei date "$@"; }

if [ ! -d "$WT" ]; then
  if git ls-remote --exit-code --heads origin data >/dev/null 2>&1; then
    git fetch -q origin data && git worktree add -q "$WT" -B data origin/data
  else
    git worktree add -q --detach "$WT" && (cd "$WT" && git checkout -q --orphan data && git rm -rq --cached . && git clean -fdq)
  fi
fi

# 議員：背景慢速迴圈
(
  while [ "$(date +%s)" -lt "$end" ]; do
    python3 scripts/fetch_cec.py --council 2>&1 | grep -v '^  ' | tail -1 | sed "s|^|[$(tw '+%m/%d %H:%M:%S')] |"
    sleep "$COUNCIL_PAUSE"
  done
) &
COUNCIL_PID=$!
trap 'kill $COUNCIL_PID 2>/dev/null' EXIT

echo "自動更新至台灣時間 $DEADLINE：縣市長每 ${INTERVAL} 秒；議員逐頁慢慢抓，每輪間隔 ${COUNCIL_PAUSE} 秒"
while [ "$(date +%s)" -lt "$end" ]; do
  now=$(tw '+%m/%d %H:%M:%S')
  python3 scripts/fetch_cec.py 2>&1 | tail -1 | sed "s|^|[$now] |"
  for f in $FILES; do [ -f "data/$f" ] && cp "data/$f" "$WT/$f"; done
  (
    cd "$WT"
    git add $FILES 2>/dev/null
    if ! git diff --cached --quiet 2>/dev/null || ! git rev-parse -q --verify HEAD >/dev/null; then
      git commit -q -m "開票資料 $(tw '+%m/%d %H:%M')" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
      if git push -q origin data; then echo "[$now] 已推送 data 分支"; else echo "[$now] 推送失敗，下輪再試"; fi
    fi
  )
  sleep "$INTERVAL"
done

echo "已到截止時間，停止更新；將最終資料 commit 到 main"
kill $COUNCIL_PID 2>/dev/null
git add data/results.json data/results.js data/council.json data/council.js
git commit -q -m "最終開票資料 $(tw '+%m/%d %H:%M')" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>" && git push -q origin main
echo "完成"
