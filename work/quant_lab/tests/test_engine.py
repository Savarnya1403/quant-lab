"""Core correctness tests: metrics vs closed form, no look-ahead, optimizer shape, data hygiene."""
import json
import sys
from pathlib import Path

import numpy as np
import pandas as pd
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from prisms_quant import (BaseStrategy, Backtester, GridSearchOptimizer, MomentumBandStrategy,  # noqa: E402
                          generate_mock_ohlcv, load, metrics as M, normalize_ohlcv, to_wide)
from prisms_quant import state_io  # noqa: E402


@pytest.fixture(scope="module")
def data():
    return load("mock")


# ----------------------------------------------------------------------------- metrics
def test_max_drawdown_closed_form():
    eq = pd.Series([100, 120, 90, 130, 65, 140.0])
    assert M.max_drawdown(eq) == pytest.approx(65 / 130 - 1)


def test_car_closed_form():
    idx = pd.to_datetime(["2020-01-01", "2022-01-01"])
    eq = pd.Series([100.0, 121.0], index=idx)
    years = (idx[1] - idx[0]).days / 365.25
    assert M.compounding_annual_return(eq) == pytest.approx(1.21 ** (1 / years) - 1)


def test_sharpe_matches_definition():
    rng = np.random.default_rng(0)
    r = pd.Series(rng.normal(0.0005, 0.01, 2520), index=pd.bdate_range("2010-01-01", periods=2520))
    expected = r.mean() / r.std(ddof=1) * np.sqrt(M.periods_per_year(r.index))
    assert M.sharpe_ratio(r) == pytest.approx(expected)


def test_psr_and_dsr_ranges():
    rng = np.random.default_rng(1)
    idx = pd.bdate_range("2015-01-01", periods=1500)
    trials = pd.DataFrame(rng.normal(0, 0.01, (1500, 40)), index=idx)
    best = trials[trials.mean().idxmax()]
    assert 0 <= M.probabilistic_sharpe_ratio(best) <= 1
    # best-of-40 pure-noise strategies must NOT look significant after deflation
    assert M.deflated_sharpe_ratio(best, trials) < 0.95


def test_pbo_detects_noise_vs_skill():
    rng = np.random.default_rng(2)
    noise = pd.DataFrame(rng.normal(0, 0.01, (2000, 20)))
    assert M.probability_of_backtest_overfitting(noise)["pbo"] > 0.25
    skill = noise.copy()
    skill[0] += 0.003  # one genuinely better strategy
    assert M.probability_of_backtest_overfitting(skill)["pbo"] < 0.05


# ----------------------------------------------------------------------------- backtester
class PeekingStrategy(BaseStrategy):
    """Cheats: holds tomorrow's winners today. The backtester's 1-bar lag must neutralise it."""
    default_parameters = {}

    def generate_signals(self, data):
        px = self.prices(data)
        return (px.shift(-1) > px).astype(float)


class SameCloseStrategy(BaseStrategy):
    """Buys whatever went up *today*. Trading at the same close would capture today's return."""
    default_parameters = {}

    def generate_signals(self, data):
        px = self.prices(data)
        return (px > px.shift(1)).astype(float)


def test_execution_lag_prevents_same_bar_lookahead(data):
    res = Backtester(data, cost_bps=0).run(SameCloseStrategy())
    # without the 1-bar lag this would earn |daily return| every day (Sharpe ≫ 10)
    assert abs(res.stats["sharpe"]) < 2.0


def test_truncation_check_flags_future_peeking(data):
    bt = Backtester(data)
    assert bt.check_lookahead(PeekingStrategy())["ok"] is False
    assert bt.check_lookahead(MomentumBandStrategy())["ok"] is True
    assert bt.check_lookahead(SameCloseStrategy())["ok"] is True


