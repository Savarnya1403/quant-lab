"""Paper trading: replay recent bars as a live feed and run a strategy against a simulated broker.

Each tick the strategy sees *only* history up to the current bar, produces target weights,
and the simulated execution layer turns the delta into orders that pass pre-trade risk checks
and fill at the next bar's open plus slippage. Everything (orders, fills, positions, P&L,
risk events) is persisted to ``.state/paper/<id>.json`` so the dashboard can follow along.
"""
from __future__ import annotations

import json
import threading
import time
import uuid
from dataclasses import dataclass, field
from pathlib import Path

import numpy as np
import pandas as pd

from .data.loader import load, to_wide
from .paths import STATE_PATH
from .state_io import _clean

PAPER_DIR = STATE_PATH.parent / "paper"


@dataclass
class RiskLimits:
    max_weight: float = 0.25          # per-symbol |weight| cap (of equity)
    max_gross: float = 1.0            # total |weight|
    max_order_notional: float = 50_000
    daily_loss_halt: float = -0.05    # halt trading for the day after this intraday loss

    def as_dict(self):
        return self.__dict__.copy()


@dataclass
class Deployment:
    id: str
    strategy_key: str
    params: dict
    capital: float
    data_source: str
    speed: float
    bars: int
    slippage_bps: float = 2.0
    commission_bps: float = 1.0
    limits: RiskLimits = field(default_factory=RiskLimits)
    status: str = "starting"
    created_at: float = field(default_factory=time.time)
    cursor: int = 0
    cash: float = 0.0
    positions: dict = field(default_factory=dict)      # symbol -> shares
    equity_curve: list = field(default_factory=list)   # [date, equity]
    orders: list = field(default_factory=list)
    events: list = field(default_factory=list)
    error: str | None = None


