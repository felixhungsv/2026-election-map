/* 115年 直轄市長及縣市長選舉地圖
 * 資料: data/results.js (window.ELECTION_DATA, 由 scripts/fetch_cec.py 產生)
 *       data/towns.js   (window.TW_TOPO, taiwan-atlas towns-10t TopoJSON)
 */
(() => {
  "use strict";

  // ---- 顏色：領先政黨決定色相，與第二名的得票率差距決定深淺 ----
  const RAMPS = {
    kmt: ["#d3e2f6", "#a6c4ec", "#6c9cdc", "#3770c4", "#174a99"],
    dpp: ["#d2eeda", "#9fd8ad", "#5ebb76", "#2b974d", "#14672d"],
    oth: ["#e4e4e4", "#c3c3c3", "#9a9a9a", "#6f6f6f", "#484848"],
  };
  const BINS = [5, 10, 20, 30]; // 百分點
  const BIN_LABELS = ["<5", "5–10", "10–20", "20–30", "≥30"];
  const PARTY_SHORT = { kmt: "國民黨", dpp: "民進黨", oth: "其他" };
  const KINMEN = "09020", MATSU = "09007";
  const WUQIU = "09020060"; // 烏坵鄉：屬金門縣但位於台灣海峽中央，以實際位置畫在主圖
  const W = 760, H = 960;

  const partyKey = (p) => (p === "中國國民黨" ? "kmt" : p === "民主進步黨" ? "dpp" : "oth");
  const chip = (k) => RAMPS[k][3];
  const binOf = (m) => { let i = 0; while (i < BINS.length && m >= BINS[i]) i++; return i; };
  const fmt = d3.format(",");
  const pctFmt = (v) => (v ?? 0).toFixed(2);
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

  let DATA = window.ELECTION_DATA;
  const TOPO = window.TW_TOPO;
  let mode = "town";
  let pinned = null; // { type: "town"|"county", code }

  // ---- 資料查詢 ----
  const countyBlock = (cc) => DATA.counties[cc];
  const townBlock = (tc) => DATA.counties[tc.slice(0, 5)]?.towns[tc];

  function summarize(block) {
    const cands = [...(block?.candidates || [])].sort((a, b) => b.votes - a.votes || a.no - b.no);
    const total = d3.sum(cands, (c) => c.votes);
    const lead = cands[0], second = cands[1];
    const pctOf = (c) => (c ? (c.pct || (total ? (c.votes / total) * 100 : 0)) : 0);
    const margin = total ? pctOf(lead) - pctOf(second) : 0;
    return { cands, total, lead, second, margin, key: total ? partyKey(lead.party) : null };
  }

  function fillOf(block) {
    const s = summarize(block);
    return s.key ? RAMPS[s.key][binOf(s.margin)] : "url(#nodata)";
  }

  // ---- 地理 ----
  const towns = topojson.feature(TOPO, TOPO.objects.towns).features;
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
  const blockOf = (f) => (isTown(f) ? townBlock(f.properties.TOWNCODE) : countyBlock(f.properties.COUNTYCODE));
  const placeName = (f) => {
    const c = countyBlock(f.properties.COUNTYCODE);
    return isTown(f) ? `${c.name} ${blockOf(f).name}` : c.name;
  };

  // ---- SVG ----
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
      if (se && !String(se.type).startsWith("touch")) clearAll(); // 滑鼠拖曳／滾輪：收起
      else followAnchor(); // 觸控拖曳／縮放：資料框跟著地圖上的位置移動，不收起
    });
  svg.call(zoom).on("dblclick.zoom", null);

  function zoomToFeature(f) {
    const [[x0, y0], [x1, y1]] = pathOf(f).bounds(f);
    const k = Math.min(10, 0.8 / Math.max((x1 - x0) / W, (y1 - y0) / H));
    const t = d3.zoomIdentity.translate(W / 2, H / 2).scale(k).translate(-(x0 + x1) / 2, -(y0 + y1) / 2);
    svg.transition().duration(650).call(zoom.transform, t);
  }

  // ---- 繪製行政區 ----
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
      .attr("fill", (f) => fillOf(blockOf(f)))
      .on("pointerenter", onEnter)
      .on("pointermove", (ev) => { if (ev.pointerType === "mouse") positionTip(ev.clientX, ev.clientY, false); })
      .on("pointerleave", onLeave)
      .on("click", onClick);
  }

  function recolor() {
    areaLayer.selectAll("path.area").attr("fill", (f) => fillOf(blockOf(f)));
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

  // 浮起某區並在 (clientX, clientY) 附近顯示提示框
  function show(f, clientX, clientY, isTouch) {
    hoverLayer.selectAll("*").remove();
    hoverLayer.append("path").attr("class", "lifted").attr("d", pathOf(f)(f)).attr("fill", fillOf(blockOf(f)));
    tip.innerHTML = tooltipHTML(f);
    tip.hidden = false;
    anchor = { pt: clientToMap(clientX, clientY), touch: isTouch };
    positionTip(clientX, clientY, isTouch);
  }
  function hideTooltip() {
    tip.hidden = true;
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
    const tw = tip.offsetWidth, th = tip.offsetHeight;
    const px = clientX - r.left, py = clientY - r.top;
    let x, y;
    if (isTouch) {
      x = px - tw / 2;
      y = py - th - 36;
      if (y < 8) y = py + 36;
    } else {
      x = px + 16; y = py + 16;
      if (x + tw > r.width - 8) x = px - tw - 16;
      if (y + th > r.height - 8) y = py - th - 16;
    }
    tip.style.left = Math.max(8, Math.min(x, r.width - tw - 8)) + "px";
    tip.style.top = Math.max(8, Math.min(y, r.height - th - 8)) + "px";
  }

  // ---- 滑鼠：移入浮起、移出收起 ----
  function onEnter(ev, f) {
    if (ev.pointerType !== "mouse") return;
    show(f, ev.clientX, ev.clientY, false);
  }
  function onLeave(ev) {
    if (ev.pointerType === "mouse") hideTooltip();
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
    gesture = { f, x: t.clientX, y: t.clientY, t0: Date.now(), held: false, moved: false, timer: null };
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
    } else if (g.moved || ev.type === "touchcancel") { // 單純拖曳／縮放：不改變目前顯示
      followAnchor();
    } else if (!g.f) { // 點到地圖空白處或頁面其他地方：收起
      clearAll();
    } else if (selected && featCode(selected) === featCode(g.f)) { // 再點一次同一區：收起
      clearAll();
    } else { // 點一下：浮起並顯示（保留到點其他地方或再點一次同一區）
      selected = g.f;
      show(g.f, g.x, g.y, true);
      pinFeature(g.f);
    }
  }
  window.addEventListener("touchend", touchEnded, cap);
  window.addEventListener("touchcancel", touchEnded, cap);
  svg.on("contextmenu", (ev) => ev.preventDefault());

  function progressText(b) {
    return b.stations != null ? `開票 ${fmt(b.reported)}/${fmt(b.stations)} 所` : "";
  }

  function marginText(s) {
    if (!s.key) return "尚未開出票數";
    if (!s.second) return `${esc(s.lead.name)} 同額競選`;
    return `${esc(s.lead.name)} 領先 ${s.margin.toFixed(2)} 個百分點`;
  }

  function candRows(s, limit = Infinity) {
    const shown = s.cands.slice(0, limit);
    const rest = s.cands.slice(limit);
    let h = '<table class="cands"><tbody>';
    shown.forEach((c, i) => {
      const k = partyKey(c.party);
      h += `<tr class="${i === 0 && s.total ? "lead" : ""}">
        <td class="nm"><span class="chip" style="background:${chip(k)}"></span>${esc(c.name)}${c.elected ? '<span class="elected">當選</span>' : ""}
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

  function tooltipHTML(f) {
    const b = blockOf(f), s = summarize(b);
    return `<div class="tt-head"><b>${esc(placeName(f))}</b><span>${progressText(b)}</span></div>
      ${candRows(s, 4)}
      <div class="tt-foot">${marginText(s)}</div>`;
  }

  // ---- 點選（滑鼠）：在側欄固定顯示，不切換模式 ----
  function onClick(ev, f) {
    if (Date.now() - lastTouchAt < 1000) return; // 觸控後補發的 click，已由觸控處理
    pinFeature(f);
  }

  function pinFeature(f) {
    pin(isTown(f) ? { type: "town", code: f.properties.TOWNCODE } : { type: "county", code: f.properties.COUNTYCODE });
  }

  function pin(p) {
    pinned = p;
    renderDetail();
  }

  // ---- 側欄 ----
  function partyTable(parties, limit = 6) {
    const top = parties.slice(0, limit), rest = parties.slice(limit);
    let h = '<table class="plist"><tbody>';
    for (const p of top) {
      h += `<tr><td><span class="chip" style="background:${chip(partyKey(p.party))}"></span>${esc(p.party)}</td>
        <td>${fmt(p.votes)}</td><td>${pctFmt(p.pct)}%</td></tr>`;
    }
    if (rest.length) {
      h += `<tr class="muted"><td>其他 ${rest.length} 個政黨</td><td>${fmt(d3.sum(rest, (p) => p.votes))}</td>
        <td>${pctFmt(d3.sum(rest, (p) => p.pct))}%</td></tr>`;
    }
    return h + "</tbody></table>";
  }

  function stackBar(parties) {
    const agg = { kmt: 0, dpp: 0, oth: 0 };
    for (const p of parties) agg[partyKey(p.party)] += p.votes;
    const tot = agg.kmt + agg.dpp + agg.oth || 1;
    return `<div class="stack" role="img" aria-label="國民黨 ${((agg.kmt / tot) * 100).toFixed(1)}%，民進黨 ${((agg.dpp / tot) * 100).toFixed(1)}%，其他 ${((agg.oth / tot) * 100).toFixed(1)}%">
      ${["kmt", "dpp", "oth"].filter((k) => agg[k] > 0).map((k) =>
        `<i style="width:${(agg[k] / tot) * 100}%;background:${chip(k)}" title="${PARTY_SHORT[k]} ${((agg[k] / tot) * 100).toFixed(2)}%"></i>`).join("")}
    </div>`;
  }

  function renderNational() {
    const ps = DATA.national.parties;
    document.getElementById("national").innerHTML = stackBar(ps) + partyTable(ps);
  }

  function renderSeats() {
    const led = { kmt: 0, dpp: 0, oth: 0 }, won = { kmt: 0, dpp: 0, oth: 0 };
    let pending = 0;
    for (const c of Object.values(DATA.counties)) {
      const s = summarize(c);
      if (!s.key) { pending++; continue; }
      led[s.key]++;
      const w = c.candidates.find((x) => x.elected);
      if (w) won[partyKey(w.party)]++;
    }
    const anyWon = won.kmt + won.dpp + won.oth > 0;
    document.getElementById("seatLabel").textContent = anyWon ? "領先／已當選縣市數" : "領先縣市數（共 22）";
    document.getElementById("seats").innerHTML = `<div class="seats">${["kmt", "dpp", "oth"].map((k) => `
      <div class="seat" style="box-shadow:inset 4px 0 0 ${chip(k)}">
        <b>${led[k]}</b><span>${PARTY_SHORT[k]}${anyWon ? `・當選 ${won[k]}` : ""}</span></div>`).join("")}
    </div>${pending ? `<p class="detail-sub" style="margin:8px 0 0">${pending} 縣市尚未開出票數</p>` : ""}`;
  }

  function renderLegend() {
    let h = '<div class="legend"><span></span>' + BIN_LABELS.map((l) => `<span class="ax">${l}</span>`).join("");
    for (const k of ["kmt", "dpp", "oth"]) {
      h += `<span class="lbl">${PARTY_SHORT[k]}</span>` + RAMPS[k].map((c, i) =>
        `<span class="sw" style="background:${c}" title="${PARTY_SHORT[k]} 領先 ${BIN_LABELS[i]} 個百分點"></span>`).join("");
    }
    h += '</div><div class="legend-nodata"><svg class="sw" viewBox="0 0 28 16"><rect width="28" height="16" fill="url(#nodata)"/></svg>尚未開出票數　<span style="color:var(--ink-3)">（欄位單位：與第二名差距，百分點）</span></div>';
    document.getElementById("legend").innerHTML = h;
  }

  function renderDetail() {
    const title = document.getElementById("detailTitle");
    const el = document.getElementById("detail");
    if (!pinned) {
      title.textContent = "詳細資料";
      el.innerHTML = '<p class="detail-sub" style="margin:0">點選地圖上的行政區，即可在此固定顯示該區完整的候選人得票（縣市另含政黨得票數）。按 Esc 清除。</p>';
      return;
    }
    const cc = pinned.code.slice(0, 5);
    const c = countyBlock(cc);
    const b = pinned.type === "town" ? townBlock(pinned.code) : c;
    const s = summarize(b);
    title.textContent = pinned.type === "town" ? `${c.name} ${b.name}` : `${c.name} ${c.kind === "CM" ? "直轄市長" : c.kind === "CO" ? "縣長" : "市長"}`;
    let h = `<p class="detail-sub">${progressText(b)}${b.updated ? `・更新 ${esc(b.updated)}` : ""}・${marginText(s)}</p>`;
    h += candRows(s);
    if (pinned.type === "county") {
      h += `<h3 class="detail-h3">政黨得票數</h3>${stackBar(c.parties)}${partyTable(c.parties)}`;
    } else {
      h += `<p style="margin:10px 0 0"><button type="button" class="linkish" data-county="${cc}">查看${esc(c.name)}全${c.kind === "CO" ? "縣" : "市"}結果</button></p>`;
    }
    el.innerHTML = h;
    const btn = el.querySelector("[data-county]");
    if (btn) btn.addEventListener("click", () => focusCounty(btn.dataset.county));
  }

  function focusCounty(cc) {
    const f = counties.find((x) => x.properties.COUNTYCODE === cc);
    pin({ type: "county", code: cc });
    zoomToFeature(f);
  }

  function renderCountyTable() {
    let h = '<table class="ctable"><thead><tr><th>縣市</th><th>領先</th><th>得票率</th><th>差距</th><th>開票</th></tr></thead><tbody>';
    for (const [cc, c] of Object.entries(DATA.counties)) {
      const s = summarize(c);
      h += `<tr data-cc="${cc}"><td>${esc(c.name)}</td>
        <td>${s.key ? `<span class="chip" style="background:${chip(s.key)}"></span>${esc(s.lead.name)}` : "—"}</td>
        <td>${s.key ? pctFmt(s.lead.pct) + "%" : "—"}</td>
        <td>${s.key && s.second ? s.margin.toFixed(1) : "—"}</td>
        <td>${c.stations ? Math.round((c.reported / c.stations) * 100) + "%" : "—"}</td></tr>`;
    }
    const el = document.getElementById("countyTable");
    el.innerHTML = h + "</tbody></table>";
    el.querySelectorAll("tr[data-cc]").forEach((tr) => tr.addEventListener("click", () => {
      focusCounty(tr.dataset.cc);
    }));
  }

  function renderMeta() {
    const cs = Object.values(DATA.counties);
    const rep = d3.sum(cs, (c) => c.reported || 0), tot = d3.sum(cs, (c) => c.stations || 0);
    document.getElementById("meta").textContent =
      `全國開票 ${fmt(rep)}/${fmt(tot)} 所（${tot ? ((rep / tot) * 100).toFixed(1) : 0}%）・中選會更新 ${DATA.national.updated || "—"}・資料擷取 ${DATA.fetchedAt}`;
  }

  function renderAll() {
    renderMeta();
    renderNational();
    renderSeats();
    renderLegend();
    renderCountyTable();
    renderDetail();
  }

  // ---- 模式切換 ----
  const modeButtons = document.querySelectorAll(".seg button");
  function setMode(m) {
    if (m === mode) return;
    mode = m;
    modeButtons.forEach((b) => b.setAttribute("aria-checked", String(b.dataset.mode === m)));
    clearAll();
    drawAreas();
  }
  modeButtons.forEach((b) => b.addEventListener("click", () => setMode(b.dataset.mode)));
  document.getElementById("reset").addEventListener("click", () =>
    svg.transition().duration(500).call(zoom.transform, d3.zoomIdentity));
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") { pinned = null; renderDetail(); }
  });

  // ---- 自動更新（以 http 伺服器開啟、且 fetch_cec.py --watch 執行中時） ----
  // GitHub Pages：每分鐘從 data 分支讀取最新 results.json（由 scripts/publish_loop.sh 推送）
  function applyData(d) {
    if (d && d.counties && d.fetchedAt > DATA.fetchedAt) {
      DATA = d;
      recolor();
      renderAll();
    }
  }
  if (location.hostname.endsWith(".github.io")) {
    const owner = location.hostname.split(".")[0];
    const repo = location.pathname.split("/")[1];
    const url = `https://raw.githubusercontent.com/${owner}/${repo}/data/results.json`;
    const poll = () => fetch(`${url}?t=${Date.now()}`, { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null)).then(applyData).catch(() => {});
    poll();
    setInterval(poll, 60000);
  } else if (location.protocol.startsWith("http")) {
    setInterval(() => {
      const s = document.createElement("script");
      s.src = `data/results.js?t=${Date.now()}`;
      s.onload = () => {
        s.remove();
        if (window.ELECTION_DATA && window.ELECTION_DATA.fetchedAt !== DATA.fetchedAt) {
          DATA = window.ELECTION_DATA;
          recolor();
          renderAll();
        }
      };
      s.onerror = () => s.remove();
      document.body.appendChild(s);
    }, 60000);
  }

  if (window.matchMedia("(hover: none)").matches) {
    document.querySelector(".hint").textContent = "點一下顯示（再點一次或點其他地方收起）・按住顯示（放開收起）";
  }

  drawAreas();
  renderAll();
})();
