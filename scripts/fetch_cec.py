#!/usr/bin/env python3
"""抓取中選會 115 年地方選舉「直轄市長／縣市長」與「直轄市議員／縣市議員」計票資料。

資料來源: https://vote.cec.gov.tw/2026-local/zh-TW/indexM.html
  - 行政區樹狀結構: assets/def/tree-compiled.2026-local.min.json
  縣市長
  - 候選人得票數:   zh-TW/TC/{區域碼}.html   (縣市、鄉鎮市區)
  - 政黨得票數:     zh-TW/PC/{區域碼}.html   (全國、縣市)
  議員
  - 候選人得票數:   zh-TW/T1/ (一般選區)、T2/ (平地原住民)、T3/ (山地原住民)
                    區域碼 = 縣市碼(5) + 選區號(2) + 鄉鎮市區碼(3，選區合計為 000) + "0000000"
  - 政黨得票數:     zh-TW/PT/{區域碼}.html   (全國、縣市)

區域碼 (17 碼) = 縣市碼(5) + "00" + 鄉鎮市區碼(3) + "0000000"
縣市本身鄉鎮市區碼為 000，全國為 17 個 0。

議員席次：中選會頁面不標示當選，依各選區「應選人數」取得票最高者，並套用「婦女應當選名額」推算。

輸出: data/results.json / results.js (window.ELECTION_DATA，縣市長)
      data/council.json / council.js (window.COUNCIL_DATA，議員)
用法: python3 scripts/fetch_cec.py              抓縣市長（快，數秒）
      python3 scripts/fetch_cec.py --council    抓議員（慢慢逐頁抓，全部抓到才一次更新檔案）
      python3 scripts/fetch_cec.py --all        兩者都抓
      python3 scripts/fetch_cec.py --watch      每 60 秒重抓縣市長
"""
import json
import os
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
COUNCIL_DELAY = 0.25      # 議員：每頁之間停幾秒（一次只抓一頁）
COUNCIL_ROUNDS = 6        # 議員：抓不到的頁面最多再重試幾輪
COUNCIL_ROUND_WAIT = 20   # 議員：每輪重試前等幾秒


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):  # 不跟隨轉址（被轉到首頁就是沒拿到資料）
        return None


_opener = urllib.request.build_opener(_NoRedirect)


def get(url, retries=3, check=True):
    """下載頁面。中選會 CDN 偶爾把個別頁面暫時轉址到首頁（307），
    重試時加上 ?_= 參數繞過 CDN 快取；仍失敗時回傳 None（由呼叫端改用上一輪的資料）。"""
    last = None
    for i in range(retries):
        u = url if i == 0 else f"{url}?_={time.time_ns()}"
        try:
            req = urllib.request.Request(u, headers={"User-Agent": UA})
            with _opener.open(req, timeout=15) as r:
                html = r.read().decode("utf-8")
            if not check or ("tablesaw" in html and "資料更新時間" in html):
                return html
            last = "頁面不完整"
        except Exception as e:  # noqa: BLE001
            last = e
        time.sleep(0.3 * (i + 1))
    if not check:
        raise RuntimeError(f"{url}: {last}")
    return None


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


def code17(county, town="000", mid="00"):
    return f"{county}{mid}{town}0000000"


def page_seats(html):
    a = re.search(r"應選人數:\s*(\d+)", html)
    w = re.search(r"婦女應當選名額:\s*(\d+)", html)
    return int(a.group(1)) if a else 0, int(w.group(1)) if w else 0


def project_winners(cands, seats, women):
    """依得票推算當選人：取前 seats 名，女性不足 women 名時，以落選女性中得票最高者遞補最低票男性。"""
    if not cands or sum(c["votes"] for c in cands) == 0:
        return set()
    order = sorted(cands, key=lambda c: (-c["votes"], c["no"]))
    win = order[:seats]
    lose = order[seats:]
    need = women - sum(1 for c in win if c["gender"] == "女")
    if need > 0:
        women_out = [c for c in lose if c["gender"] == "女"][:need]
        men_in = [c for c in reversed(win) if c["gender"] != "女"][:len(women_out)]
        win = [c for c in win if c not in men_in] + women_out
    return {c["no"] for c in win}


def tally(parties_seats, cands):
    for c in cands:
        if c.get("win"):
            parties_seats[c["party"]] = parties_seats.get(c["party"], 0) + 1


CONS_TYPES = {"T1": "regular", "T2": "lowland", "T3": "highland"}
CONS_SUFFIX = {"T1": "", "T2": "(平地原住民)", "T3": "(山地原住民)"}


