import { useMemo, useState } from "react";
import Plot from "./Plot";
import { useApp } from "../lib/store";
import { LINE_COLORS, fmtMetric, fmtParam } from "../lib/format";
import type { Heatmaps, Run } from "../lib/types";

type RangeKey = "10m" | "1h" | "1d" | "1w" | "All";
const RANGES: RangeKey[] = ["10m", "1h", "1d", "1w", "All"];
const SPAN_MS: Record<Exclude<RangeKey, "All">, number> = { "10m": 6e5, "1h": 3.6e6, "1d": 8.64e7, "1w": 6.048e8 };
// For daily (or coarser) bars a literal 10-minute window is empty, so each button
// falls back to a minimum number of bars: 10m→10, 1h→21 (≈1 month), 1d→63 (≈1 quarter), 1w→252 (≈1 year).
const MIN_BARS: Record<Exclude<RangeKey, "All">, number> = { "10m": 10, "1h": 21, "1d": 63, "1w": 252 };

interface Props {
  benchmark?: { name: string; equity: number[] };
  oosStart?: string | null;
  dates: string[];
  runs: Run[];
  heatmaps: Heatmaps;
  selectedId: number | null;
  onSelect: (id: number | null) => void;
  onClose: () => void;
}

export default function EquityChart({ benchmark, oosStart, dates, runs, heatmaps, selectedId, onSelect, onClose }: Props) {
  const [range, setRange] = useState<RangeKey>("All");
  const { go, state } = useApp();
  const xKey = heatmaps.x.key;
  const yKey = heatmaps.y.key;

  const xRange = useMemo(() => {
    if (!dates.length) return undefined;
    const last = new Date(dates[dates.length - 1]).getTime();
    if (range === "All") {
      const first = new Date(dates[0]);
      const end = new Date(dates[dates.length - 1]);
      // pad to whole half-years so the axis reads Jan '20 … Jan '25 like the reference
      const lo = new Date(first.getFullYear(), first.getMonth() < 6 ? 0 : 6, 1);
      const hi = new Date(end.getFullYear() + (end.getMonth() >= 6 ? 1 : 0), end.getMonth() >= 6 ? 0 : 6, 12);
      lo.setDate(lo.getDate() - 22);
      return [lo.toISOString().slice(0, 10), hi.toISOString().slice(0, 10)];
    }
    const barMs = dates.length > 1 ? (last - new Date(dates[0]).getTime()) / (dates.length - 1) : 8.64e7;
    const span = barMs < 8.64e7 * 0.9 ? SPAN_MS[range] : Math.max(SPAN_MS[range], MIN_BARS[range] * barMs * 1.45);
    return [new Date(last - span).toISOString(), new Date(last + span * 0.02).toISOString()];
  }, [dates, range]);

  const { traces, yRange } = useMemo(() => {
    let lo = Infinity;
    let hi = -Infinity;
    const completed = runs.filter((r) => r.status === "completed" && r.equity.length);
    const inWindow = (i: number) => !xRange || (dates[i] >= xRange[0].slice(0, 10) && dates[i] <= xRange[1].slice(0, 10));
    const tr = completed.map((r) => {
      r.equity.forEach((v, i) => {
        if (inWindow(i)) {
          if (v < lo) lo = v;
          if (v > hi) hi = v;
        }
      });
      const sel = selectedId === r.id;
      const dim = selectedId !== null && !sel;
      const color = LINE_COLORS[r.id % LINE_COLORS.length];
      const label = `${heatmaps.x.name} ${fmtParam(r.params[xKey])} · ${heatmaps.y.name} ${fmtParam(r.params[yKey] ?? 0)}`;
      return {
        type: "scatter",
        mode: "lines",
        x: dates.slice(0, r.equity.length),
        y: r.equity,
        name: label,
        meta: r.id,
        line: { width: sel ? 2.4 : 1, color: dim ? "rgba(190,190,190,0.45)" : color },
        hovertemplate: `<b>${label}</b><br>%{x|%b %d, %Y}<br>$%{y:,.0f}<br>Sharpe ${fmtMetric("sharpe", r.metrics.sharpe)} · DD ${fmtMetric("drawdown", r.metrics.drawdown)}<extra></extra>`,
        _sel: sel,
      };
    });
    // draw the highlighted line last so it sits on top
    tr.sort((a, b) => Number(a._sel) - Number(b._sel));
    if (benchmark?.equity?.length) {
      tr.unshift({
        type: "scatter", mode: "lines", x: dates.slice(0, benchmark.equity.length), y: benchmark.equity,
        name: benchmark.name, meta: -1,
        line: { width: 1.6, color: "rgba(60,60,60,0.75)", dash: "dot" },
        hovertemplate: `<b>${benchmark.name}</b><br>%{x|%b %d, %Y}<br>$%{y:,.0f}<extra></extra>`,
        _sel: false,
      } as any);
    }
    if (!Number.isFinite(lo)) {
      lo = 50_000;
      hi = 200_000;
    }
    const span = hi - lo || 1;
    let yLo = lo - span * 0.08;
    let yHi = hi + span * 0.08;
    if (range === "All") {
      yLo = Math.min(yLo, 45_000);
      yHi = Math.max(yHi, 215_000);
    }
    return { traces: tr.map(({ _sel, ...t }) => t), yRange: [yLo, yHi] };
  }, [runs, dates, selectedId, xRange, range, heatmaps, xKey, yKey, benchmark]);

  const selectedRun = runs.find((r) => r.id === selectedId);

  const layout = useMemo(
    () => ({
      margin: { l: 22, r: 62, t: 8, b: 28 },
      paper_bgcolor: "#ffffff",
      plot_bgcolor: "#ffffff",
      showlegend: false,
      hovermode: "closest",
      font: { family: "Segoe UI, Inter, -apple-system, Roboto, sans-serif", size: 11, color: "#555" },
      xaxis: {
        type: "date",
        range: xRange,
        tickformat: range === "All" ? "%b '%y" : "%b %d '%y",
        dtick: range === "All" ? "M6" : undefined,
        tick0: "2020-01-01",
        showgrid: false,
        zeroline: false,
        showline: false,
        ticks: "",
        tickfont: { size: 11, color: "#555" },
        fixedrange: false,
      },
      yaxis: {
        side: "right",
        range: yRange,
        tickvals: range === "All" ? [50_000, 100_000, 150_000, 200_000] : undefined,
        ticktext: range === "All" ? ["50k", "100k", "150k", "200k"] : undefined,
        tickformat: "~s",
        gridcolor: "#e8e8e8",
        gridwidth: 1,
        zeroline: false,
        showline: false,
        ticks: "",
        tickfont: { size: 11, color: "#555" },
        title: { text: "EQUITY", font: { size: 10, color: "#777" }, standoff: 8 },
        fixedrange: true,
      },
      shapes: oosStart
        ? [{ type: "line", xref: "x", yref: "paper", x0: oosStart, x1: oosStart, y0: 0, y1: 1, line: { color: "#9e9e9e", width: 1, dash: "dash" } },
           { type: "rect", xref: "x", yref: "paper", x0: oosStart, x1: dates[dates.length - 1], y0: 0, y1: 1, fillcolor: "rgba(0,0,0,0.025)", line: { width: 0 }, layer: "below" }]
        : [],
      annotations: oosStart
        ? [{ x: oosStart, y: 1, xref: "x", yref: "paper", text: "OUT-OF-SAMPLE →", showarrow: false, xanchor: "left", yanchor: "top", xshift: 4, font: { size: 9, color: "#9e9e9e" } }]
        : [],
      dragmode: "zoom",
      hoverlabel: { bgcolor: "#fff", bordercolor: "#ccc", font: { size: 11, color: "#333" } },
    }),
    [xRange, yRange, range, oosStart, dates],
  );

  return (
    <section className="ql-panel ql-panel--equity">
      <div className="ql-panel__head">
        <span className="ql-panel__title">Strategy Equities</span>
        {selectedRun && (
          <span className="ql-chip" title="Click the line again or ✕ to clear">
            {heatmaps.x.name} {fmtParam(selectedRun.params[xKey])} · {heatmaps.y.name}{" "}
            {fmtParam(selectedRun.params[yKey] ?? 0)} · Sharpe {fmtMetric("sharpe", selectedRun.metrics.sharpe)}
            <button className="ql-chip__act" onClick={() => go("backtest", { strategy_key: state?.result_strategy_key ?? state?.config.strategy_key, params: selectedRun.params, data_source: state?.result_data_source ?? state?.config.data_source, autorun: true })} title="Full tear sheet for this parameter set">Tear sheet →</button>
            <button className="ql-chip__act" onClick={() => go("paper", { strategy_key: state?.result_strategy_key ?? state?.config.strategy_key, params: selectedRun.params, data_source: state?.result_data_source ?? state?.config.data_source })} title="Paper-trade this parameter set">Paper →</button>
            <button className="ql-chip__x" onClick={() => onSelect(null)} aria-label="Clear selection">
              ×
            </button>
          </span>
        )}
        <div className="ql-panel__tools">
          {RANGES.map((r) => (
            <button
              key={r}
              className={`ql-range ${range === r ? "is-active" : ""}`}
              onClick={() => setRange(r)}
              title={r === "All" ? "Full history" : `Last ${r} (daily bars: last ${MIN_BARS[r as Exclude<RangeKey, "All">]} bars)`}
            >
              {r}
            </button>
          ))}
          <button className="ql-x" onClick={onClose} aria-label="Close chart" title="Hide chart">
            ✕
          </button>
        </div>
      </div>
      <div className="ql-panel__body">
        <Plot
          data={traces}
          layout={layout}
          onClick={(ev) => {
            const id = ev?.points?.[0]?.data?.meta;
            if (typeof id === "number" && id >= 0) onSelect(id === selectedId ? null : id);
          }}
          onRelayout={(ev) => {
            if (ev && ev["xaxis.autorange"]) setRange("All");
          }}
        />
      </div>
    </section>
  );
}
