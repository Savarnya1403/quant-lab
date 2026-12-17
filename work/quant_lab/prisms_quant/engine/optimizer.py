"""Grid-search optimiser that streams progress to the PRISMS Quant Lab dashboard.

    opt = GridSearchOptimizer(MomentumBandStrategy, data,
                              param_grid={"months": [6, 12, 18, 24, 30, 36],
                                          "std_period": [1, 1.5, 2, 2.5, 3]})
    res = opt.run()          # 30 backtests; dashboard updates live after each one
    res.best                 # best run by the objective (default: max Sharpe)
    res.matrix("sharpe")     # 5 x 6 DataFrame (rows = std_period asc, cols = months)
"""
from __future__ import annotations

import hashlib
import itertools
import json
import operator
import platform
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Callable

import numpy as np
import pandas as pd

from ..paths import STATE_PATH
from .. import state_io
from .backtester import Backtester, BacktestResult
from .base_strategy import STRATEGIES, BaseStrategy
from . import metrics as M
from .metrics import METRIC_LABELS

DEFAULT_GRID: dict[str, list] = {
    "months": [6, 12, 18, 24, 30, 36],
    "std_period": [1, 1.5, 2, 2.5, 3],
}
HEATMAP_METRICS = ("sharpe", "drawdown", "car")
_OPS: dict[str, Callable] = {">": operator.gt, ">=": operator.ge, "<": operator.lt, "<=": operator.le,
                             "==": operator.eq, "!=": operator.ne}


def grid_from_range(lo: float, hi: float, step: float) -> list:
    vals = np.arange(lo, hi + step / 2, step)
    return [int(v) if float(v).is_integer() and float(step).is_integer() and float(lo).is_integer() else round(float(v), 6)
            for v in vals]


@dataclass
class OptimizationResult:
    runs: list[BacktestResult]
    table: pd.DataFrame
    param_names: list[str]
    objective: str
    direction: str
    diagnostics: dict | None = None

    @property
    def best(self) -> pd.Series:
        ok = self.table[self.table["status"] == "completed"]
        if "constraints_ok" in ok:
            ok = ok[ok["constraints_ok"]] if ok["constraints_ok"].any() else ok
        idx = ok[self.objective].idxmax() if self.direction == "max" else ok[self.objective].idxmin()
        return ok.loc[idx]

    def matrix(self, metric: str = "sharpe") -> pd.DataFrame:
        x, y = self.param_names[0], (self.param_names[1] if len(self.param_names) > 1 else None)
        if y is None:
            return self.table.set_index(x)[[metric]].T
        return self.table.pivot_table(index=y, columns=x, values=metric, aggfunc="max").sort_index()

    def equity_curves(self) -> pd.DataFrame:
        return pd.DataFrame({r["id"]: run.equity for (_, r), run in zip(self.table.iterrows(), self.runs) if run})

    def plot_heatmap(self, metric: str = "sharpe"):
        import plotly.express as px
        m = self.matrix(metric)
        return px.imshow(m, origin="lower", aspect="auto", text_auto=".2f", color_continuous_scale="Turbo_r"
                         if metric == "drawdown" else "Turbo", labels={"color": METRIC_LABELS.get(metric, metric)},
                         title=f"{METRIC_LABELS.get(metric, metric)} ({', '.join(self.param_names)})")

    def _repr_html_(self) -> str:
        b = self.best
        cols = [*self.param_names, "sharpe", "drawdown", "car", "final_equity", "runtime_s"]
        d = self.diagnostics or {}
        diag = ""
        if d:
            fmt = lambda v, f: "–" if v is None else format(v, f)  # noqa: E731
            iso = d.get("is_best") or {}
            diag = (f"<br>Deflated Sharpe <b>{fmt(d.get('deflated_sharpe'), '.2f')}</b> · PBO <b>{fmt(d.get('pbo'), '.0%')}</b>"
                    f" · IS-best OOS Sharpe <b>{fmt(iso.get('oos_sharpe'), '.2f')}</b> (rank {iso.get('oos_rank', '–')}/{iso.get('of', '–')})"
                    f" · IS↔OOS rank ρ <b>{fmt(d.get('is_oos_rank_corr'), '.2f')}</b> · <i>{d.get('verdict', '')}</i>")
        return (f"<b>Grid search — {len(self.table)} runs · best {self.objective}={b[self.objective]:.3f} "
                f"at {dict(b[self.param_names])}</b>{diag}" + self.table[cols].round(4).to_html(index=False))


