# PRISMS Quant Lab

Quant research platform for PRISMS. JupyterLab is one module (Research); the app at `/quant-lab/` is the landing page.

| Module | What it does |
|---|---|
| Overview | Workspace home: latest sweep + robustness verdict, paper P&L, experiments, quick actions |
| Optimize | QuantConnect-style grid-search dashboard (live from notebooks), DSR/PBO/OOS diagnostics |
| Backtest | Full tear sheet: equity vs benchmark, underwater, monthly/annual returns, rolling Sharpe/beta, distribution, exposure, drawdowns, attribution |
| Walk-Fwd | Rolling re-optimization, stitched OOS equity vs hindsight, parameter drift, WF efficiency |
| Strategies | 5 built-ins + user strategies (`quant_lab/strategies/*.py`), in-browser editor, validate (smoke test + look-ahead) |
| Data | Sources (PRISMS / uploads / synthetic), candlesticks, quality report, correlation, raw rows |
| Portfolio | Equal / inverse-vol / risk-parity / min-var / max-Sharpe, risk contributions, VaR/CVaR (hist, Gaussian, Cornish-Fisher), stress tests |
| Paper | Replay-based paper trading: next-open fills, slippage/commission, pre-trade risk limits, blotter, positions, event log |
| ES Live | Simulated CME E-mini: L2 order book + liquidity heatmap + time & sales, DOM ladder with order counts, footprint (sellers × buyers per price, imbalances, POC, delta), price & volume profile (POC/VA/HVN/LVN, VWAP ±σ, bell fit) |
| ES Options | Live 3D implied-vol surface (6 expiries, SVI), smiles/term structure/skew, chain with greeks; Breeden–Litzenberger implied density: call prices → ∂C/∂K → e^{rT}∂²C/∂K², probability heatmap (10-pt bands) behind candles + forward cone, per-expiry bell curves vs lognormal |
| ES Quant | GARCH(1,1) σ²ₜ₊₁ = ω + αε²ₜ + βσ²ₜ live forecast + clustering diagnostics; 3-state HMM regimes; exchange (cross-venue latency) and statistical (ES/NQ cointegration, SPY basis) arbitrage; VWAP / value-area / IB strategies + execution algos |
| History | Every sweep archived with provenance; compare two side by side |
| Research | Embedded JupyterLab, notebooks from templates, API cheatsheet |

Keyboard: `g` then `o z b w s d p t h r` (and `l x q` for the ES desk) jumps between modules.

The ES desk runs on one process-wide simulator (`prisms_quant/market/`): a regime-switching order-book model where
price emerges from order flow, a regime-switching GARCH daily history, and an SVI surface driven by the GARCH forecast
and intraday leverage. All ES data is simulated.

## Run
```bash
./start.sh                       # local: .venv (py3.11) + JupyterLab on http://localhost:8888/lab
docker compose up --build        # Docker: jupyter/scipy-notebook base, token "prisms"
```
* Dashboard: Launcher → **PRISMS Quant Lab** (opens as a JupyterLab tab), or http://localhost:8888/quant-lab/
* Starter notebook: http://localhost:8888/lab/tree/quant_lab/templates/starter_momentum.ipynb — drag the dashboard tab beside it for split-screen.
* PRISMS data: set `PRISMS_DB_URL` (Postgres/Timescale, table `PRISMS_OHLCV_TABLE`) or `PRISMS_API_URL` + `PRISMS_API_KEY`. With neither, a deterministic synthetic 10-asset universe (2017–2024) is used.
* Upload CSV/Parquet by dragging onto the dashboard, or drop files in `work/data/` and `load("file.csv")`.
* Tests: `.venv/bin/python -m pytest work/quant_lab/tests` (40 tests)
* User strategies run in-process (same trust level as a notebook) — this is a single-user sandbox.

## How live updates work
`optimizer.run()` (any kernel) and `POST /api/optimize` both write the same atomic JSON state file
(`quant_lab/.state/optimization_state.json`); the dashboard polls `/api/state?since=<version>`.
Finished sweeps are archived under `.state/history/`.

## API
`GET /api/state` · `GET /api/status` · `POST /api/optimize` · `POST /api/config` · `POST /api/reset`
· `POST /api/data/upload` · `GET /api/data/files` · `GET /api/prisms/symbols` · `GET /api/server-stats`

## Robustness review (applied)
A self-review written from the angle of systematic-research shops (academic factor investing,
multi-strategy pod research, HFT/market-making engineering, ML methodology). It is not feedback from those firms.

| Concern | Change |
|---|---|
| Max-of-30 Sharpe is selection-biased | Deflated Sharpe Ratio (Bailey & López de Prado 2014), expected max Sharpe of N unskilled trials |
| Backtest overfitting | PBO via combinatorially-symmetric CV (252 IS/OOS splits) |
| Everything was in-sample | Trailing 30% held out: IS-best → OOS Sharpe & rank, IS↔OOS Spearman ρ, shaded OOS region |
| No benchmark | Equal-weight buy & hold (dotted line), β / α / information ratio per run |
| Sharpe point estimates only | Mertens (2002) non-normal Sharpe 95% CI and Probabilistic Sharpe per cell |
| Lucky single-cell optimum | Plateau best (3×3 neighbourhood mean), ◆ marker next to ★ best |
| Flat costs, no turnover view | Annual turnover, cost drag, breakeven cost (bps) |
| Stale/delisted prices held forever | Forward-fill limited to 5 bars; untradable bars force zero position |
| Future-data leakage undetected | Truncation test re-computes signals on cut histories; sweeps are flagged on mismatch |
| No tests / provenance | 14 pytest tests (closed-form metrics, look-ahead, delisting, optimizer, failure isolation); data hash + versions stored per run |

Default reference snapshot: the KPI timings (00:00:08 / 00:04:18 / 6.23 QCC) are pinned presets to
match the design reference; every curve and heatmap value is a real backtest. Live runs report real timings.
