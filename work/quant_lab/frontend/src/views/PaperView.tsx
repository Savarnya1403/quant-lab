import { useEffect, useState } from "react";
import Plot from "../components/Plot";
import { Badge, Btn, Empty, ErrorBox, Field, Panel, ParamInputs, Table, ViewHeader } from "../components/ui";
import { del, post } from "../lib/api";
import { baseLayout, C } from "../lib/chart";
import { fitParams, money, num, paramStr, pct, signed } from "../lib/fmt";
import { useResource } from "../lib/hooks";
import { useApp } from "../lib/store";
import { useSources, useStrategies } from "./BacktestView";

const statusKind = (s: string) => (s === "running" ? "info" : s === "error" ? "bad" : s === "completed" ? "good" : "neutral");

export default function PaperView() {
  const { intent, notify } = useApp();
  const strategies = useStrategies();
  const sources = useSources();
  const list = useResource<any>("paper", 1500);
  const [sel, setSel] = useState<string | null>(null);
  const detail = useResource<any>(sel ? `paper/${sel}` : null, 1000);
  const [key, setKey] = useState(intent?.strategy_key || "momentum");
  const [params, setParams] = useState<any>(intent?.params || {});
  const [form, setForm] = useState({ capital: 100000, speed: 0.25, bars: 250, data_source: intent?.data_source || "mock", slippage_bps: 2, commission_bps: 1,
    max_weight: 0.25, max_gross: 1, max_order_notional: 50000, daily_loss_halt: -0.05 });
  const [err, setErr] = useState<string | null>(null);
  const strat = strategies.data?.strategies?.find((s: any) => s.key === key);

  useEffect(() => { if (strat && !intent?.params) setParams({ ...strat.parameters }); }, [strat?.key]);
  useEffect(() => {
    const deps = list.data?.deployments || [];
    if (!sel && deps.length) setSel(deps[0].id);
  }, [list.data]);

  const deploy = async () => {
    setErr(null);
    try {
      const r = await post("paper", { strategy_key: key, params: fitParams(strat?.parameters, params), ...form });
      notify(`Deployed ${strat?.name ?? key} → ${r.id}`);
      setSel(r.id);
      list.reload();
    } catch (e: any) { setErr(e.message); }
  };

  const deps = list.data?.deployments || [];
  const d = detail.data;
  const live = deps.filter((x: any) => x.status === "running").length;
  const totalPnl = deps.reduce((a: number, x: any) => a + x.pnl, 0);
  return (
    <div className="ql-view">
      <ViewHeader title="Paper Trading" sub="Replays recent PRISMS bars as a live feed against a simulated broker with pre-trade risk checks" cells={[
        { label: "Live", value: live, tone: live ? "blue" : "muted" },
        { label: "Deployments", value: deps.length, tone: "dark" },
        { label: "Total P&L", value: money(totalPnl), tone: totalPnl >= 0 ? "green" : "red" },
        ...(d ? [
          { label: `${d.id} Equity`, value: money(d.equity), tone: (d.pnl >= 0 ? "green" : "red") as any },
          { label: "Return", value: signed(d.return), tone: (d.return >= 0 ? "green" : "red") as any },
          { label: "Max DD", value: pct(d.max_drawdown), tone: "red" as any },
          { label: "Orders / Rejects", value: `${d.orders.length} / ${d.rejections}`, tone: "dark" as any },
        ] : []),
      ]} />
      <div className="ql-workbench">
        <aside className="ql-form">
          <Panel title="New deployment">
            <Field label="Strategy">
              <select value={key} onChange={(e) => { setKey(e.target.value); setParams({ ...(strategies.data?.strategies.find((x: any) => x.key === e.target.value)?.parameters || {}) }); }}>
                {strategies.data?.strategies?.map((x: any) => <option key={x.key} value={x.key}>{x.name}</option>)}
              </select>
            </Field>
            <ParamInputs params={params} onChange={setParams} />
            <Field label="Data feed">
              <select value={form.data_source} onChange={(e) => setForm({ ...form, data_source: e.target.value })}>
                {sources.data?.sources?.map((x: any) => <option key={x.id} value={x.id}>{x.label}</option>)}
              </select>
            </Field>
            <Field label="Capital"><input value={form.capital} onChange={(e) => setForm({ ...form, capital: Number(e.target.value) })} /></Field>
            <Field label="Bars to replay"><input value={form.bars} onChange={(e) => setForm({ ...form, bars: Number(e.target.value) })} /></Field>
            <Field label="Sec / bar"><input value={form.speed} onChange={(e) => setForm({ ...form, speed: Number(e.target.value) })} /></Field>
            <div className="ql-formsec">Execution & risk limits</div>
            <Field label="Slippage (bps)"><input value={form.slippage_bps} onChange={(e) => setForm({ ...form, slippage_bps: Number(e.target.value) })} /></Field>
            <Field label="Commission (bps)"><input value={form.commission_bps} onChange={(e) => setForm({ ...form, commission_bps: Number(e.target.value) })} /></Field>
            <Field label="Max weight / name"><input value={form.max_weight} onChange={(e) => setForm({ ...form, max_weight: Number(e.target.value) })} /></Field>
            <Field label="Max gross"><input value={form.max_gross} onChange={(e) => setForm({ ...form, max_gross: Number(e.target.value) })} /></Field>
            <Field label="Max order $"><input value={form.max_order_notional} onChange={(e) => setForm({ ...form, max_order_notional: Number(e.target.value) })} /></Field>
            <Field label="Daily loss halt"><input value={form.daily_loss_halt} onChange={(e) => setForm({ ...form, daily_loss_halt: Number(e.target.value) })} /></Field>
            <div className="ql-formbtns"><Btn onClick={deploy}>▷ Deploy</Btn></div>
            <ErrorBox error={err} />
          </Panel>
        </aside>
        <div className="ql-results">
          <div className="ql-sheet">
            <Panel title="Deployments">
              {deps.length ? (
                <Table dense rows={deps} rowKey={(r: any) => r.id} selected={sel} onRow={(r: any) => setSel(r.id)} cols={[
                  { key: "id", label: "ID", render: (r: any) => <code>{r.id}</code> },
                  { key: "strategy_key", label: "Strategy", render: (r: any) => `${r.strategy_key} ${paramStr(r.params)}` },
                  { key: "status", label: "Status", render: (r: any) => <Badge kind={statusKind(r.status)}>{r.status}{r.status === "running" ? ` ${r.progress[0]}/${r.progress[1]}` : ""}</Badge> },
                  { key: "last_date", label: "Bar" },
                  { key: "equity", label: "Equity", align: "right", render: (r: any) => money(r.equity) },
                  { key: "pnl", label: "P&L", align: "right", render: (r: any) => <span className={r.pnl >= 0 ? "pos" : "neg"}>{money(r.pnl)}</span> },
                  { key: "day_return", label: "Last bar", align: "right", render: (r: any) => signed(r.day_return) },
                  { key: "actions", label: "", render: (r: any) => (
                    <span onClick={(e) => e.stopPropagation()}>
                      {r.status === "running" && <Btn small kind="ghost" onClick={async () => { await post(`paper/${r.id}/stop`); list.reload(); }}>Stop</Btn>}
                      <Btn small kind="danger" onClick={async () => { await del(`paper/${r.id}`); if (sel === r.id) setSel(null); list.reload(); }}>×</Btn>
                    </span>) },
                ]} />
              ) : <Empty>No deployments yet — configure one on the left.</Empty>}
            </Panel>
            {d && (
              <>
                <div className="ql-sheet__row">
                  <Panel title={`Equity — ${d.strategy_key} ${paramStr(d.params)}`} className="grow-2" tools={d.status === "running" ? <span className="ql-live"><i /> LIVE</span> : <Badge kind={statusKind(d.status)}>{d.status}</Badge>}>
                    <div className="ql-chartbox" style={{ height: 230 }}>
                      <Plot data={[{ type: "scatter", mode: "lines", x: d.equity_curve.map((e: any) => e[0]), y: d.equity_curve.map((e: any) => e[1]),
                        line: { color: d.pnl >= 0 ? C.green : C.red, width: 1.8 }, name: "Equity" }]}
                        layout={baseLayout({ margin: { t: 8 }, yaxis: { tickformat: "~s" },
                          shapes: [{ type: "line", xref: "paper", x0: 0, x1: 1, y0: d.capital, y1: d.capital, line: { color: "#bbb", dash: "dot", width: 1 } }] })} />
                    </div>
                    <div className="ql-progress"><div style={{ width: `${(d.progress[0] / Math.max(d.progress[1], 1)) * 100}%` }} /></div>
                  </Panel>
                  <Panel title="Positions">
                    <Table dense rows={d.positions} cols={[
                      { key: "symbol", label: "Sym" },
                      { key: "shares", label: "Qty", align: "right", render: (r: any) => r.shares.toLocaleString() },
                      { key: "market_value", label: "Value", align: "right", render: (r: any) => money(r.market_value) },
                      { key: "weight", label: "Wt", align: "right", render: (r: any) => pct(r.weight) },
                      { key: "unrealized", label: "Unrl. P&L", align: "right", render: (r: any) => <span className={r.unrealized >= 0 ? "pos" : "neg"}>{money(r.unrealized)}</span> },
                    ]} />
                  </Panel>
                </div>
                <div className="ql-sheet__row">
                  <Panel title={`Order blotter (${d.orders.length})`} className="grow-2">
                    <Table dense maxHeight={300} rows={d.orders} rowKey={(r: any) => r.id} cols={[
                      { key: "date", label: "Date" },
                      { key: "symbol", label: "Sym" },
                      { key: "side", label: "Side", render: (r: any) => <b className={r.side === "BUY" ? "pos" : "neg"}>{r.side}</b> },
                      { key: "qty", label: "Qty", align: "right", render: (r: any) => r.qty.toLocaleString() },
                      { key: "ref_price", label: "Ref", align: "right", render: (r: any) => num(r.ref_price) },
                      { key: "fill_price", label: "Fill", align: "right", render: (r: any) => num(r.fill_price) },
                      { key: "fee", label: "Fee", align: "right", render: (r: any) => num(r.fee) },
                      { key: "status", label: "Status", render: (r: any) => <Badge kind={r.status === "filled" ? "good" : "bad"} title={r.reason}>{r.status}</Badge> },
                    ]} />
                  </Panel>
                  <Panel title="Risk & event log">
                    <div className="ql-log">
                      {d.events.map((e: any, i: number) => (
                        <div key={i} className={`ql-log__row is-${e.level}`}><span>{e.date || new Date(e.t * 1000).toLocaleTimeString()}</span>{e.msg}</div>
                      ))}
                    </div>
                    <div className="ql-kv" style={{ marginTop: 8 }}>
                      <div><span>Limits</span><code>max {pct(d.limits.max_weight, 0)}/name · gross {num(d.limits.max_gross, 1)} · order ≤ {money(d.limits.max_order_notional)} · halt {pct(d.limits.daily_loss_halt, 0)}</code></div>
                      <div><span>Costs</span><code>{d.slippage_bps} bps slippage + {d.commission_bps} bps commission, fills at next open</code></div>
                    </div>
                  </Panel>
                </div>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
