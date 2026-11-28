/* 115年 地方選舉開票地圖（縣市長／縣市議員 兩個分頁）
 * 資料: data/results.js (window.ELECTION_DATA，縣市長) 與 data/council.js (window.COUNCIL_DATA，議員)
 *       皆由 scripts/fetch_cec.py 產生
 *       data/towns.js (window.TW_TOPO, taiwan-atlas towns-10t TopoJSON)
 */
(() => {
  "use strict";

  // ---- 顏色：領先政黨決定色相，與第二名的差距決定深淺 ----
  const RAMPS = {
    kmt: ["#d3e2f6", "#a6c4ec", "#6c9cdc", "#3770c4", "#174a99"],
    dpp: ["#d2eeda", "#9fd8ad", "#5ebb76", "#2b974d", "#14672d"],
    tpp: ["#cdeff0", "#94dcde", "#4fc2c5", "#1f9ea2", "#0f6c70"], // 台灣民眾黨（藍綠色）
    oth: ["#e4e4e4", "#c3c3c3", "#9a9a9a", "#6f6f6f", "#484848"],
  };
  const BINS = [5, 10, 20, 30];
  const BIN_LABELS = ["<5", "5–10", "10–20", "20–30", "≥30"];
  const PARTY_SHORT = { kmt: "國民黨", dpp: "民進黨", tpp: "民眾黨", oth: "其他" };
  const KEYS = ["kmt", "dpp", "tpp", "oth"];
  const zeroKeys = () => Object.fromEntries(KEYS.map((k) => [k, 0]));
  const KINMEN = "09020", MATSU = "09007";
  const WUQIU = "09020060"; // 烏坵鄉：屬金門縣但位於台灣海峽中央，以實際位置畫在主圖
  const W = 760, H = 960;

  const PARTY_KEY = { "中國國民黨": "kmt", "民主進步黨": "dpp", "台灣民眾黨": "tpp" };
  const partyKey = (p) => PARTY_KEY[p] || "oth";
  const chip = (k) => RAMPS[k][3];
  const binOf = (m) => { let i = 0; while (i < BINS.length && m >= BINS[i]) i++; return i; };
  const fmt = d3.format(",");
  const pctFmt = (v) => (v ?? 0).toFixed(2);
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const NODATA = "url(#nodata)";
  const ramp = (key, margin) => (key ? RAMPS[key][binOf(margin)] : NODATA);

  let MAYOR = window.ELECTION_DATA;
  let COUNCIL = window.COUNCIL_DATA;
  const TOPO = window.TW_TOPO;
  let mode = "town";
  let tab = location.hash === "#council" ? "council" : "mayor";
  let pinned = null; // { type: "town"|"county", code }

  // ---- 地理 ----
  const towns = topojson.feature(TOPO, TOPO.objects.towns).features;
  const townProps = new Map(towns.map((f) => [f.properties.TOWNCODE, f.properties]));
  const wuqiuTown = towns.find((f) => f.properties.TOWNCODE === WUQIU);
  // 縣市模式：金門縣拆成「金門本島群」(放在插圖) + 「烏坵」(畫在實際位置)
  const counties = topojson.feature(TOPO, TOPO.objects.counties).features.map((f) =>
    f.properties.COUNTYCODE !== KINMEN ? f : {
      ...f,
      geometry: topojson.merge(TOPO, TOPO.objects.towns.geometries.filter(
        (g) => g.properties.COUNTYCODE === KINMEN && g.properties.TOWNCODE !== WUQIU)),
    });
  const countyFeats = [...counties, { type: "Feature", geometry: wuqiuTown.geometry,
    properties: { ...counties.find((f) => f.properties.COUNTYCODE === KINMEN).properties, part: "wuqiu" } }];
  const regionOf = (f) => {
    const p = f.properties;
    if (p.TOWNCODE === WUQIU || p.part === "wuqiu") return "main";
    return p.COUNTYCODE === KINMEN ? "kinmen" : p.COUNTYCODE === MATSU ? "matsu" : "main";
  };

  const FRAMES = {
    matsu: { box: [[14, 30], [176, 210]], label: "連江縣" },
    kinmen: { box: [[14, 232], [176, 392]], label: "金門縣" },
  };
  const fc = (fs) => ({ type: "FeatureCollection", features: fs });
  const pad = (b, p) => [[b[0][0] + p, b[0][1] + p + 14], [b[1][0] - p, b[1][1] - p]];
  const proj = {
    main: d3.geoMercator().fitExtent([[190, 16], [748, 948]], fc(counties.filter((f) => regionOf(f) === "main"))),
    matsu: d3.geoMercator().fitExtent(pad(FRAMES.matsu.box, 10), fc(counties.filter((f) => f.properties.COUNTYCODE === MATSU))),
    kinmen: d3.geoMercator().fitExtent(pad(FRAMES.kinmen.box, 10), fc(counties.filter((f) => f.properties.COUNTYCODE === KINMEN))),
  };
  const paths = { main: d3.geoPath(proj.main), matsu: d3.geoPath(proj.matsu), kinmen: d3.geoPath(proj.kinmen) };
  const pathOf = (f) => paths[regionOf(f)];

  const featCode = (f) => f.properties.TOWNCODE || (f.properties.part || "") + f.properties.COUNTYCODE;
  const isTown = (f) => !!f.properties.TOWNCODE;
  const countyName = (cc) => MAYOR.counties[cc]?.name || COUNCIL?.counties[cc]?.name || cc;
  const townName = (tc) => MAYOR.counties[tc.slice(0, 5)]?.towns[tc]?.name || townProps.get(tc)?.TOWNNAME || tc;
  const placeName = (f) => (isTown(f) ? `${countyName(f.properties.COUNTYCODE)} ${townName(f.properties.TOWNCODE)}` : countyName(f.properties.COUNTYCODE));

  // ---- 共用 HTML 片段 ----
  const progress = (r, s) => (s ? `開票 ${fmt(r || 0)}/${fmt(s)} 所` : "");

  // rows: [{ name, party, votes, pct, badge }]；lead: 第一列加粗
  function candRows(rows, { limit = Infinity, lead = true, cut = null } = {}) {
    const shown = rows.slice(0, limit), rest = rows.slice(limit);
    let h = '<table class="cands"><tbody>';
    shown.forEach((c, i) => {
      const k = partyKey(c.party);
      if (cut != null && i === cut && i > 0) h += '<tr class="cutline"><td colspan="3"></td></tr>';
      h += `<tr class="${(lead && i === 0 && c.votes) || c.bold ? "lead" : ""}">
        <td class="nm"><span class="chip" style="background:${chip(k)}"></span>${esc(c.name)}${c.badge ? `<span class="elected">${c.badge}</span>` : ""}
          <small>${esc(c.party)}</small></td>
        <td class="v">${fmt(c.votes)}</td>
        <td class="p">${pctFmt(c.pct)}%<div class="bar"><i style="width:${Math.min(100, c.pct || 0)}%;background:${chip(k)}"></i></div></td>
      </tr>`;
    });
    if (rest.length) {
      h += `<tr class="muted"><td class="nm" style="color:var(--ink-3)">其他 ${rest.length} 位</td>
        <td class="v">${fmt(d3.sum(rest, (c) => c.votes))}</td>
        <td class="p">${pctFmt(d3.sum(rest, (c) => c.pct))}%</td></tr>`;
    }
    return h + "</tbody></table>";
  }

  function partyTable(parties, { limit = 6, seats = null } = {}) {
    const top = parties.slice(0, limit), rest = parties.slice(limit);
    let h = '<table class="plist"><tbody>';
    if (seats) h += '<tr class="muted"><td>政黨</td><td>席次</td><td>得票率</td></tr>';
    for (const p of top) {
      h += `<tr><td><span class="chip" style="background:${chip(partyKey(p.party))}"></span>${esc(p.party)}</td>
        ${seats ? `<td><b>${p.seats ?? 0}</b></td>` : `<td>${fmt(p.votes)}</td>`}<td>${pctFmt(p.pct)}%</td></tr>`;
    }
    if (rest.length) {
      h += `<tr class="muted"><td>其他 ${rest.length} 個政黨</td>
        <td>${seats ? d3.sum(rest, (p) => p.seats || 0) : fmt(d3.sum(rest, (p) => p.votes))}</td>
        <td>${pctFmt(d3.sum(rest, (p) => p.pct))}%</td></tr>`;
    }
    return h + "</tbody></table>";
  }

  // 依國民黨／民進黨／民眾黨／其他 合併的比例條；items: [{party, value}]
  function stackBar(items, label = "") {
    const agg = zeroKeys();
    for (const it of items) agg[partyKey(it.party)] += it.value;
    const tot = d3.sum(KEYS, (k) => agg[k]) || 1;
    const pc = (k) => ((agg[k] / tot) * 100).toFixed(1);
    return `<div class="stack" role="img" aria-label="${label}${KEYS.map((k) => `${PARTY_SHORT[k]} ${pc(k)}%`).join("，")}">
      ${KEYS.filter((k) => agg[k] > 0).map((k) =>
        `<i style="width:${(agg[k] / tot) * 100}%;background:${chip(k)}" title="${PARTY_SHORT[k]} ${pc(k)}%"></i>`).join("")}
    </div>`;
  }

  // =====================================================================
  // 縣市長
  // =====================================================================
  function summarize(block) {
    const cands = [...(block?.candidates || [])].sort((a, b) => b.votes - a.votes || a.no - b.no);
    const total = d3.sum(cands, (c) => c.votes);
    const lead = cands[0], second = cands[1];
    const pctOf = (c) => (c ? (c.pct || (total ? (c.votes / total) * 100 : 0)) : 0);
    const margin = total ? pctOf(lead) - pctOf(second) : 0;
    return { cands, total, lead, second, margin, key: total ? partyKey(lead.party) : null };
  }
  const mayorBlock = (f) => (isTown(f)
    ? MAYOR.counties[f.properties.COUNTYCODE]?.towns[f.properties.TOWNCODE]
    : MAYOR.counties[f.properties.COUNTYCODE]);
  const mayorMargin = (s) => {
    if (!s.key) return "尚未開出票數";
    if (!s.second) return `${esc(s.lead.name)} 同額競選`;
    return `${esc(s.lead.name)} 領先 ${s.margin.toFixed(2)} 個百分點`;
  };
  const mayorRows = (s) => s.cands.map((c) => ({ ...c, badge: c.elected ? "當選" : "" }));
  const officeName = (c) => (c.kind === "CM" ? "直轄市長" : c.kind === "CO" ? "縣長" : "市長");

  const mayorView = {
    title: "115年 直轄市長及縣市長選舉",
    file: "results",
    fill(f) {
      const s = summarize(mayorBlock(f));
      return ramp(s.key, s.margin);
    },
    tooltip(f) {
      const b = mayorBlock(f), s = summarize(b);
      return `<div class="tt-head"><b>${esc(placeName(f))}</b><span>${progress(b.reported, b.stations)}</span></div>
        ${candRows(mayorRows(s), { limit: 4 })}
        <div class="tt-foot">${mayorMargin(s)}</div>`;
    },
    detail(p) {
      const cc = p.code.slice(0, 5), c = MAYOR.counties[cc];
      const b = p.type === "town" ? c.towns[p.code] : c;
      const s = summarize(b);
      let h = `<p class="detail-sub">${progress(b.reported, b.stations)}${b.updated ? `・更新 ${esc(b.updated)}` : ""}・${mayorMargin(s)}</p>`;
      h += candRows(mayorRows(s));
      if (p.type === "county") {
        h += `<h3 class="detail-h3">政黨得票數</h3>${stackBar(c.parties.map((x) => ({ party: x.party, value: x.votes })))}${partyTable(c.parties)}`;
      } else {
        h += countyLink(cc, `查看${esc(c.name)}全${c.kind === "CO" ? "縣" : "市"}結果`);
      }
      return { title: p.type === "town" ? `${c.name} ${b.name}` : `${c.name} ${officeName(c)}`, html: h };
    },
    cards() {
      const ps = MAYOR.national.parties;
      const led = zeroKeys(), won = zeroKeys();
      let pending = 0;
      for (const c of Object.values(MAYOR.counties)) {
        const s = summarize(c);
        if (!s.key) { pending++; continue; }
        led[s.key]++;
        const w = c.candidates.find((x) => x.elected);
        if (w) won[partyKey(w.party)]++;
      }
      const anyWon = d3.sum(KEYS, (k) => won[k]) > 0;
      return [
        { title: "全國政黨得票數 <small>縣市長選舉</small>",
          html: stackBar(ps.map((x) => ({ party: x.party, value: x.votes }))) + partyTable(ps) },
        { title: `縣市長 <small>${anyWon ? "領先／已當選縣市數" : "領先縣市數（共 22）"}</small>`,
          html: `<div class="seats">${KEYS.map((k) => `
            <div class="seat" style="box-shadow:inset 4px 0 0 ${chip(k)}">
              <b>${led[k]}</b><span>${PARTY_SHORT[k]}${anyWon ? `・當選 ${won[k]}` : ""}</span></div>`).join("")}
          </div>${pending ? `<p class="detail-sub" style="margin:8px 0 0">${pending} 縣市尚未開出票數</p>` : ""}` },
      ];
    },
    legendNote: () => "顏色＝領先政黨，深淺＝與第二名得票率差距（百分點）",
    countyTable() {
      let h = '<table class="ctable"><thead><tr><th>縣市</th><th>領先</th><th>得票率</th><th>差距</th><th>開票</th></tr></thead><tbody>';
      for (const [cc, c] of Object.entries(MAYOR.counties)) {
        const s = summarize(c);
        h += `<tr data-cc="${cc}"><td>${esc(c.name)}</td>
          <td>${s.key ? `<span class="chip" style="background:${chip(s.key)}"></span>${esc(s.lead.name)}` : "—"}</td>
          <td>${s.key ? pctFmt(s.lead.pct) + "%" : "—"}</td>
          <td>${s.key && s.second ? s.margin.toFixed(1) : "—"}</td>
          <td>${c.stations ? Math.round((c.reported / c.stations) * 100) + "%" : "—"}</td></tr>`;
      }
      return h + "</tbody></table>";
    },
    meta() {
      const cs = Object.values(MAYOR.counties);
      return metaText(d3.sum(cs, (c) => c.reported || 0), d3.sum(cs, (c) => c.stations || 0), MAYOR);
    },
  };

  // =====================================================================
  // 縣市議員
  // =====================================================================
  // 鄉鎮市區：加總所有涵蓋該區的選區（含原住民選區）在該區的得票，依政黨合計
  let townCache = new Map();
  function councilTown(tc) {
    if (townCache.has(tc)) return townCache.get(tc);
    const c = COUNCIL.counties[tc.slice(0, 5)];
    const byParty = new Map();
    const cons = [], cands = [];
    let r = 0, s = 0;
    for (const k of c?.constituencies || []) {
      const t = k.towns[tc];
      if (!t) continue;
      cons.push(k);
      if (k.type === "regular") { r += t.r || 0; s += t.s || 0; }
      k.candidates.forEach((x, i) => {
        const v = t.v[i] || 0;
        byParty.set(x.party, (byParty.get(x.party) || 0) + v);
        cands.push({ ...x, votes: v, cons: k });
      });
    }
    const total = d3.sum([...byParty.values()]);
    const parties = [...byParty].map(([party, votes]) => ({ party, votes, pct: total ? (votes / total) * 100 : 0 }))
      .sort((a, b) => b.votes - a.votes);
    cands.sort((a, b) => b.votes - a.votes);
    for (const x of cands) x.pct = total ? (x.votes / total) * 100 : 0;
    const res = { parties, total, r, s, cons, cands,
      key: total ? partyKey(parties[0].party) : null,
      margin: total ? parties[0].pct - (parties[1]?.pct || 0) : 0 };
    townCache.set(tc, res);
    return res;
  }

  // 縣市：推算席次，依席次排序（同席次比得票）
  function councilCounty(cc) {
    const c = COUNCIL.counties[cc];
    const votes = new Map(c.parties.map((p) => [p.party, p]));
    const names = new Set([...Object.keys(c.seats), ...c.parties.map((p) => p.party)]);
    const list = [...names].map((party) => ({
      party, seats: c.seats[party] || 0, votes: votes.get(party)?.votes || 0, pct: votes.get(party)?.pct || 0,
    })).sort((a, b) => b.seats - a.seats || b.votes - a.votes);
    const won = d3.sum(list, (p) => p.seats);
    const top = list[0], second = list[1];
    return { c, list, won, total: c.totalSeats,
      key: won ? partyKey(top.party) : null,
      margin: won ? ((top.seats - (second?.seats || 0)) / c.totalSeats) * 100 : 0 };
  }
  const councilOffice = (c) => (c.kind === "CM" ? "直轄市議員" : c.kind === "CO" ? "縣議員" : "市議員");
  const winBadge = (done) => (done ? "當選" : "領先");

  // 選區候選人（依得票排序，推算當選者在前）
  function consRows(k) {
    const done = k.stations && k.reported === k.stations;
    const order = [...k.candidates].sort((a, b) => (b.win - a.win) || b.votes - a.votes || a.no - b.no);
    return { rows: order.map((x) => ({ ...x, badge: x.win ? winBadge(done) : "", bold: x.win })), cut: order.filter((x) => x.win).length };
  }

  const councilView = {
    title: "115年 直轄市議員及縣市議員選舉",
    file: "council",
    fill(f) {
      if (!COUNCIL) return NODATA;
      const a = isTown(f) ? councilTown(f.properties.TOWNCODE) : councilCounty(f.properties.COUNTYCODE);
      return ramp(a.key, a.margin);
    },
    tooltip(f) {
      if (isTown(f)) {
        const a = councilTown(f.properties.TOWNCODE);
        return `<div class="tt-head"><b>${esc(placeName(f))}</b><span>${progress(a.r, a.s)}</span></div>
          <div class="tt-h">政黨得票（本區）</div>
          ${candRows(a.parties.map((p) => ({ name: p.party, party: p.party, votes: p.votes, pct: p.pct })), { limit: 3 })
            .replace(/<small>[^<]*<\/small>/g, "")}
          <div class="tt-foot">${a.key ? `${esc(a.parties[0].party)} 領先 ${a.margin.toFixed(2)} 個百分點` : "尚未開出票數"}</div>
          <div class="tt-h">所屬選區議員（依得票推算）</div>
          ${a.cons.map(consSeatsHTML).join("")}`;
      }
      const a = councilCounty(f.properties.COUNTYCODE);
      return `<div class="tt-head"><b>${esc(placeName(f))}</b><span>${progress(a.c.reported, a.c.stations)}</span></div>
        ${stackBar(a.list.map((p) => ({ party: p.party, value: p.seats })), "席次 ")}
        ${partyTable(a.list.filter((p) => p.seats), { limit: 5, seats: true })}
        <div class="tt-foot">${a.key ? `共 ${a.total} 席，${esc(a.list[0].party)} ${a.list[0].seats} 席最多（依得票推算）` : "尚未開出票數"}</div>`;
    },
    detail(p) {
      const cc = p.code.slice(0, 5), c = COUNCIL.counties[cc];
      if (p.type === "town") {
        const a = councilTown(p.code);
        let h = `<p class="detail-sub">${progress(a.r, a.s)}・${a.key ? `${esc(a.parties[0].party)} 領先 ${a.margin.toFixed(2)} 個百分點` : "尚未開出票數"}</p>`;
        h += `<h3 class="detail-h3">政黨得票（本區）</h3>${stackBar(a.parties.map((x) => ({ party: x.party, value: x.votes })))}${partyTable(a.parties)}`;
        for (const k of a.cons) h += consBlock(k);
        h += countyLink(cc, `查看${esc(c.name)}全${c.kind === "CO" ? "縣" : "市"}席次`);
        return { title: `${c.name} ${townName(p.code)} 議員`, html: h };
      }
      const a = councilCounty(cc);
      let h = `<p class="detail-sub">${progress(c.reported, c.stations)}・共 ${c.totalSeats} 席（${c.constituencies.length} 個選區）</p>`;
      h += `<h3 class="detail-h3">推算席次</h3>${stackBar(a.list.map((x) => ({ party: x.party, value: x.seats })), "席次 ")}
        ${partyTable(a.list.filter((x) => x.seats || x.votes), { limit: 8, seats: true })}`;
      h += '<h3 class="detail-h3">各選區推算當選</h3>';
      for (const k of c.constituencies) {
        const ws = k.candidates.filter((x) => x.win).sort((x, y) => y.votes - x.votes);
        h += `<div class="cons"><div class="cons-h"><b>${esc(k.name)}</b><span>應選 ${k.seats}・${progress(k.reported, k.stations)}</span></div>
          <div class="winners">${ws.length ? ws.map((x) => `<span class="wchip"><span class="chip" style="background:${chip(partyKey(x.party))}"></span>${esc(x.name)}</span>`).join("") : '<span class="muted-text">尚未開出票數</span>'}</div></div>`;
      }
      return { title: `${c.name} ${councilOffice(c)}`, html: h };
    },
    cards() {
      const n = COUNCIL.national;
      const seats = Object.entries(n.seats).map(([party, s]) => ({ party, seats: s }));
      const votes = new Map(n.parties.map((p) => [p.party, p]));
      const list = [...new Set([...seats.map((x) => x.party), ...n.parties.map((p) => p.party)])].map((party) => ({
        party, seats: n.seats[party] || 0, votes: votes.get(party)?.votes || 0, pct: votes.get(party)?.pct || 0,
      })).sort((a, b) => b.seats - a.seats || b.votes - a.votes);
      const byKey = zeroKeys();
      for (const x of list) byKey[partyKey(x.party)] += x.seats;
      const won = d3.sum(list, (x) => x.seats);
      return [
        { title: `議員席次 <small>依目前得票推算・共 ${n.totalSeats} 席</small>`,
          html: `<div class="seats">${KEYS.map((k) => `
            <div class="seat" style="box-shadow:inset 4px 0 0 ${chip(k)}"><b>${byKey[k]}</b><span>${PARTY_SHORT[k]}</span></div>`).join("")}
            </div>${stackBar(list.map((x) => ({ party: x.party, value: x.seats })), "席次 ")}
            ${partyTable(list.filter((x) => x.seats), { limit: 8, seats: true })}
            ${won < n.totalSeats ? `<p class="detail-sub" style="margin:8px 0 0">尚有 ${n.totalSeats - won} 席所在選區未開出票數</p>` : ""}
            <p class="detail-sub" style="margin:8px 0 0">各選區取得票最高者並套用婦女保障名額推算；正式結果以中選會公告為準。</p>` },
        { title: "全國政黨得票數 <small>議員選舉</small>",
          html: stackBar(n.parties.map((x) => ({ party: x.party, value: x.votes }))) + partyTable(n.parties) },
      ];
    },
    legendNote: () => (mode === "town"
      ? "顏色＝該區議員得票最多政黨，深淺＝與第二名得票率差距（百分點）"
      : "顏色＝推算席次最多政黨，深淺＝與第二名席次差距（占總席次 %）"),
    countyTable() {
      let h = '<table class="ctable"><thead><tr><th>縣市</th><th>席次</th><th>國</th><th>民</th><th>眾</th><th>其他</th><th>開票</th></tr></thead><tbody>';
      for (const [cc, c] of Object.entries(COUNCIL.counties)) {
        const k = zeroKeys();
        for (const [party, s] of Object.entries(c.seats)) k[partyKey(party)] += s;
        h += `<tr data-cc="${cc}"><td>${esc(c.name)}</td><td>${c.totalSeats}</td>
          ${KEYS.map((x) => `<td>${k[x]}</td>`).join("")}
          <td>${c.stations ? Math.round((c.reported / c.stations) * 100) + "%" : "—"}</td></tr>`;
      }
      return h + "</tbody></table>";
    },
    meta() {
      const cs = Object.values(COUNCIL.counties);
      return metaText(d3.sum(cs, (c) => c.reported || 0), d3.sum(cs, (c) => c.stations || 0), COUNCIL);
    },
  };

  const SHORT = { "中國國民黨": "國民黨", "民主進步黨": "民進黨", "台灣民眾黨": "民眾黨", "無黨籍及未經政黨推薦": "無黨籍" };
  const shortParty = (p) => SHORT[p] || p;
  // 一個選區：應選席次、各政黨推算席次、推算當選人
  function consSeatsHTML(k) {
    const ws = k.candidates.filter((x) => x.win).sort((x, y) => y.votes - x.votes);
    const counts = d3.rollups(ws, (v) => v.length, (x) => x.party).sort((x, y) => y[1] - x[1]);
    return `<div class="tt-cons">
      <div class="tt-cons-h"><b>${esc(k.name)}</b><span>應選 ${k.seats} 席${k.women ? `（婦女保障 ${k.women}）` : ""}</span></div>
      ${ws.length ? `<div class="tt-seatline">${counts.map(([party, n]) =>
        `<span><span class="chip" style="background:${chip(partyKey(party))}"></span>${esc(shortParty(party))} <b>${n}</b></span>`).join("")}</div>
      <div class="winners">${ws.map((x) => `<span class="wchip"><span class="chip" style="background:${chip(partyKey(x.party))}"></span>${esc(x.name)}</span>`).join("")}</div>`
      : '<div class="muted-text">尚未開出票數</div>'}
    </div>`;
  }

  function consBlock(k) {
    const { rows, cut } = consRows(k);
    return `<h3 class="detail-h3">${esc(k.name)}<small>應選 ${k.seats} 席${k.women ? `（婦女保障 ${k.women}）` : ""}・${progress(k.reported, k.stations)}</small></h3>
      ${candRows(rows, { lead: false, cut })}`;
  }
  function countyLink(cc, label) {
    return `<p style="margin:10px 0 0"><button type="button" class="linkish" data-county="${cc}">${label}</button></p>`;
  }
  function metaText(rep, tot, D) {
    return `全國開票 ${fmt(rep)}/${fmt(tot)} 所（${tot ? ((rep / tot) * 100).toFixed(1) : 0}%）・中選會更新 ${D.national.updated || "—"}・資料擷取 ${D.fetchedAt}`;
  }

  const VIEWS = { mayor: mayorView, council: councilView };
  const view = () => VIEWS[tab];

  // =====================================================================
  // 地圖
  // =====================================================================
  const svg = d3.select("#map");
  const defs = svg.append("defs");
  const pat = defs.append("pattern").attr("id", "nodata").attr("width", 6).attr("height", 6)
    .attr("patternUnits", "userSpaceOnUse").attr("patternTransform", "rotate(45)");
  pat.append("rect").attr("width", 6).attr("height", 6).attr("fill", "var(--nodata)");
  pat.append("rect").attr("width", 2).attr("height", 6).attr("fill", "var(--nodata-stripe)");

  svg.append("rect").attr("width", W).attr("height", H).attr("fill", "transparent");
  const zoomLayer = svg.append("g");
  const frameLayer = zoomLayer.append("g");
  const areaLayer = zoomLayer.append("g");
  const meshPath = zoomLayer.append("path").attr("class", "county-mesh")
    .attr("d", paths.main(topojson.mesh(TOPO, TOPO.objects.counties, (a, b) => a !== b)));
  const hoverLayer = zoomLayer.append("g");

  for (const fr of Object.values(FRAMES)) {
    const [[x0, y0], [x1, y1]] = fr.box;
    frameLayer.append("rect").attr("class", "inset-frame").attr("x", x0).attr("y", y0)
      .attr("width", x1 - x0).attr("height", y1 - y0).attr("rx", 6);
    frameLayer.append("text").attr("class", "inset-label").attr("x", x0 + 8).attr("y", y0 + 18).text(fr.label);
  }
  {
    const [wx, wy] = paths.main.centroid(wuqiuTown);
    frameLayer.append("text").attr("class", "inset-label").attr("x", wx + 6).attr("y", wy + 4).text("烏坵");
  }

  const zoom = d3.zoom().scaleExtent([1, 14])
    .translateExtent([[-80, -80], [W + 80, H + 80]])
    .on("zoom", (ev) => {
      zoomLayer.attr("transform", ev.transform);
      const se = ev.sourceEvent;
      // 固定的資訊框（點選開啟）跟著地圖移動；滑鼠預覽的提示框在拖曳／滾輪時收起
      if (se && !String(se.type).startsWith("touch") && !selected) hideTooltip();
      else followAnchor();
    });
  // 手機有固定的資訊框時，地圖不跟著拖曳／縮放（手指滑動留給資訊框）
  zoom.filter((ev) => !(selected && String(ev.type).startsWith("touch")) && (!ev.ctrlKey || ev.type === "wheel") && !ev.button);
  svg.call(zoom).on("dblclick.zoom", null);

  function zoomToFeature(f) {
    const [[x0, y0], [x1, y1]] = pathOf(f).bounds(f);
    const k = Math.min(10, 0.8 / Math.max((x1 - x0) / W, (y1 - y0) / H));
    const t = d3.zoomIdentity.translate(W / 2, H / 2).scale(k).translate(-(x0 + x1) / 2, -(y0 + y1) / 2);
    svg.transition().duration(650).call(zoom.transform, t);
  }

  const fillOf = (f) => view().fill(f);

  function drawAreas() {
    const feats = mode === "town" ? towns : countyFeats;
    svg.classed("county-mode", mode === "county");
    meshPath.attr("display", mode === "town" ? null : "none");
    hoverLayer.selectAll("*").remove();
    areaLayer.selectAll("path.area")
      .data(feats, featCode)
      .join("path")
      .attr("class", "area")
      .attr("d", (f) => pathOf(f)(f))
      .attr("fill", fillOf)
      .on("pointerenter", onEnter)
      .on("pointermove", (ev) => { if (ev.pointerType === "mouse" && !selected) positionTip(ev.clientX, ev.clientY, false); }) // 固定的資訊框不跟游標
      .on("pointerleave", onLeave)
      .on("click", onClick);
  }
  function recolor() {
    areaLayer.selectAll("path.area").attr("fill", fillOf);
  }

  // ---- 浮起 + 提示框 ----
  const wrap = document.getElementById("mapWrap");
  const tip = document.getElementById("tooltip");

  // 提示框錨點（地圖座標），觸控拖曳／縮放時讓提示框跟著該位置移動
  let anchor = null;
  const clientToMap = (x, y) => {
    const p = new DOMPoint(x, y).matrixTransform(zoomLayer.node().getScreenCTM().inverse());
    return [p.x, p.y];
  };
  const mapToClient = ([x, y]) => {
    const p = new DOMPoint(x, y).matrixTransform(zoomLayer.node().getScreenCTM());
    return [p.x, p.y];
  };
  function followAnchor() {
    if (tip.hidden || !anchor) return;
    const [x, y] = mapToClient(anchor.pt);
    positionTip(x, y, anchor.touch);
  }

  function show(f, clientX, clientY, isTouch, sticky = false) {
    hoverLayer.selectAll("*").remove();
    hoverLayer.append("path").attr("class", "lifted").attr("d", pathOf(f)(f)).attr("fill", fillOf(f));
    tip.innerHTML = view().tooltip(f) + (sticky ? '<div class="tt-more">完整資料見「詳細」分頁</div>' : "");
    tip.classList.toggle("pinned", sticky);
    tip.classList.toggle("scroll", sticky && isTouch); // 手機固定的資訊框：可在框內滑動看完整內容
    tip.scrollTop = 0;
    tip.hidden = false;
    anchor = { pt: clientToMap(clientX, clientY), touch: isTouch };
    positionTip(clientX, clientY, isTouch);
  }
  function hideTooltip() {
    tip.hidden = true;
    tip.classList.remove("pinned");
    anchor = null;
    hoverLayer.selectAll("*").remove();
  }
  function clearAll() {
    selected = null;
    if (gesture) { clearTimeout(gesture.timer); gesture = null; }
    hideTooltip();
  }

  // 滑鼠：放在游標右下；觸控：放在手指上方（避免被手指擋住），空間不足才放下方
  function positionTip(clientX, clientY, isTouch) {
    if (tip.hidden) return;
    const r = wrap.getBoundingClientRect();
    const px = clientX - r.left, py = clientY - r.top;
    tip.style.maxHeight = "";
    let tw = tip.offsetWidth, th = tip.offsetHeight;
    let x, y;
    if (isTouch) {
      // 放在手指上方；放不下就放下方；兩邊都放不下就放在空間較大的一側並縮短（可捲動），不蓋住手指的位置
      const GAP = 28, above = py - GAP - 8, below = r.height - py - GAP - 8;
      const up = th <= above || (th > below && above >= below);
      if (th > (up ? above : below)) {
        tip.style.maxHeight = Math.max(110, up ? above : below) + "px";
        th = tip.offsetHeight;
      }
      x = px - tw / 2;
      y = up ? py - th - GAP : py + GAP;
    } else {
      x = px + 16; y = py + 16;
      if (x + tw > r.width - 8) x = px - tw - 16;
      if (y + th > r.height - 8) y = py - th - 16;
    }
    tip.style.left = Math.max(8, Math.min(x, r.width - tw - 8)) + "px";
    tip.style.top = Math.max(8, Math.min(y, r.height - th - 8)) + "px";
    tip.classList.toggle("overflow", tip.scrollHeight > tip.clientHeight + 1);
  }

  // ---- 滑鼠：移入預覽、移出收起；點一下開啟固定的資訊框（期間不再顯示預覽）----
  function onEnter(ev, f) {
    if (ev.pointerType !== "mouse" || selected) return;
    show(f, ev.clientX, ev.clientY, false);
  }
  function onLeave(ev) {
    if (ev.pointerType === "mouse" && !selected) hideTooltip();
  }

  // ---- 觸控（使用 touch 事件，所有手機瀏覽器都支援）----
  //  點一下（放開得快）：浮起並顯示，之後拖曳／縮放地圖都保留；點另一區換顯示該區，再點同一區、點空白處或頁面其他地方收起
  //  按住（壓著超過 HOLD_MS 就顯示）：拖曳時也保留，手指全部離開才收起
  //  一開始就拖曳（還沒到 HOLD_MS 就移動）：只移動地圖，不改變目前顯示
  const HOLD_MS = 150;  // 壓住多久開始顯示
  const TAP_MAX = 300;  // 在這之前放開且沒移動＝點一下（保留顯示）；超過＝按住（放開收起）
  const MOVE_TOL = 10;
  let gesture = null;    // { f, x, y, t0, timer, held, moved }
  let selected = null;   // 點一下後顯示中的行政區
  let lastTouchAt = 0;   // 觸控後瀏覽器會補發 click，用來忽略它
  const areaOf = (el) => (el && el.classList && el.classList.contains("area") ? el.__data__ : null);
  const cap = { capture: true, passive: true };

  window.addEventListener("touchstart", (ev) => {
    lastTouchAt = Date.now();
    if (ev.touches.length > 1) { // 第二根手指（雙指縮放）：已顯示的保留，尚未顯示的取消
      if (gesture && !gesture.held) {
        clearTimeout(gesture.timer);
        gesture.moved = true;
      }
      return;
    }
    const t = ev.touches[0];
    const f = areaOf(ev.target);
    gesture = { f, x: t.clientX, y: t.clientY, t0: Date.now(), held: false, moved: false, timer: null,
      inTip: !tip.hidden && tip.contains(ev.target),
    };
    if (f) {
      gesture.timer = setTimeout(() => {
        if (!gesture || gesture.moved) return;
        gesture.held = true;
        show(f, gesture.x, gesture.y, true);
      }, HOLD_MS);
    }
  }, cap);

  window.addEventListener("touchmove", (ev) => {
    if (!gesture || gesture.moved || gesture.held) return;
    const t = ev.touches[0];
    if (t && Math.hypot(t.clientX - gesture.x, t.clientY - gesture.y) > MOVE_TOL) {
      gesture.moved = true; // 變成單純拖曳地圖
      clearTimeout(gesture.timer);
    }
  }, cap);

  function touchEnded(ev) {
    lastTouchAt = Date.now();
    if (!gesture || ev.touches.length > 0) return; // 還有手指在螢幕上
    const g = gesture;
    gesture = null;
    clearTimeout(g.timer);
    const quick = Date.now() - g.t0 < TAP_MAX;
    if (g.held && !(quick && !g.moved)) { // 按住後放開：收起
      clearAll();
    } else if (g.inTip) { // 在資訊框內點或滑動：保留
    } else if (g.moved || ev.type === "touchcancel") { // 單純拖曳／縮放：不改變目前顯示
      followAnchor();
    } else if (!g.f) { // 點到地圖空白處或頁面其他地方：收起
      clearAll();
    } else if (selected && featCode(selected) === featCode(g.f)) { // 再點一次同一區：收起
      clearAll();
    } else { // 點一下：浮起並顯示（保留到點其他地方或再點一次同一區）
      selected = g.f;
      show(g.f, g.x, g.y, true, true);
      pinFeature(g.f);
    }
  }
  window.addEventListener("touchend", touchEnded, cap);
  window.addEventListener("touchcancel", touchEnded, cap);
  svg.on("contextmenu", (ev) => ev.preventDefault());

  // ---- 點選（滑鼠）：電腦版不固定浮動資訊框，只在側欄「詳細」分頁顯示該區完整資料；滑鼠預覽照常 ----
  const fromTouch = () => Date.now() - lastTouchAt < 1000; // 觸控後瀏覽器補發的 click，已由觸控處理
  function onClick(ev, f) {
    if (fromTouch()) return;
    pinFeature(f);
  }
  svg.on("click.bg", (ev) => { if (!fromTouch() && !areaOf(ev.target)) clearAll(); });
  document.addEventListener("click", (ev) => {
    if (fromTouch() || !selected) return;
    if (!wrap.contains(ev.target)) clearAll(); // 點地圖以外的地方：收起
  });
  function pinFeature(f) {
    pin(isTown(f) ? { type: "town", code: f.properties.TOWNCODE } : { type: "county", code: f.properties.COUNTYCODE });
  }
  function pin(p) {
    pinned = p;
    renderDetail();
    setSide("detail");
  }

  // ---- 側欄分頁：政黨分析／地區（選區）詳細 ----
  const sideButtons = document.querySelectorAll(".side-tabs [data-side]");
  function setSide(name) {
    sideButtons.forEach((b) => {
      const on = b.dataset.side === name;
      b.setAttribute("aria-selected", String(on));
      b.tabIndex = on ? 0 : -1;
      document.getElementById(b.getAttribute("aria-controls")).hidden = !on;
    });
  }
  sideButtons.forEach((b) => b.addEventListener("click", () => setSide(b.dataset.side)));
  document.querySelector(".side-tabs").addEventListener("keydown", (ev) => {
    if (ev.key !== "ArrowLeft" && ev.key !== "ArrowRight") return;
    const next = [...sideButtons].find((b) => b.getAttribute("aria-selected") !== "true");
    setSide(next.dataset.side);
    next.focus();
  });
  function focusCounty(cc) {
    const f = counties.find((x) => x.properties.COUNTYCODE === cc);
    pin({ type: "county", code: cc });
    zoomToFeature(f);
  }

  // =====================================================================
  // 側欄
  // =====================================================================
  function renderLegend() {
    document.getElementById("legendNote").textContent = view().legendNote();
    let h = '<div class="legend"><span></span>' + BIN_LABELS.map((l) => `<span class="ax">${l}</span>`).join("");
    for (const k of KEYS) {
      h += `<span class="lbl">${PARTY_SHORT[k]}</span>` + RAMPS[k].map((c, i) =>
        `<span class="sw" style="background:${c}" title="${PARTY_SHORT[k]} 領先 ${BIN_LABELS[i]}"></span>`).join("");
    }
    h += '</div><div class="legend-nodata"><svg class="sw" viewBox="0 0 28 16"><rect width="28" height="16" fill="url(#nodata)"/></svg>尚未開出票數</div>';
    document.getElementById("legend").innerHTML = h;
  }

  function renderDetail() {
    const title = document.getElementById("detailTitle");
    const el = document.getElementById("detail");
    if (!pinned) {
      title.textContent = "詳細資料";
      el.innerHTML = tab === "mayor"
        ? '<p class="detail-sub" style="margin:0">點選地圖上的行政區，即可在此固定顯示該區完整的候選人得票（縣市另含政黨得票數）。按 Esc 清除。</p>'
        : '<p class="detail-sub" style="margin:0">點選地圖上的行政區，即可在此顯示該區的政黨得票與所屬選區候選人；點選縣市可看推算席次與各選區當選人。按 Esc 清除。</p>';
      return;
    }
    const d = view().detail(pinned);
    title.textContent = d.title;
    el.innerHTML = d.html;
    el.querySelectorAll("[data-county]").forEach((btn) => btn.addEventListener("click", () => focusCounty(btn.dataset.county)));
  }

  function renderCards() {
    view().cards().forEach((c, i) => {
      document.getElementById(`c${i + 1}Title`).innerHTML = c.title;
      document.getElementById(`c${i + 1}`).innerHTML = c.html;
    });
  }

  function renderCountyTable() {
    const el = document.getElementById("countyTable");
    el.innerHTML = view().countyTable();
    el.querySelectorAll("tr[data-cc]").forEach((tr) => tr.addEventListener("click", () => focusCounty(tr.dataset.cc)));
  }

  function renderAll() {
    document.getElementById("meta").textContent = view().meta();
    renderCards();
    renderLegend();
    renderCountyTable();
    renderDetail();
  }

  // =====================================================================
  // 分頁、模式
  // =====================================================================
  const tabButtons = document.querySelectorAll(".tabs [data-tab]");
  function setTab(t, push = true) {
    if (t === "council" && !COUNCIL) t = "mayor";
    tab = t;
    tabButtons.forEach((b) => {
      const on = b.dataset.tab === t;
      b.setAttribute("aria-selected", String(on));
      b.tabIndex = on ? 0 : -1;
    });
    document.getElementById("title").textContent = view().title;
    document.title = `2026 ${t === "mayor" ? "縣市長" : "縣市議員"}選舉地圖`;
    if (push) history.replaceState(null, "", t === "mayor" ? location.pathname + location.search : "#council");
    clearAll();
    pinned = null;
    document.getElementById("sideTabDetail").textContent = t === "mayor" ? "地區詳細" : "選區詳細";
    setSide("analysis");
    recolor();
    renderAll();
  }
  tabButtons.forEach((b) => b.addEventListener("click", () => setTab(b.dataset.tab)));
  document.querySelector(".tabs").addEventListener("keydown", (e) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    const next = tab === "mayor" ? "council" : "mayor";
    setTab(next);
    document.querySelector(`.tabs [data-tab="${next}"]`).focus();
  });
  window.addEventListener("hashchange", () => setTab(location.hash === "#council" ? "council" : "mayor", false));

  const modeButtons = document.querySelectorAll(".seg button");
  function setMode(m) {
    if (m === mode) return;
    mode = m;
    modeButtons.forEach((b) => b.setAttribute("aria-checked", String(b.dataset.mode === m)));
    clearAll();
    drawAreas();
    renderLegend();
  }
  modeButtons.forEach((b) => b.addEventListener("click", () => setMode(b.dataset.mode)));
  document.getElementById("reset").addEventListener("click", () =>
    svg.transition().duration(500).call(zoom.transform, d3.zoomIdentity));
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") { clearAll(); pinned = null; renderDetail(); }
  });

  // =====================================================================
  // 自動更新
  // GitHub Pages：每分鐘從 data 分支讀取最新 results.json / council.json（由 scripts/publish_loop.sh 推送）
  // 本機 http 伺服器：每分鐘重新載入 data/*.js（由 fetch_cec.py --watch 產生）
  // =====================================================================
  function applyData(file, d) {
    if (!d || !d.counties) return;
    const cur = file === "results" ? MAYOR : COUNCIL;
    if (cur && d.fetchedAt <= cur.fetchedAt) return;
    if (file === "results") MAYOR = d;
    else { COUNCIL = d; townCache = new Map(); }
    if (view().file === file || file === "results") { // 議員分頁也用縣市長資料的地名
      if (!tip.hidden) hideTooltip();
      recolor();
      renderAll();
    }
  }
  if (location.hostname.endsWith(".github.io")) {
    const owner = location.hostname.split(".")[0];
    const repo = location.pathname.split("/")[1];
    const poll = () => ["results", "council"].forEach((file) =>
      fetch(`https://raw.githubusercontent.com/${owner}/${repo}/data/${file}.json?t=${Date.now()}`, { cache: "no-store" })
        .then((r) => (r.ok ? r.json() : null)).then((d) => applyData(file, d)).catch(() => {}));
    poll();
    setInterval(poll, 60000);
  } else if (location.protocol.startsWith("http")) {
    setInterval(() => {
      for (const [file, v] of [["results", "ELECTION_DATA"], ["council", "COUNCIL_DATA"]]) {
        const s = document.createElement("script");
        s.src = `data/${file}.js?t=${Date.now()}`;
        s.onload = () => { s.remove(); applyData(file, window[v]); };
        s.onerror = () => s.remove();
        document.body.appendChild(s);
      }
    }, 60000);
  }

  if (window.matchMedia("(hover: none)").matches) {
    document.querySelector(".hint").textContent = "點一下固定顯示（再點一次或點其他地方收起）・按住顯示（放開收起）";
  }

  drawAreas();
  setTab(tab, false);
})();
