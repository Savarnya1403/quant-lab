"""Simulated ES futures & options desk."""
from __future__ import annotations

import asyncio

from fastapi import APIRouter, HTTPException, Query

from prisms_quant.market import analytics as A
from prisms_quant.market import get_sim
from prisms_quant.market.sim import EXPIRY_DTE
from prisms_quant.state_io import _clean

router = APIRouter(prefix="/api/es")
_cache: dict = {}


def sim():
    return get_sim()


def _expiry(i: int) -> int:
    if not 0 <= i < len(EXPIRY_DTE):
        raise HTTPException(400, f"expiry index 0..{len(EXPIRY_DTE) - 1}")
    return i


@router.get("/quote")
def quote():
    return _clean(sim().quote())


@router.get("/book")
def book(depth: int = Query(20, ge=5, le=60)):
    return _clean(sim().book(depth))


@router.get("/dom")
def dom(rows: int = Query(22, ge=8, le=60)):
    return _clean(sim().dom(rows))


@router.get("/footprint")
def footprint(bars: int = Query(12, ge=3, le=40)):
    return _clean(sim().footprint(bars))


@router.get("/profile")
def profile(scope: str = Query("today", pattern="^(today|5d|20d)$")):
    return _clean(A.profile_view(sim(), scope))


@router.get("/surface")
def surface():
    return _clean(A.surface(sim()))


@router.get("/chain")
def chain(expiry: int = 2):
    return _clean(A.chain(sim(), _expiry(expiry)))


@router.get("/density")
async def density(expiry: int = 2, days: int = Query(90, ge=20, le=250)):
    return _clean(await asyncio.to_thread(A.density, sim(), _expiry(expiry), days))


@router.get("/garch")
def garch():
    return _clean(A.garch_view(sim()))


@router.get("/regimes")
def regimes():
    return _clean(A.regimes_view(sim()))


@router.get("/arb")
def arb():
    return _clean(A.arb_view(sim()))


@router.get("/vwap")
async def vwap():
    s = sim()
    key = ("vwap", s.session_date)
    if key not in _cache:
        _cache[key] = _clean(await asyncio.to_thread(A.vwap_strategies, s))
    return _cache[key]


@router.get("/session/{i}")
def session(i: int):
    s = sim()
    if not 0 <= i < len(s.sessions):
        raise HTTPException(404)
    return _clean(A.session_detail(s, i))
