import Plot from "../components/Plot";
import { Badge, Btn, Empty, Panel, Spinner, Table, ViewHeader } from "../components/ui";
import { baseLayout, C } from "../lib/chart";
import { ago, money, num, paramStr, pct, signed } from "../lib/fmt";
import { useResource } from "../lib/hooks";
import { useApp } from "../lib/store";

export default function OverviewView() {
  const { go } = useApp();
  const ov = useResource<any>("overview", 3000);
  const d = ov.data;
  if (!d) return <div className="ql-view"><Spinner label="Loading workspace…" /></div>;
  const o = d.optimization;
  const diag = o.diagnostics || {};
  const warn = /luck|overfit|LOOK/.test(diag.verdict || "");
  return (
    <div className="ql-view">
      <ViewHeader title="Workspace" sub="PRISMS Quant Lab — research · optimize · validate · deploy" cells={[
        { label: "Strategies", value: d.strategies.builtin + d.strategies.user, tone: "green", title: `${d.strategies.user} user-defined` },
        { label: "Last Sweep", value: `${o.kpi?.completed ?? 0}/${o.kpi?.total ?? 0}`, tone: o.status === "Running" ? "blue" : "green" },
        { label: "Best Sharpe", value: num(o.best?.value), tone: "green" },
        { label: "Deflated Sharpe", value: pct(diag.deflated_sharpe, 0), tone: (diag.deflated_sharpe ?? 0) >= 0.95 ? "green" : "amber" },
        { label: "Paper Live", value: d.paper.live, tone: d.paper.live ? "blue" : "muted" },
        { label: "Paper P&L", value: money(d.paper.pnl), tone: d.paper.pnl >= 0 ? "green" : "red" },
        { label: "PRISMS", value: d.data.prisms_mode.toUpperCase(), tone: d.data.prisms_mode === "mock" ? "amber" : "green", title: "Set PRISMS_DB_URL or PRISMS_API_URL to connect" },
      ]} />
      <div className="ql-grid ql-grid--overview">
        <Panel title={`Latest optimization — ${o.strategy ?? ""}`} className="span-2" tools={<>
          <Btn small kind="ghost" onClick={() => go("optimize")}>Open dashboard</Btn>
          <Btn small onClick={() => go("backtest", { strategy_key: o.strategy_key, params: o.best?.params, data_source: o.result_data_source, autorun: true })} disabled={!o.best}>Tear sheet of best</Btn>
        </>}>
          <div className="ql-split">
            <div className="ql-chartbox" style={{ height: 230 }}>
              {o.spark ? (
                <Plot data={[
                  { type: "scatter", mode: "lines", x: o.spark.dates, y: o.spark.benchmark, name: "Equal-weight B&H", line: { color: C.benchmark, width: 1.4, dash: "dot" } },
                  { type: "scatter", mode: "lines", x: o.spark.dates, y: o.spark.best, name: `Best (${paramStr(o.best?.params)})`, line: { color: C.strategy, width: 2 } },
                ]} layout={baseLayout({ showlegend: true, margin: { l: 50, r: 10, t: 26, b: 26 }, yaxis: { tickformat: "~s" } })} />
              ) : <Empty>No completed sweep yet.</Empty>}
            </div>
            <div className="ql-facts">
              <div className={`ql-verdict ${warn ? "is-warn" : ""}`}>{diag.verdict || "No diagnostics"}</div>
              <Fact k="Best params" v={paramStr(o.best?.params)} />
              <Fact k="Best Sharpe (95% CI)" v={`${num(o.best?.value)} [${num(diag.best_sharpe_ci?.[0])}, ${num(diag.best_sharpe_ci?.[1])}]`} />
              <Fact k="Benchmark Sharpe" v={num(diag.benchmark?.sharpe)} />
              <Fact k="Configs beating benchmark" v={`${o.n_beating_benchmark}/${o.n_runs}`} />
              <Fact k="Overfit probability" v={pct(diag.pbo, 0)} />
              <Fact k="IS-best → OOS Sharpe" v={diag.is_best ? `${num(diag.is_best.is_sharpe)} → ${num(diag.is_best.oos_sharpe)}` : "–"} />
              <Fact k="Data" v={o.data_source} />
            </div>
          </div>
        </Panel>

        <Panel title="Quick actions">
          <div className="ql-actions">
            <Action t="Run a backtest" d="Tear sheet for any strategy + params" onClick={() => go("backtest")} />
            <Action t="Grid-search optimize" d="Pixel-matched optimization dashboard" onClick={() => go("optimize")} />
            <Action t="Walk-forward test" d="Rolling re-optimization, stitched OOS" onClick={() => go("walkforward")} />
            <Action t="Write a strategy" d="In-browser editor + look-ahead check" onClick={() => go("strategies")} />
            <Action t="Build a portfolio" d="Risk parity, min-var, VaR, stress" onClick={() => go("portfolio")} />
            <Action t="Paper trade" d="Simulated broker with risk limits" onClick={() => go("paper")} />
            <Action t="Inspect data" d="Quality report, candles, correlations" onClick={() => go("data")} />
            <Action t="Open notebooks" d={`${d.notebooks} notebooks in JupyterLab`} onClick={() => go("research")} />
          </div>
        </Panel>

        <Panel title="Paper trading" tools={<Btn small kind="ghost" onClick={() => go("paper")}>Open</Btn>}>
          {d.paper.recent.length ? (
            <Table dense rowKey={(r: any) => r.id} onRow={() => go("paper")} rows={d.paper.recent} cols={[
              { key: "strategy_key", label: "Strategy" },
              { key: "status", label: "Status", render: (r: any) => <Badge kind={r.status === "running" ? "info" : r.status === "error" ? "bad" : "neutral"}>{r.status}</Badge> },
              { key: "pnl", label: "P&L", align: "right", render: (r: any) => <span className={r.pnl >= 0 ? "pos" : "neg"}>{money(r.pnl)}</span> },
              { key: "return", label: "Return", align: "right", render: (r: any) => signed(r.return) },
            ]} />
          ) : <Empty>No deployments yet. Deploy any strategy from Backtest or Paper.</Empty>}
        </Panel>

        <Panel title="Recent experiments" className="span-2" tools={<Btn small kind="ghost" onClick={() => go("experiments")}>All history</Btn>}>
          <Table dense rows={d.experiments} rowKey={(r: any) => r.name} onRow={() => go("experiments")} cols={[
            { key: "finished_at", label: "When", render: (r: any) => ago(r.finished_at) },
            { key: "strategy", label: "Strategy" },
            { key: "data_source", label: "Data" },
            { key: "completed", label: "Runs", align: "right" },
            { key: "best", label: "Best", render: (r: any) => `${num(r.best?.value)} @ ${paramStr(r.best?.params)}` },
            { key: "deflated_sharpe", label: "DSR", align: "right", render: (r: any) => pct(r.deflated_sharpe, 0) },
            { key: "pbo", label: "PBO", align: "right", render: (r: any) => pct(r.pbo, 0) },
          ]} />
        </Panel>

        <Panel title="Environment">
          <Fact k="PRISMS connection" v={d.data.prisms_mode} />
          <Fact k="Uploaded datasets" v={d.data.uploads} />
          <Fact k="User strategies" v={`${d.strategies.user}${d.strategies.errors ? ` (${d.strategies.errors} failing to import)` : ""}`} />
          <Fact k="Notebooks" v={d.notebooks} />
          <div className="ql-muted" style={{ marginTop: 8 }}>Shortcuts: <kbd>g</kbd> then <kbd>o</kbd> overview · <kbd>z</kbd> optimize · <kbd>b</kbd> backtest · <kbd>w</kbd> walk-fwd · <kbd>s</kbd> strategies · <kbd>d</kbd> data · <kbd>p</kbd> portfolio · <kbd>t</kbd> paper · <kbd>h</kbd> history · <kbd>r</kbd> research</div>
        </Panel>
      </div>
    </div>
  );
}

function Fact({ k, v }: { k: string; v: any }) {
  return <div className="ql-fact"><span>{k}</span><b>{v ?? "–"}</b></div>;
}

function Action({ t, d, onClick }: { t: string; d: string; onClick: () => void }) {
  return (
    <button className="ql-action" onClick={onClick}>
      <b>{t}</b>
      <span>{d}</span>
    </button>
  );
}
