"""Single-backtest tear sheet (JSON-ready) — the data behind the dashboard's Backtest module."""
from __future__ import annotations

import numpy as np
import pandas as pd

from ..engine import metrics as M
from ..engine.backtester import Backtester, BacktestResult

MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]


def _r(x, n=2):
    return np.round(np.asarray(x, dtype=float), n).tolist()


def top_drawdowns(equity: pd.Series, n: int = 5) -> list[dict]:
    dd = equity / equity.cummax() - 1
    out, used = [], pd.Series(False, index=dd.index)
    for _ in range(n):
        cand = dd[~used]
        if cand.empty or cand.min() >= -1e-6:
            break
        trough = cand.idxmin()
        peak = equity.loc[:trough].idxmax()
        after = equity.loc[trough:]
        rec = after[after >= equity.loc[peak]]
        recovery = rec.index[0] if len(rec) else None
        end = recovery or dd.index[-1]
        used.loc[peak:end] = True
        out.append({"peak": str(peak.date()), "trough": str(trough.date()),
                    "recovery": str(recovery.date()) if recovery is not None else None,
                    "depth": float(dd.loc[trough]),
                    "days_to_trough": int((trough - peak).days),
                    "days_total": int((end - peak).days), "recovered": recovery is not None})
    return out


def tearsheet(res: BacktestResult, bt: Backtester) -> dict:
    eq, r = res.equity, res.returns
    bench_eq = bt.benchmark_equity.reindex(eq.index)
    dd = eq / eq.cummax() - 1
    bdd = bench_eq / bench_eq.cummax() - 1
    ppy = M.periods_per_year(r.index)
    win = 126
    roll_sr = r.rolling(win).mean() / r.rolling(win).std() * np.sqrt(ppy)
    roll_vol = r.rolling(63).std() * np.sqrt(ppy)
    roll_beta = r.rolling(win).cov(bt.benchmark_returns) / bt.benchmark_returns.rolling(win).var()

    monthly = (1 + r).resample("ME").prod() - 1
    years = sorted(set(monthly.index.year))
    mtab = [[None] * 12 for _ in years]
    for ts, v in monthly.items():
        mtab[years.index(ts.year)][ts.month - 1] = float(v)
    yearly = (1 + r).groupby(r.index.year).prod() - 1
    byearly = (1 + bt.benchmark_returns).groupby(bt.benchmark_returns.index.year).prod() - 1

    hist, edges = np.histogram(r.iloc[1:] * 100, bins=60)
    w = res.weights
    gross = w.abs().sum(axis=1) * len(w.columns) if False else w.abs().sum(axis=1)
    net = w.sum(axis=1)
    avg_w = w.mean().sort_values(ascending=False)
    contrib = (w * bt.asset_returns.reindex(w.index)).sum().sort_values(ascending=False)

    dates = [d.strftime("%Y-%m-%d") for d in eq.index]
    return {
        "parameters": res.parameters,
        "stats": res.stats,
        "benchmark_stats": {k: v for k, v in M.summary(bench_eq.dropna()).items()},
        "benchmark_name": bt.benchmark_name,
        "oos_start": str(bt.oos_start.date()) if bt.oos_start is not None else None,
        "dates": dates,
        "equity": _r(eq), "benchmark": _r(bench_eq),
        "drawdown": _r(dd, 4), "benchmark_drawdown": _r(bdd, 4),
        "rolling_sharpe": [None if not np.isfinite(v) else round(float(v), 3) for v in roll_sr],
        "rolling_vol": [None if not np.isfinite(v) else round(float(v), 4) for v in roll_vol],
        "rolling_beta": [None if not np.isfinite(v) else round(float(v), 3) for v in roll_beta],
        "gross_exposure": _r(gross, 3), "net_exposure": _r(net, 3),
        "monthly": {"years": years, "months": MONTHS, "values": mtab},
        "yearly": [{"year": int(y), "strategy": float(v), "benchmark": float(byearly.get(y, np.nan))}
                   for y, v in yearly.items()],
        "histogram": {"counts": hist.tolist(), "edges": _r(edges, 3)},
        "drawdowns": top_drawdowns(eq),
        "assets": [{"symbol": s, "avg_weight": float(avg_w[s]), "pnl_contribution": float(contrib.get(s, 0)),
                    "last_weight": float(w[s].iloc[-1])} for s in avg_w.index],
        "runtime_s": res.runtime_s,
    }
