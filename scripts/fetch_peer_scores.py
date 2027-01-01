#!/usr/bin/env python3
"""Scoring fundamental comparativo por grupo de pares -> data/peer_scores.json.

Port del modelo de los notebooks del dueno (objetivo_y_metodologia_del_modelo.ipynb
+ 18 notebooks sectoriales): 8 metricas de Yahoo Finance, normalizacion min-max por
grupo, indice compuesto ponderado y ranking intra-grupo.

Metricas y pesos calibrados (del notebook de metodologia):
  Market Cap 0.05 | P/E 0.25 | EPS 0.10 | EPS Growth 0.05 | Debt to Equity 0.25
  | ROE 0.05 | ROEvar 0.05 | Roic/WACC 0.20
Menor-es-mejor (se invierten tras normalizar): P/E, Debt to Equity, ROEvar.

Faltantes (igual que el notebook): las 6 metricas base se imputan con la media del
grupo, ROEvar con la mediana del grupo, Roic/WACC se acota a [0, p95] y se imputa
con la mediana del grupo. El JSON guarda los valores crudos con null (nunca se
inventan numeros) + flags de imputacion por metrica.

Uso:
  python scripts/fetch_peer_scores.py [--workers 6] [--groups energia,salud...]
  Grupos editables en scripts/peer_groups.json.
"""
import concurrent.futures
import datetime as dt
import json
import math
import os
import random
import sys
import time

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
DATA = os.path.join(ROOT, "data")
GROUPS_PATH = os.path.join(ROOT, "scripts", "peer_groups.json")
OUT_PATH = os.path.join(DATA, "peer_scores.json")
VSUM_PATH = os.path.join(DATA, "valuation_summary.json")

WEIGHTS = {
    "Market Cap": 0.05,
    "P/E": 0.25,
    "EPS": 0.10,
    "EPS Growth": 0.05,
    "Debt to Equity": 0.25,
    "ROE": 0.05,
    "ROEvar": 0.05,
    "Roic/WACC": 0.20,
}
LOWER_IS_BETTER = ("P/E", "Debt to Equity", "ROEvar")
BASE_FIELDS = {
    "Market Cap": "marketCap",
    "P/E": "trailingPE",
    "EPS": "trailingEps",
    "EPS Growth": "earningsQuarterlyGrowth",
    "Debt to Equity": "debtToEquity",
    "ROE": "returnOnEquity",
}

# Paises (yfinance info['country']) -> region del filtro "Por pais" del tab Comparativo.
# Comparar China vs USA no es manzanas con manzanas: al elegir una region, el front
# recalcula el indice SOLO entre pares de esa region (misma metodologia y pesos).
# "Otros" = todo lo demas (Canada, Mexico, Uruguay, Taiwan, Japon, etc.) + sin dato
# (ETFs como SMH/GLD, tickers muertos como WBA/ADGO). Casos a saber (domicilio Yahoo):
# MELI = Uruguay -> Otros, PDD = Irlanda -> Europa, VIST = Mexico -> Otros,
# GLOB = Luxemburgo -> Europa, TSM = Taiwan -> Otros.
EUROPE_COUNTRIES = {
    "United Kingdom", "Ireland", "Netherlands", "Germany", "Denmark", "Switzerland",
    "Norway", "Luxembourg", "France", "Spain", "Italy", "Sweden", "Finland",
    "Belgium", "Austria", "Portugal", "Poland", "Greece", "Czech Republic",
    "Czechia", "Hungary", "Romania",
}
REGION_ORDER = ["USA", "Argentina", "Brasil", "China", "Corea", "Europa", "Otros"]


def to_region(country):
    if country == "United States":
        return "USA"
    if country == "Argentina":
        return "Argentina"
    if country == "Brazil":
        return "Brasil"
    if country == "China":
        return "China"
    if country == "South Korea":
        return "Corea"
    if country in EUROPE_COUNTRIES:
        return "Europa"
    return "Otros"

# ---------------- helpers numericos (port del notebook) ----------------
import numpy as np  # noqa: E402
import pandas as pd  # noqa: E402


def _to_numeric_series(s):
    if s is None:
        return pd.Series(dtype=float)
    try:
        return pd.to_numeric(pd.Series(s), errors="coerce")
    except Exception:
        try:
            return pd.to_numeric(s, errors="coerce")
        except Exception:
            return pd.Series(dtype=float)


