import { useMemo, useState } from "react";
import Plot from "../../components/Plot";
import { Badge, Panel, Spinner } from "../../components/ui";
import { baseLayout, C } from "../../lib/chart";
import { num } from "../../lib/fmt";
import { useResource } from "../../lib/hooks";
import { ES_GREEN, ES_RED, EsHeader, SubTabs, useTab } from "./common";

const TABS = [
  { id: "book", label: "Order Book", hint: "L2 depth, liquidity heatmap, time & sales" },
  { id: "dom", label: "DOM", hint: "Depth of market ladder with order counts" },
  { id: "footprint", label: "Footprint", hint: "Bid × ask volume at every price in every bar" },
  { id: "profile", label: "Price & Volume Profile", hint: "Volume at price, POC, value area, VWAP bands" },
] as const;
type Tab = (typeof TABS)[number]["id"];

export default function EsLiveView() {
  const [tab, setTab] = useTab<Tab>("book", TABS.map((t) => t.id));
  return (
    <div className="ql-view ql-view--tabs">
      <EsHeader title="ES Live" sub="Simulated CME E-mini S&P 500 — order-flow microstructure" />
      <SubTabs tabs={TABS as any} value={tab} onChange={setTab} />
      <div className="ql-esbody">
        {tab === "book" && <OrderBook />}
        {tab === "dom" && <Dom />}
        {tab === "footprint" && <Footprint />}
        {tab === "profile" && <Profile />}
      </div>
    </div>
  );
}