class GridSearchOptimizer:
    """Exhaustive grid search over strategy parameters.

    Parameters
    ----------
    strategy : BaseStrategy subclass or key in ``STRATEGIES`` ("momentum", "mean_reversion").
    data : long OHLCV frame (``prisms_quant.load``) or wide close-price matrix.
    param_grid : ordered dict of parameter -> values. First key = heatmap x-axis, second = y-axis.
    objective / direction : metric to optimise ("sharpe", "drawdown", "car", ...) and "max"/"min".
    constraints : list of ``(metric, op, value)`` or dicts, e.g. ``[("drawdown", ">=", -0.30)]``.
    push : write live progress to the shared dashboard state file.
    fixed_params : extra strategy parameters held constant across the grid.
    oos_fraction : trailing share of the window held out to measure IS → OOS degradation.
    archive : also save each finished sweep under ``.state/history/`` for later comparison.
    """

    def __init__(
        self,
        strategy: type[BaseStrategy] | str,
        data: pd.DataFrame,
        param_grid: dict[str, list] | None = None,
        objective: str = "sharpe",
        direction: str = "max",
        constraints: list | None = None,
        initial_capital: float = 100_000,
        cost_bps: float = 5.0,
        start: str | None = "2020-01-01",
        end: str | None = None,
        push: bool = True,
        state_path: str | Path = STATE_PATH,
        data_source: str = "notebook",
        fixed_params: dict | None = None,
        oos_fraction: float = 0.3,
        archive: bool = True,
    ):
        from ..registry import all_strategies, get_strategy
        self.strategy_cls = get_strategy(strategy) if isinstance(strategy, str) else strategy
        self.strategy_key = strategy if isinstance(strategy, str) else next(
            (k for k, v in all_strategies().items() if v is strategy), strategy.__name__)
        self.param_grid = dict(param_grid or DEFAULT_GRID)
        self.objective, self.direction = objective, direction
        self.constraints = [self._norm_constraint(c) for c in (constraints or [])]
        self.backtester = Backtester(data, initial_capital=initial_capital, cost_bps=cost_bps, start=start, end=end,
                                     oos_fraction=oos_fraction)
        self.archive = archive
        self._data_hash = hashlib.sha1(pd.util.hash_pandas_object(self.backtester.prices.fillna(-1), index=True)
                                       .to_numpy().tobytes()).hexdigest()[:12]
        self.push = push
        self.state_path = Path(state_path)
        self.data_source = data_source
        self.fixed_params = fixed_params or {}

    # ------------------------------------------------------------------ helpers
    @staticmethod
    def _norm_constraint(c) -> dict:
        if isinstance(c, dict):
            return {"metric": c["metric"], "op": c["op"], "value": float(c["value"])}
        m, op, v = c
        return {"metric": m, "op": op, "value": float(v)}

    @property
    def combinations(self) -> list[dict]:
        keys = list(self.param_grid)
        return [dict(zip(keys, vals)) for vals in itertools.product(*self.param_grid.values())]

    def _config(self) -> dict:
        prev = (state_io.read_state(self.state_path) or {}).get("config") or state_io.default_config()
        params = []
        for k, vals in self.param_grid.items():
            vals = sorted(vals)
            step = (vals[1] - vals[0]) if len(vals) > 1 else 1
            params.append({"name": k.upper(), "key": k, "min": vals[0], "max": vals[-1], "step": step,
                           "values": vals})
        return {**prev, "strategy": "Grid Search", "objective": self.objective, "direction": self.direction,
                "strategy_name": self.strategy_cls.name, "strategy_key": self.strategy_key,
                "parameters": params, "constraints": self.constraints, "data_source": self.data_source}

    def _check_constraints(self, stats: dict) -> bool:
        for c in self.constraints:
            v = stats.get(c["metric"])
            if v is None or not _OPS[c["op"]](v, c["value"]):
                return False
        return True

    def _heatmaps(self, runs: list[dict]) -> dict:
        keys = list(self.param_grid)
        xk, yk = keys[0], (keys[1] if len(keys) > 1 else None)
        xs = sorted(self.param_grid[xk])
        ys = sorted(self.param_grid[yk]) if yk else [0]
        out: dict[str, Any] = {"x": {"key": xk, "name": xk.upper(), "values": xs},
                               "y": {"key": yk or "", "name": (yk or "").upper(), "values": ys},
                               "run_ids": [[None] * len(xs) for _ in ys]}
        for m in HEATMAP_METRICS:
            out[m] = [[None] * len(xs) for _ in ys]
        for r in runs:
            if r["status"] != "completed":
                continue
            i = ys.index(r["params"][yk]) if yk else 0
            j = xs.index(r["params"][xk])
            cur = out["run_ids"][i][j]
            # with >2 parameters keep the best run per cell
            if cur is not None:
                prev = next(p for p in runs if p["id"] == cur)
                if (r["metrics"].get(self.objective) or -1e9) <= (prev["metrics"].get(self.objective) or -1e9):
                    continue
            out["run_ids"][i][j] = r["id"]
            for m in HEATMAP_METRICS:
                out[m][i][j] = r["metrics"].get(m)
        return out

    def _plateau(self, runs: list[dict]) -> dict | None:
        """Best cell by the 3x3-neighbourhood mean of the objective (robust to lucky single cells)."""
        h = self._heatmaps(runs)
        z = np.array([[np.nan if v is None else v for v in row] for row in h[self.objective]]
                     if self.objective in h else [], dtype=float)
        if self.objective not in HEATMAP_METRICS or z.size == 0 or np.isnan(z).all():
            return None
        sign = 1 if self.direction == "max" else -1
        best, score = None, -np.inf
        for i in range(z.shape[0]):
            for j in range(z.shape[1]):
                if np.isnan(z[i, j]):
                    continue
                nb = z[max(i - 1, 0): i + 2, max(j - 1, 0): j + 2]
                v = sign * np.nanmean(nb)
                if v > score:
                    best, score = (i, j), v
        if best is None:
            return None
        rid = h["run_ids"][best[0]][best[1]]
        run = next(r for r in runs if r["id"] == rid)
        return {"id": rid, "params": run["params"], "neighbourhood_mean": float(sign * score),
                "value": run["metrics"].get(self.objective)}

    def _diagnostics(self, runs: list[dict], results: list) -> dict:
        ok = [(r, res) for r, res in zip(runs, results) if res is not None]
        if len(ok) < 2:
            return {}
        rets = pd.DataFrame({r["id"]: res.returns for r, res in ok})
        sign = 1 if self.direction == "max" else -1
        best_r, best_res = max(ok, key=lambda p: sign * (p[0]["metrics"].get(self.objective) or -np.inf * sign))
        d: dict[str, Any] = {"n_trials": len(ok)}
        d["deflated_sharpe"] = M.deflated_sharpe_ratio(best_res.returns, rets)
        d["expected_max_sharpe"] = M.expected_max_sharpe(rets.apply(lambda c: M._moments(c)[0]).to_numpy()) * \
            np.sqrt(M.periods_per_year(rets.index))
        pbo = M.probability_of_backtest_overfitting(rets)
        d["pbo"], d["pbo_combinations"] = pbo["pbo"], pbo["n_combinations"]
        d["best_psr"] = best_r["metrics"].get("psr")
        d["best_sharpe_ci"] = [best_r["metrics"].get("sharpe_ci_low"), best_r["metrics"].get("sharpe_ci_high")]
        d["best_breakeven_bps"] = best_r["metrics"].get("breakeven_bps")
        d["best_turnover"] = best_r["metrics"].get("turnover")
        if self.backtester.oos_start is not None:
            is_s = pd.Series({r["id"]: r["metrics"].get("is_sharpe") for r, _ in ok}, dtype=float)
            oos_s = pd.Series({r["id"]: r["metrics"].get("oos_sharpe") for r, _ in ok}, dtype=float)
            pick = int(is_s.idxmax())
            d["oos_start"] = str(self.backtester.oos_start.date())
            d["is_best"] = {"id": pick, "params": next(r["params"] for r, _ in ok if r["id"] == pick),
                            "is_sharpe": float(is_s[pick]), "oos_sharpe": float(oos_s[pick]),
                            "oos_rank": int(oos_s.rank(ascending=False)[pick]), "of": len(oos_s)}
            d["is_oos_rank_corr"] = float(is_s.corr(oos_s, method="spearman"))
        d["plateau_best"] = self._plateau(runs)
        bench = self.backtester.benchmark_equity
        d["benchmark"] = {"name": self.backtester.benchmark_name,
                          **{k: v for k, v in M.summary(bench).items() if k in ("sharpe", "drawdown", "car", "final_equity")}}
        verdict = []
        if getattr(self, "_lookahead_ok", True) is False:
            verdict.append("LOOK-AHEAD SUSPECTED")
        if d.get("deflated_sharpe") is not None:
            verdict.append("DSR≥0.95 ✓" if d["deflated_sharpe"] >= 0.95 else "DSR<0.95: best may be luck")
        if d.get("pbo") is not None:
            verdict.append("PBO low ✓" if d["pbo"] < 0.2 else ("PBO moderate" if d["pbo"] < 0.5 else "PBO high: overfit"))
        d["verdict"] = " · ".join(verdict)
        return d

    def _provenance(self) -> dict:
        import prisms_quant
        return {"data_hash": self._data_hash, "strategy": f"{self.strategy_cls.__module__}.{self.strategy_cls.__qualname__}",
                "fixed_params": self.fixed_params, "cost_bps": self.backtester.cost_bps,
                "initial_capital": self.backtester.initial_capital,
                "window": [str(self.backtester.window_index[0].date()), str(self.backtester.window_index[-1].date())]
                if len(self.backtester.window_index) else None,
                "oos_fraction": self.backtester.oos_fraction, "prisms_quant": prisms_quant.__version__,
                "python": platform.python_version(), "pandas": pd.__version__, "numpy": np.__version__}

    def _publish(self, state: dict) -> None:
        if self.push:
            state_io.write_state(state, self.state_path)

    # ------------------------------------------------------------------ main
    def run(self, verbose: bool = True, throttle: float = 0.0, timing_override: dict | None = None) -> OptimizationResult:
        """Run every combination. ``throttle`` (s) sleeps between runs — handy for demos.

        ``timing_override`` (``{"average_length": s, "total_runtime": s, "qcc": x}``) pins the KPI
        timing figures; used only for the dashboard's seeded reference snapshot.
        """
        combos = self.combinations
        total = len(combos)
        dates = [d.strftime("%Y-%m-%d") for d in self.backtester.asset_returns.loc[
            slice(self.backtester.start, self.backtester.end)].index]
        state: dict[str, Any] = {
            "status": "Running", "started_at": time.time(), "dates": dates,
            # the strategy/data that produced these results (config may be edited later for the next run)
            "result_strategy_key": self.strategy_key, "result_data_source": self.data_source,
            "config": self._config(), "runs": [], "best": None,
            "kpi": {"completed": 0, "failed": 0, "running": 0, "in_queue": total, "total": total,
                    "average_length": "00:00:00", "total_runtime": "00:00:00", "qcc_consumed": 0.0,
                    "average_length_s": 0.0, "total_runtime_s": 0.0},
        }
        state["heatmaps"] = self._heatmaps([])
        state["benchmark"] = {"name": self.backtester.benchmark_name,
                              "equity": np.round(self.backtester.benchmark_equity.to_numpy(), 2).tolist()}
        state["provenance"] = self._provenance()
        state["diagnostics"] = {}
        state["oos_start"] = str(self.backtester.oos_start.date()) if self.backtester.oos_start is not None else None
        self._publish(state)

        # leakage guard on the first combination (cheap: a few extra signal computations)
        try:
            la = self.backtester.check_lookahead(self.strategy_cls(**{**self.fixed_params, **combos[0]}))
        except Exception as exc:  # noqa: BLE001
            la = {"ok": None, "error": repr(exc)}
        state["lookahead"] = la
        if la.get("ok") is False and verbose:
            print(f"⚠ LOOK-AHEAD SUSPECTED: signals change when future data is removed (dates {la['mismatches']}). "
                  "Results are not trustworthy.")

        results: list[BacktestResult | None] = []
        rows = []
        t_start = time.perf_counter()
        for i, params in enumerate(combos):
            k = state["kpi"]
            k["running"], k["in_queue"] = 1, total - i - 1
            self._publish(state)
            run_id = i
            try:
                strat = self.strategy_cls(**{**self.fixed_params, **params})
                res = self.backtester.run(strat)
                ok = self._check_constraints(res.stats)
                results.append(res)
                run = {"id": run_id, "params": params, "status": "completed", "metrics": res.stats,
                       "constraints_ok": ok, "runtime_s": res.runtime_s,
                       "equity": np.round(res.equity.to_numpy(), 2).tolist()}
                k["completed"] += 1
                rows.append({"id": run_id, **params, "status": "completed", "constraints_ok": ok,
                             "runtime_s": res.runtime_s, **res.stats})
            except Exception as exc:  # noqa: BLE001 — a failing combo must not kill the sweep
                results.append(None)
                run = {"id": run_id, "params": params, "status": "failed", "error": repr(exc), "metrics": {},
                       "constraints_ok": False, "runtime_s": 0.0, "equity": []}
                k["failed"] += 1
                rows.append({"id": run_id, **params, "status": "failed", "constraints_ok": False, "runtime_s": 0.0})
                if verbose:
                    print(f"[{i + 1}/{total}] {params} FAILED: {exc!r}")
            state["runs"].append(run)
            k["running"] = 0
            elapsed = time.perf_counter() - t_start
            done = k["completed"] + k["failed"]
            k["total_runtime_s"] = elapsed
            k["average_length_s"] = elapsed / done
            k["total_runtime"] = state_io.fmt_hms(elapsed)
            k["average_length"] = state_io.fmt_hms(elapsed / done)
            k["qcc_consumed"] = round(elapsed * state_io.QCC_PER_SECOND, 2)
            state["heatmaps"] = self._heatmaps(state["runs"])
            self._publish(state)
            if verbose and run["status"] == "completed":
                s = res.stats
                print(f"[{i + 1:>2}/{total}] {params}  sharpe={s['sharpe']:.2f}  dd={s['drawdown']:.1%}  "
                      f"car={s['car']:.1%}  equity={s['final_equity']:,.0f}")
            if throttle:
                time.sleep(throttle)

        table = pd.DataFrame(rows)
        result = OptimizationResult(results, table, list(self.param_grid), self.objective, self.direction)
        state["status"] = "Completed" if state["kpi"]["completed"] else "Failed"
        if state["kpi"]["completed"]:
            b = result.best
            state["best"] = {"id": int(b["id"]), "params": {p: (b[p].item() if hasattr(b[p], "item") else b[p]) for p in self.param_grid},
                             "value": float(b[self.objective]), "metric": self.objective}
        if timing_override:
            k = state["kpi"]
            avg, tot = timing_override["average_length"], timing_override["total_runtime"]
            k.update(average_length=state_io.fmt_hms(avg), total_runtime=state_io.fmt_hms(tot),
                     average_length_s=avg, total_runtime_s=tot, qcc_consumed=timing_override["qcc"])
            state["seeded"] = True
        state["finished_at"] = time.time()
        self._lookahead_ok = state.get("lookahead", {}).get("ok")
        try:
            state["diagnostics"] = self._diagnostics(state["runs"], results)
        except Exception as exc:  # noqa: BLE001 — diagnostics must never sink a sweep
            state["diagnostics"] = {"error": repr(exc)}
        result.diagnostics = state["diagnostics"]
        self._publish(state)
        if self.archive and self.push:
            hist = self.state_path.parent / "history"
            hist.mkdir(parents=True, exist_ok=True)
            slim = {k: v for k, v in state.items() if k not in ("runs", "dates", "benchmark")}
            slim["runs"] = [{k: v for k, v in r.items() if k != "equity"} for r in state["runs"]]
            name = time.strftime("%Y%m%d-%H%M%S") + f"-{self.strategy_key}-{self._data_hash}.json"
            (hist / name).write_text(json.dumps(state_io._clean(slim), default=str))
        if verbose and state["best"]:
            print(f"Best {self.direction} {self.objective}: {state['best']['value']:.3f} at {state['best']['params']}")
        return result
