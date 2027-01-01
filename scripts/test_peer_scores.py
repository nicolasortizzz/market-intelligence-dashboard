#!/usr/bin/env python3
"""Chequea que peer_scores.json sea autoconsistente con la metodologia.

1) 'Todos' reproduce el composite guardado: reconstruye las filas crudas desde
   el JSON (raw base + ROEvar + ROIC/WACC via raw_roic/raw_wacc) y re-corre
   score_group(); el composite, rank y stats tienen que matchear lo guardado.
   Esto tambien valida que el front puede recalcular client-side con los mismos
   crudos (el filtro por pais usa raw_roic/raw_wacc, no el ratio ya acotado).
2) El filtro por region corre sobre cada grupo: subconjunto USA (si existe) y
   un subconjunto chico (<3) rankean sin error y con ranks secuenciales.

Uso: python scripts/test_peer_scores.py [--verbose]
Exit 1 si algo no matchea.
"""
import json
import os
import sys

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
sys.path.insert(0, os.path.join(ROOT, "scripts"))
from fetch_peer_scores import BASE_FIELDS, score_group, to_region  # noqa: E402

PATH = os.path.join(ROOT, "data", "peer_scores.json")
EPS = 1e-9


def rows_from_ranking(ranking):
    rows = []
    for e in ranking:
        r = {"ticker": e["ticker"], "name": e.get("name"), "country": e.get("country"),
             "WACC": e.get("raw_wacc"), "ROIC": e.get("raw_roic"),
             "ROEvar": (e.get("raw") or {}).get("ROEvar")}
        for m in BASE_FIELDS:
            r[m] = (e.get("raw") or {}).get(m)
        rows.append(r)
    return rows


def main():
    verbose = "--verbose" in sys.argv
    d = json.load(open(PATH))
    fails = []
    n_groups = 0
    for gid, g in d["groups"].items():
        n_groups += 1
        ranking, stats = score_group(rows_from_ranking(g["ranking"]))
        by_tk = {e["ticker"]: e for e in ranking}
        for e in g["ranking"]:
            r = by_tk.get(e["ticker"])
            if r is None:
                fails.append(f"{gid} {e['ticker']}: falta en el recalculo")
                continue
            c0, c1 = e.get("composite"), r.get("composite")
            if (c0 is None) != (c1 is None) or (c0 is not None and abs(c0 - c1) > EPS):
                fails.append(f"{gid} {e['ticker']}: composite {c0} != recalculado {c1}")
            if e.get("rank") != r.get("rank") or bool(e.get("unranked")) != bool(r.get("unranked")):
                fails.append(f"{gid} {e['ticker']}: rank {e.get('rank')}/{e.get('unranked')} != {r.get('rank')}/{r.get('unranked')}")
            if e.get("country") != r.get("country") or e.get("region") != r.get("region"):
                fails.append(f"{gid} {e['ticker']}: pais/region cambio en el recalculo")
        p0, p1 = (g["stats"] or {}).get("roic_wacc_cap_p95"), (stats or {}).get("roic_wacc_cap_p95")
        if p0 is not None and p1 is not None and abs(p0 - p1) > 1e-6:
            fails.append(f"{gid}: p95 {p0} != recalculado {p1}")
        if verbose:
            print(f"  ok {gid}: {stats['ranked']}/{stats['n']} rankeados, p95={p1}")
        # filtro por region: USA si hay, si no la primera region con tickers
        rows = rows_from_ranking(g["ranking"])
        regs = {}
        for r in rows:
            regs.setdefault(to_region(r.get("country")), []).append(r)
        demo = "USA" if "USA" in regs else sorted(regs)[0]
        sub, st = score_group(regs[demo])
        ranks = [e["rank"] for e in sub if e["rank"]]
        if ranks != sorted(ranks) or ranks != list(range(1, len(ranks) + 1)):
            fails.append(f"{gid} region {demo}: ranks no secuenciales {ranks}")
        tiny = [rg for rg, rr in regs.items() if len([x for x in rr]) < 3]
        if tiny:
            sub2, st2 = score_group(regs[tiny[0]])
            if st2["ranked"] >= 3:
                fails.append(f"{gid} region {tiny[0]}: esperaba <3 rankeados")
    # top-level countries/regions cubren todos los tickers rankeados
    union = {e["ticker"] for g in d["groups"].values() for e in g["ranking"]}
    miss_c = union - set((d.get("countries") or {}))
    miss_r = union - set((d.get("regions") or {}))
    if miss_c:
        fails.append(f"countries sin cubrir: {sorted(miss_c)[:8]}")
    if miss_r:
        fails.append(f"regions sin cubrir: {sorted(miss_r)[:8]}")
    if fails:
        print(f"!! test_peer_scores FALLO ({len(fails)}):")
        for f in fails[:30]:
            print("   -", f)
        sys.exit(1)
    print(f"== test_peer_scores paso ({n_groups} grupos, Todos reproduce composite exacto)")


if __name__ == "__main__":
    main()
