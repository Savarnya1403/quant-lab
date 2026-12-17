"""Workspace: overview, experiment history, notebooks (JupyterLab integration)."""
from __future__ import annotations

import json
import re
import shutil

import numpy as np
from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from prisms_quant import registry
from prisms_quant.data.loader import list_data_files
from prisms_quant.data.prisms_client import PRISMSClient
from prisms_quant.paper import engine
from prisms_quant.paths import QUANT_LAB_DIR, STATE_PATH
from prisms_quant.state_io import _clean

router = APIRouter(prefix="/api")
HIST = STATE_PATH.parent / "history"
NB_DIR = QUANT_LAB_DIR / "notebooks"
TPL_DIR = QUANT_LAB_DIR / "prisms_quant" / "templates"
JUPYTER_ROOT = QUANT_LAB_DIR.parent


def _hist_summary(p):
    d = json.loads(p.read_text())
    diag = d.get("diagnostics") or {}
    cfg = d.get("config") or {}
    runs = d.get("runs") or []
    ok = [r for r in runs if r.get("status") == "completed"]
    return {"name": p.name, "finished_at": d.get("finished_at"), "strategy": cfg.get("strategy_name"),
            "strategy_key": cfg.get("strategy_key"), "data_source": cfg.get("data_source"),
            "objective": f"{cfg.get('direction', 'max')} {cfg.get('objective', 'sharpe')}",
            "grid": {p["name"]: p.get("values") for p in cfg.get("parameters", [])},
            "n_runs": len(runs), "completed": len(ok), "best": d.get("best"),
            "deflated_sharpe": diag.get("deflated_sharpe"), "pbo": diag.get("pbo"),
            "is_oos_rank_corr": diag.get("is_oos_rank_corr"), "verdict": diag.get("verdict"),
            "benchmark_sharpe": (diag.get("benchmark") or {}).get("sharpe"),
            "median_sharpe": float(np.median([r["metrics"]["sharpe"] for r in ok if r["metrics"].get("sharpe") is not None])) if ok else None,
            "data_hash": (d.get("provenance") or {}).get("data_hash"), "seeded": d.get("seeded", False)}


@router.get("/history")
def history():
    HIST.mkdir(parents=True, exist_ok=True)
    out = []
    for p in sorted(HIST.glob("*.json"), reverse=True)[:200]:
        try:
            out.append(_hist_summary(p))
        except Exception:  # noqa: BLE001
            continue
    return _clean({"experiments": out})


@router.get("/history/{name}")
def history_item(name: str):
    p = (HIST / name).resolve()
    if p.parent != HIST.resolve() or not p.exists():
        raise HTTPException(404)
    d = json.loads(p.read_text())
    return _clean({**_hist_summary(p), "runs": d.get("runs", []), "heatmaps": d.get("heatmaps"),
                   "diagnostics": d.get("diagnostics"), "provenance": d.get("provenance"), "config": d.get("config")})


@router.delete("/history/{name}")
def history_delete(name: str):
    p = (HIST / name).resolve()
    if p.parent != HIST.resolve() or not p.exists():
        raise HTTPException(404)
    p.unlink()
    return {"deleted": name}


# ------------------------------------------------------------------ notebooks
@router.get("/notebooks")
def notebooks():
    out = []
    for p in sorted(QUANT_LAB_DIR.rglob("*.ipynb")):
        if ".ipynb_checkpoints" in p.parts or "node_modules" in p.parts:
            continue
        rel = p.relative_to(JUPYTER_ROOT).as_posix()
        out.append({"name": p.name, "path": rel, "template": p.parent == TPL_DIR or "templates" in p.parts,
                    "modified": p.stat().st_mtime, "bytes": p.stat().st_size})
    seen, uniq = set(), []
    for n in out:  # templates are reachable via the symlink and the package path — keep one
        key = (n["name"], n["template"])
        if key not in seen:
            seen.add(key)
            uniq.append(n)
    return {"notebooks": uniq, "root": str(JUPYTER_ROOT)}


class NewNotebook(BaseModel):
    template: str = "starter_momentum.ipynb"
    name: str


@router.post("/notebooks")
def new_notebook(body: NewNotebook):
    if not re.match(r"^[A-Za-z0-9_\- ]{1,60}$", body.name):
        raise HTTPException(400, "Name: letters, digits, space, _ or - (max 60)")
    src = TPL_DIR / body.template
    if src.parent != TPL_DIR or not src.exists():
        raise HTTPException(404, "Unknown template")
    NB_DIR.mkdir(parents=True, exist_ok=True)
    dst = NB_DIR / f"{body.name.strip().replace(' ', '_')}.ipynb"
    if dst.exists():
        raise HTTPException(409, f"{dst.name} already exists")
    shutil.copy(src, dst)
    return {"path": dst.relative_to(JUPYTER_ROOT).as_posix()}


# ------------------------------------------------------------------ overview
@router.get("/overview")
def overview():
    from ..main import state as app_state
    st = app_state.read()
    best = st.get("best")
    best_run = next((r for r in st.get("runs", []) if best and r["id"] == best["id"]), None)
    step = max(len(st.get("dates", [])) // 260, 1)
    spark = None
    if best_run:
        spark = {"dates": st["dates"][::step], "best": best_run["equity"][::step],
                 "benchmark": (st.get("benchmark") or {}).get("equity", [])[::step]}
    strat = registry.list_strategies()
    e = engine()
    deps = sorted((e.summary(d) for d in e.deps.values()), key=lambda x: -x["created_at"])
    c = PRISMSClient()
    try:
        hist = history()["experiments"][:6]
    except Exception:  # noqa: BLE001
        hist = []
    ok_runs = [r for r in st.get("runs", []) if r.get("status") == "completed"]
    return _clean({
        "optimization": {"status": st.get("status"), "kpi": st.get("kpi"), "best": best,
                         "strategy_key": st.get("result_strategy_key") or (st.get("config") or {}).get("strategy_key"),
                         "result_data_source": st.get("result_data_source") or (st.get("config") or {}).get("data_source"),
                         "best_metrics": best_run["metrics"] if best_run else None,
                         "strategy": (st.get("config") or {}).get("strategy_name"),
                         "data_source": (st.get("config") or {}).get("data_source"),
                         "diagnostics": st.get("diagnostics"), "spark": spark,
                         "n_beating_benchmark": sum(1 for r in ok_runs if (r["metrics"].get("sharpe") or 0) >
                                                    ((st.get("diagnostics") or {}).get("benchmark") or {}).get("sharpe", 9e9)),
                         "n_runs": len(ok_runs)},
        "strategies": {"builtin": sum(s["builtin"] for s in strat["strategies"]),
                       "user": sum(not s["builtin"] for s in strat["strategies"]), "errors": len(strat["errors"])},
        "data": {"prisms_mode": c.mode, "uploads": len(list_data_files())},
        "paper": {"live": sum(d["status"] == "running" for d in deps), "total": len(deps),
                  "pnl": sum(d["pnl"] for d in deps), "recent": deps[:4]},
        "experiments": hist,
        "notebooks": len(notebooks()["notebooks"]),
    })