def _as_float(x):
    try:
        v = float(x)
        return v if np.isfinite(v) else np.nan
    except Exception:
        try:
            v = float(str(x).replace(",", "").replace(" ", ""))
            return v if np.isfinite(v) else np.nan
        except Exception:
            return np.nan


def _finite_or_none(x):
    v = _as_float(x)
    return None if (isinstance(v, float) and not np.isfinite(v)) or pd.isna(v) else v


def _bound(x, lo=None, hi=None):
    v = _as_float(x)
    if pd.isna(v):
        return np.nan
    if lo is not None:
        v = max(lo, v)
    if hi is not None:
        v = min(hi, v)
    return v


def _latest_non_na(series):
    try:
        s = _to_numeric_series(series).dropna()
        return float(s.iloc[0]) if len(s) else None
    except Exception:
        return None


def clean(x):
    """None si no es numero finito (el JSON final nunca lleva NaN/Infinity)."""
    try:
        v = float(x)
    except Exception:
        return None
    return v if math.isfinite(v) else None


# ---------------- WACC / ROIC / ROEvar (port del notebook) ----------------
def _compute_tax_rate(income):
    if income is None or getattr(income, "empty", True):
        return None
    tax_names = ["Income Tax Expense", "Provision for Income Taxes", "Tax Provision", "Income Tax Expense Benefit"]
    ebt_names = ["Income Before Tax", "Earnings Before Tax", "Pretax Income", "Income Before Tax (EBT)"]
    tax = ebt = None
    for n in tax_names:
        if n in income.index:
            tax = _latest_non_na(income.loc[n])
            if tax is not None:
                break
    for n in ebt_names:
        if n in income.index:
            ebt = _latest_non_na(income.loc[n])
            if ebt not in (None, 0):
                break
    if tax is None or ebt in (None, 0):
        return None
    return _bound(tax / ebt, 0.0, 0.40)


def _compute_kd(income, balance):
    if income is None or getattr(income, "empty", True) or balance is None or getattr(balance, "empty", True):
        return None
    interest = None
    for n in ["Interest Expense", "Interest Expense Non Operating", "Net Interest Income"]:
        if n in income.index:
            v = _latest_non_na(income.loc[n])
            if v is not None:
                interest = abs(v)
                break
    if interest is None:
        return None
    debt_series = None
    for n in ["Total Debt", "Long Term Debt", "Long Term Debt And Capital Lease Obligation", "Short Long Term Debt"]:
        if n in balance.index:
            s = _to_numeric_series(balance.loc[n]).dropna()
            if not s.empty:
                debt_series = s.astype(float)
                break
    if debt_series is None or debt_series.empty:
        return None
    avg_debt = float(debt_series.iloc[:2].mean()) if len(debt_series) >= 2 else float(debt_series.iloc[0])
    if avg_debt <= 0:
        return None
    return _bound(interest / avg_debt, 0.0, 0.20)


def _get_market_cap(t, info):
    try:
        mc = _finite_or_none((info or {}).get("marketCap"))
        if mc is not None:
            return mc
    except Exception:
        pass
    try:
        hist = t.history(period="1d")
        if hist is not None and not hist.empty:
            price = _as_float(hist["Close"].iloc[-1])
            sh = t.get_shares_full(start="2000-01-01")
            if sh is not None and not sh.empty:
                for col in ["Shares Outstanding", "Basic Shares Outstanding", "Basic Average Shares"]:
                    if col in sh.columns:
                        shares = _as_float(sh[col].iloc[-1])
                        if np.isfinite(price) and np.isfinite(shares):
                            return price * shares
    except Exception:
        return None
    return None


def _get_beta(info):
    try:
        for k in ("beta", "beta3Year", "beta5Year"):
            v = _finite_or_none((info or {}).get(k))
            if v is not None:
                return v
    except Exception:
        pass
    return None


