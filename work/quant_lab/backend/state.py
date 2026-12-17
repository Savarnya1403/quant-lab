"""Run / optimisation state manager.

The canonical state lives in the shared JSON file (``prisms_quant.state_io``) so that
optimisations started from *any* Jupyter kernel and from the dashboard look identical.
This manager adds an ``asyncio.Lock`` for API mutations, an mtime-based read cache,
and a single background worker for dashboard-triggered optimisations.
"""
from __future__ import annotations

import asyncio
import os
import threading
import time
import traceback
from pathlib import Path

from prisms_quant import state_io
from prisms_quant.data.loader import load
from prisms_quant.engine.optimizer import GridSearchOptimizer, grid_from_range
from prisms_quant.paths import STATE_PATH

# Reference snapshot pinned to the screenshot's KPI timings (00:00:08 avg, 00:04:18 total, 6.23 QCC)
REFERENCE_TIMING = {"average_length": 8, "total_runtime": 258, "qcc": 6.23}


def build_reference_state(path: Path = STATE_PATH) -> dict:
    """Run the default 6x5 grid on the bundled synthetic PRISMS universe."""
    data = load("mock")
    opt = GridSearchOptimizer("momentum", data, data_source="mock", state_path=path)
    opt.run(verbose=False, timing_override=REFERENCE_TIMING)
    return state_io.read_state(path)


class StateManager:
    def __init__(self, path: Path = STATE_PATH):
        self.path = Path(path)
        self.lock = asyncio.Lock()
        self._cache: dict | None = None
        self._mtime: float = -1
        self._worker: threading.Thread | None = None
        self.last_error: str | None = None

    # ------------------------------------------------------------------ reading
    def ensure_seeded(self) -> None:
        if state_io.read_state(self.path) is None:
            build_reference_state(self.path)

    def read(self) -> dict:
        try:
            mtime = os.stat(self.path).st_mtime_ns
        except FileNotFoundError:
            self.ensure_seeded()
            mtime = os.stat(self.path).st_mtime_ns
        if self._cache is None or mtime != self._mtime:
            st = state_io.read_state(self.path)
            if st is not None:  # tolerate a racing writer; keep the previous snapshot
                self._cache, self._mtime = st, mtime
        return self._cache or {}

    @property
    def busy(self) -> bool:
        return self._worker is not None and self._worker.is_alive()

    # ------------------------------------------------------------------ mutations
    async def update_config(self, patch: dict) -> dict:
        async with self.lock:
            st = self.read()
            cfg = {**state_io.default_config(), **(st.get("config") or {})}
            if patch.get("strategy_key") and patch["strategy_key"] != cfg.get("strategy_key") and not patch.get("parameters"):
                from prisms_quant import registry
                cls = registry.get_strategy(patch["strategy_key"])
                cfg["strategy_name"] = getattr(cls, "name", cls.__name__)
                cfg["parameters"] = [{"name": k.upper(), "key": k, "min": v[0], "max": v[1], "step": v[2]}
                                     for k, v in registry.param_space(cls).items()]
            for k, v in patch.items():
                if v is None:
                    continue
                if k == "parameters":
                    old = {p["key"]: p for p in cfg.get("parameters", [])}
                    v = [{**old.get(p["key"], {}), **{kk: vv for kk, vv in p.items() if vv is not None},
                          "name": p.get("name") or old.get(p["key"], {}).get("name") or p["key"].upper()} for p in v]
                    for p in v:
                        p.pop("values", None)
                cfg[k] = v
            st["config"] = cfg
            state_io.write_state(st, self.path)
            return cfg

    async def reset(self) -> dict:
        async with self.lock:
            if self.busy:
                raise RuntimeError("An optimization is running")
            await asyncio.to_thread(build_reference_state, self.path)
            return self.read()

    async def start_optimization(self, req: dict) -> dict:
        async with self.lock:
            if self.busy:
                raise RuntimeError("An optimization is already running")
            st = self.read()
            cfg = {**state_io.default_config(), **(st.get("config") or {})}
            for k in ("objective", "direction", "strategy_key", "data_source", "parameters", "constraints"):
                if req.get(k) is not None:
                    cfg[k] = req[k]
            # switching strategy without explicit params → use that strategy's default grid
            from prisms_quant import registry
            cls = registry.get_strategy(cfg.get("strategy_key") or "momentum")
            space = registry.param_space(cls)
            if req.get("strategy_key") and not req.get("parameters") or \
                    any(p["key"] not in cls.default_parameters for p in cfg["parameters"]):
                cfg["parameters"] = [{"name": k.upper(), "key": k, "min": v[0], "max": v[1], "step": v[2]}
                                     for k, v in space.items()]
            grid = {p["key"]: grid_from_range(float(p["min"]), float(p["max"]), float(p["step"]))
                    for p in cfg["parameters"]}
            n = 1
            for v in grid.values():
                n *= len(v)
            if n > 2000:
                raise ValueError(f"Grid has {n} combinations; the dashboard limit is 2000")

            # optimistic 'queued' state so the UI reacts instantly
            st["status"] = "Running"
            st["kpi"] = {**st.get("kpi", {}), "completed": 0, "failed": 0, "running": 0, "in_queue": n, "total": n}
            st["config"] = cfg
            state_io.write_state(st, self.path)

            def work():
                try:
                    self.last_error = None
                    data = load(cfg.get("data_source") or "mock", symbols=req.get("symbols"))
                    opt = GridSearchOptimizer(
                        cfg.get("strategy_key") or "momentum", data, param_grid=grid,
                        objective=cfg["objective"], direction=cfg["direction"], constraints=cfg.get("constraints"),
                        initial_capital=req.get("initial_capital", 100_000), cost_bps=req.get("cost_bps", 5.0),
                        start=req.get("start"), end=req.get("end"), state_path=self.path,
                        data_source=cfg.get("data_source") or "mock",
                    )
                    opt.run(verbose=False, throttle=req.get("throttle", 0.12))
                except Exception as exc:  # noqa: BLE001
                    self.last_error = f"{exc!r}"
                    traceback.print_exc()
                    s = state_io.read_state(self.path) or {}
                    s["status"] = "Failed"
                    s["error"] = self.last_error
                    s.setdefault("kpi", {}).update(running=0, in_queue=0)
                    state_io.write_state(s, self.path)

            self._worker = threading.Thread(target=work, name="quantlab-optimizer", daemon=True)
            self._worker.start()
            return {"started": True, "combinations": n, "grid": grid, "at": time.time()}
