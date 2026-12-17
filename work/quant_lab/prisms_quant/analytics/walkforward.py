"""Walk-forward optimisation: re-optimise on a rolling train window, trade the winner on the
following test window, stitch the test windows into one genuinely out-of-sample equity curve."""
from __future__ import annotations

import itertools

import numpy as np
import pandas as pd

from ..engine import metrics as M
from ..engine.backtester import Backtester


def walk_forward(strategy_cls, data, param_grid: dict, train_months: int = 24, test_months: int = 6,
                 start: str = "2020-01-01", end: str | None = None, objective: str = "sharpe",
                 anchored: bool = False, initial_capital: float = 100_000, cost_bps: float = 5.0) -> dict:
    full = Backtester(data, start=start, end=end, oos_fraction=0, initial_capital=initial_capital, cost_bps=cost_bps)
    idx = full.window_index
    combos = [dict(zip(param_grid, v)) for v in itertools.product(*param_grid.values())]
    windows, oos_parts = [], []
    t0 = idx[0]
    test_start = t0 + pd.DateOffset(months=train_months)
    while test_start < idx[-1]:
        test_end = min(test_start + pd.DateOffset(months=test_months) - pd.Timedelta(days=1), idx[-1])
        train_start = t0 if anchored else test_start - pd.DateOffset(months=train_months)
        train_end = test_start - pd.Timedelta(days=1)
        bt_train = Backtester(data, start=train_start, end=train_end, oos_fraction=0, cost_bps=cost_bps)
        scores = []
        for p in combos:
            try:
                st = bt_train.run(strategy_cls(**p)).stats
                scores.append((st.get(objective) if st.get(objective) is not None else -np.inf, p))
            except Exception:  # noqa: BLE001
                scores.append((-np.inf, p))
        best_score, best = max(scores, key=lambda x: x[0])
        bt_test = Backtester(data, start=test_start, end=test_end, oos_fraction=0, cost_bps=cost_bps)
        tr = bt_test.run(strategy_cls(**best))
        oos_parts.append(tr.returns)
        windows.append({"train": [str(train_start.date()), str(train_end.date())],
                        "test": [str(test_start.date()), str(test_end.date())],
                        "params": best, "train_score": float(best_score),
                        "test_sharpe": tr.stats.get("sharpe"), "test_return": tr.stats.get("total_return"),
                        "test_drawdown": tr.stats.get("drawdown")})
        test_start = test_end + pd.Timedelta(days=1)
    if not oos_parts:
        raise ValueError("Window too short for the chosen train/test lengths")
    oos = pd.concat(oos_parts)
    oos = oos[~oos.index.duplicated()]
    eq = initial_capital * (1 + oos).cumprod()
    bench = full.benchmark_returns.reindex(oos.index).fillna(0)
    bench_eq = initial_capital * (1 + bench).cumprod()
    # static comparison: best params chosen with hindsight on the whole window
    static = max(((full.run(strategy_cls(**p)).stats.get(objective) or -np.inf, p) for p in combos), key=lambda x: x[0])
    static_res = Backtester(data, start=oos.index[0], end=oos.index[-1], oos_fraction=0, cost_bps=cost_bps).run(
        strategy_cls(**static[1]))
    stats = M.summary(eq, oos)
    efficiency = [w["test_sharpe"] / w["train_score"] for w in windows
                  if w["test_sharpe"] is not None and w["train_score"] not in (0, -np.inf)]
    return {
        "windows": windows,
        "dates": [d.strftime("%Y-%m-%d") for d in eq.index],
        "equity": np.round(eq.to_numpy(), 2).tolist(),
        "benchmark": np.round(bench_eq.to_numpy(), 2).tolist(),
        "hindsight": np.round(static_res.equity.to_numpy(), 2).tolist(),
        "hindsight_params": static[1],
        "stats": stats, "hindsight_stats": static_res.stats,
        "benchmark_stats": M.summary(bench_eq, bench),
        "walk_forward_efficiency": float(np.median(efficiency)) if efficiency and objective == "sharpe" else None,
        "param_names": list(param_grid),
        "n_combos": len(combos),
    }
