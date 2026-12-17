"""Strategies, single backtests (tear sheets), walk-forward and portfolio construction."""
from __future__ import annotations

import asyncio
import traceback

import numpy as np
import pandas as pd
from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

from prisms_quant import registry
from prisms_quant.analytics import build_portfolio, tearsheet, walk_forward
from prisms_quant.data.loader import load
from prisms_quant.engine.backtester import Backtester
from prisms_quant.engine.optimizer import grid_from_range
from prisms_quant.state_io import _clean

router = APIRouter(prefix="/api")


def _load(source: str | None, symbols=None):
    try:
        return load(source or "mock", symbols=symbols)
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(400, f"Could not load data source {source!r}: {exc}")


# ------------------------------------------------------------------ strategies
@router.get("/strategies")
def strategies():
    return _clean(registry.list_strategies())


class StrategyCode(BaseModel):
    code: str = Field(max_length=200_000)
    file: str | None = None
    data_source: str = "mock"


@router.post("/strategies/validate")
async def validate(body: StrategyCode):
    def work():
        out = {"ok": False, "classes": [], "errors": None, "smoke": None}
        try:
            classes = registry.compile_source(body.code)
        except Exception:  # noqa: BLE001
            out["errors"] = traceback.format_exc(limit=2).split("\n", 1)[-1]
            return out
        out["classes"] = [{"class": c.__name__, "name": getattr(c, "name", c.__name__),
                           "parameters": c.default_parameters} for c in classes]
        try:
            data = load(body.data_source)
            bt = Backtester(data)
            cls = classes[0]
            res = bt.run(cls())
            la = bt.check_lookahead(cls())
            out["smoke"] = {"class": cls.__name__, "stats": res.stats, "lookahead": la,
                            "runtime_ms": round(res.runtime_s * 1000, 1)}
            out["ok"] = bool(la["ok"])
            if not la["ok"]:
                out["errors"] = f"Look-ahead detected: signals change when future data is removed ({la['mismatches']})"
        except Exception:  # noqa: BLE001
            out["errors"] = traceback.format_exc(limit=3)
        return out
    return _clean(await asyncio.to_thread(work))


@router.post("/strategies")
def save_strategy(body: StrategyCode):
    if not body.file:
        raise HTTPException(400, "file name required")
    try:
        p = registry.save_source(body.file, body.code)
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(400, str(exc))
    return {"saved": str(p), "key": f"user:{body.file}"}


@router.delete("/strategies/{file}")
def delete_strategy(file: str):
    p = registry.USER_DIR / f"{file}.py"
    if not registry._SAFE.match(file) or not p.exists():
        raise HTTPException(404, "No such user strategy")
    p.unlink()
    return {"deleted": file}


@router.get("/strategies/template")
def strategy_template():
    return {"code": registry.STRATEGY_TEMPLATE}


# ------------------------------------------------------------------ backtest
class BacktestReq(BaseModel):
    strategy_key: str = "momentum"
    params: dict = {}
    data_source: str = "mock"
    symbols: list[str] | None = None
    start: str = "2020-01-01"
    end: str | None = None
    initial_capital: float = 100_000
    cost_bps: float = Field(5.0, ge=0, le=500)
    oos_fraction: float = Field(0.3, ge=0, lt=0.9)


@router.post("/backtest")
async def backtest(req: BacktestReq):
    try:
        cls = registry.get_strategy(req.strategy_key)
    except KeyError as exc:
        raise HTTPException(404, str(exc))
    data = _load(req.data_source, req.symbols)

    def work():
        bt = Backtester(data, initial_capital=req.initial_capital, cost_bps=req.cost_bps, start=req.start,
                        end=req.end, oos_fraction=req.oos_fraction)
        strat = cls(**req.params)
        res = bt.run(strat)
        ts = tearsheet(res, bt)
        ts["lookahead"] = bt.check_lookahead(strat)
        ts["strategy"] = {"key": req.strategy_key, "name": getattr(cls, "name", cls.__name__)}
        ts["config"] = req.model_dump()
        return ts
    try:
        return _clean(await asyncio.to_thread(work))
    except TypeError as exc:
        raise HTTPException(400, f"Bad parameters: {exc}")
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(500, f"Backtest failed: {exc!r}")


