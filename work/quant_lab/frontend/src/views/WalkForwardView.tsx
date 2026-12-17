import { useEffect, useState } from "react";
import Plot from "../components/Plot";
import { Btn, Empty, ErrorBox, Field, Panel, Spinner, Table, ViewHeader } from "../components/ui";
import { post } from "../lib/api";
import { baseLayout, C } from "../lib/chart";
import { num, paramStr, pct } from "../lib/fmt";
import { useApp } from "../lib/store";
import { useSources, useStrategies } from "./BacktestView";

const PALETTE = ["#3d7be0", "#e67e22", "#8e7cc3", "#4caf50"];

export default function WalkForwardView() {
  const { intent } = useApp();
  const strategies = useStrategies();
  const sources = useSources();
  const [cfg, setCfg] = useState({ strategy_key: intent?.strategy_key || "momentum", data_source: intent?.data_source || "mock",
    train_months: 24, test_months: 6, anchored: false, objective: "sharpe", cost_bps: 5 });
  const [res, setRes] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const strat = strategies.data?.strategies?.find((s: any) => s.key === cfg.strategy_key);

  const run = async () => {
    setBusy(true); setErr(null);
    try { setRes(await post("walkforward", cfg)); } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };

  useEffect(() => { run(); }, []); // ~1s on the default grid — show results immediately

  const s = res?.stats || {};
  const h = res?.hindsight_stats || {};
  return (
    <div className="ql-view">
      <ViewHeader title="Walk-Forward Analysis" sub="Re-optimize on a rolling train window, trade the winner on the next unseen window" cells={res ? [
        { label: "WF Sharpe (OOS)", value: num(s.sharpe), tone: "green" },
        { label: "Hindsight Sharpe", value: num(h.sharpe), tone: "amber", title: "Best params chosen with full-sample hindsight — the number a naive backtest reports" },
        { label: "Benchmark Sharpe", value: num(res.benchmark_stats.sharpe), tone: "dark" },
        { label: "WF Efficiency", value: num(res.walk_forward_efficiency), tone: (res.walk_forward_efficiency ?? 0) > 0.5 ? "green" : "red", title: "median(test Sharpe / train Sharpe). >0.5 is healthy" },
        { label: "Windows", value: res.windows.length, tone: "dark" },
        { label: "Max DD (OOS)", value: pct(s.drawdown), tone: "red" },
      ] : []} />
      <div className="ql-workbench">
        <aside className="ql-form">
          <Panel title="Setup">
            <Field label="Strategy">
              <select value={cfg.strategy_key} onChange={(e) => setCfg({ ...cfg, strategy_key: e.target.value })}>
                {strategies.data?.strategies?.map((x: any) => <option key={x.key} value={x.key}>{x.name}</option>)}
              </select>
            </Field>
            {strat && <div className="ql-doc">Grid: {Object.entries(strat.param_space).map(([k, v]: any) => `${k} ${v[0]}…${v[1]} step ${v[2]}`).join(" · ")}</div>}
            <Field label="Data source">
              <select value={cfg.data_source} onChange={(e) => setCfg({ ...cfg, data_source: e.target.value })}>
                {sources.data?.sources?.map((x: any) => <option key={x.id} value={x.id}>{x.label}</option>)}
              </select>
            </Field>
            <Field label="Train (months)"><input value={cfg.train_months} onChange={(e) => setCfg({ ...cfg, train_months: Number(e.target.value) })} /></Field>
            <Field label="Test (months)"><input value={cfg.test_months} onChange={(e) => setCfg({ ...cfg, test_months: Number(e.target.value) })} /></Field>
            <Field label="Objective">
              <select value={cfg.objective} onChange={(e) => setCfg({ ...cfg, objective: e.target.value })}>
                <option value="sharpe">Sharpe</option><option value="car">CAGR</option><option value="calmar">Calmar</option><option value="sortino">Sortino</option>
              </select>
            </Field>
            <Field label="Anchored"><input type="checkbox" checked={cfg.anchored} onChange={(e) => setCfg({ ...cfg, anchored: e.target.checked })} /></Field>
            <div className="ql-formbtns"><Btn onClick={run} disabled={busy}>{busy ? "Running…" : "▷ Run walk-forward"}</Btn></div>
            <ErrorBox error={err} />
            <div className="ql-doc" style={{ marginTop: 10 }}>
              Each window picks the best grid point on the train period only, then trades it on the following test period. The stitched test
              periods form a curve no parameter ever "saw" — compare it with the hindsight curve to measure how much of a backtest is selection bias.
            </div>
          </Panel>
        </aside>
        <div className="ql-results">
          {!res && (busy ? <Spinner label="Running rolling optimizations…" /> : <Empty>Choose a strategy and run.</Empty>)}
          {res && (
            <div className="ql-sheet">
              <Panel title="Stitched out-of-sample equity">
                <div className="ql-chartbox" style={{ height: 280 }}>
                  <Plot data={[
                    { type: "scatter", mode: "lines", x: res.dates, y: res.benchmark, name: "Benchmark", line: { color: C.benchmark, dash: "dot", width: 1.3 } },
                    { type: "scatter", mode: "lines", x: res.dates, y: res.hindsight, name: `Hindsight (${paramStr(res.hindsight_params)})`, line: { color: C.hindsight, width: 1.3 } },
                    { type: "scatter", mode: "lines", x: res.dates, y: res.equity, name: "Walk-forward OOS", line: { color: C.strategy, width: 2 } },
                  ]} layout={baseLayout({ showlegend: true, margin: { t: 24 }, yaxis: { tickformat: "~s" },
                    shapes: res.windows.map((w: any) => ({ type: "line", xref: "x", yref: "paper", x0: w.test[0], x1: w.test[0], y0: 0, y1: 1, line: { color: "#e0e0e0", width: 1 } })) })} />
                </div>
              </Panel>
              <div className="ql-sheet__row">
                <Panel title="Parameter drift across windows" className="grow-2">
                  <div className="ql-chartbox" style={{ height: 200 }}>
                    <Plot data={res.param_names.map((p: string, i: number) => ({
                      type: "scatter", mode: "lines+markers", x: res.windows.map((w: any) => w.test[0]), y: res.windows.map((w: any) => w.params[p]),
                      name: p, line: { shape: "hv", color: PALETTE[i % 4], width: 1.6 }, yaxis: i ? "y2" : "y",
                    }))} layout={baseLayout({ showlegend: true, margin: { t: 24, r: 40 }, yaxis2: { overlaying: "y", side: "right", showgrid: false } })} />
                  </div>
                </Panel>
                <Panel title="Train vs test Sharpe">
                  <div className="ql-chartbox" style={{ height: 200 }}>
                    <Plot data={[
                      { type: "bar", x: res.windows.map((_: any, i: number) => `W${i + 1}`), y: res.windows.map((w: any) => w.train_score), name: "Train", marker: { color: "#c5cae9" } },
                      { type: "bar", x: res.windows.map((_: any, i: number) => `W${i + 1}`), y: res.windows.map((w: any) => w.test_sharpe), name: "Test", marker: { color: C.strategy } },
                    ]} layout={baseLayout({ showlegend: true, barmode: "group", margin: { t: 24 } })} />
                  </div>
                </Panel>
              </div>
              <Panel title="Windows">
                <Table dense rows={res.windows.map((w: any, i: number) => ({ ...w, i: i + 1 }))} cols={[
                  { key: "i", label: "#" },
                  { key: "train", label: "Train", render: (w: any) => `${w.train[0]} → ${w.train[1]}` },
                  { key: "test", label: "Test", render: (w: any) => `${w.test[0]} → ${w.test[1]}` },
                  { key: "params", label: "Chosen params", render: (w: any) => paramStr(w.params) },
                  { key: "train_score", label: "Train score", align: "right", render: (w: any) => num(w.train_score) },
                  { key: "test_sharpe", label: "Test Sharpe", align: "right", render: (w: any) => <span className={w.test_sharpe >= 0 ? "pos" : "neg"}>{num(w.test_sharpe)}</span> },
                  { key: "test_return", label: "Test return", align: "right", render: (w: any) => pct(w.test_return) },
                  { key: "test_drawdown", label: "Test DD", align: "right", render: (w: any) => pct(w.test_drawdown) },
                ]} />
              </Panel>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
