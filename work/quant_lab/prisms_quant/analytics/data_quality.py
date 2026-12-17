"""Data-quality report for an OHLCV universe — what a researcher should check before trusting a backtest."""
from __future__ import annotations

import numpy as np
import pandas as pd


def quality_report(df: pd.DataFrame) -> dict:
    rows = []
    for sym, g in df.groupby("symbol"):
        g = g.sort_values("timestamp")
        ts = g["timestamp"]
        bdays = pd.bdate_range(ts.iloc[0], ts.iloc[-1])
        missing = len(bdays.difference(pd.DatetimeIndex(ts)))
        gaps = ts.diff().dt.days.fillna(0)
        r = g["close"].pct_change().dropna()
        med = r.rolling(63, min_periods=20).median()
        mad = (r - med).abs().rolling(63, min_periods=20).median() * 1.4826
        z = ((r - med) / mad.replace(0, np.nan)).abs()
        bad_ohlc = int(((g["high"] < g[["open", "close"]].max(axis=1) - 1e-9) |
                        (g["low"] > g[["open", "close"]].min(axis=1) + 1e-9) | (g["low"] > g["high"])).sum())
        rows.append({
            "symbol": sym, "bars": int(len(g)), "first": str(ts.iloc[0].date()), "last": str(ts.iloc[-1].date()),
            "missing_bdays": int(missing), "missing_pct": float(missing / max(len(bdays), 1)),
            "max_gap_days": int(gaps.max()), "zero_volume": int((g["volume"] <= 0).sum()),
            "outliers": int((z > 8).sum()), "ohlc_violations": bad_ohlc,
            "nonpositive_prices": int((g["close"] <= 0).sum()),
            "last_close": float(g["close"].iloc[-1]),
            "ann_return": float((1 + r).prod() ** (252 / max(len(r), 1)) - 1) if len(r) else None,
            "ann_vol": float(r.std() * np.sqrt(252)) if len(r) > 2 else None,
        })
    tab = pd.DataFrame(rows)
    issues = []
    for _, x in tab.iterrows():
        if x["missing_pct"] > 0.02:
            issues.append({"symbol": x["symbol"], "severity": "warn", "issue": f"{x['missing_pct']:.1%} business days missing"})
        if x["max_gap_days"] > 7:
            issues.append({"symbol": x["symbol"], "severity": "warn", "issue": f"{x['max_gap_days']}-day gap (suspension/delisting?)"})
        if x["outliers"]:
            issues.append({"symbol": x["symbol"], "severity": "warn", "issue": f"{x['outliers']} return outliers (>8 MAD) — check splits/bad ticks"})
        if x["ohlc_violations"]:
            issues.append({"symbol": x["symbol"], "severity": "error", "issue": f"{x['ohlc_violations']} OHLC inconsistencies"})
        if x["nonpositive_prices"]:
            issues.append({"symbol": x["symbol"], "severity": "error", "issue": "non-positive prices"})
    wide = df.pivot_table(index="timestamp", columns="symbol", values="close").sort_index()
    rets = wide.pct_change(fill_method=None)
    corr = rets.corr().round(3)
    score = 100 - min(100, 10 * sum(i["severity"] == "error" for i in issues) + 3 * sum(i["severity"] == "warn" for i in issues))
    return {"symbols": rows, "issues": issues, "score": int(score),
            "correlation": {"labels": list(corr.columns), "values": corr.fillna(0).to_numpy().tolist()},
            "universe": {"symbols": int(tab.shape[0]), "bars": int(tab["bars"].sum()) if len(tab) else 0,
                         "start": str(df["timestamp"].min().date()), "end": str(df["timestamp"].max().date())}}
