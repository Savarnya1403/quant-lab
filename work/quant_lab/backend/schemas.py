"""Pydantic models for the Quant Lab API."""
from __future__ import annotations

from typing import Literal, Optional

from pydantic import BaseModel, Field, field_validator

Metric = Literal["sharpe", "drawdown", "car", "sortino", "volatility", "calmar", "total_return"]


class ParameterRange(BaseModel):
    key: str = Field(pattern=r"^[A-Za-z_][A-Za-z0-9_]*$")
    name: Optional[str] = None
    min: float
    max: float
    step: float = Field(gt=0)

    @field_validator("max")
    @classmethod
    def _max_ge_min(cls, v, info):
        if "min" in info.data and v < info.data["min"]:
            raise ValueError("max must be >= min")
        return v


class Constraint(BaseModel):
    metric: Metric
    op: Literal[">", ">=", "<", "<=", "==", "!="]
    value: float


class ConfigUpdate(BaseModel):
    objective: Optional[Metric] = None
    direction: Optional[Literal["max", "min"]] = None
    strategy_key: Optional[str] = None
    data_source: Optional[str] = None
    parameters: Optional[list[ParameterRange]] = None
    constraints: Optional[list[Constraint]] = None


class OptimizeRequest(ConfigUpdate):
    symbols: Optional[list[str]] = None
    initial_capital: float = 100_000
    cost_bps: float = 5.0
    start: str = "2020-01-01"
    end: Optional[str] = None
    throttle: float = Field(0.12, ge=0, le=5, description="seconds to pause between runs (makes progress visible)")


class UploadResult(BaseModel):
    filename: str
    rows: int
    symbols: list[str]
    start: str
    end: str
    data_source: str


class SymbolsResponse(BaseModel):
    mode: str
    symbols: list[str]
    tables: list[str]
    ok: bool = True
    error: Optional[str] = None
