/* Scoring fundamental comparativo: cada empresa del tablero vs sus pares.
   Datos: data/peer_scores.json (scripts/fetch_peer_scores.py, metodologia de los
   notebooks: 8 metricas, min-max por grupo, indice compuesto). Texto en espanol
   rioplatense; ranking en lista (mobile-first) + tabla cruda con scroll.
   Filtro por pais/region: recalcula el indice SOLO entre pares de esa region
   (misma metodologia y pesos: p95, imputacion, min-max y ranking sobre el
   subconjunto). "Todos" usa el ranking guardado tal cual. */
(function () {
  const PS = { co: null, sec: null, ctry: "Todos", built: false };
  const METRICS = ["Market Cap", "P/E", "EPS", "EPS Growth", "Debt to Equity", "ROE", "ROEvar", "Roic/WACC"];
  const BASE6 = ["Market Cap", "P/E", "EPS", "EPS Growth", "Debt to Equity", "ROE"];
  const SHORT = { "Market Cap": "Mkt cap", "P/E": "P/E", "EPS": "EPS", "EPS Growth": "EPS var.", "Debt to Equity": "Deuda/PE", "ROE": "ROE", "ROEvar": "ROE var.", "Roic/WACC": "ROIC/WACC" };
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const css = v => getComputedStyle(document.documentElement).getPropertyValue(v).trim();
  const ron = v => v == null || !isFinite(v) ? null : v;
  const mcap = v => { v = ron(v); if (v == null) return null; const a = Math.abs(v); return a >= 1e12 ? "$" + (v / 1e12).toFixed(2) + "T" : a >= 1e9 ? "$" + (v / 1e9).toFixed(1) + "B" : a >= 1e6 ? "$" + (v / 1e6).toFixed(0) + "M" : "$" + v.toLocaleString("en-US", { maximumFractionDigits: 0 }); };
  const FMT = {
    "Market Cap": mcap,
    "P/E": v => ron(v) == null ? null : ron(v).toFixed(2) + "x",
    "EPS": v => ron(v) == null ? null : ron(v).toFixed(2),
    "EPS Growth": v => ron(v) == null ? null : (v >= 0 ? "+" : "") + (v * 100).toFixed(1) + "%",
    "Debt to Equity": v => ron(v) == null ? null : ron(v).toFixed(2),
    "ROE": v => ron(v) == null ? null : (v * 100).toFixed(1) + "%",
    "ROEvar": v => ron(v) == null ? null : ron(v).toFixed(3),
    "Roic/WACC": v => ron(v) == null ? null : ron(v).toFixed(2) + "x",
  };
  const rawTxt = (m, v) => { const f = FMT[m](v); return f == null ? '<span class="muted">sin dato</span>' : esc(f); };
  const dName = t => (S.vsum?.companies[t]?.name?.split("·")[0].trim()) || peerEntry(PS.sec, t)?.name || t;
  function peerEntry(secId, t) { const g = S.peers.groups[secId]; return g ? g.ranking.find(e => e.ticker === t) : null; }
  function entryRegion(e) {
    if (e.region) return e.region;
    if (S.peers.regions && S.peers.regions[e.ticker]) return S.peers.regions[e.ticker];
    return "Otros";
  }
  function entryCountry(e) {
    if (e.country !== undefined) return e.country;
    if (S.peers.countries) return S.peers.countries[e.ticker] ?? null;
    return null;
  }
  function coRegion(t) {
    const e = peerEntry(PS.sec, t);
    if (e) return entryRegion(e);
    return (S.peers.regions && S.peers.regions[t]) || null;
  }
  function scoreColor(s) { return s == null ? css("--mu") : s >= 0.66 ? "var(--up)" : s >= 0.33 ? "#eab308" : "var(--dn)"; }

  /* ---------- recalculo sobre un subconjunto (port de score_group() de Python) ----------
     Entrada: entries originales del grupo (con raw + raw_wacc/raw_roic). El ratio
     Roic/WACC se recomputa desde raw_roic/raw_wacc (crudos, sin acotar) y se acota
     al p95 DEL SUBCONJUNTO, igual que el notebook. Imputacion, min-max y ranking
     tambien sobre el subconjunto. */
  const _num = a => a.filter(v => v != null && isFinite(v));
  const _mean = a => { a = _num(a); return a.length ? a.reduce((p, q) => p + q, 0) / a.length : null; };
  const _median = a => { // igual que numpy.median (promedio de los dos del medio si n par)
    a = _num(a).sort((x, y) => x - y); if (!a.length) return null;
    const m = a.length / 2; return a.length % 2 ? a[m | 0] : (a[m - 1] + a[m]) / 2;
  };
  const _pct = (a, q) => { // igual que numpy.percentile lineal (default)
    a = _num(a).sort((x, y) => x - y); if (!a.length) return null;
    const i = (a.length - 1) * q, l = Math.floor(i);
    return a[l] + (a[Math.min(l + 1, a.length - 1)] - a[l]) * (i - l);
  };
  function scoreSubset(entries) {
    const W = S.peers.methodology.weights, LB = S.peers.methodology.lowerIsBetter;
    const rows = entries.map(e => {
      const raw = e.raw || {};
      const roic = ron(e.raw_roic), wacc = ron(e.raw_wacc);
      let ratio = (roic == null || wacc == null || wacc === 0) ? null : roic / wacc;
      if (ratio != null && !isFinite(ratio)) ratio = null;
      return { e, base: Object.fromEntries(BASE6.map(m => [m, ron(raw[m])])), roevar: ron(raw.ROEvar), ratio, roic, wacc };
    });
    let p95 = _pct(rows.map(r => r.ratio), 0.95);
    if (p95 == null || !(p95 > 0)) p95 = 5.0;
    rows.forEach(r => { r.clipped = r.ratio == null ? null : Math.min(Math.max(r.ratio, 0), p95); });
    const means = Object.fromEntries(BASE6.map(m => [m, _mean(rows.map(r => r.base[m]))]));
    let medVar = _median(rows.map(r => r.roevar)); if (medVar == null || !isFinite(medVar)) medVar = 0.0;
    let medR = _median(rows.map(r => r.clipped)); if (medR == null || !isFinite(medR)) medR = 1.0;
    const filled = rows.map(r => {
      const o = {};
      BASE6.forEach(m => { o[m] = r.base[m] == null ? means[m] : r.base[m]; });
      o.ROEvar = r.roevar == null ? medVar : r.roevar;
      o["Roic/WACC"] = r.clipped == null ? medR : r.clipped;
      return o;
    });
    const mins = {}, maxs = {};
    METRICS.forEach(m => { const v = _num(filled.map(f => f[m])); mins[m] = v.length ? Math.min(...v) : null; maxs[m] = v.length ? Math.max(...v) : null; });
    const scores = filled.map(f => {
      const o = {};
      METRICS.forEach(m => {
        let s = 0;
        if (f[m] != null && mins[m] != null && maxs[m] != null && maxs[m] !== mins[m]) s = (f[m] - mins[m]) / (maxs[m] - mins[m]);
        o[m] = LB.includes(m) ? 1 - s : s;
      });
      return o;
    });
    const comps = scores.map(s => METRICS.reduce((p, m) => p + s[m] * W[m], 0));
    const noData = rows.map(r => BASE6.every(m => r.base[m] == null) && r.roevar == null && r.clipped == null);
    const order = rows.map((_, i) => i).sort((a, b) => comps[b] - comps[a]);
    const rankedIdx = order.filter(i => !noData[i]);
    const rankOf = {}; rankedIdx.forEach((i, k) => { rankOf[i] = k + 1; });
    const ranking = order.map(i => {
      const { e } = rows[i], miss = [];
      BASE6.forEach(m => { if (rows[i].base[m] == null) miss.push(m); });
      if (rows[i].roevar == null) miss.push("ROEvar");
      if (rows[i].clipped == null) miss.push("Roic/WACC");
      const raw = {};
      METRICS.forEach(m => { raw[m] = m === "Roic/WACC" ? rows[i].clipped : (m === "ROEvar" ? rows[i].roevar : rows[i].base[m]); });
      return {
        ticker: e.ticker, name: e.name, country: entryCountry(e), region: entryRegion(e),
        composite: noData[i] ? null : comps[i], rank: rankOf[i] ?? null, unranked: noData[i],
        lowCoverage: miss.length >= 6 && !noData[i],
        raw, raw_wacc: e.raw_wacc ?? null, raw_roic: e.raw_roic ?? null,
        scores: scores[i],
        imputed: Object.fromEntries(METRICS.map(m => [m, miss.includes(m)])),
        missing: miss, notes: e.notes ?? null,
      };
    });
    return {
      ranking,
      stats: { n: ranking.length, ranked: rankedIdx.length, unranked: ranking.length - rankedIdx.length, roic_wacc_cap_p95: p95 },
    };
  }

  /* Vista actual: ranking + stats segun grupo y filtro de pais. "Todos" devuelve
     lo guardado sin tocar (comportamiento historico exacto). */
  function currentView(g) {
    if (PS.ctry === "Todos") return { ranking: g.ranking, stats: g.stats, filtered: false };
    const sub = g.ranking.filter(e => entryRegion(e) === PS.ctry);
    if (!sub.length) return { ranking: [], stats: { n: 0, ranked: 0, unranked: 0, roic_wacc_cap_p95: null }, filtered: true };
    const r = scoreSubset(sub);
    return { ranking: r.ranking, stats: r.stats, filtered: true };
  }
  function focusEntry(view) {
    const me = view.ranking.find(e => e.ticker === PS.co);
    if (me) return { e: me, mine: true };
    const lead = view.ranking.find(e => e.rank === 1) || view.ranking[0] || null;
    return { e: lead, mine: false };
  }
  // Chequeo dev-only: recalcular "Todos" tiene que reproducir el composite guardado.
  function selfCheck(g) {
    try {
      const r = scoreSubset(g.ranking);
      const byTk = Object.fromEntries(r.ranking.map(e => [e.ticker, e]));
      let worst = 0;
      for (const e of g.ranking) {
        const c = byTk[e.ticker]?.composite;
        if (e.composite != null && c != null) worst = Math.max(worst, Math.abs(e.composite - c));
        else if ((e.composite == null) !== (c == null)) worst = Math.max(worst, 1);
      }
      if (worst > 1e-6) console.warn(`comparativo: recalculo Todos difiere del guardado (max ${worst}) en ${g.name}`);
    } catch (err) { console.warn("comparativo self-check:", err); }
  }

  function regionOptions(g) {
    const counts = {};
    g.ranking.forEach(e => { const r = entryRegion(e); counts[r] = (counts[r] || 0) + 1; });
    const order = S.peers.methodology?.regions || ["USA", "Argentina", "Brasil", "China", "Corea", "Europa", "Otros"];
    return order.filter(r => counts[r]).map(r => ({ r, n: counts[r] }));
  }
  function buildCtry(g) {
    const sel = document.getElementById("peerCtry");
    if (!sel) return;
    const opts = regionOptions(g);
    const hasRegion = g.ranking.some(e => e.region || (S.peers.regions && S.peers.regions[e.ticker]));
    sel.innerHTML = `<option value="Todos">Todos los países (${g.ranking.length})</option>` +
      opts.map(o => `<option value="${esc(o.r)}">${esc(o.r)} (${o.n})</option>`).join("");
    if (!hasRegion || !opts.some(o => o.r === PS.ctry)) PS.ctry = "Todos";
    sel.value = PS.ctry;
    sel.style.display = hasRegion ? "" : "none";
  }

  function buildSelects() {
    const coSel = document.getElementById("peerCo"), secSel = document.getElementById("peerSec");
    const dash = (S.vsum?.tickers || []).filter(t => S.peers.companies[t]);
    coSel.innerHTML = dash.map(t => `<option value="${t}">${t} · ${esc((S.vsum.companies[t]?.name || "").slice(0, 34))}</option>`).join("");
    secSel.innerHTML = Object.entries(S.peers.groups).map(([id, g]) => `<option value="${id}">${esc(g.name)} (${g.stats.ranked})</option>`).join("");
    coSel.value = PS.co; secSel.value = PS.sec;
    buildCtry(S.peers.groups[PS.sec]);
    coSel.onchange = () => {
      PS.co = coSel.value; PS.sec = S.peers.companies[PS.co].primary;
      secSel.value = PS.sec; buildCtry(S.peers.groups[PS.sec]); render();
    };
    secSel.onchange = () => { PS.sec = secSel.value; buildCtry(S.peers.groups[PS.sec]); render(); };
    document.getElementById("peerCtry").onchange = e => { PS.ctry = e.target.value; render(); };
  }

  function renderHead() {
    const P = S.peers, M = P.methodology;
    document.getElementById("peerMeta").innerHTML =
      `Datos al <b>${esc(P.asOf)}</b> · Fuente: ${esc(P.source)} · ${Object.keys(P.groups).length} grupos · ` +
      `Roic/WACC acotado por grupo (p95) · Sin NINGÚN dato crudo la empresa no rankea (se muestra igual, sin puesto).`;
    document.getElementById("peerWeights").innerHTML = METRICS.map(m =>
      `<span class="peer-w" title="${M.lowerIsBetter.includes(m) ? "Menor es mejor (se invierte)" : "Mayor es mejor"}">${esc(SHORT[m])} <b>${Math.round(M.weights[m] * 100)}%</b> ${M.lowerIsBetter.includes(m) ? "▼" : "▲"}</span>`).join("");
  }

  function renderWarn(view) {
    const el = document.getElementById("peerWarn");
    if (!el) return;
    if (!view.filtered) { el.style.display = "none"; el.innerHTML = ""; return; }
    const n = view.stats.ranked;
    if (n >= 3) {
      el.style.display = "none"; el.innerHTML = ""; return;
    }
    el.style.display = "";
    el.innerHTML = n === 0
      ? `<b>⚠ Sin comparables en ${esc(PS.ctry)}.</b> Ninguna empresa de este grupo es de esa región (domicilio según Yahoo Finance). Probá con “Todos los países”.`
      : `<b>⚠ Pocos comparables en ${esc(PS.ctry)}:</b> solo ${n} empresa${n > 1 ? "s" : ""} rankeada${n > 1 ? "s" : ""} de esta región en el grupo. El índice se recalcula igual, pero con tan pocas tomalo con pinzas.`;
  }

  function renderKpis(g, view, f) {
    const n = view.stats.ranked, e = f.e;
    const scope = view.filtered ? `en ${PS.ctry}` : `en ${g.name}`;
    let puestoV, puestoS;
    if (!e) { puestoV = "—"; puestoS = `nadie de ${PS.ctry} en este grupo`; }
    else if (f.mine && e.rank) { puestoV = `<b>${e.rank}</b> de ${n}`; puestoS = scope; }
    else if (f.mine) { puestoV = "sin puesto"; puestoS = "sin datos suficientes"; }
    else { puestoV = e.ticker + " lidera"; puestoS = `${esc(dName(PS.co))} (${coRegion(PS.co) || "?"}) no está en ${view.filtered ? esc(PS.ctry) : "este grupo"}`; }
    const cards = [
      ["Puesto", puestoV, puestoS],
      ["Índice compuesto", e && e.composite != null ? e.composite.toFixed(3) : "—", e && e.composite != null ? (view.filtered ? `0 → 1 solo entre pares de ${esc(PS.ctry)}` : "0 → 1 dentro del grupo") : "sin datos"],
      ["Grupo", esc(g.name) + (view.filtered ? ` · ${esc(PS.ctry)}` : ""), `${n} rankeadas${view.stats.unranked ? ` · ${view.stats.unranked} sin datos` : ""}${view.filtered ? ` (de ${g.stats.ranked} en total)` : ""}`],
      ["Métricas con dato", e ? `${METRICS.length - e.missing.length} de ${METRICS.length}` : "—", e ? (e.missing.length ? "faltan: " + e.missing.map(m => SHORT[m]).join(", ") : "cobertura total") : ""],
    ];
    document.getElementById("peerK").innerHTML = cards.map(c =>
      `<div class="kpi"><div class="l">${c[0]}</div><div class="v" style="font-size:19px">${c[1]}</div><div class="s">${c[2]}</div></div>`).join("");
  }

  function renderChart(g, view, f) {
    const el = document.getElementById("peerChart");
    const ranked = view.ranking.filter(e => e.rank).slice().sort((a, b) => b.rank - a.rank);
    if (!ranked.length) { el.classList.remove("sk"); el.innerHTML = `<p class="muted">Nadie de ${esc(PS.ctry)} rankea en este grupo.</p>`; return; }
    const ac = css("--ac") || "#5b8cff", up = css("--up") || "#22c55e";
    Plotly.react(el, [{
      type: "bar", orientation: "h",
      y: ranked.map(e => e.ticker), x: ranked.map(e => e.composite),
      text: ranked.map(e => `#${e.rank} · ${e.composite.toFixed(3)}`),
      textposition: "outside", cliponaxis: false,
      marker: { color: ranked.map(e => f.e && e.ticker === f.e.ticker ? ac : up), opacity: ranked.map(e => f.e && e.ticker === f.e.ticker ? 1 : 0.45 + 0.4 * e.composite) },
      hovertemplate: "<b>%{y}</b><br>Puesto %{text}<extra></extra>",
    }], {
      paper_bgcolor: "rgba(0,0,0,0)", plot_bgcolor: "rgba(0,0,0,0)",
      font: { family: "Inter", color: css("--tx"), size: 12 },
      margin: { l: 76, r: 90, t: 10, b: 40 }, height: Math.max(280, ranked.length * 26 + 70),
      xaxis: { gridcolor: css("--bd"), title: view.filtered ? `Índice compuesto (solo ${PS.ctry})` : "Índice compuesto", range: [0, Math.max(...ranked.map(e => e.composite)) * 1.22] },
      yaxis: { gridcolor: css("--bd") },
    }, { displaylogo: false, displayModeBar: false, responsive: true });
    el.classList.remove("sk");
    const un = view.ranking.filter(e => e.unranked).map(e => e.ticker);
    const scopeNote = view.filtered ? ` Índice recalculado solo entre pares de <b>${esc(PS.ctry)}</b> (misma metodología).` : "";
    document.getElementById("peerChartNote").innerHTML = (un.length
      ? `Sin datos suficientes para rankear (no aparecen en el gráfico): <b>${un.map(esc).join(", ")}</b>. `
      : "") + (f.e ? `Barra destacada = ${esc(f.e.ticker)}.` : "") + scopeNote + " Tocá una fila del ranking para cambiar de empresa.";
  }

  function renderList(g, view, f) {
    const dash = new Set(S.vsum?.tickers || []);
    const scope = view.filtered ? ` · ${PS.ctry}` : "";
    document.getElementById("peerRankSub").textContent = `${g.name}${scope} · ${view.stats.ranked} rankeadas · clic en una empresa del tablero para verla`;
    if (!view.ranking.length) {
      document.getElementById("peerList").innerHTML = `<p class="muted">No hay empresas de ${esc(PS.ctry)} en este grupo.</p>`;
      return;
    }
    document.getElementById("peerList").innerHTML = view.ranking.map(e => {
      const click = dash.has(e.ticker) ? ` data-t="${e.ticker}"` : "";
      const miss = e.lowCoverage ? `<span class="peer-miss warn">pocos datos</span>`
        : e.missing.length ? `<span class="peer-miss">${e.missing.length} sin dato</span>` : "";
      const nm = e.name || dName(e.ticker);
      const reg = view.filtered ? "" : `<span class="peer-reg" title="${esc(entryCountry(e) || "sin dato")})">${esc(entryRegion(e))}</span>`;
      return `<div class="peer-row${f.e && e.ticker === f.e.ticker ? " hi" : ""}${click ? " clk" : ""}"${click}>
        <span class="peer-rk">${e.rank ? "#" + e.rank : "—"}</span>
        <span class="peer-id"><span class="tkr">${esc(e.ticker)}</span> <span class="muted small">${esc((nm || "").slice(0, 40))}</span></span>
        <span class="peer-bar"><span style="width:${(e.composite || 0) * 100}%;background:${scoreColor(e.composite)}"></span></span>
        <b class="peer-sc">${e.composite != null ? e.composite.toFixed(3) : "—"}</b>${miss}${reg}</div>`;
    }).join("");
    document.querySelectorAll("#peerList .peer-row.clk").forEach(r => r.onclick = () => {
      const t = r.dataset.t; PS.co = t;
      if (!peerEntry(PS.sec, t)) PS.sec = S.peers.companies[t].primary;
      document.getElementById("peerCo").value = PS.co; document.getElementById("peerSec").value = PS.sec;
      buildCtry(S.peers.groups[PS.sec]); render();
    });
  }

  function renderBreak(g, view, f) {
    const W = S.peers.methodology.weights, LB = S.peers.methodology.lowerIsBetter;
    if (!f.e) {
      document.getElementById("peerBreakT").textContent = "Desglose por métrica";
      document.getElementById("peerBreak").innerHTML = `<p class="muted">Elegí “Todos los países” u otra región con empresas en este grupo.</p>`;
      document.getElementById("peerBreakNote").innerHTML = "";
      return;
    }
    const e = f.e;
    document.getElementById("peerBreakT").textContent = `Desglose por métrica · ${e.ticker}`;
    if (e.unranked) {
      document.getElementById("peerBreak").innerHTML =
        `<p class="muted">${esc(e.ticker)} no trae ningún dato crudo en Yahoo Finance (empresa privada o ticker sin cobertura), así que no rankea. ` +
        `Abajo tenés a sus ${view.stats.ranked} pares rankeados para comparar el grupo igual.</p>`;
    } else {
      document.getElementById("peerBreak").innerHTML = METRICS.map(m => {
        const s = e.scores[m], contrib = s * W[m], imp = e.imputed[m];
        const impStar = imp ? ' <span class="muted" title="Sin dato crudo: el score usa media/mediana del grupo (igual que el notebook)">*</span>' : "";
        return `<div class="peer-m">
          <div class="peer-mh"><span>${esc(m)} <span class="muted small">${LB.includes(m) ? "▼ bajo mejor" : "▲ alto mejor"}</span></span>
          <span>${rawTxt(m, e.raw[m])}${impStar}</span></div>
          <div class="peer-bar big"><span style="width:${(s || 0) * 100}%;background:${scoreColor(s)}"></span></div>
          <div class="peer-mf"><span class="muted small">score ${s != null ? s.toFixed(2) : "—"}</span>
          <span class="muted small">peso ${Math.round(W[m] * 100)}% → aporta <b>${contrib.toFixed(3)}</b></span></div></div>`;
      }).join("");
    }
    const scopeNote = view.filtered ? ` · scores recalculados solo entre pares de ${esc(PS.ctry)}` : "";
    document.getElementById("peerBreakNote").innerHTML =
      `WACC ${e.raw_wacc != null ? (e.raw_wacc * 100).toFixed(2) + "%" : "sin dato"} · ROIC ${e.raw_roic != null ? (e.raw_roic * 100).toFixed(1) + "%" : "sin dato"}` +
      (e.notes ? ` · <span title="${esc(e.notes)}">notas de cálculo ⓘ</span>` : "") +
      ` · * = valor imputado (no observado) usado solo para el score.${scopeNote}`;
  }

  function renderHeat(g, view, f) {
    const el = document.getElementById("peerHeat");
    const ranked = view.ranking.filter(e => e.rank).slice().sort((a, b) => a.rank - b.rank);
    if (!ranked.length) { el.classList.remove("sk"); el.innerHTML = `<p class="muted">Sin datos para ${esc(PS.ctry)} en este grupo.</p>`; return; }
    const z = ranked.map(e => METRICS.map(m => e.scores[m]));
    Plotly.react(el, [{
      type: "heatmap", z,
      x: METRICS.map(m => SHORT[m]),
      y: ranked.map(e => `${e.ticker}${f.e && e.ticker === f.e.ticker ? " ★" : ""}`),
      colorscale: [[0, "#b91c1c"], [0.5, "#334155"], [1, "#15803d"]],
      zmin: 0, zmax: 1,
      hovertemplate: "<b>%{y}</b> · %{x}<br>score %{z:.2f}<extra></extra>",
      showscale: false,
    }], {
      paper_bgcolor: "rgba(0,0,0,0)", plot_bgcolor: "rgba(0,0,0,0)",
      font: { family: "Inter", color: css("--tx"), size: 11 },
      margin: { l: 78, r: 10, t: 10, b: 90 }, height: Math.max(300, ranked.length * 24 + 130),
      xaxis: { tickangle: -30 }, yaxis: { autorange: "reversed" },
    }, { displaylogo: false, displayModeBar: false, responsive: true });
    el.classList.remove("sk");
  }

  function renderTable(g, view, f) {
    const W = S.peers.methodology.weights;
    const head = ["#", "Ticker", "Empresa", "Comp."].concat(METRICS.map(m => `${SHORT[m]}<br><span class="muted small">${Math.round(W[m] * 100)}%</span>`));
    document.getElementById("peerTbl").innerHTML =
      `<thead><tr>${head.map(h => `<th>${h}</th>`).join("")}</tr></thead><tbody>` +
      (view.ranking.length ? view.ranking.map(e => `<tr class="${f.e && e.ticker === f.e.ticker ? "hi" : ""}">
        <td>${e.rank ? "#" + e.rank : "—"}</td><td><span class="tkr">${esc(e.ticker)}</span></td>
        <td class="muted small">${esc(((e.name || dName(e.ticker)) || "").slice(0, 30))}</td>
        <td><b>${e.composite != null ? e.composite.toFixed(3) : "—"}</b></td>` +
        METRICS.map(m => `<td>${rawTxt(m, e.raw[m])}${e.imputed[m] ? "*" : ""}</td>`).join("") + `</tr>`).join("")
        : `<tr><td colspan="${head.length}" class="muted">Sin empresas de ${esc(PS.ctry)} en este grupo.</td></tr>`) + `</tbody>`;
    document.getElementById("peerTblNote").innerHTML =
      `Los faltantes figuran como “sin dato” y el score los reemplaza (media del grupo en las 6 base, mediana en ROEvar, mediana post-acote p95 en Roic/WACC), ` +
      `igual que el notebook. * marca valores imputados. Crudos siempre reales, nunca inventados. Roic/WACC usa WACC (CAPM, RF ^TNX) y ROIC internos.` +
      (view.filtered ? ` <b>Vista ${esc(PS.ctry)}:</b> compuestos, puestos y scores recalculados solo entre estos pares.` : "");
  }

  function render() {
    const g = S.peers.groups[PS.sec];
    const view = currentView(g);
    const f = focusEntry(view);
    renderWarn(view); renderKpis(g, view, f); renderChart(g, view, f); renderList(g, view, f);
    renderBreak(g, view, f); renderHeat(g, view, f); renderTable(g, view, f);
  }

  window.comparativoTab = function comparativoTab() {
    if (!S.peers || !S.peers.groups) {
      document.getElementById("peerMeta").innerHTML = `<b>No se pudo cargar data/peer_scores.json.</b> Corré <code>python scripts/fetch_peer_scores.py</code> para generarlo.`;
      return;
    }
    if (!PS.built) {
      const dash = (S.vsum?.tickers || []).filter(t => S.peers.companies[t]);
      let start = (typeof V !== "undefined" && V.tk && S.peers.companies[V.tk]) ? V.tk : "META";
      if (!S.peers.companies[start]) start = dash[0];
      PS.co = start; PS.sec = S.peers.companies[start].primary;
      buildSelects(); renderHead(); PS.built = true;
      try { selfCheck(S.peers.groups[PS.sec]); } catch (e) { /* dev-only */ }
    }
    const ctrySel = document.getElementById("peerCtry");
    if (ctrySel && ctrySel.value !== PS.ctry) buildCtry(S.peers.groups[PS.sec]);
    render();
  };
  // Expuesto para validación headless (validate_dashboard / tests manuales).
  window._peerScoreSubset = scoreSubset;
})();