def load_structure(tree):
    counties = []
    for key in tree["_AREAROOT"]["next"]:
        c = tree[key]
        towns = []
        for tk in c["next"]:
            t = tree[tk]  # [type, 鄉鎮碼, 中文名, 英文名, next...]
            towns.append({"code": t[1], "name": t[2], "en": t[3]})
        cons = []
        nxt = [o["mutations"]["next"] for o in c.get("overrides", [])
               if o["conditions"].get("ancestors") == ["qbd0"]]
        for ck in (nxt[0] if nxt else []):
            e = tree[ck]  # 一般: [3, 號, "01", [鄉鎮]]；原住民: [4, 號, "07", "rbd0"|"sbd0", [鄉鎮]]
            prefix = "T1" if e[0] == 3 else ("T2" if e[3] == "rbd0" else "T3")
            cons.append({"prefix": prefix, "no": e[1], "code": e[2],
                         "towns": [tree[tk][1] for tk in e[-1]]})
        counties.append({"code": c["serial"]["c"], "name": c["zh"], "en": c["en"],
                         "kind": [x for x in c["tags"] if x != "C"][0], "towns": towns, "cons": cons})
    return counties


def _atomic_write(path, text):
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(text, encoding="utf-8")
    os.replace(tmp, path)  # 原子替換，推送腳本不會讀到寫一半的檔案


HISTORY_DIR = OUT_DIR.parent / "history"  # 本機歷史快照（不推送，見 .gitignore）
HISTORY_KEEP = 10


def save_snapshot(name, result):
    """每次抓到完整資料都存一份快照到 history/，每種只留最新 HISTORY_KEEP 份。"""
    HISTORY_DIR.mkdir(exist_ok=True)
    stamp = time.strftime("%Y%m%d-%H%M%S")
    js = json.dumps(result, ensure_ascii=False, separators=(",", ":"))
    _atomic_write(HISTORY_DIR / f"{name}-{stamp}.json", js)
    for old in sorted(HISTORY_DIR.glob(f"{name}-*.json"))[:-HISTORY_KEEP]:
        old.unlink(missing_ok=True)


def write_if_changed(name, var, result):
    """只在資料（不含 fetchedAt）變動時才寫檔，回傳是否有寫。每次都另存本機快照。"""
    save_snapshot(name, result)
    path = OUT_DIR / f"{name}.json"
    if path.exists():
        try:
            old = json.loads(path.read_text(encoding="utf-8"))
            if {**old, "fetchedAt": None} == {**result, "fetchedAt": None}:
                return False
        except ValueError:
            pass
    js = json.dumps(result, ensure_ascii=False, separators=(",", ":"))
    _atomic_write(OUT_DIR / f"{name}.js", f"window.{var}={js};\n")
    _atomic_write(path, js)
    return True


def fetch_all(urls, workers=3):
    pages = {}
    with ThreadPoolExecutor(max_workers=workers) as ex:
        for key, html in zip(urls, ex.map(get, urls.values())):
            pages[key] = html
    return pages


def fetch_slow(urls, label):
    """議員用：一次只抓一頁、每頁間隔 COUNCIL_DELAY 秒；抓不到的放到最後重試。
    重試 COUNCIL_ROUNDS 輪後仍有缺頁就拋出例外（本輪不更新檔案）。"""
    pages, pending = {}, list(urls)
    for rnd in range(COUNCIL_ROUNDS + 1):
        failed = []
        for key in pending:
            html = get(urls[key], retries=1)
            if html is None:
                failed.append(key)
            else:
                pages[key] = html
            time.sleep(COUNCIL_DELAY)
        if not failed:
            return pages
        if rnd < COUNCIL_ROUNDS:
            print(f"  {label}: {len(failed)} 頁暫時取不到，{COUNCIL_ROUND_WAIT} 秒後重試", file=sys.stderr)
            time.sleep(COUNCIL_ROUND_WAIT)
        pending = failed
    raise RuntimeError(f"{label}: {len(pending)} 頁始終取不到，本輪不更新議員資料")