def test_optimizer_records_lookahead_flag(data, tmp_path):
    class PeekGrid(MomentumBandStrategy):
        def generate_signals(self, d):
            px = self.prices(d)
            return (px.shift(-1) > px).astype(float)

    GridSearchOptimizer(PeekGrid, data, param_grid={"months": [6], "std_period": [1, 2]},
                        state_path=tmp_path / "s.json", archive=False).run(verbose=False)
    st = state_io.read_state(tmp_path / "s.json")
    assert st["lookahead"]["ok"] is False
    assert "LOOK-AHEAD" in st["diagnostics"]["verdict"]


def test_signal_change_only_affects_future(data):
    bt = Backtester(data, cost_bps=0)
    base = bt.run(MomentumBandStrategy(months=12, std_period=2.0))

    class Perturbed(MomentumBandStrategy):
        def generate_signals(self, d):
            s = super().generate_signals(d)
            s.loc["2023-06-01":] = 0.0
            return s

    pert = bt.run(Perturbed(months=12, std_period=2.0))
    cut = pd.Timestamp("2023-06-01")
    before = base.equity.loc[: cut - pd.Timedelta(days=1)]
    pd.testing.assert_series_equal(before, pert.equity.loc[before.index])


def test_equity_starts_at_capital_and_costs_hurt(data):
    cheap = Backtester(data, cost_bps=0).run(MomentumBandStrategy())
    dear = Backtester(data, cost_bps=50).run(MomentumBandStrategy())
    assert cheap.equity.iloc[0] == pytest.approx(100_000)
    assert dear.equity.iloc[-1] < cheap.equity.iloc[-1]


def test_stale_prices_are_not_traded():
    df = generate_mock_ohlcv(["AAA", "BBB"], start="2019-01-01", end="2021-12-31")
    df = df[~((df.symbol == "BBB") & (df.timestamp > "2020-06-30"))]  # BBB delisted
    wide = to_wide(df)
    assert wide["BBB"].loc["2020-08-01":].isna().all()  # not forward-filled forever
    res = Backtester(df, start="2020-01-01").run(MomentumBandStrategy(months=6, std_period=2.0))
    assert (res.weights["BBB"].loc["2020-07-15":] == 0).all()


# ----------------------------------------------------------------------------- data
def test_normalize_aliases_and_wide():
    raw = pd.DataFrame({"Date": ["2024-01-02", "2024-01-03"], "Ticker": ["X", "X"], "Adj Close": [1.0, 1.1]})
    out = normalize_ohlcv(raw)
    assert list(out.columns) == ["timestamp", "symbol", "open", "high", "low", "close", "volume"]
    wide = pd.DataFrame({"date": ["2024-01-02", "2024-01-03"], "AAA": [1, 2], "BBB": [3, 4]})
    assert set(normalize_ohlcv(wide).symbol) == {"AAA", "BBB"}


# ----------------------------------------------------------------------------- optimizer
def test_default_grid_is_6x5_and_state_is_valid_json(data, tmp_path):
    path = tmp_path / "state.json"
    opt = GridSearchOptimizer("momentum", data, state_path=path, archive=False)
    res = opt.run(verbose=False)
    assert len(res.table) == 30
    assert res.matrix("sharpe").shape == (5, 6)
    st = json.loads(path.read_text())
    assert st["kpi"]["completed"] == 30 and st["status"] == "Completed"
    assert len(st["heatmaps"]["sharpe"]) == 5 and len(st["heatmaps"]["sharpe"][0]) == 6
    assert len(st["runs"][0]["equity"]) == len(st["dates"]) == len(st["benchmark"]["equity"])
    d = st["diagnostics"]
    for k in ("deflated_sharpe", "pbo", "is_best", "plateau_best", "benchmark"):
        assert k in d


def test_failed_combo_does_not_kill_sweep(data, tmp_path):
    class Fragile(MomentumBandStrategy):
        def generate_signals(self, d):
            if self.months == 12:
                raise RuntimeError("boom")
            return super().generate_signals(d)

    res = GridSearchOptimizer(Fragile, data, state_path=tmp_path / "s.json", archive=False).run(verbose=False)
    st = state_io.read_state(tmp_path / "s.json")
    assert st["kpi"]["failed"] == 5 and st["kpi"]["completed"] == 25
    assert res.best["months"] != 12
