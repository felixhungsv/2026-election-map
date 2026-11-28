#!/usr/bin/env python3
"""抓取中選會 115 年地方選舉「直轄市長／縣市長」計票資料。

資料來源: https://vote.cec.gov.tw/2026-local/zh-TW/indexM.html
  - 行政區樹狀結構: assets/def/tree-compiled.2026-local.min.json
  - 候選人得票數:   zh-TW/TC/{區域碼}.html   (縣市、鄉鎮市區)
  - 政黨得票數:     zh-TW/PC/{區域碼}.html   (全國、縣市)

區域碼 (17 碼) = 縣市碼(5) + "00" + 鄉鎮市區碼(3) + "0000000"
縣市本身鄉鎮市區碼為 000，全國為 17 個 0。

輸出: data/results.json 與 data/results.js (window.ELECTION_DATA = ...)
用法: python3 scripts/fetch_cec.py            抓一次
      python3 scripts/fetch_cec.py --watch    每 60 秒重抓（開票期間使用）
"""
import json
import re
import sys
import time
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone, timedelta
from html.parser import HTMLParser
from pathlib import Path

BASE = "https://vote.cec.gov.tw/2026-local"
TREE_URL = f"{BASE}/assets/def/tree-compiled.2026-local.min.json"
UA = "Mozilla/5.0 (election-map data fetcher)"
OUT_DIR = Path(__file__).resolve().parent.parent / "data"


def get(url, retries=3):
    for i in range(retries):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": UA})
            with urllib.request.urlopen(req, timeout=20) as r:
                return r.read().decode("utf-8")
        except Exception as e:  # noqa: BLE001
            if i == retries - 1:
                raise RuntimeError(f"{url}: {e}") from e
            time.sleep(1.5 * (i + 1))


class TableParser(HTMLParser):
    """收集 <tbody> 內每一列的儲存格文字（含 img alt / class 以判斷當選標記）。"""

    def __init__(self):
        super().__init__()
        self.rows, self._row, self._cell = [], None, None
        self._in_tbody = False
        self._marks = []

    def handle_starttag(self, tag, attrs):
        a = dict(attrs)
        if tag == "tbody":
            self._in_tbody = True
        elif tag == "tr" and self._in_tbody:
            self._row, self._marks = [], []
        elif tag == "td" and self._row is not None:
            self._cell = []
        elif self._row is not None:
            blob = " ".join(str(v) for v in a.values() if v)
            if re.search(r"elect|當選|winner", blob, re.I):
                self._marks.append(blob)
            if tag == "img" and a.get("alt"):
                self._marks.append(a["alt"])

    def handle_endtag(self, tag):
        if tag == "tbody":
            self._in_tbody = False
        elif tag == "td" and self._cell is not None and self._row is not None:
            self._row.append(re.sub(r"\s+", " ", "".join(self._cell)).strip())
            self._cell = None
        elif tag == "tr" and self._row is not None:
            if self._row:
                self.rows.append((self._row, self._marks))
            self._row = None

    def handle_data(self, data):
        if self._cell is not None:
            self._cell.append(data)


def num(s):
    s = s.replace(",", "").strip()
    try:
        return float(s) if "." in s else int(s)
    except ValueError:
        return 0


def page_meta(html):
    m = re.search(r"已送投票所數/總投票所數:\s*(\d+)\s*/\s*(\d+)", html)
    u = re.search(r"資料更新時間:(?:&nbsp;|\s)*([\d/]+\s+[\d:]+)", html)
    return {
        "reported": int(m.group(1)) if m else None,
        "stations": int(m.group(2)) if m else None,
        "updated": u.group(1) if u else None,
    }


def parse_candidates(html):
    p = TableParser()
    p.feed(html)
    out = []
    for cells, marks in p.rows:
        if len(cells) < 6:
            continue
        no, name, gender, votes, pct, party = cells[:6]
        elected = bool(marks) or "當選" in no or "◎" in no or "*" in name
        out.append({
            "no": num(re.sub(r"\D", "", no) or "0"),
            "name": re.sub(r"[*◎]", "", name).strip(),
            "gender": gender,
            "votes": num(votes),
            "pct": num(pct),
            "party": party,
            "elected": elected,
        })
    return out


