import { useEffect, useMemo, useState } from "react";
import Plot from "../components/Plot";
import { Badge, Btn, Empty, ErrorBox, Field, Panel, ParamInputs, Spinner, Table, ViewHeader } from "../components/ui";
import { post } from "../lib/api";
import { baseLayout, C, RET_SCALE } from "../lib/chart";
import { fitParams, money, num, paramStr, pct, signed } from "../lib/fmt";
import { useResource } from "../lib/hooks";
import { useApp } from "../lib/store";

export function useStrategies() {
  return useResource<any>("strategies");
}
export function useSources() {
  return useResource<any>("data/sources");
}

export default function BacktestView() {
  const { intent, go, notify } = useApp();
  const strategies = useStrategies();
  const sources = useSources();
  const [key, setKey] = useState(intent?.strategy_key || "momentum");
  const [params, setParams] = useState<Record<string, any>>(intent?.params || {});
  const [cfg, setCfg] = useState({ data_source: intent?.data_source || "mock", start: "2020-01-01", cost_bps: 5, initial_capital: 100000, oos_fraction: 0.3 });
  const [res, setRes] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [logY, setLogY] = useState(false);

  const strat = strategies.data?.strategies?.find((s: any) => s.key === key);
  useEffect(() => {
    if (strat && !intent?.params) setParams({ ...strat.parameters });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [strat?.key]);

  const run = async (p = params, k = key) => {
    setBusy(true);
    setErr(null);
    try {
      const defs = strategies.data?.strategies?.find((x: any) => x.key === k)?.parameters;
      const clean = fitParams(defs, p);
      setRes(await post("backtest", { strategy_key: k, params: clean, ...cfg }));
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => {
    if (intent?.autorun || !res) run(intent?.params || params, intent?.strategy_key || key);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const s = res?.stats || {};
  const b = res?.benchmark_stats || {};
  return (
    <div className="ql-view">
      <ViewHeader title="Backtest" sub={res ? `${res.strategy.name} · ${paramStr(res.parameters)}` : "Single-run tear sheet"} cells={res ? [
        { label: "Final Equity", value: money(s.final_equity), tone: "green" },
        { label: "CAGR", value: pct(s.car), tone: s.car >= 0 ? "green" : "red" },
        { label: "Sharpe", value: num(s.sharpe), tone: "green", title: `95% CI [${num(s.sharpe_ci_low)}, ${num(s.sharpe_ci_high)}]` },
        { label: "Max Drawdown", value: pct(s.drawdown), tone: "red" },
        { label: "Sortino", value: num(s.sortino), tone: "dark" },
        { label: "Alpha / Beta", value: `${pct(s.alpha)} / ${num(s.beta)}`, tone: "dark" },
        { label: "Turnover", value: `${num(s.turnover, 1)}×`, tone: "dark", title: `breakeven ${num(s.breakeven_bps, 0)} bps` },
      ] : []} />
      <div className="ql-workbench">
        <aside className="ql-form">
          <Panel title="Configuration">
            <Field label="Strategy">
              <select value={key} onChange={(e) => { setKey(e.target.value); setParams({ ...(strategies.data?.strategies.find((x: any) => x.key === e.target.value)?.parameters || {}) }); }}>
                {strategies.data?.strategies?.map((x: any) => <option key={x.key} value={x.key}>{x.name}{x.builtin ? "" : " (user)"}</option>)}
              </select>
            </Field>
            {strat?.doc && <div className="ql-doc">{strat.doc.split("\n\n")[0]}</div>}
            <div className="ql-formsec">Parameters</div>
            <ParamInputs params={params} onChange={setParams} />
            <div className="ql-formsec">Simulation</div>
            <Field label="Data source">
              <select value={cfg.data_source} onChange={(e) => setCfg({ ...cfg, data_source: e.target.value })}>
                {sources.data?.sources?.map((x: any) => <option key={x.id} value={x.id}>{x.label}</option>)}
              </select>
            </Field>
            <Field label="Start"><input value={cfg.start} onChange={(e) => setCfg({ ...cfg, start: e.target.value })} /></Field>
            <Field label="Capital"><input value={cfg.initial_capital} onChange={(e) => setCfg({ ...cfg, initial_capital: Number(e.target.value) })} /></Field>
            <Field label="Cost (bps)" hint="per unit of turnover"><input value={cfg.cost_bps} onChange={(e) => setCfg({ ...cfg, cost_bps: Number(e.target.value) })} /></Field>
            <Field label="OOS fraction" hint="trailing share held out"><input value={cfg.oos_fraction} onChange={(e) => setCfg({ ...cfg, oos_fraction: Number(e.target.value) })} /></Field>
            <div className="ql-formbtns">
              <Btn onClick={() => run()} disabled={busy}>{busy ? "Running…" : "▷ Run backtest"}</Btn>
            </div>
            {res && (
              <div className="ql-formbtns">
                <Btn kind="ghost" small onClick={async () => {
                  await post("config", { strategy_key: key, data_source: cfg.data_source });
                  notify("Optimization configured for this strategy — press ▷ there to sweep");
                  go("optimize");
                }}>Optimize grid →</Btn>
                <Btn kind="ghost" small onClick={() => go("walkforward", { strategy_key: key, data_source: cfg.data_source })}>Walk-forward →</Btn>
                <Btn kind="ghost" small onClick={() => go("paper", { strategy_key: key, params, data_source: cfg.data_source })}>Paper trade →</Btn>
              </div>
            )}
            <ErrorBox error={err} />
          </Panel>
        </aside>
        <div className="ql-results">
          {!res && busy && <Spinner label="Backtesting…" />}
          {!res && !busy && <Empty>Configure and run a backtest.</Empty>}
          {res && <TearSheet res={res} logY={logY} setLogY={setLogY} />}
        </div>
      </div>
    </div>
  );
}

function TearSheet({ res, logY, setLogY }: { res: any; logY: boolean; setLogY: (v: boolean) => void }) {
  const s = res.stats;
  const oos = res.oos_start;
  const oosShapes = oos ? [{ type: "rect", xref: "x", yref: "paper", x0: oos, x1: res.dates[res.dates.length - 1], y0: 0, y1: 1, fillcolor: "rgba(0,0,0,0.03)", line: { width: 0 }, layer: "below" }] : [];
  const monthlyText = useMemo(() => res.monthly.values.map((row: any[]) => row.map((v) => (v == null ? "" : `${(v * 100).toFixed(1)}`))), [res]);
  const mAbs = Math.max(0.01, ...res.monthly.values.flat().filter((v: any) => v != null).map((v: number) => Math.abs(v)));
  return (
    <div className="ql-sheet">
      <div className="ql-sheet__row">
        <Panel title="Equity vs benchmark" className="grow-2" tools={<>
          {res.lookahead && <Badge kind={res.lookahead.ok ? "good" : "bad"} title="Truncation test">look-ahead {res.lookahead.ok ? "pass" : "FAIL"}</Badge>}
          <button className={`ql-range ${logY ? "is-active" : ""}`} onClick={() => setLogY(!logY)}>log</button>
        </>}>
          <div className="ql-chartbox" style={{ height: 250 }}>
            <Plot data={[
              { type: "scatter", mode: "lines", x: res.dates, y: res.benchmark, name: res.benchmark_name, line: { color: C.benchmark, width: 1.3, dash: "dot" } },
              { type: "scatter", mode: "lines", x: res.dates, y: res.equity, name: "Strategy", line: { color: C.strategy, width: 1.8 } },
            ]} layout={baseLayout({ showlegend: true, margin: { t: 24 }, yaxis: { type: logY ? "log" : "linear", tickformat: "~s" }, shapes: oosShapes,
              annotations: oos ? [{ x: oos, y: 1, xref: "x", yref: "paper", text: "OOS →", showarrow: false, xanchor: "left", yanchor: "top", font: { size: 9, color: "#999" } }] : [] })} />
          </div>
          <div className="ql-chartbox" style={{ height: 110 }}>
            <Plot data={[
              { type: "scatter", mode: "lines", x: res.dates, y: res.benchmark_drawdown, name: "Benchmark DD", line: { color: "#aaa", width: 1 } },
              { type: "scatter", mode: "lines", x: res.dates, y: res.drawdown, name: "Drawdown", fill: "tozeroy", fillcolor: "rgba(229,57,53,0.15)", line: { color: C.red, width: 1 } },
            ]} layout={baseLayout({ margin: { t: 4, b: 22 }, yaxis: { tickformat: ".0%" } })} />
          </div>
        </Panel>
        <Panel title="Key statistics" className="ql-statpanel">
          <StatTable rows={[
            ["Total return", pct(s.total_return), pct(res.benchmark_stats.total_return)],
            ["CAGR", pct(s.car), pct(res.benchmark_stats.car)],
            ["Sharpe", num(s.sharpe), num(res.benchmark_stats.sharpe)],
            ["Sharpe 95% CI", `[${num(s.sharpe_ci_low)}, ${num(s.sharpe_ci_high)}]`, ""],
            ["Prob. Sharpe > 0", pct(s.psr, 0), ""],
            ["Sortino", num(s.sortino), num(res.benchmark_stats.sortino)],
            ["Calmar", num(s.calmar), num(res.benchmark_stats.calmar)],
            ["Volatility", pct(s.volatility), pct(res.benchmark_stats.volatility)],
            ["Max drawdown", pct(s.drawdown), pct(res.benchmark_stats.drawdown)],
            ["Beta / Alpha", `${num(s.beta)} / ${pct(s.alpha)}`, ""],
            ["Information ratio", num(s.information_ratio), ""],
            ["IS → OOS Sharpe", s.is_sharpe != null ? `${num(s.is_sharpe)} → ${num(s.oos_sharpe)}` : "–", ""],
            ["Win rate (days)", pct(s.win_rate), pct(res.benchmark_stats.win_rate)],
            ["Trades", s.trades, ""],
            ["Annual turnover", `${num(s.turnover, 1)}×`, ""],
            ["Cost drag / yr", pct(s.cost_drag, 2), ""],
            ["Breakeven cost", `${num(s.breakeven_bps, 0)} bps`, ""],
          ]} />
        </Panel>
      </div>
      <div className="ql-sheet__row">
        <Panel title="Monthly returns (%)" className="grow-2">
          <div className="ql-chartbox" style={{ height: Math.max(140, res.monthly.years.length * 30 + 50) }}>
            <Plot data={[{ type: "heatmap", x: res.monthly.months, y: res.monthly.years.map(String), z: res.monthly.values, text: monthlyText, texttemplate: "%{text}",
              textfont: { size: 10 }, colorscale: RET_SCALE, zmin: -mAbs, zmax: mAbs, showscale: false, xgap: 1, ygap: 1, hovertemplate: "%{y} %{x}: %{z:.2%}<extra></extra>" }]}
              layout={baseLayout({ margin: { l: 40, t: 4, b: 22 }, hovermode: "closest", yaxis: { autorange: "reversed", type: "category", gridcolor: "rgba(0,0,0,0)" } })} />
          </div>
        </Panel>
        <Panel title="Annual returns">
          <div className="ql-chartbox" style={{ height: Math.max(140, res.monthly.years.length * 30 + 50) }}>
            <Plot data={[
              { type: "bar", x: res.yearly.map((y: any) => String(y.year)), y: res.yearly.map((y: any) => y.strategy), name: "Strategy", marker: { color: C.strategy } },
              { type: "bar", x: res.yearly.map((y: any) => String(y.year)), y: res.yearly.map((y: any) => y.benchmark), name: "Benchmark", marker: { color: "#c8c8c8" } },
            ]} layout={baseLayout({ showlegend: true, margin: { t: 24, b: 22 }, barmode: "group", yaxis: { tickformat: ".0%" }, xaxis: { type: "category" } })} />
          </div>
        </Panel>
      </div>
      <div className="ql-sheet__row">
        <Panel title="Rolling 6-month Sharpe & beta" className="grow-2">
          <div className="ql-chartbox" style={{ height: 180 }}>
            <Plot data={[
              { type: "scatter", mode: "lines", x: res.dates, y: res.rolling_sharpe, name: "Sharpe (126d)", line: { color: C.strategy, width: 1.4 } },
              { type: "scatter", mode: "lines", x: res.dates, y: res.rolling_beta, name: "Beta (126d)", line: { color: C.purple, width: 1.2 }, yaxis: "y2" },
            ]} layout={baseLayout({ showlegend: true, margin: { t: 24, r: 40 }, yaxis2: { overlaying: "y", side: "right", showgrid: false, zeroline: false },
              shapes: [{ type: "line", xref: "paper", x0: 0, x1: 1, y0: 0, y1: 0, line: { color: "#bbb", width: 1 } }] })} />
          </div>
        </Panel>
        <Panel title="Daily return distribution">
          <div className="ql-chartbox" style={{ height: 180 }}>
            <Plot data={[{ type: "bar", x: res.histogram.edges.slice(0, -1).map((e: number, i: number) => (e + res.histogram.edges[i + 1]) / 2), y: res.histogram.counts,
              marker: { color: res.histogram.edges.slice(0, -1).map((e: number) => (e < 0 ? "#ef9a9a" : "#a5d6a7")) }, hovertemplate: "%{x:.2f}%: %{y} days<extra></extra>" }]}
              layout={baseLayout({ margin: { t: 6 }, hovermode: "closest", bargap: 0.05, xaxis: { ticksuffix: "%" } })} />
          </div>
        </Panel>
      </div>
      <div className="ql-sheet__row">
        <Panel title="Exposure" className="grow-2">
          <div className="ql-chartbox" style={{ height: 150 }}>
            <Plot data={[
              { type: "scatter", mode: "lines", x: res.dates, y: res.gross_exposure, name: "Gross", line: { color: "#607d8b", width: 1.2 }, fill: "tozeroy", fillcolor: "rgba(96,125,139,0.12)" },
              { type: "scatter", mode: "lines", x: res.dates, y: res.net_exposure, name: "Net", line: { color: C.green, width: 1 } },
            ]} layout={baseLayout({ showlegend: true, margin: { t: 24 }, yaxis: { tickformat: ".0%" } })} />
          </div>
        </Panel>
        <Panel title="Top drawdowns">
          <Table dense rows={res.drawdowns} cols={[
            { key: "depth", label: "Depth", render: (r: any) => <span className="neg">{pct(r.depth)}</span>, align: "right" },
            { key: "peak", label: "Peak" },
            { key: "trough", label: "Trough" },
            { key: "recovery", label: "Recovered", render: (r: any) => r.recovery || <i className="ql-muted">open</i> },
            { key: "days_total", label: "Days", align: "right" },
          ]} />
        </Panel>
      </div>
      <Panel title="Asset attribution">
        <Table dense rows={res.assets} cols={[
          { key: "symbol", label: "Symbol" },
          { key: "avg_weight", label: "Avg weight", align: "right", render: (r: any) => pct(r.avg_weight) },
          { key: "last_weight", label: "Current weight", align: "right", render: (r: any) => pct(r.last_weight) },
          { key: "pnl_contribution", label: "Return contribution", align: "right", render: (r: any) => <span className={r.pnl_contribution >= 0 ? "pos" : "neg"}>{signed(r.pnl_contribution)}</span> },
        ]} />
      </Panel>
    </div>
  );
}

function StatTable({ rows }: { rows: [string, any, any][] }) {
  return (
    <table className="ql-stattable">
      <thead><tr><th /><th>Strategy</th><th>Benchmark</th></tr></thead>
      <tbody>{rows.map(([k, a, b]) => <tr key={k}><td>{k}</td><td>{a}</td><td className="ql-muted">{b}</td></tr>)}</tbody>
    </table>
  );
}