def load_old(name):
    try:
        return json.loads((OUT_DIR / f"{name}.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}


def votes_sig(meta, cands):
    """用來判斷某一層的數字有沒有變（變了才需要重抓底下的鄉鎮頁面）。"""
    return (meta.get("reported"), meta.get("stations"), tuple((c["no"], c["votes"]) for c in cands))


def page_url(path):
    return f"{BASE}/zh-TW/{path}.html"


def now_tw():
    return datetime.now(timezone(timedelta(hours=8))).strftime("%Y-%m-%d %H:%M:%S")


def mayor_pass(counties):
    """縣市長：先抓全國／縣市合計，只重抓數字有變的縣市底下的鄉鎮頁面；個別頁面失敗沿用上一輪。"""
    old_m = load_old("results")
    om = old_m.get("counties", {})
    top = {("PC", "00000"): page_url(f"PC/{code17('00000')}")}
    for c in counties:
        cc = c["code"]
        top[("TC", cc, "000")] = page_url(f"TC/{code17(cc)}")
        top[("PC", cc)] = page_url(f"PC/{code17(cc)}")
    pages = fetch_all(top)
    reused = []

    def need(key, fallback, what):
        if fallback is None:
            raise RuntimeError(f"{what} 下載失敗且沒有上一輪資料: {key}")
        reused.append(key)
        return fallback

    county_blk = {}
    for c in counties:
        cc = c["code"]
        oc = om.get(cc)
        html = pages[("TC", cc, "000")]
        county_blk[cc] = {**page_meta(html), "candidates": parse_candidates(html)} if html else \
            need(("TC", cc), oc and {k: oc[k] for k in ("reported", "stations", "updated", "candidates")}, "縣市長")

    sub = {}
    for c in counties:
        cc = c["code"]
        oc = om.get(cc)
        blk = county_blk[cc]
        complete = oc and len(oc["towns"]) == len(c["towns"]) and all(t.get("stations") is not None for t in oc["towns"].values())
        if not (complete and votes_sig(blk, blk["candidates"]) == votes_sig(oc, oc["candidates"])):
            for t in c["towns"]:
                sub[("TC", cc, t["code"])] = page_url(f"TC/{code17(cc, t['code'])}")
    pages.update(fetch_all(sub))

    nat = pages[("PC", "00000")]
    mayor = {
        "title": "115年地方公職人員選舉 直轄市長及縣市長",
        "source": f"{BASE}/zh-TW/indexM.html",
        "fetchedAt": now_tw(),
        "national": {"updated": page_meta(nat)["updated"], "parties": parse_parties(nat)} if nat
        else need(("PC", "00000"), old_m.get("national"), "全國政黨得票"),
        "counties": {},
    }
    for c in counties:
        cc = c["code"]
        oc = om.get(cc) or {}
        ph = pages[("PC", cc)]
        entry = {"name": c["name"], "en": c["en"], "kind": c["kind"], **county_blk[cc],
                 "parties": parse_parties(ph) if ph else need(("PC", cc), oc.get("parties"), "政黨得票"),
                 "towns": {}}
        for t in c["towns"]:
            tc, key = cc + t["code"], ("TC", cc, t["code"])
            ot = oc.get("towns", {}).get(tc)
            if pages.get(key):
                blk = {**page_meta(pages[key]), "candidates": parse_candidates(pages[key])}
            elif ot:
                if key in sub:
                    reused.append(key)
                blk = {k: ot[k] for k in ("reported", "stations", "updated", "candidates")}
            else:
                reused.append(key)
                blk = {"reported": None, "stations": None, "updated": None, "candidates": []}
            entry["towns"][tc] = {"name": t["name"], "en": t["en"], **blk}
        mayor["counties"][cc] = entry

    changed = write_if_changed("results", "ELECTION_DATA", mayor)
    print(f"縣市長完成（{len(top) + len(sub)} 頁{f'，{len(reused)} 頁暫用上一輪' if reused else ''}）："
          f"{'已更新' if changed else '無變動'}", file=sys.stderr)
    return changed


def council_pass(counties):
    """議員：慢慢逐頁抓；只重抓數字有變的選區底下的鄉鎮頁面；所有頁面都抓到才一次寫檔。"""
    t0 = time.time()
    old_c = load_old("council")
    oc_all = old_c.get("counties", {})
    top = {("PT", "00000"): page_url(f"PT/{code17('00000')}")}
    for c in counties:
        cc = c["code"]
        top[("PT", cc)] = page_url(f"PT/{code17(cc)}")
        for k in c["cons"]:
            top[(k["prefix"], cc, k["code"], "000")] = page_url(f"{k['prefix']}/{code17(cc, '000', k['code'])}")
    pages = fetch_slow(top, "議員選區合計")

    cons_blk = {}
    sub = {}
    for c in counties:
        cc = c["code"]
        old_cons = {k["id"]: k for k in oc_all.get(cc, {}).get("constituencies", [])}
        for k in c["cons"]:
            cid = f"{k['prefix']}-{k['code']}"
            html = pages[(k["prefix"], cc, k["code"], "000")]
            seats, women = page_seats(html)
            blk = {"seats": seats, "women": women, **page_meta(html),
                   "candidates": sorted(parse_candidates(html), key=lambda x: x["no"])}
            ok = old_cons.get(cid)
            cons_blk[(cc, cid)] = (blk, ok)
            complete = ok and len(ok["towns"]) == len(k["towns"]) \
                and all(t.get("s") is not None for t in ok["towns"].values()) \
                and [x["no"] for x in ok["candidates"]] == [x["no"] for x in blk["candidates"]]
            if not (complete and votes_sig(blk, blk["candidates"]) == votes_sig(ok, ok["candidates"])):
                for tc in k["towns"]:
                    sub[(k["prefix"], cc, k["code"], tc)] = page_url(f"{k['prefix']}/{code17(cc, tc, k['code'])}")
    if sub:
        print(f"  議員：{len(sub)} 個鄉鎮頁面需要更新", file=sys.stderr)
        pages.update(fetch_slow(sub, "議員鄉鎮"))

    nat = pages[("PT", "00000")]
    council = {
        "title": "115年地方公職人員選舉 直轄市議員及縣市議員",
        "source": f"{BASE}/zh-TW/indexM.html",
        "fetchedAt": now_tw(),
        "national": {"updated": page_meta(nat)["updated"], "parties": parse_parties(nat), "seats": {}, "totalSeats": 0},
        "counties": {},
    }
    for c in counties:
        cc = c["code"]
        centry = {"name": c["name"], "en": c["en"], "kind": c["kind"],
                  "parties": parse_parties(pages[("PT", cc)]), "seats": {}, "totalSeats": 0,
                  "reported": 0, "stations": 0, "constituencies": []}
        for k in c["cons"]:
            cid = f"{k['prefix']}-{k['code']}"
            blk, ok = cons_blk[(cc, cid)]
            cands = [dict(x) for x in blk["candidates"]]
            winners = project_winners(cands, blk["seats"], blk["women"])
            for x in cands:
                x["win"] = x["no"] in winners
                x.pop("elected", None)
            towns = {}
            for tc in k["towns"]:
                tkey = (k["prefix"], cc, k["code"], tc)
                if tkey in sub:
                    tm = page_meta(pages[tkey])
                    tv = {x["no"]: x["votes"] for x in parse_candidates(pages[tkey])}
                    towns[cc + tc] = {"r": tm["reported"], "s": tm["stations"], "v": [tv.get(x["no"], 0) for x in cands]}
                else:
                    towns[cc + tc] = ok["towns"][cc + tc]
            centry["constituencies"].append({
                "id": cid, "no": k["no"], "type": CONS_TYPES[k["prefix"]],
                "name": f"第{k['no']}選舉區{CONS_SUFFIX[k['prefix']]}", "seats": blk["seats"], "women": blk["women"],
                "reported": blk["reported"], "stations": blk["stations"], "updated": blk["updated"],
                "candidates": cands, "towns": towns,
            })
            centry["totalSeats"] += blk["seats"]
            tally(centry["seats"], cands)
            if k["prefix"] == "T1":  # 一般選區涵蓋全縣投票所，用來計算縣市開票進度
                centry["reported"] += blk["reported"] or 0
                centry["stations"] += blk["stations"] or 0
        council["counties"][cc] = centry
        council["national"]["totalSeats"] += centry["totalSeats"]
        for party, n in centry["seats"].items():
            council["national"]["seats"][party] = council["national"]["seats"].get(party, 0) + n

    changed = write_if_changed("council", "COUNCIL_DATA", council)
    print(f"議員完成（{len(top) + len(sub)} 頁，{time.time() - t0:.0f} 秒）：{council['national']['totalSeats']} 席，"
          f"{'已更新' if changed else '無變動'}", file=sys.stderr)
    return changed


def main(argv):
    OUT_DIR.mkdir(exist_ok=True)
    counties = load_structure(json.loads(get(TREE_URL, check=False)))
    do_council = "--council" in argv or "--all" in argv
    do_mayor = "--council" not in argv or "--all" in argv
    changed = False
    if do_mayor:
        changed |= mayor_pass(counties)
    if do_council:
        changed |= council_pass(counties)
    return changed


if __name__ == "__main__":
    if "--watch" in sys.argv:
        while True:
            try:
                main([])
            except Exception as e:  # noqa: BLE001
                print(f"抓取失敗: {e}", file=sys.stderr)
            time.sleep(60)
    else:
        main(sys.argv[1:])
