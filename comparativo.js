/* Scoring fundamental comparativo: cada empresa del tablero vs sus pares.
   Datos: data/peer_scores.json (scripts/fetch_peer_scores.py, metodologia de los
   notebooks: 8 metricas, min-max por grupo, indice compuesto). Texto en espanol
   rioplatense; ranking en lista (mobile-first) + tabla cruda con scroll. */
(function () {
  const PS = { co: null, sec: null, built: false };
  const METRICS = ["Market Cap", "P/E", "EPS", "EPS Growth", "Debt to Equity", "ROE", "ROEvar", "Roic/WACC"];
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
  function focusEntry() {
    const g = S.peers.groups[PS.sec];
    const me = peerEntry(PS.sec, PS.co);
    if (me) return { e: me, mine: true };
    const lead = g.ranking.find(e => e.rank === 1) || g.ranking[0];
    return { e: lead, mine: false };
  }
  function scoreColor(s) { return s == null ? css("--mu") : s >= 0.66 ? "var(--up)" : s >= 0.33 ? "#eab308" : "var(--dn)"; }

  function buildSelects() {
    const coSel = document.getElementById("peerCo"), secSel = document.getElementById("peerSec");
    const dash = (S.vsum?.tickers || []).filter(t => S.peers.companies[t]);
    coSel.innerHTML = dash.map(t => `<option value="${t}">${t} · ${esc((S.vsum.companies[t]?.name || "").slice(0, 34))}</option>`).join("");
    secSel.innerHTML = Object.entries(S.peers.groups).map(([id, g]) => `<option value="${id}">${esc(g.name)} (${g.stats.ranked})</option>`).join("");
    coSel.value = PS.co; secSel.value = PS.sec;
    coSel.onchange = () => { PS.co = coSel.value; PS.sec = S.peers.companies[PS.co].primary; secSel.value = PS.sec; render(); };
    secSel.onchange = () => { PS.sec = secSel.value; render(); };
  }

  function renderHead() {
    const P = S.peers, M = P.methodology;
    document.getElementById("peerMeta").innerHTML =
      `Datos al <b>${esc(P.asOf)}</b> · Fuente: ${esc(P.source)} · ${Object.keys(P.groups).length} grupos · ` +
      `Roic/WACC acotado por grupo (p95) · Sin NINGÚN dato crudo la empresa no rankea (se muestra igual, sin puesto).`;
    document.getElementById("peerWeights").innerHTML = METRICS.map(m =>
      `<span class="peer-w" title="${M.lowerIsBetter.includes(m) ? "Menor es mejor (se invierte)" : "Mayor es mejor"}">${esc(SHORT[m])} <b>${Math.round(M.weights[m] * 100)}%</b> ${M.lowerIsBetter.includes(m) ? "▼" : "▲"}</span>`).join("");
  }

  function renderKpis(g, f) {
    const n = g.stats.ranked, e = f.e;
    const cards = [
      ["Puesto", f.mine && e.rank ? `<b>${e.rank}</b> de ${n}` : e.ticker + " lidera", f.mine ? (e.rank ? "en " + esc(g.name) : "sin datos suficientes") : `${esc(dName(PS.co))} no está en este grupo`],
      ["Índice compuesto", e.composite != null ? e.composite.toFixed(3) : "—", e.composite != null ? "0 → 1 dentro del grupo" : "sin datos"],
      ["Grupo", esc(g.name), `${n} rankeadas${g.stats.unranked ? ` · ${g.stats.unranked} sin datos` : ""}`],
      ["Métricas con dato", `${METRICS.length - e.missing.length} de ${METRICS.length}`, e.missing.length ? "faltan: " + e.missing.map(m => SHORT[m]).join(", ") : "cobertura total"],
    ];
    document.getElementById("peerK").innerHTML = cards.map(c =>
      `<div class="kpi"><div class="l">${c[0]}</div><div class="v" style="font-size:19px">${c[1]}</div><div class="s">${c[2]}</div></div>`).join("");
  }

  function renderChart(g, f) {
    const el = document.getElementById("peerChart");
    const ranked = g.ranking.filter(e => e.rank).slice().sort((a, b) => b.rank - a.rank);
    if (!ranked.length) { el.classList.remove("sk"); el.innerHTML = '<p class="muted">Nadie rankea en este grupo (sin datos).</p>'; return; }
    const ac = css("--ac") || "#5b8cff", up = css("--up") || "#22c55e";
    Plotly.react(el, [{
      type: "bar", orientation: "h",
      y: ranked.map(e => e.ticker), x: ranked.map(e => e.composite),
      text: ranked.map(e => `#${e.rank} · ${e.composite.toFixed(3)}`),
      textposition: "outside", cliponaxis: false,
      marker: { color: ranked.map(e => e.ticker === f.e.ticker ? ac : up), opacity: ranked.map(e => e.ticker === f.e.ticker ? 1 : 0.45 + 0.4 * e.composite) },
      hovertemplate: "<b>%{y}</b><br>Puesto %{text}<extra></extra>",
    }], {
      paper_bgcolor: "rgba(0,0,0,0)", plot_bgcolor: "rgba(0,0,0,0)",
      font: { family: "Inter", color: css("--tx"), size: 12 },
      margin: { l: 76, r: 90, t: 10, b: 40 }, height: Math.max(280, ranked.length * 26 + 70),
      xaxis: { gridcolor: css("--bd"), title: "Índice compuesto", range: [0, Math.max(...ranked.map(e => e.composite)) * 1.22] },
      yaxis: { gridcolor: css("--bd") },
    }, { displaylogo: false, displayModeBar: false, responsive: true });
    el.classList.remove("sk");
    const un = g.ranking.filter(e => e.unranked).map(e => e.ticker);
    document.getElementById("peerChartNote").innerHTML = un.length
      ? `Sin datos suficientes para rankear (no aparecen en el gráfico): <b>${un.map(esc).join(", ")}</b>. Barra destacada = ${esc(f.e.ticker)}.`
      : `Barra destacada = ${esc(f.e.ticker)}. Tocá una fila del ranking para cambiar de empresa.`;
  }

  function renderList(g, f) {
    const dash = new Set(S.vsum?.tickers || []);
    document.getElementById("peerRankSub").textContent = `${esc(g.name)} · ${g.stats.ranked} rankeadas · clic en una empresa del tablero para verla`;
    document.getElementById("peerList").innerHTML = g.ranking.map(e => {
      const click = dash.has(e.ticker) ? ` data-t="${e.ticker}"` : "";
      const miss = e.lowCoverage ? `<span class="peer-miss warn">pocos datos</span>`
        : e.missing.length ? `<span class="peer-miss">${e.missing.length} sin dato</span>` : "";
      const nm = e.name || dName(e.ticker);
      return `<div class="peer-row${e.ticker === f.e.ticker ? " hi" : ""}${click ? " clk" : ""}"${click}>
        <span class="peer-rk">${e.rank ? "#" + e.rank : "—"}</span>
        <span class="peer-id"><span class="tkr">${esc(e.ticker)}</span> <span class="muted small">${esc((nm || "").slice(0, 40))}</span></span>
        <span class="peer-bar"><span style="width:${(e.composite || 0) * 100}%;background:${scoreColor(e.composite)}"></span></span>
        <b class="peer-sc">${e.composite != null ? e.composite.toFixed(3) : "—"}</b>${miss}</div>`;
    }).join("");
    document.querySelectorAll("#peerList .peer-row.clk").forEach(r => r.onclick = () => {
      const t = r.dataset.t; PS.co = t;
      if (!peerEntry(PS.sec, t)) PS.sec = S.peers.companies[t].primary;
      document.getElementById("peerCo").value = PS.co; document.getElementById("peerSec").value = PS.sec;
      render();
    });
  }

  function renderBreak(g, f) {
    const e = f.e, W = S.peers.methodology.weights, LB = S.peers.methodology.lowerIsBetter;
    document.getElementById("peerBreakT").textContent = `Desglose por métrica · ${e.ticker}`;
    if (e.unranked) {
      document.getElementById("peerBreak").innerHTML =
        `<p class="muted">${esc(e.ticker)} no trae ningún dato crudo en Yahoo Finance (empresa privada o ticker sin cobertura), así que no rankea. ` +
        `Abajo tenés a sus ${g.stats.ranked} pares rankeados para comparar el grupo igual.</p>`;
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
    document.getElementById("peerBreakNote").innerHTML =
      `WACC ${e.raw_wacc != null ? (e.raw_wacc * 100).toFixed(2) + "%" : "sin dato"} · ROIC ${e.raw_roic != null ? (e.raw_roic * 100).toFixed(1) + "%" : "sin dato"}` +
      (e.notes ? ` · <span title="${esc(e.notes)}">notas de cálculo ⓘ</span>` : "") +
      ` · * = valor imputado (no observado) usado solo para el score.`;
  }

  function renderHeat(g, f) {
    const el = document.getElementById("peerHeat");
    const ranked = g.ranking.filter(e => e.rank).slice().sort((a, b) => a.rank - b.rank);
    const z = ranked.map(e => METRICS.map(m => e.scores[m]));
    Plotly.react(el, [{
      type: "heatmap", z,
      x: METRICS.map(m => SHORT[m]),
      y: ranked.map(e => `${e.ticker}${e.ticker === f.e.ticker ? " ★" : ""}`),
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

  function renderTable(g, f) {
    const W = S.peers.methodology.weights;
    const head = ["#", "Ticker", "Empresa", "Comp."].concat(METRICS.map(m => `${SHORT[m]}<br><span class="muted small">${Math.round(W[m] * 100)}%</span>`));
    document.getElementById("peerTbl").innerHTML =
      `<thead><tr>${head.map(h => `<th>${h}</th>`).join("")}</tr></thead><tbody>` +
      g.ranking.map(e => `<tr class="${e.ticker === f.e.ticker ? "hi" : ""}">
        <td>${e.rank ? "#" + e.rank : "—"}</td><td><span class="tkr">${esc(e.ticker)}</span></td>
        <td class="muted small">${esc(((e.name || dName(e.ticker)) || "").slice(0, 30))}</td>
        <td><b>${e.composite != null ? e.composite.toFixed(3) : "—"}</b></td>` +
        METRICS.map(m => `<td>${rawTxt(m, e.raw[m])}${e.imputed[m] ? "*" : ""}</td>`).join("") + `</tr>`).join("") + `</tbody>`;
    document.getElementById("peerTblNote").innerHTML =
      `Los faltantes figuran como “sin dato” y el score los reemplaza (media del grupo en las 6 base, mediana en ROEvar, mediana post-acote p95 en Roic/WACC), ` +
      `igual que el notebook. * marca valores imputados. Crudos siempre reales, nunca inventados. Roic/WACC usa WACC (CAPM, RF ^TNX) y ROIC internos.`;
  }

  function render() {
    const g = S.peers.groups[PS.sec];
    const f = focusEntry();
    renderKpis(g, f); renderChart(g, f); renderList(g, f); renderBreak(g, f); renderHeat(g, f); renderTable(g, f);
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
    }
    render();
  };
})();