def calcular_wacc(t, info, income, balance, rf, mrp=0.055):
    E = _get_market_cap(t, info)
    D = None
    if balance is not None and not balance.empty and "Total Debt" in balance.index:
        s = _to_numeric_series(balance.loc["Total Debt"]).dropna()
        if not s.empty:
            D = _finite_or_none(s.iloc[0])
    if D is None:
        D = 0.0
    beta = _get_beta(info)
    kd = _compute_kd(income, balance)
    tax = _compute_tax_rate(income)
    notes = []
    if not np.isfinite(_as_float(rf)):
        rf, notes = 0.04, notes + ["RF ^TNX no disponible; 4.0% por defecto"]
    if not np.isfinite(_as_float(beta)):
        beta, notes = 1.0, notes + ["β no disponible; 1.0 por defecto"]
    if not np.isfinite(_as_float(kd)):
        kd, notes = 0.06, notes + ["Kd no disponible; 6.0% por defecto"]
    if not np.isfinite(_as_float(tax)):
        tax, notes = 0.25, notes + ["T no disponible; 25% por defecto"]
    if not np.isfinite(_as_float(E)):
        return np.nan, "Sin Market Cap (no numérico)"
    E = _bound(E, 0.0, None)
    D = _bound(D, 0.0, None)
    beta = _bound(beta, -5.0, 5.0)
    rf = _bound(rf, 0.0, 0.20)
    kd = _bound(kd, 0.0, 0.30)
    tax = _bound(tax, 0.0, 0.50)
    V = E + D if np.isfinite(E) and np.isfinite(D) else np.nan
    if not np.isfinite(V) or V <= 0:
        return np.nan, "E+D inválido"
    ke = rf + beta * mrp
    wacc = (E / V) * ke + (D / V) * kd * (1.0 - tax)
    return float(wacc), "; ".join(notes)


def _safe(series, key):
    try:
        return _as_float(series.get(key, np.nan))
    except Exception:
        return np.nan


# Etiquetas actuales de Yahoo (yfinance >= 1.16 renombro varias filas que el notebook
# usaba con el nombre viejo). Los fallbacks preservan la formula original.
EQUITY_ROWS = ["Total Stockholder Equity", "Stockholders Equity", "Common Stock Equity", "Total Equity Gross Minority Interest"]
EBT_ROWS = ["Income Before Tax", "Pretax Income", "Earnings Before Tax", "Income Before Tax (EBT)"]
TAX_ROWS = ["Income Tax Expense", "Tax Provision", "Provision for Income Taxes", "Income Tax Expense Benefit"]


def _first_row(df, names, col):
    for n in names:
        if df is not None and n in df.index:
            return _as_float(df.loc[n, col])
    return np.nan


def calcular_roic(income, balance):
    if income is None or getattr(income, "empty", True) or balance is None or getattr(balance, "empty", True):
        return np.nan, "sin datos suficientes"
    icols = list(income.columns)[:2] if len(income.columns) >= 2 else list(income.columns)
    bcols = list(balance.columns)[:2] if len(balance.columns) >= 2 else list(balance.columns)
    if not icols or not bcols:
        return np.nan, "sin periodos suficientes"
    if "Ebit" in income.index:
        ebit = _safe(income.loc["Ebit"], icols[0])
    elif "Operating Income" in income.index:
        ebit = _safe(income.loc["Operating Income"], icols[0])
    else:
        ebit = np.nan
    income_bt = _first_row(income, EBT_ROWS, icols[0])
    tax_exp = _first_row(income, TAX_ROWS, icols[0])
    try:
        eff_tax = np.nan if (pd.isna(income_bt) or income_bt == 0 or pd.isna(tax_exp)) else tax_exp / income_bt
        eff_tax = _bound(eff_tax, 0.0, 0.35)
    except Exception:
        eff_tax = np.nan
    if np.isnan(eff_tax):
        eff_tax = 0.25
    nopat = np.nan if np.isnan(ebit) else float(ebit) * (1 - eff_tax)

    def invested_cap_at(col):
        total_debt = 0.0
        for k in ["Total Debt", "Short Long Term Debt", "Long Term Debt", "Short Term Debt", "Current Debt", "Long Term Debt Noncurrent"]:
            if k in balance.index:
                val = _as_float(balance.loc[k, col])
                if np.isfinite(val):
                    total_debt += val
        equity = _first_row(balance, EQUITY_ROWS, col)
        equity = 0.0 if not np.isfinite(equity) else equity
        cash = _as_float(balance.loc["Cash And Cash Equivalents", col]) if "Cash And Cash Equivalents" in balance.index else np.nan
        cash = 0.0 if not np.isfinite(cash) else cash
        val = total_debt + equity - cash
        return max(0.0, val) if np.isfinite(val) else np.nan

    ic_vals = [v for v in (invested_cap_at(c) for c in bcols) if np.isfinite(v)]
    ic_avg = np.nan if len(ic_vals) == 0 else float(np.mean(ic_vals))
    roic = np.nan
    if np.isfinite(ic_avg) and ic_avg != 0 and np.isfinite(nopat):
        roic = float(nopat) / float(ic_avg)
    return roic, ("" if np.isfinite(roic) else "ROIC no estimable")