# ------------------------------------------------------------------ walk-forward
class WalkReq(BaseModel):
    strategy_key: str = "momentum"
    parameters: list[dict] | None = None   # [{key,min,max,step}] — default: strategy param_space
    data_source: str = "mock"
    train_months: int = Field(24, ge=3, le=120)
    test_months: int = Field(6, ge=1, le=60)
    anchored: bool = False
    objective: str = "sharpe"
    start: str = "2020-01-01"
    cost_bps: float = 5.0


@router.post("/walkforward")
async def walkforward(req: WalkReq):
    cls = registry.get_strategy(req.strategy_key)
    space = req.parameters or [{"key": k, "min": v[0], "max": v[1], "step": v[2]}
                               for k, v in registry.param_space(cls).items()]
    grid = {p["key"]: grid_from_range(float(p["min"]), float(p["max"]), float(p["step"])) for p in space}
    n = int(np.prod([len(v) for v in grid.values()]))
    if n > 400:
        raise HTTPException(400, f"{n} combinations per window — keep it under 400")
    data = _load(req.data_source)
    try:
        out = await asyncio.to_thread(walk_forward, cls, data, grid, req.train_months, req.test_months, req.start,
                                      None, req.objective, req.anchored, 100_000, req.cost_bps)
    except ValueError as exc:
        raise HTTPException(400, str(exc))
    out["strategy"] = {"key": req.strategy_key, "name": getattr(cls, "name", cls.__name__)}
    out["grid"] = grid
    return _clean(out)


# ------------------------------------------------------------------ portfolio
class PortfolioItem(BaseModel):
    kind: str = "strategy"          # "strategy" | "run"
    key: str | None = None
    params: dict = {}
    run_id: int | None = None
    label: str | None = None


class PortfolioReq(BaseModel):
    items: list[PortfolioItem]
    method: str = "risk_parity"
    capital: float = 100_000
    data_source: str = "mock"
    start: str = "2020-01-01"


def build_from_items(items: list[PortfolioItem], data_source: str, start: str, state: dict | None):
    data = load(data_source)
    bt = Backtester(data, start=start, oos_fraction=0)
    cols = {}
    for it in items:
        if it.kind == "run":
            run = next((r for r in (state or {}).get("runs", []) if r["id"] == it.run_id), None)
            if not run or not run.get("equity"):
                raise HTTPException(400, f"Optimization run {it.run_id} not found")
            eq = pd.Series(run["equity"], index=pd.to_datetime(state["dates"][: len(run["equity"])]))
            label = it.label or "Opt · " + " / ".join(f"{k}={v}" for k, v in run["params"].items())
            cols[label] = eq.pct_change().fillna(0.0)
        else:
            cls = registry.get_strategy(it.key)
            res = bt.run(cls(**it.params))
            label = it.label or getattr(cls, "name", it.key) + (f" {it.params}" if it.params else "")
            cols[label] = res.returns
    if len(cols) < 2:
        raise HTTPException(400, "Pick at least two components")
    return pd.DataFrame(cols).dropna(how="all"), bt.benchmark_returns


@router.post("/portfolio")
async def portfolio(req: PortfolioReq):
    from ..main import state as app_state
    st = app_state.read()

    def work():
        rets, bench = build_from_items(req.items, req.data_source, req.start, st)
        return build_portfolio(rets, req.method, req.capital, bench)
    try:
        return _clean(await asyncio.to_thread(work))
    except HTTPException:
        raise
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(400, f"Portfolio failed: {exc!r}")


@router.post("/portfolio/compare")
async def portfolio_compare(req: PortfolioReq):
    """All weighting schemes side by side."""
    from ..main import state as app_state
    st = app_state.read()

    def work():
        rets, bench = build_from_items(req.items, req.data_source, req.start, st)
        out = []
        for m in ("equal", "inverse_vol", "risk_parity", "min_variance", "max_sharpe"):
            p = build_portfolio(rets, m, req.capital, bench)
            out.append({"method": m, "weights": p["weights"], **{k: p["stats"].get(k) for k in
                        ("sharpe", "car", "drawdown", "volatility", "diversification_ratio")},
                        "var95": p["var"][0]["historical_var"]})
        return {"labels": list(rets.columns), "methods": out}
    return _clean(await asyncio.to_thread(work))
