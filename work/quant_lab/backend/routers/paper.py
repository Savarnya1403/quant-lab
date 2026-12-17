"""Paper-trading deployments."""
from __future__ import annotations

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

from prisms_quant import registry
from prisms_quant.paper import engine
from prisms_quant.state_io import _clean

router = APIRouter(prefix="/api/paper")


class DeployReq(BaseModel):
    strategy_key: str
    params: dict = {}
    capital: float = Field(100_000, gt=0)
    data_source: str = "mock"
    speed: float = Field(0.5, ge=0.05, le=10, description="seconds per bar")
    bars: int = Field(250, ge=10, le=5000)
    slippage_bps: float = Field(2.0, ge=0, le=200)
    commission_bps: float = Field(1.0, ge=0, le=200)
    max_weight: float = Field(0.25, gt=0, le=1)
    max_gross: float = Field(1.0, gt=0, le=3)
    max_order_notional: float = Field(50_000, gt=0)
    daily_loss_halt: float = Field(-0.05, lt=0, ge=-1)


@router.get("")
def deployments():
    e = engine()
    return {"deployments": _clean(sorted((e.summary(d) for d in e.deps.values()), key=lambda x: -x["created_at"]))}


@router.post("")
def deploy(req: DeployReq):
    try:
        cls = registry.get_strategy(req.strategy_key)
        cls(**req.params)
    except (KeyError, TypeError) as exc:
        raise HTTPException(400, str(exc))
    d = engine().deploy(req.strategy_key, req.params, req.capital, req.data_source, req.speed, req.bars,
                        {"max_weight": req.max_weight, "max_gross": req.max_gross,
                         "max_order_notional": req.max_order_notional, "daily_loss_halt": req.daily_loss_halt},
                        req.slippage_bps, req.commission_bps)
    return {"id": d.id}


@router.get("/{dep_id}")
def detail(dep_id: str):
    try:
        return _clean(engine().detail(dep_id))
    except KeyError:
        raise HTTPException(404, "No such deployment")


@router.post("/{dep_id}/stop")
def stop(dep_id: str):
    engine().stop(dep_id)
    return {"stopped": dep_id}


@router.delete("/{dep_id}")
def delete(dep_id: str):
    engine().delete(dep_id)
    return {"deleted": dep_id}
