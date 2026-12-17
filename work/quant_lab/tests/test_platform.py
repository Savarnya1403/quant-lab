"""Tests for the platform layer: strategy library/registry, analytics, paper trading."""
import sys
import time
from pathlib import Path

import numpy as np
import pandas as pd
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from prisms_quant import Backtester, load, registry  # noqa: E402
from prisms_quant.analytics import build_portfolio, quality_report, tearsheet, walk_forward  # noqa: E402
from prisms_quant.engine.base_strategy import STRATEGIES  # noqa: E402


@pytest.fixture(scope="module")
def data():
    return load("mock")


@pytest.mark.parametrize("key", sorted(STRATEGIES))
def test_every_builtin_is_causal_and_runs(data, key):
    cls = STRATEGIES[key]
    bt = Backtester(data)
    res = bt.run(cls())
    assert np.isfinite(res.stats["sharpe"])
    assert bt.check_lookahead(cls())["ok"], f"{key} leaks future data"
    assert len(registry.param_space(cls)) >= 1


def test_registry_compile_rejects_garbage_and_accepts_template():
    with pytest.raises(Exception):
        registry.compile_source("def nope(:\n")
    with pytest.raises(ValueError):
        registry.compile_source("x = 1")
    classes = registry.compile_source(registry.STRATEGY_TEMPLATE)
    assert classes[0].__name__ == "BreakoutStrategy"


def test_save_source_validates_name(tmp_path, monkeypatch):
    monkeypatch.setattr(registry, "USER_DIR", tmp_path)
    with pytest.raises(ValueError):
        registry.save_source("../evil", registry.STRATEGY_TEMPLATE)
    p = registry.save_source("breakout", registry.STRATEGY_TEMPLATE)
    assert p.exists()
    user, errors = registry.user_strategies()
    assert "breakout" in user and not errors


def test_tearsheet_shapes(data):
    bt = Backtester(data)
    ts = tearsheet(bt.run(STRATEGIES["momentum"]()), bt)
    n = len(ts["dates"])
    assert len(ts["equity"]) == len(ts["drawdown"]) == len(ts["benchmark"]) == n
    assert all(len(row) == 12 for row in ts["monthly"]["values"])
    assert ts["drawdowns"] and ts["drawdowns"][0]["depth"] < 0
    # monthly table compounds to the total return
    total = np.prod([1 + v for row in ts["monthly"]["values"] for v in row if v is not None]) - 1
    assert total == pytest.approx(ts["stats"]["total_return"], rel=1e-6)


def test_walk_forward_is_out_of_sample(data):
    wf = walk_forward(STRATEGIES["momentum"], data, {"months": [6, 12], "std_period": [1, 2]}, train_months=12, test_months=6)
    assert len(wf["windows"]) >= 5
    for w in wf["windows"]:
        assert w["train"][1] < w["test"][0]  # train strictly before test
    assert wf["equity"][0] == pytest.approx(100_000 * (1 + 0), rel=0.02)


@pytest.mark.parametrize("method", ["equal", "inverse_vol", "risk_parity", "min_variance", "max_sharpe"])
def test_portfolio_weights_valid(data, method):
    rets = pd.DataFrame({k: Backtester(data).run(STRATEGIES[k]()).returns for k in ["momentum", "mean_reversion", "xs_momentum"]})
    p = build_portfolio(rets, method)
    w = np.array(p["weights"])
    assert w.min() >= -1e-9 and w.sum() == pytest.approx(1, abs=1e-3)
    assert p["var"][1]["historical_var"] >= p["var"][0]["historical_var"]  # 99% VaR ≥ 95% VaR
    if method == "risk_parity":
        rc = np.array(p["risk_contribution"])
        assert rc.max() - rc.min() < 0.05  # equal risk contributions


def test_quality_report_flags_bad_rows():
    df = load("mock").copy()
    i = df.index[(df.symbol == "ALPH")][100]
    df.loc[i, "high"] = df.loc[i, "low"] * 0.5  # high < low
    q = quality_report(df)
    assert any(x["symbol"] == "ALPH" and x["severity"] == "error" for x in q["issues"])


def test_paper_engine_trades_and_respects_limits(tmp_path, monkeypatch):
    import prisms_quant.paper as paper
    monkeypatch.setattr(paper, "PAPER_DIR", tmp_path)
    eng = paper.PaperEngine()
    d = eng.deploy("momentum", {}, capital=100_000, speed=0.0, bars=30,
                   limits={"max_weight": 0.05, "max_order_notional": 1e9})
    for _ in range(200):
        if d.status in ("completed", "error"):
            break
        time.sleep(0.05)
    assert d.status == "completed", d.error
    det = eng.detail(d.id)
    assert det["orders"] and len(det["equity_curve"]) == 30
    assert all(abs(p["weight"]) <= 0.05 + 0.01 for p in det["positions"])  # cap honoured (± one bar drift)
    assert (tmp_path / f"{d.id}.json").exists()