def roe_quarterly_std(q_is, q_bs, max_q=8):
    if q_is is None or getattr(q_is, "empty", True) or q_bs is None or getattr(q_bs, "empty", True):
        return np.nan
    cols = list(q_is.columns)[:max_q]
    if not cols:
        return np.nan
    roes = []
    for c in cols:
        try:
            ni = _as_float(q_is.loc["Net Income", c]) if "Net Income" in q_is.index else np.nan
            eq = _first_row(q_bs, EQUITY_ROWS, c) if c in q_bs.columns else np.nan
            if np.isfinite(ni) and np.isfinite(eq) and eq != 0:
                roes.append(float(ni) / float(eq))
        except Exception:
            continue
    if len(roes) < 2:
        return np.nan
    return float(np.std(roes, ddof=1))


# ---------------- fetch por ticker ----------------
def _aliases(ticker):
    out = [ticker]
    if "." in ticker:
        out.append(ticker.replace(".", "-"))
    if "-" in ticker and ticker != "^TNX":
        out.append(ticker.replace("-", "."))
    return out


def fetch_one(ticker, rf, tries=3, yahoo_alias=None):
    """Devuelve dict con metricas crudas (None = sin dato) + nombre + notas."""
    import yfinance as yf

    cands = [yahoo_alias] + [c for c in _aliases(ticker) if c != yahoo_alias] if yahoo_alias else _aliases(ticker)
    last_err = None
    for attempt in range(tries):
        try:
            info, t_used, yahoo_tk = None, None, ticker
            for cand in cands:
                t = yf.Ticker(cand)
                try:
                    inf = t.info or {}
                except Exception:
                    inf = {}
                # info util = trae precio o market cap (si viene vacio, probar alias)
                if inf.get("regularMarketPrice") is not None or inf.get("marketCap") is not None or inf.get("quoteType"):
                    info, t_used, yahoo_tk = inf, t, cand
                    break
                if info is None:
                    info, t_used, yahoo_tk = inf, t, cand
            t = t_used
            try:
                fin = t.financials
            except Exception:
                fin = None
            try:
                bal = t.balance_sheet
            except Exception:
                bal = None
            try:
                qfin = t.quarterly_financials
            except Exception:
                qfin = None
            try:
                qbal = t.quarterly_balance_sheet
            except Exception:
                qbal = None
            row = {"ticker": ticker, "yahoo_ticker": yahoo_tk if yahoo_tk != ticker else None}
            for nombre, clave in BASE_FIELDS.items():
                row[nombre] = clean((info or {}).get(clave))
            wacc, wnote = calcular_wacc(t, info, fin, bal, rf)
            roic, rnote = calcular_roic(fin, bal)
            row["WACC"] = clean(wacc)
            row["ROIC"] = clean(roic)
            row["wacc_note"] = wnote or None
            row["roic_note"] = rnote or None
            row["ROEvar"] = clean(roe_quarterly_std(qfin, qbal))
            nm = (info or {}).get("longName") or (info or {}).get("shortName") or (info or {}).get("name")
            row["name"] = nm if isinstance(nm, str) and nm.strip() else None
            ctry = (info or {}).get("country")
            row["country"] = ctry if isinstance(ctry, str) and ctry.strip() else None
            row["error"] = None
            return row
        except Exception as e:  # pragma: no cover - reintentos de red
            last_err = f"{type(e).__name__}: {e}"
            time.sleep(2 * (attempt + 1) + random.random())
    row = {"ticker": ticker, "yahoo_ticker": None, "name": None, "error": last_err, "country": None,
           "WACC": None, "ROIC": None, "ROEvar": None, "wacc_note": None, "roic_note": None}
    for nombre in BASE_FIELDS:
        row[nombre] = None
    return row


