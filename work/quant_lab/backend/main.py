"""PRISMS Quant Lab API (FastAPI).

Runs as a sidecar launched by jupyter-server-proxy at ``/quant-lab/`` inside JupyterLab
(or standalone: ``uvicorn backend.main:app --port 8765`` from the quant_lab folder).
Also serves the built dashboard (``frontend/dist``) at ``/``.
"""
from __future__ import annotations

import io
import os
import platform
import re
import socket
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))  # make prisms_quant importable

import pandas as pd
from fastapi import FastAPI, File, HTTPException, Query, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

from prisms_quant.data.loader import list_data_files, normalize_ohlcv
from prisms_quant.data.prisms_client import PRISMSClient
from prisms_quant.paths import DATA_DIR, QUANT_LAB_DIR

from .routers import data as data_router, es as es_router, paper as paper_router, research, workspace
from .schemas import ConfigUpdate, OptimizeRequest, SymbolsResponse, UploadResult
from .state import StateManager

app = FastAPI(title="PRISMS Quant Lab API", version="1.0.0")
app.add_middleware(CORSMiddleware, allow_origins=["http://localhost:5173", "http://127.0.0.1:5173"],
                   allow_methods=["*"], allow_headers=["*"])
state = StateManager()
for r in (research.router, data_router.router, paper_router.router, workspace.router, es_router.router):
    app.include_router(r)
STARTED = time.time()
MAX_UPLOAD = 250 * 1024 * 1024


@app.on_event("startup")
def _seed() -> None:
    state.ensure_seeded()
    import threading
    from prisms_quant.market import get_sim
    threading.Thread(target=get_sim, daemon=True, name="es-boot").start()  # warm the ES desk in the background


# ---------------------------------------------------------------------------- state
@app.get("/api/state")
def get_state(since: int | None = Query(None, description="return {changed:false} if version == since")):
    st = state.read()
    v = st.get("version", 0)
    if since is not None and since == v:
        return {"changed": False, "version": v}
    return JSONResponse({"changed": True, **st, "busy": state.busy}, headers={"Cache-Control": "no-store"})


@app.get("/api/status")
def get_status():
    st = state.read()
    return {"version": st.get("version"), "status": st.get("status"), "kpi": st.get("kpi"), "busy": state.busy,
            "error": st.get("error") or state.last_error}


@app.post("/api/optimize", status_code=202)
async def optimize(req: OptimizeRequest | None = None):
    req = req or OptimizeRequest()
    payload = req.model_dump()
    if payload.get("parameters"):
        payload["parameters"] = [p for p in payload["parameters"]]
    try:
        return await state.start_optimization(payload)
    except RuntimeError as exc:
        raise HTTPException(409, str(exc))
    except ValueError as exc:
        raise HTTPException(400, str(exc))


@app.post("/api/config")
async def update_config(patch: ConfigUpdate):
    return await state.update_config(patch.model_dump(exclude_none=True))


@app.post("/api/reset")
async def reset():
    try:
        st = await state.reset()
    except RuntimeError as exc:
        raise HTTPException(409, str(exc))
    return {"version": st.get("version")}


# ---------------------------------------------------------------------------- data
_SAFE = re.compile(r"[^A-Za-z0-9._-]+")


@app.post("/api/data/upload", response_model=UploadResult)
async def upload(file: UploadFile = File(...), set_as_source: bool = True):
    name = _SAFE.sub("_", Path(file.filename or "upload.csv").name).lstrip(".") or "upload.csv"
    suffix = Path(name).suffix.lower()
    if suffix not in (".csv", ".parquet", ".pq", ".tsv", ".txt"):
        raise HTTPException(400, "Only CSV or Parquet files are supported")
    raw = await file.read(MAX_UPLOAD + 1)
    if len(raw) > MAX_UPLOAD:
        raise HTTPException(413, "File larger than 250 MB")
    try:
        if suffix in (".parquet", ".pq"):
            df = pd.read_parquet(io.BytesIO(raw))
        else:
            df = pd.read_csv(io.BytesIO(raw), sep="\t" if suffix == ".tsv" else ",")
        norm = normalize_ohlcv(df, default_symbol=Path(name).stem.upper())
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(422, f"Could not parse {name}: {exc}")
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    out = DATA_DIR / (Path(name).stem + ".parquet")
    try:
        norm.to_parquet(out, index=False)
    except Exception:  # pyarrow missing → keep CSV
        out = DATA_DIR / (Path(name).stem + ".csv")
        norm.to_csv(out, index=False)
    source = f"upload:{out.name}"
    if set_as_source:
        await state.update_config({"data_source": source})
    return UploadResult(filename=out.name, rows=len(norm), symbols=sorted(norm["symbol"].unique().tolist())[:500],
                        start=str(norm["timestamp"].min().date()), end=str(norm["timestamp"].max().date()),
                        data_source=source)


@app.get("/api/data/files")
def data_files():
    return {"data_dir": str(DATA_DIR), "files": list_data_files()}


@app.get("/api/prisms/symbols", response_model=SymbolsResponse)
def prisms_symbols():
    client = PRISMSClient()
    try:
        return SymbolsResponse(mode=client.mode, symbols=client.list_symbols(), tables=client.list_tables())
    except Exception as exc:  # noqa: BLE001
        return SymbolsResponse(mode=client.mode, symbols=[], tables=[], ok=False, error=str(exc))


# ---------------------------------------------------------------------------- server stats
@app.get("/api/server-stats")
def server_stats():
    try:
        import psutil
        vm = psutil.virtual_memory()
        cpu = psutil.cpu_percent(interval=0.1)
        stats = {"cpu_percent": cpu, "cpu_count": psutil.cpu_count(), "memory_percent": vm.percent,
                 "memory_used_gb": round(vm.used / 1e9, 2), "memory_total_gb": round(vm.total / 1e9, 2),
                 "load_avg": [round(x, 2) for x in os.getloadavg()] if hasattr(os, "getloadavg") else None,
                 "source": "psutil"}
    except Exception:  # noqa: BLE001
        stats = {"cpu_percent": 12.0, "cpu_count": os.cpu_count(), "memory_percent": 41.0,
                 "memory_used_gb": None, "memory_total_gb": None, "load_avg": None, "source": "mock"}
    return {
        "hosts": [{"host": socket.gethostname(), "role": "jupyter-kernel-host", **stats,
                   "python": platform.python_version(), "platform": platform.platform(terse=True),
                   "uptime_s": round(time.time() - STARTED), "optimizer_busy": state.busy}],
    }


# ---------------------------------------------------------------------------- frontend
DIST = QUANT_LAB_DIR / "frontend" / "dist"
if DIST.exists():
    app.mount("/assets", StaticFiles(directory=DIST / "assets"), name="assets")

    @app.get("/", include_in_schema=False)
    def index():
        return FileResponse(DIST / "index.html", headers={"Cache-Control": "no-store"})

    @app.get("/{name}.{ext}", include_in_schema=False)
    def dist_file(name: str, ext: str):
        p = (DIST / f"{name}.{ext}").resolve()
        if p.parent != DIST.resolve() or not p.is_file():
            raise HTTPException(404)
        return FileResponse(p)
else:
    @app.get("/", include_in_schema=False)
    def index_missing():
        return JSONResponse({"error": "frontend not built — run `npm install && npm run build` in quant_lab/frontend"},
                            status_code=503)