class PaperEngine:
    def __init__(self):
        self.deps: dict[str, Deployment] = {}
        self.threads: dict[str, threading.Thread] = {}
        self.stop_flags: dict[str, threading.Event] = {}
        self._load_existing()

    # ------------------------------------------------------------------ persistence
    def _path(self, dep_id: str) -> Path:
        return PAPER_DIR / f"{dep_id}.json"

    def _save(self, d: Deployment) -> None:
        PAPER_DIR.mkdir(parents=True, exist_ok=True)
        payload = {**{k: v for k, v in d.__dict__.items() if k != "limits" and not k.startswith("_")},
                   "limits": d.limits.as_dict()}
        tmp = self._path(d.id).with_suffix(".tmp")
        tmp.write_text(json.dumps(_clean(payload), default=str))
        tmp.replace(self._path(d.id))

    def _load_existing(self) -> None:
        if not PAPER_DIR.exists():
            return
        for p in PAPER_DIR.glob("*.json"):
            try:
                raw = json.loads(p.read_text())
                limits = RiskLimits(**raw.pop("limits", {}))
                d = Deployment(**{k: v for k, v in raw.items() if k in Deployment.__dataclass_fields__}, limits=limits)
                if d.status in ("running", "starting"):
                    d.status = "stopped"  # process restarted
                self.deps[d.id] = d
            except Exception:  # noqa: BLE001
                continue

    # ------------------------------------------------------------------ API
    def deploy(self, strategy_key: str, params: dict, capital: float = 100_000, data_source: str = "mock",
               speed: float = 0.5, bars: int = 250, limits: dict | None = None,
               slippage_bps: float = 2.0, commission_bps: float = 1.0) -> Deployment:
        d = Deployment(id=uuid.uuid4().hex[:8], strategy_key=strategy_key, params=params, capital=float(capital),
                       data_source=data_source, speed=float(speed), bars=int(bars), slippage_bps=slippage_bps,
                       commission_bps=commission_bps, limits=RiskLimits(**(limits or {})), cash=float(capital))
        self.deps[d.id] = d
        ev = threading.Event()
        self.stop_flags[d.id] = ev
        t = threading.Thread(target=self._run, args=(d, ev), daemon=True, name=f"paper-{d.id}")
        self.threads[d.id] = t
        t.start()
        return d

    def stop(self, dep_id: str) -> None:
        if dep_id in self.stop_flags:
            self.stop_flags[dep_id].set()
        d = self.deps.get(dep_id)
        if d and d.status in ("running", "starting"):
            d.status = "stopped"
            self._save(d)

    def delete(self, dep_id: str) -> None:
        self.stop(dep_id)
        self.deps.pop(dep_id, None)
        self._path(dep_id).unlink(missing_ok=True)

    def summary(self, d: Deployment) -> dict:
        eq = d.equity_curve[-1][1] if d.equity_curve else d.capital
        first = d.equity_curve[0][1] if d.equity_curve else d.capital
        day = (eq / d.equity_curve[-2][1] - 1) if len(d.equity_curve) > 1 else 0.0
        curve = np.array([e for _, e in d.equity_curve]) if d.equity_curve else np.array([d.capital])
        dd = float((curve / np.maximum.accumulate(curve) - 1).min())
        return {"id": d.id, "strategy_key": d.strategy_key, "params": d.params, "status": d.status,
                "capital": d.capital, "equity": eq, "pnl": eq - d.capital, "return": eq / d.capital - 1,
                "day_return": day, "max_drawdown": dd, "progress": [d.cursor, d.bars],
                "created_at": d.created_at, "orders": len(d.orders), "speed": d.speed,
                "last_date": d.equity_curve[-1][0] if d.equity_curve else None, "first_equity": first,
                "rejections": sum(1 for o in d.orders if o["status"] == "rejected"), "error": d.error}

    def detail(self, dep_id: str) -> dict:
        d = self.deps[dep_id]
        return {**self.summary(d), "equity_curve": d.equity_curve, "orders": d.orders[-200:][::-1],
                "events": d.events[-100:][::-1], "positions": self._positions_view(d), "limits": d.limits.as_dict(),
                "slippage_bps": d.slippage_bps, "commission_bps": d.commission_bps, "data_source": d.data_source}

    def _positions_view(self, d: Deployment) -> list[dict]:
        px = getattr(d, "_last_px", {})
        eq = d.equity_curve[-1][1] if d.equity_curve else d.capital
        out = []
        for s, q in sorted(d.positions.items()):
            if abs(q) < 1e-9:
                continue
            p = px.get(s, np.nan)
            avg = getattr(d, "_avg_cost", {}).get(s, p)
            out.append({"symbol": s, "shares": q, "price": p, "market_value": q * p, "weight": q * p / eq if eq else 0,
                        "avg_cost": avg, "unrealized": (p - avg) * q})
        return out

    # ------------------------------------------------------------------ simulation loop
    def _run(self, d: Deployment, stop: threading.Event) -> None:
        from .registry import get_strategy
        try:
            df = load(d.data_source)
            close, opn = to_wide(df, "close"), to_wide(df, "open")
            strat = get_strategy(d.strategy_key)(**d.params)
            n = len(close)
            start = max(n - d.bars - 1, 50)
            d.bars = n - 1 - start
            d.status = "running"
            d._last_px, d._avg_cost = {}, {}
            d.events.append({"t": time.time(), "level": "info",
                             "msg": f"Deployed {strat!r} with ${d.capital:,.0f}; replaying {d.bars} bars from {close.index[start].date()}"})
            day_start_equity = d.capital
            for i in range(start, n - 1):
                if stop.is_set():
                    break
                hist = close.iloc[: i + 1]
                sig = strat.generate_signals(hist)
                if isinstance(sig, pd.Series):
                    sig = pd.DataFrame({c: sig for c in hist.columns})
                target = sig.iloc[-1].reindex(close.columns).fillna(0).clip(-1, 1) / close.shape[1]
                gross = target.abs().sum()
                if gross > d.limits.max_gross:
                    target *= d.limits.max_gross / gross
                px_now = close.iloc[i]
                equity = d.cash + sum(q * px_now.get(s, 0) for s, q in d.positions.items())
                today = str(close.index[i].date())
                halted = equity / day_start_equity - 1 <= d.limits.daily_loss_halt
                if halted:
                    d.events.append({"t": time.time(), "level": "warn", "date": today,
                                     "msg": f"Daily loss limit hit ({equity / day_start_equity - 1:.2%}) — new orders blocked"})
                # orders execute at the NEXT bar's open (+ slippage)
                fill_px = opn.iloc[i + 1].fillna(close.iloc[i + 1])
                for sym in close.columns:
                    p = px_now.get(sym)
                    if p is None or not np.isfinite(p) or p <= 0:
                        continue
                    want = float(target[sym])
                    if abs(want) > d.limits.max_weight:
                        d.events.append({"t": time.time(), "level": "warn", "date": today,
                                         "msg": f"{sym}: target {want:.1%} clipped to max weight {d.limits.max_weight:.0%}"})
                        want = np.sign(want) * d.limits.max_weight
                    tgt_sh = np.floor(want * equity / p)
                    delta = tgt_sh - d.positions.get(sym, 0)
                    if abs(delta) < 1:
                        continue
                    notional = abs(delta) * p
                    side = "BUY" if delta > 0 else "SELL"
                    order = {"id": uuid.uuid4().hex[:6], "date": today, "symbol": sym, "side": side,
                             "qty": float(abs(delta)), "ref_price": float(p)}
                    reason = None
                    if halted and side == "BUY":
                        reason = "daily loss halt"
                    elif notional > d.limits.max_order_notional:
                        reason = f"notional ${notional:,.0f} > ${d.limits.max_order_notional:,.0f}"
                    if reason:
                        order.update(status="rejected", reason=reason)
                        d.orders.append(order)
                        continue
                    fp = float(fill_px[sym]) * (1 + np.sign(delta) * d.slippage_bps / 1e4)
                    fee = abs(delta) * fp * d.commission_bps / 1e4
                    prev = d.positions.get(sym, 0)
                    new = prev + delta
                    if delta > 0 and new != 0:
                        d._avg_cost[sym] = (d._avg_cost.get(sym, fp) * max(prev, 0) + fp * delta) / max(new, 1e-9)
                    d.positions[sym] = new
                    d.cash -= delta * fp + fee
                    order.update(status="filled", fill_price=fp, fee=fee, fill_date=str(close.index[i + 1].date()))
                    d.orders.append(order)
                mark = close.iloc[i + 1]
                d._last_px = {s: float(mark.get(s, np.nan)) for s in close.columns}
                eq_next = d.cash + sum(q * mark.get(s, 0) for s, q in d.positions.items())
                d.equity_curve.append([str(close.index[i + 1].date()), round(float(eq_next), 2)])
                day_start_equity = eq_next
                d.cursor = i - start + 1
                self._save(d)
                stop.wait(d.speed)
            if d.status == "running":
                d.status = "completed"
                d.events.append({"t": time.time(), "level": "info", "msg": "Replay finished"})
        except Exception as exc:  # noqa: BLE001
            d.status, d.error = "error", repr(exc)
            d.events.append({"t": time.time(), "level": "error", "msg": repr(exc)})
        self._save(d)


_ENGINE: PaperEngine | None = None


def engine() -> PaperEngine:
    global _ENGINE
    if _ENGINE is None:
        _ENGINE = PaperEngine()
    return _ENGINE