def parse_parties(html):
    p = TableParser()
    p.feed(html)
    out = []
    for cells, _ in p.rows:
        if len(cells) < 4:
            continue
        code, name, votes, pct = cells[:4]
        out.append({"code": num(code), "party": name, "votes": num(votes), "pct": num(pct)})
    return out


def code17(county, town="000"):
    return f"{county}00{town}0000000"


def main():
    tree = json.loads(get(TREE_URL))
    counties = []
    for key in tree["_AREAROOT"]["next"]:
        c = tree[key]
        towns = []
        for tk in c["next"]:
            t = tree[tk]  # [type, 鄉鎮碼, 中文名, 英文名, next...]
            towns.append({"code": t[1], "name": t[2], "en": t[3]})
        counties.append({"code": c["serial"]["c"], "name": c["zh"], "en": c["en"],
                         "kind": [x for x in c["tags"] if x != "C"][0], "towns": towns})

    jobs = [("PC", "00000", "000")]
    for c in counties:
        jobs.append(("TC", c["code"], "000"))
        jobs.append(("PC", c["code"], "000"))
        for t in c["towns"]:
            jobs.append(("TC", c["code"], t["code"]))

    def work(job):
        kind, cc, tc = job
        html = get(f"{BASE}/zh-TW/{kind}/{code17(cc, tc)}.html")
        return job, html

    print(f"下載 {len(jobs)} 個頁面…", file=sys.stderr)
    pages = {}
    with ThreadPoolExecutor(max_workers=6) as ex:
        for i, (job, html) in enumerate(ex.map(work, jobs), 1):
            pages[job] = html
            if i % 50 == 0:
                print(f"  {i}/{len(jobs)}", file=sys.stderr)

    def cand_block(cc, tc):
        html = pages[("TC", cc, tc)]
        return {**page_meta(html), "candidates": parse_candidates(html)}

    nat_html = pages[("PC", "00000", "000")]
    result = {
        "title": "115年地方公職人員選舉 直轄市長及縣市長",
        "source": f"{BASE}/zh-TW/indexM.html",
        "fetchedAt": datetime.now(timezone(timedelta(hours=8))).strftime("%Y-%m-%d %H:%M:%S"),
        "national": {"updated": page_meta(nat_html)["updated"], "parties": parse_parties(nat_html)},
        "counties": {},
    }
    for c in counties:
        cc = c["code"]
        entry = {"name": c["name"], "en": c["en"], "kind": c["kind"], **cand_block(cc, "000"),
                 "parties": parse_parties(pages[("PC", cc, "000")]), "towns": {}}
        for t in c["towns"]:
            entry["towns"][cc + t["code"]] = {"name": t["name"], "en": t["en"], **cand_block(cc, t["code"])}
        result["counties"][cc] = entry

    OUT_DIR.mkdir(exist_ok=True)
    old_path = OUT_DIR / "results.json"
    if old_path.exists():
        try:
            old = json.loads(old_path.read_text(encoding="utf-8"))
            if {**old, "fetchedAt": None} == {**result, "fetchedAt": None}:
                print("資料無變動，不更新檔案", file=sys.stderr)
                return False
        except ValueError:
            pass
    js = json.dumps(result, ensure_ascii=False, separators=(",", ":"))
    (OUT_DIR / "results.json").write_text(js, encoding="utf-8")
    (OUT_DIR / "results.js").write_text(f"window.ELECTION_DATA={js};\n", encoding="utf-8")
    n_towns = sum(len(c["towns"]) for c in result["counties"].values())
    print(f"完成: {len(result['counties'])} 縣市, {n_towns} 鄉鎮市區 → {OUT_DIR}/results.json", file=sys.stderr)
    return True


if __name__ == "__main__":
    if "--watch" in sys.argv:
        while True:
            try:
                main()
            except Exception as e:  # noqa: BLE001
                print(f"抓取失敗: {e}", file=sys.stderr)
            time.sleep(60)
    else:
        main()