# ---------------- scoring por grupo (port del notebook) ----------------
def score_group(rows):
    """rows: lista de dicts crudos. Devuelve ranking con composite, rank, scores 0-1 e imputaciones."""
    df = pd.DataFrame(rows)
    for c in list(WEIGHTS):
        if c not in df.columns:
            df[c] = np.nan
        df[c] = pd.to_numeric(df[c], errors="coerce")
    imputed = pd.DataFrame(False, index=df.index, columns=list(WEIGHTS))
    # Roic/WACC crudo = ROIC/WACC con winsorizacion (igual que el notebook)
    roic = pd.to_numeric(df["ROIC"], errors="coerce") if "ROIC" in df.columns else pd.Series(np.nan, index=df.index)
    wacc = pd.to_numeric(df["WACC"], errors="coerce") if "WACC" in df.columns else pd.Series(np.nan, index=df.index)
    ratio = (roic / wacc).replace([np.inf, -np.inf], np.nan)
    finite = ratio[np.isfinite(ratio)]
    p95 = float(np.nanpercentile(finite, 95)) if len(finite) > 0 else np.nan
    if np.isnan(p95) or p95 <= 0:
        p95 = 5.0
    ratio = ratio.clip(lower=0.0, upper=p95)
    raw_ratio = ratio.copy()
    # imputaciones (igual que el notebook)
    vals = {}
    for col in BASE_FIELDS:
        media = df[col].mean(skipna=True)
        imputed[col] = df[col].isna()
        vals[col] = df[col].fillna(media)
    med_var = float(np.nanmedian(pd.to_numeric(df["ROEvar"], errors="coerce"))) if "ROEvar" in df.columns else np.nan
    if not np.isfinite(med_var):
        med_var = 0.0
    imputed["ROEvar"] = df["ROEvar"].isna() if "ROEvar" in df.columns else True
    vals["ROEvar"] = pd.to_numeric(df["ROEvar"], errors="coerce").fillna(med_var) if "ROEvar" in df.columns else pd.Series(med_var, index=df.index)
    med = float(np.nanmedian(ratio)) if np.isfinite(ratio).any() else 1.0
    imputed["Roic/WACC"] = raw_ratio.isna()
    vals["Roic/WACC"] = ratio.fillna(med)
    valores = pd.DataFrame(vals, index=df.index)
    # min-max robusto + direccion
    col_max = valores.max()
    col_min = valores.min()
    denom = (col_max - col_min).replace(0, np.nan)
    norm = (valores - col_min) / denom
    norm = norm.fillna(0.0)
    for col in LOWER_IS_BETTER:
        norm[col] = 1 - norm[col]
    comp = sum(norm[c] * w for c, w in WEIGHTS.items())
    order = comp.sort_values(ascending=False).index.tolist()
    # sin datos en NINGUNA metrica -> no rankea (no se inventa score)
    raw_cols = list(BASE_FIELDS) + ["ROEvar"]
    no_data = df[raw_cols].isna().all(axis=1) & raw_ratio.isna()
    ranked = [i for i in order if not no_data.loc[i]]
    rank_of = {i: r + 1 for r, i in enumerate(ranked)}
    out = []
    for i in order:
        r = df.loc[i]
        miss = [c for c in list(WEIGHTS) if (raw_ratio.isna().loc[i] if c == "Roic/WACC" else pd.isna(r[c]))]
        ctry = r.get("country")
        ctry = None if ctry is None or (isinstance(ctry, float) and pd.isna(ctry)) else str(ctry)
        entry = {
            "ticker": r["ticker"],
            "name": None if pd.isna(r.get("name")) else r.get("name"),
            "country": ctry,
            "region": to_region(ctry),
            "composite": clean(comp.loc[i]) if not no_data.loc[i] else None,
            "rank": rank_of.get(i),
            "unranked": bool(no_data.loc[i]),
            "lowCoverage": bool(len(miss) >= 6 and not no_data.loc[i]),
            "raw": {c: (clean(raw_ratio.loc[i]) if c == "Roic/WACC" else clean(r[c])) for c in WEIGHTS},
            "raw_wacc": clean(r.get("WACC")),
            "raw_roic": clean(r.get("ROIC")),
            "scores": {c: clean(norm.loc[i, c]) for c in WEIGHTS},
            "imputed": {c: bool(imputed.loc[i, c]) for c in WEIGHTS},
            "missing": miss,
            "notes": "; ".join(x for x in [r.get("wacc_note"), r.get("roic_note"), r.get("error")] if isinstance(x, str) and x) or None,
        }
        out.append(entry)
    by_region = {}
    for e in out:
        rg = e["region"]
        d = by_region.setdefault(rg, {"n": 0, "ranked": 0})
        d["n"] += 1
        if not e["unranked"]:
            d["ranked"] += 1
    stats = {
        "n": len(out),
        "ranked": len(ranked),
        "unranked": len(out) - len(ranked),
        "roic_wacc_cap_p95": clean(p95),
        "group_means": {c: clean(vals[c].mean()) for c in WEIGHTS},
        "byRegion": by_region,
    }
    return out, stats


