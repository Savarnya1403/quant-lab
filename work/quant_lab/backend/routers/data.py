"""Data explorer: universe, candles, quality report, uploaded files, PRISMS connection."""
from __future__ import annotations

import asyncio

import numpy as np
from fastapi import APIRouter, HTTPException

from prisms_quant.analytics import quality_report
from prisms_quant.data.loader import list_data_files, load
from prisms_quant.data.prisms_client import PRISMSClient
from prisms_quant.paths import DATA_DIR
from prisms_quant.state_io import _clean

router = APIRouter(prefix="/api/data")


def _src(source: str):
    try:
        return load(source)
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(400, f"Could not load {source!r}: {exc}")


@router.get("/sources")
def sources():
    c = PRISMSClient()
    out = [{"id": "mock", "label": "Synthetic PRISMS universe", "kind": "mock"},
           {"id": "prisms", "label": f"PRISMS ({c.mode})", "kind": "prisms", "mode": c.mode}]
    out += [{"id": f"upload:{f['name']}", "label": f["name"], "kind": "upload", "bytes": f["bytes"],
             "modified": f["modified"]} for f in list_data_files()]
    return {"sources": out, "data_dir": str(DATA_DIR), "prisms": {"mode": c.mode, **c.ping()}}


@router.get("/quality")
async def quality(source: str = "mock"):
    df = _src(source)
    return _clean(await asyncio.to_thread(quality_report, df))


@router.get("/ohlcv")
def ohlcv(symbol: str, source: str = "mock", start: str | None = None, end: str | None = None):
    df = _src(source)
    g = df[df["symbol"] == symbol].sort_values("timestamp")
    if start:
        g = g[g["timestamp"] >= start]
    if end:
        g = g[g["timestamp"] <= end]
    if g.empty:
        raise HTTPException(404, f"No data for {symbol}")
    c = g["close"]
    return _clean({
        "symbol": symbol, "dates": g["timestamp"].dt.strftime("%Y-%m-%d").tolist(),
        "open": np.round(g["open"], 4).tolist(), "high": np.round(g["high"], 4).tolist(),
        "low": np.round(g["low"], 4).tolist(), "close": np.round(c, 4).tolist(),
        "volume": g["volume"].tolist(),
        "sma50": np.round(c.rolling(50).mean(), 4).tolist(), "sma200": np.round(c.rolling(200).mean(), 4).tolist(),
    })


@router.get("/preview")
def preview(source: str = "mock", rows: int = 50):
    df = _src(source)
    tail = df.sort_values(["timestamp", "symbol"]).tail(min(rows, 500))
    return _clean({"columns": list(tail.columns), "rows": tail.astype({"timestamp": str}).to_numpy().tolist(),
                   "total_rows": int(len(df))})


@router.delete("/files/{name}")
def delete_file(name: str):
    p = (DATA_DIR / name).resolve()
    if p.parent != DATA_DIR.resolve() or not p.is_file():
        raise HTTPException(404, "No such file")
    p.unlink()
    return {"deleted": name}