/* ====================================================================== ORDER BOOK */
function OrderBook() {
  const { data: d } = useResource<any>("es/book?depth=16", 500);
  if (!d) return <Spinner label="Connecting to ES book…" />;
  const maxSz = Math.max(...d.bids.map((l: any) => l.size), ...d.asks.map((l: any) => l.size), 1);
  const cumB = cumulative(d.bids), cumA = cumulative(d.asks);
  const ser = d.series;
  const tb = d.bids.slice(0, 10).reduce((a: number, l: any) => a + l.size, 0);
  const ta = d.asks.slice(0, 10).reduce((a: number, l: any) => a + l.size, 0);
  return (
    <div className="ql-esgrid ql-esgrid--book">
      <Panel title="Level 2 — top 16" tools={<Badge kind="info">spread {d.spread_ticks} tick{d.spread_ticks > 1 ? "s" : ""}</Badge>} body="ql-nopad">
        <table className="ql-l2">
          <thead><tr><th>Orders</th><th>Size</th><th>Price</th><th /></tr></thead>
          <tbody>
            {[...d.asks].reverse().map((l: any) => (
              <tr key={"a" + l.price} className="is-ask">
                <td>{l.orders}</td><td>{l.size}</td><td className="px">{l.price.toFixed(2)}</td>
                <td className="bar"><i style={{ width: `${(l.size / maxSz) * 100}%` }} /></td>
              </tr>
            ))}
            <tr className="ql-l2__mid"><td colSpan={4}>▲ {d.quote.ask.toFixed(2)} · mid {((d.quote.bid + d.quote.ask) / 2).toFixed(3)} · ▼ {d.quote.bid.toFixed(2)}</td></tr>
            {d.bids.map((l: any) => (
              <tr key={"b" + l.price} className="is-bid">
                <td>{l.orders}</td><td>{l.size}</td><td className="px">{l.price.toFixed(2)}</td>
                <td className="bar"><i style={{ width: `${(l.size / maxSz) * 100}%` }} /></td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="ql-imbal" title="Top-10 level size imbalance">
          <span>Bid {tb}</span>
          <div><i style={{ width: `${(tb / Math.max(tb + ta, 1)) * 100}%` }} /></div>
          <span>{ta} Ask</span>
        </div>
      </Panel>

      <Panel title="Liquidity heatmap — resting size by price over time (brighter = more size)" body="ql-nopad">
        <div className="ql-chartbox" style={{ height: 420 }}>
          {d.heat && (
            <Plot data={[
              { type: "heatmap", x: d.heat.times, y: d.heat.prices, z: d.heat.z, colorscale: [[0, "#0b0e1a"], [0.08, "#1b2a6b"], [0.25, "#2a7fb8"], [0.5, "#53c3a2"], [0.8, "#f7e463"], [1, "#ffffff"]],
                zmin: 0, zmax: 220, showscale: false, hovertemplate: "%{x} · %{y:.2f}: %{z} lots<extra></extra>" },
              lastOnHeat(ser, d.heat.times),
            ]} layout={baseLayout({ margin: { l: 56, r: 8, t: 6, b: 28 }, paper_bgcolor: "#0b0e1a", plot_bgcolor: "#0b0e1a", font: { color: "#bbb", size: 10 },
              hovermode: "closest", xaxis: { showgrid: false, color: "#999", nticks: 6 }, yaxis: { gridcolor: "rgba(255,255,255,0.05)", color: "#999", tickformat: ".2f" }, uirevision: "heat" })} />
          )}
        </div>
      </Panel>

      <Panel title="Time & sales" body="ql-nopad">
        <div className="ql-tape">
          {d.tape.map((t: any, i: number) => (
            <div key={i} className={`ql-tape__row ${t.side === "B" ? "is-buy" : "is-sell"} ${t.size >= 40 ? "is-big" : ""}`}>
              <span>{t.time}</span><b>{t.price.toFixed(2)}</b><span>{t.size}</span><span>{t.side === "B" ? "▲ buy" : "▼ sell"}</span>
            </div>
          ))}
        </div>
      </Panel>

      <div className="ql-sheet__row ql-fullrow">
      <Panel title="Depth chart (cumulative size)">
        <div className="ql-chartbox" style={{ height: 210 }}>
          <Plot data={[
            { type: "scatter", mode: "lines", x: cumB.map((c) => c.price), y: cumB.map((c) => c.cum), fill: "tozeroy", line: { shape: "hv", color: ES_GREEN }, fillcolor: "rgba(38,166,154,0.2)", name: "Bids" },
            { type: "scatter", mode: "lines", x: cumA.map((c) => c.price), y: cumA.map((c) => c.cum), fill: "tozeroy", line: { shape: "hv", color: ES_RED }, fillcolor: "rgba(239,83,80,0.2)", name: "Asks" },
          ]} layout={baseLayout({ showlegend: true, margin: { t: 24 }, hovermode: "x", xaxis: { tickformat: ".2f" }, uirevision: "depth" })} />
        </div>
      </Panel>
      <Panel title="Microprice, book imbalance & cumulative delta (last 10 min)">
        <div className="ql-chartbox" style={{ height: 210 }}>
          <Plot data={[
            { type: "scatter", mode: "lines", x: ser.time, y: ser.micro, name: "Microprice", line: { color: C.strategy, width: 1.4 } },
            { type: "scatter", mode: "lines", x: ser.time, y: ser.imbalance, name: "Imbalance (top 5)", yaxis: "y2", line: { color: "#f0a030", width: 1 } },
            { type: "scatter", mode: "lines", x: ser.time, y: ser.cum_delta, name: "Cum Δ", yaxis: "y3", line: { color: "#8e7cc3", width: 1 } },
          ]} layout={baseLayout({ showlegend: true, margin: { t: 24, r: 60 }, xaxis: { nticks: 5, domain: [0, 0.88] }, yaxis: { tickformat: ".2f" },
            yaxis2: { overlaying: "y", side: "right", range: [-1, 1], showgrid: false, zeroline: true, zerolinecolor: "#eee" },
            yaxis3: { overlaying: "y", side: "right", position: 0.97, anchor: "free", showgrid: false, showticklabels: false }, uirevision: "micro" })} />
        </div>
      </Panel>
      </div>
    </div>
  );
}

// last-trade line sampled on the heatmap's own time columns (category axis must match)
function lastOnHeat(ser: any, times: string[]) {
  const at = new Map<string, number>();
  ser.time.forEach((t: string, i: number) => at.set(t, ser.last[i]));
  return { type: "scatter", mode: "lines", x: times, y: times.map((t) => at.get(t) ?? null), connectgaps: true,
    line: { color: "#ff4d6d", width: 1.6 }, name: "Last", hoverinfo: "skip" };
}

function cumulative(levels: any[]) {
  let c = 0;
  return levels.map((l) => ({ price: l.price, cum: (c += l.size) }));
}

/* ====================================================================== DOM */
function Dom() {
  const { data: d } = useResource<any>("es/dom?rows=20", 400);
  if (!d) return <Spinner label="Loading DOM…" />;
  const maxSz = Math.max(...d.ladder.map((r: any) => Math.max(r.bid, r.ask)), 1);
  const maxVol = Math.max(...d.ladder.map((r: any) => r.vol_buy + r.vol_sell), 1);
  const t = d.totals;
  const imb = t.bid_size / Math.max(t.bid_size + t.ask_size, 1);
  return (
    <div className="ql-esgrid ql-esgrid--dom">
      <Panel title="Depth of Market — ES" body="ql-nopad" tools={<span className="ql-muted">size · order count · session volume at price</span>}>
        <table className="ql-dom">
          <thead>
            <tr><th>Bid #</th><th>Bid</th><th>Price</th><th>Ask</th><th>Ask #</th><th>Sold</th><th>Bought</th><th className="vp">Volume @ price</th></tr>
          </thead>
          <tbody>
            {d.ladder.map((r: any) => {
              const hit = r.recent[0] > 0 || r.recent[1] > 0;
              return (
                <tr key={r.price} className={`${r.is_last ? "is-last" : ""} ${r.is_bb ? "is-bb" : ""} ${r.is_ba ? "is-ba" : ""}`}>
                  <td className="ord">{r.bid_orders || ""}</td>
                  <td className="sz bid">{r.bid ? <><i style={{ width: `${(r.bid / maxSz) * 100}%` }} /><span>{r.bid}</span></> : ""}</td>
                  <td className={`px ${hit ? (r.recent[1] >= r.recent[0] ? "flash-buy" : "flash-sell") : ""}`}>{r.price.toFixed(2)}</td>
                  <td className="sz ask">{r.ask ? <><i style={{ width: `${(r.ask / maxSz) * 100}%` }} /><span>{r.ask}</span></> : ""}</td>
                  <td className="ord">{r.ask_orders || ""}</td>
                  <td className="vs">{r.vol_sell || ""}</td>
                  <td className="vb">{r.vol_buy || ""}</td>
                  <td className="vp">
                    <i className="s" style={{ width: `${(r.vol_sell / maxVol) * 100}%` }} />
                    <i className="b" style={{ width: `${(r.vol_buy / maxVol) * 100}%` }} />
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </Panel>
      <div className="ql-sheet">
        <Panel title="Book summary (10 levels each side)">
          <div className="ql-domstats">
            <Stat k="Resting bid size" v={t.bid_size.toLocaleString()} cls="pos" />
            <Stat k="Resting ask size" v={t.ask_size.toLocaleString()} cls="neg" />
            <Stat k="Bid orders" v={t.bid_orders} />
            <Stat k="Ask orders" v={t.ask_orders} />
            <Stat k="Avg bid order" v={`${num(t.avg_bid_order, 1)} lots`} />
            <Stat k="Avg ask order" v={`${num(t.avg_ask_order, 1)} lots`} />
          </div>
          <div className="ql-imbal ql-imbal--lg">
            <span>{(imb * 100).toFixed(0)}% bid</span>
            <div><i style={{ width: `${imb * 100}%` }} /></div>
            <span>{((1 - imb) * 100).toFixed(0)}% ask</span>
          </div>
          <div className="ql-doc" style={{ marginTop: 8 }}>
            Order count separates <b>many small participants</b> from <b>one large resting order</b>: a level with 600 lots from 4 orders
            (avg 150) is a likely institutional "wall"; 600 lots from 80 orders is retail/algo depth that can vanish quickly.
          </div>
        </Panel>
        <Panel title="Reading the ladder">
          <div className="ql-legend">
            <div><i className="lg-bb" /> best bid · <i className="lg-ba" /> best ask · <i className="lg-last" /> last trade price</div>
            <div><i className="lg-fb" /> price flashed by buyers (last 5 s) · <i className="lg-fs" /> sellers</div>
            <div><b>Sold</b> = volume traded at the bid (sellers hit) · <b>Bought</b> = traded at the ask (buyers lifted)</div>
          </div>
        </Panel>
      </div>
    </div>
  );
}

function Stat({ k, v, cls }: { k: string; v: any; cls?: string }) {
  return <div className="ql-fact"><span>{k}</span><b className={cls}>{v}</b></div>;
}

/* ====================================================================== FOOTPRINT */
function Footprint() {
  const [n, setN] = useState(10);
  const { data: d } = useResource<any>(`es/footprint?bars=${n}`, 1000);
  if (!d) return <Spinner label="Building footprint…" />;
  const bars = d.bars;
  const prices = bars.flatMap((b: any) => b.levels.map((l: any) => l.price));
  if (!prices.length) return <Spinner label="Waiting for trades…" />;
  const hi = Math.max(...prices), lo = Math.min(...prices);
  const rows = Math.round((hi - lo) / d.tick) + 1;
  const rowH = Math.max(13, Math.min(20, 620 / rows));
  const colW = 118, left = 58, top = 22;
  const W = left + bars.length * colW + 10, Hh = top + rows * rowH + 34;
  const maxCell = Math.max(...bars.flatMap((b: any) => b.levels.map((l: any) => Math.max(l.bid, l.ask))), 1);
  const y = (p: number) => top + Math.round((hi - p) / d.tick) * rowH;
  return (
    <div className="ql-esgrid ql-esgrid--fp">
      <Panel title="Footprint — sellers × buyers at each price (1-minute bars)" tools={<>
        <select className="ql-sel" value={n} onChange={(e) => setN(Number(e.target.value))}>{[6, 8, 10, 12, 16].map((x) => <option key={x} value={x}>{x} bars</option>)}</select>
      </>} body="ql-nopad">
        <div className="ql-fpwrap">
          <svg width={W} height={Hh} className="ql-fp">
            {Array.from({ length: rows }, (_, i) => hi - i * d.tick).map((p) => (
              <g key={p}>
                <line x1={left} x2={W} y1={y(p) + rowH} y2={y(p) + rowH} stroke="#f3f3f3" />
                {Math.abs((p * 4) % 4) < 1e-6 && <text x={left - 6} y={y(p) + rowH * 0.72} textAnchor="end" className="fp-axis">{p.toFixed(2)}</text>}
              </g>
            ))}
            {bars.map((b: any, j: number) => {
              const x0 = left + j * colW;
              const up = b.close >= b.open;
              return (
                <g key={b.time}>
                  <text x={x0 + colW / 2} y={14} textAnchor="middle" className="fp-head">{b.time}{b.live ? " •" : ""}</text>
                  {/* candle body outline behind the cells */}
                  <rect x={x0 + 3} y={y(Math.max(b.open, b.close))} width={5} height={Math.max(Math.abs(b.close - b.open) / d.tick + 1, 1) * rowH}
                    fill={up ? ES_GREEN : ES_RED} />
                  <line x1={x0 + 5.5} x2={x0 + 5.5} y1={y(b.high)} y2={y(b.low) + rowH} stroke={up ? ES_GREEN : ES_RED} />
                  {b.levels.map((l: any) => {
                    const yy = y(l.price);
                    const net = l.ask - l.bid;
                    const tot = l.ask + l.bid;
                    const alpha = Math.min(0.85, 0.08 + (tot / maxCell) * 0.75);
                    const bg = net >= 0 ? `rgba(38,166,154,${alpha})` : `rgba(239,83,80,${alpha})`;
                    return (
                      <g key={l.price}>
                        <rect x={x0 + 11} y={yy + 0.5} width={colW - 16} height={rowH - 1} fill={bg} rx={1} />
                        {l.price === b.poc && <rect x={x0 + 11} y={yy + 0.5} width={colW - 16} height={rowH - 1} fill="none" stroke="#111" strokeWidth={1.4} />}
                        <text x={x0 + 11 + (colW - 16) / 2 - 6} y={yy + rowH * 0.74} textAnchor="end" className={`fp-cell ${l.imb === "sell" ? "fp-imb-s" : ""}`}>{l.bid}</text>
                        <text x={x0 + 11 + (colW - 16) / 2} y={yy + rowH * 0.74} textAnchor="middle" className="fp-x">×</text>
                        <text x={x0 + 11 + (colW - 16) / 2 + 6} y={yy + rowH * 0.74} textAnchor="start" className={`fp-cell ${l.imb === "buy" ? "fp-imb-b" : ""}`}>{l.ask}</text>
                      </g>
                    );
                  })}
                  <text x={x0 + colW / 2} y={Hh - 18} textAnchor="middle" className={`fp-delta ${b.delta >= 0 ? "pos" : "neg"}`}>Δ {b.delta >= 0 ? "+" : ""}{b.delta}</text>
                  <text x={x0 + colW / 2} y={Hh - 5} textAnchor="middle" className="fp-vol">vol {b.volume.toLocaleString()}</text>
                </g>
              );
            })}
          </svg>
        </div>
      </Panel>
      <div className="ql-sheet">
        <Panel title="Delta per bar & cumulative delta">
          <div className="ql-chartbox" style={{ height: 220 }}>
            <Plot data={[
              { type: "bar", x: bars.map((b: any) => b.time), y: bars.map((b: any) => b.delta), marker: { color: bars.map((b: any) => (b.delta >= 0 ? ES_GREEN : ES_RED)) }, name: "Δ" },
              { type: "scatter", mode: "lines+markers", x: bars.map((b: any) => b.time), y: bars.map((b: any) => b.cum_delta), yaxis: "y2", line: { color: "#8e7cc3" }, name: "Cum Δ" },
            ]} layout={baseLayout({ showlegend: true, margin: { t: 24, r: 50, b: 40 }, xaxis: { type: "category", tickangle: -45 }, yaxis2: { overlaying: "y", side: "right", showgrid: false }, uirevision: "fpd" })} />
          </div>
        </Panel>
        <Panel title="How to read it">
          <div className="ql-legend">
            <div>Each cell: <b>sellers × buyers</b> — contracts that traded at that price by aggressive sellers (hitting the bid) and aggressive buyers (lifting the offer).</div>
            <div>Cell colour = net aggression (green buyers, red sellers); opacity = volume. Boxed cell = the bar's <b>point of control</b> (most traded price).</div>
            <div><b className="fp-imb-b">Bold green</b> = diagonal buy imbalance (buyers at P ≥ 3× sellers at P − 1 tick); <b className="fp-imb-s">bold red</b> = sell imbalance. Stacked imbalances often mark initiative moves; delta divergence vs price marks absorption.</div>
          </div>
        </Panel>
      </div>
    </div>
  );
}

/* ====================================================================== PROFILE */
function Profile() {
  const [scope, setScope] = useState<"today" | "5d" | "20d">("today");
  const { data: d } = useResource<any>(`es/profile?scope=${scope}`, scope === "today" ? 2000 : 8000);
  const p = d?.profile;
  const layout = useMemo(() => {
    if (!d) return null;
    const lines = [
      { y: p.poc, color: "#e53935", dash: "solid", label: "POC" },
      { y: p.vah, color: "#3d7be0", dash: "dash", label: "VAH" },
      { y: p.val, color: "#3d7be0", dash: "dash", label: "VAL" },
      { y: d.prev_va.poc, color: "#999", dash: "dot", label: "prev POC" },
    ].filter((l) => l.y != null);
    return baseLayout({
      showlegend: true, margin: { l: 50, r: 10, t: 26, b: 30 }, hovermode: "closest",
      xaxis: { domain: [0, 0.74], type: "category", nticks: 8, rangeslider: { visible: false } },
      xaxis2: { domain: [0.76, 1], showgrid: false, zeroline: false, showticklabels: false },
      yaxis: { tickformat: ".2f" }, yaxis2: { matches: "y", showticklabels: false, anchor: "x2" },
      shapes: [
        ...lines.map((l) => ({ type: "line", xref: "paper", x0: 0, x1: 1, y0: l.y, y1: l.y, line: { color: l.color, width: 1, dash: l.dash } })),
        { type: "rect", xref: "paper", x0: 0.76, x1: 1, y0: p.val, y1: p.vah, fillcolor: "rgba(61,123,224,0.06)", line: { width: 0 }, layer: "below" },
      ],
      annotations: lines.map((l) => ({ xref: "paper", x: 0.745, y: l.y, text: `${l.label} ${l.y.toFixed(2)}`, showarrow: false, xanchor: "right", font: { size: 9, color: l.color }, bgcolor: "rgba(255,255,255,0.8)" })),
      uirevision: scope,
    });
  }, [d, scope]);
  if (!d) return <Spinner label="Building profile…" />;
  const today = scope === "today";
  const vw = d.vwap;
  const traces: any[] = [
    { type: "candlestick", x: d.candles.time, open: d.candles.open, high: d.candles.high, low: d.candles.low, close: d.candles.close, name: "ES",
      increasing: { line: { color: ES_GREEN, width: 1 } }, decreasing: { line: { color: ES_RED, width: 1 } } },
  ];
  if (today && vw.vwap.length) {
    const band = (k: number) => vw.vwap.map((v: number, i: number) => v + k * vw.sd[i]);
    traces.push(
      { type: "scatter", mode: "lines", x: vw.time, y: vw.vwap, name: "VWAP", line: { color: "#f0a030", width: 1.6 } },
      { type: "scatter", mode: "lines", x: vw.time, y: band(1), name: "±1σ", line: { color: "rgba(240,160,48,0.6)", width: 1, dash: "dot" } },
      { type: "scatter", mode: "lines", x: vw.time, y: band(-1), showlegend: false, line: { color: "rgba(240,160,48,0.6)", width: 1, dash: "dot" } },
      { type: "scatter", mode: "lines", x: vw.time, y: band(2), name: "±2σ", line: { color: "rgba(240,160,48,0.35)", width: 1, dash: "dash" } },
      { type: "scatter", mode: "lines", x: vw.time, y: band(-2), showlegend: false, line: { color: "rgba(240,160,48,0.35)", width: 1, dash: "dash" } },
    );
  }
  if (p.buy) {
    traces.push(
      { type: "bar", orientation: "h", y: p.prices, x: p.sell, name: "Sold @bid", marker: { color: "rgba(239,83,80,0.75)" }, xaxis: "x2", yaxis: "y2" },
      { type: "bar", orientation: "h", y: p.prices, x: p.buy, name: "Bought @ask", marker: { color: "rgba(38,166,154,0.75)" }, xaxis: "x2", yaxis: "y2" },
    );
  } else {
    traces.push({ type: "bar", orientation: "h", y: p.prices, x: p.volume, name: "Volume @ price", xaxis: "x2", yaxis: "y2",
      marker: { color: p.prices.map((px: number) => (px >= p.val && px <= p.vah ? "rgba(61,123,224,0.75)" : "rgba(160,170,190,0.6)")) } });
  }
  traces.push({ type: "scatter", mode: "lines", y: p.prices, x: p.normal_fit, name: "Normal fit (bell)", line: { color: "#8e7cc3", width: 1.5 }, xaxis: "x2", yaxis: "y2" });
  return (
    <div className="ql-esgrid ql-esgrid--profile">
      <Panel title={`Price & volume profile — ${today ? "today (live, tick resolution)" : scope === "5d" ? "5-day composite" : "20-day composite"}`} tools={<>
        {(["today", "5d", "20d"] as const).map((s) => <button key={s} className={`ql-range ${scope === s ? "is-active" : ""}`} onClick={() => setScope(s)}>{s}</button>)}
      </>} body="ql-nopad">
        <div className="ql-chartbox" style={{ height: 560 }}>
          <Plot data={traces} layout={{ ...layout, barmode: "stack" }} />
        </div>
      </Panel>
      <div className="ql-sheet">
        <Panel title="Profile statistics">
          <Stat k="Point of control" v={num(p.poc, 2)} cls="neg" />
          <Stat k="Value area high (70%)" v={num(p.vah, 2)} />
          <Stat k="Value area low" v={num(p.val, 2)} />
          <Stat k="Value area width" v={`${num(p.vah - p.val, 2)} pts`} />
          <Stat k="Previous session VA" v={`${num(d.prev_va.val, 2)} – ${num(d.prev_va.vah, 2)}`} />
          <Stat k="Volume-weighted mean / σ" v={`${num(p.mean, 2)} / ${num(p.sd, 2)}`} />
          <Stat k="Volume skew" v={num(p.skew, 2)} />
          <Stat k="Shape" v={p.shape} />
          <Stat k="High-volume nodes" v={p.hvn.map((x: number) => x.toFixed(2)).join(", ")} />
          <Stat k="Low-volume nodes" v={p.lvn.map((x: number) => x.toFixed(2)).join(", ")} />
          {today && <Stat k="VWAP" v={num(d.quote.vwap, 2)} />}
        </Panel>
        <Panel title="Concepts">
          <div className="ql-legend">
            <div><b>POC</b>: price with the most volume — fair value the auction accepted most.</div>
            <div><b>Value area</b>: the ~70% of volume around the POC (≈ ±1σ if the profile were a bell curve — compare the purple normal fit).</div>
            <div><b>HVN</b> = acceptance (price tends to stall); <b>LVN</b> = rejection (price tends to move fast through).</div>
            <div><b>P / b / D shapes</b>: volume skewed high = short covering, skewed low = liquidation, symmetric = balanced day.</div>
          </div>
        </Panel>
      </div>
    </div>
  );
}