# ---------------- main ----------------
def main():
    import yfinance as yf

    workers = 6
    only_groups = None
    args = sys.argv[1:]
    i = 0
    while i < len(args):
        if args[i] == "--workers" and i + 1 < len(args):
            workers = int(args[i + 1])
            i += 2
        elif args[i] == "--groups" and i + 1 < len(args):
            only_groups = set(args[i + 1].split(","))
            i += 2
        else:
            print(f"arg desconocido: {args[i]}", file=sys.stderr)
            sys.exit(2)
    cfg = json.load(open(GROUPS_PATH))
    groups = cfg["groups"]
    if only_groups:
        groups = {k: v for k, v in groups.items() if k in only_groups}
        if not groups:
            print("ningun grupo matchea --groups", file=sys.stderr)
            sys.exit(2)

    def members(g):
        seen, out = set(), []
        for t in g.get("tickers", []) + g.get("added_dashboard", []) + g.get("added_peers", []):
            if t not in seen:
                seen.add(t)
                out.append(t)
        return out

    # cobertura: cada ticker del tablero tiene que estar en >=1 grupo
    vsum = json.load(open(VSUM_PATH))
    dash = vsum["tickers"]
    union = set(t for g in cfg["groups"].values() for t in members(g))
    missing_cov = [t for t in dash if t not in union]
    if missing_cov:
        print(f"!! tickers del tablero sin grupo de pares: {missing_cov}", file=sys.stderr)
        sys.exit(1)

    all_tickers = sorted({t for g in groups.values() for t in members(g)})
    print(f"== peer_scores: {len(groups)} grupos, {len(all_tickers)} tickers, {workers} workers")
    try:
        tnx = yf.Ticker("^TNX").history(period="5d", interval="1d")
        rf = float(tnx["Close"].iloc[-1]) / 100.0 if tnx is not None and not tnx.empty else None
        rf = rf if rf is not None and math.isfinite(rf) else None
    except Exception as e:
        print(f"!! ^TNX fallo ({e}); RF 4% por defecto")
        rf = None
    print(f"   risk-free ^TNX: {rf * 100:.2f}%" if rf else "   risk-free: 4.00% (defecto)")

    rows = {}
    t0 = time.time()
    yaliases = cfg.get("yahoo_aliases", {})
    with concurrent.futures.ThreadPoolExecutor(max_workers=workers) as ex:
        futs = {ex.submit(fetch_one, t, rf, 3, yaliases.get(t)): t for t in all_tickers}
        done = 0
        for fut in concurrent.futures.as_completed(futs):
            t = futs[fut]
            try:
                rows[t] = fut.result()
            except Exception as e:  # pragma: no cover
                rows[t] = {"ticker": t, "error": f"{type(e).__name__}: {e}", "name": None, "country": None,
                           "WACC": None, "ROIC": None, "ROEvar": None,
                           **{k: None for k in BASE_FIELDS}}
            done += 1
            if done % 20 == 0 or done == len(all_tickers):
                print(f"   fetch {done}/{len(all_tickers)} ({time.time() - t0:.0f}s)")
    fails = [t for t, r in rows.items() if r.get("error")]
    print(f"   fetch errors: {len(fails)}{': ' + ', '.join(fails) if fails else ''}")

    out_groups = {}
    for gid, g in groups.items():
        ranking, stats = score_group([rows[t] for t in members(g)])
        names = {e["ticker"]: e["name"] for e in ranking if e["name"]}
        out_groups[gid] = {
            "name": g["name"],
            "notebook": g.get("notebook"),
            "notes": g.get("notes"),
            "tickers": members(g),
            "stats": stats,
            "names": names,
            "ranking": ranking,
        }
        un = [e["ticker"] for e in ranking if e["unranked"]]
        print(f"   {gid}: {stats['ranked']}/{stats['n']} rankeados" + (f" (sin datos: {', '.join(un)})" if un else ""))

    companies = {}
    for t in dash:
        gs = [gid for gid, g in cfg["groups"].items() if t in members(g)]
        companies[t] = {"groups": gs, "primary": cfg.get("primary", {}).get(t, gs[0] if gs else None)}
    # peers no-tablero tambien mapeados (para navegacion completa)
    for t in sorted(union - set(dash)):
        gs = [gid for gid, g in cfg["groups"].items() if t in members(g)]
        companies[t] = {"groups": gs, "primary": gs[0] if gs else None, "dashboard": False}

    countries = {t: rows[t].get("country") for t in sorted(rows)}
    regions = {t: to_region(rows[t].get("country")) for t in sorted(rows)}
    now = dt.datetime.now(dt.timezone.utc)
    payload = {
        "generatedAt": now.strftime("%Y-%m-%dT%H:%M:%SZ"),
        "asOf": now.strftime("%Y-%m-%d"),
        "source": "Yahoo Finance via yfinance (info + estados anuales/trimestrales + ^TNX)",
        "methodology": {
            "model": "Indice compuesto calibrado de 8 metricas (nota objetivo_y_metodologia_del_modelo.ipynb)",
            "weights": WEIGHTS,
            "lowerIsBetter": list(LOWER_IS_BETTER),
            "normalization": "min-max por grupo; denominador 0 -> 0. P/E, Debt to Equity y ROEvar se invierten (1-x).",
            "missing": "Metricas base: media del grupo. ROEvar: mediana del grupo. Roic/WACC: acotado a [0, p95] + mediana del grupo. Ticker sin NINGUN dato crudo: no rankea (composite null). Ticker con <=2 datos (lowCoverage, ej. ETFs): rankea igual que el notebook pero marcado 'pocos datos'.",
            "metrics": {
                "Market Cap": "info.marketCap", "P/E": "info.trailingPE", "EPS": "info.trailingEps",
                "EPS Growth": "info.earningsQuarterlyGrowth", "Debt to Equity": "info.debtToEquity",
                "ROE": "info.returnOnEquity", "ROEvar": "desvio std del ROE trimestral (8 trim.)",
                "Roic/WACC": "ROIC (NOPAT/capital invertido prom.) / WACC (CAPM, MRP 5.5%, RF ^TNX)",
            },
            "countryField": "info.country (yfinance) por ticker; region = agrupacion para el filtro 'Por pais'.",
            "regions": REGION_ORDER,
            "regionMapping": {
                "USA": ["United States"],
                "Argentina": ["Argentina"],
                "Brasil": ["Brazil"],
                "China": ["China"],
                "Corea": ["South Korea"],
                "Europa": sorted(EUROPE_COUNTRIES),
                "Otros": "todo lo demas (Canada, Mexico, Uruguay, Taiwan, Japon, etc.) + sin dato (ETFs, tickers muertos)",
            },
        },
        "riskFree": rf,
        "countries": countries,
        "regions": regions,
        "groups": out_groups,
        "companies": companies,
    }
    txt = json.dumps(payload, indent=1)
    if "NaN" in txt or "Infinity" in txt:
        print("!! el JSON contiene NaN/Infinity", file=sys.stderr)
        sys.exit(1)
    json.dump(payload, open(OUT_PATH, "w"), indent=1)
    print(f"== escrito {OUT_PATH} ({len(txt) // 1024} KB) en {time.time() - t0:.0f}s")


if __name__ == "__main__":
    main()
