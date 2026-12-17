import { useMemo } from "react";
import Plot from "./Plot";
import { HEAT_SCALE, fmtMetric, fmtParam, fmtStd } from "../lib/format";
import type { Diagnostics, Heatmaps, MetricKey, Run } from "../lib/types";
import { METRIC_LABEL } from "../lib/types";

interface Props {
  metric: MetricKey;
  heatmaps: Heatmaps;
  selectedId: number | null;
  onSelect: (id: number | null) => void;
  onClose: () => void;
  emphasized?: boolean;
  runs: Run[];
  bestId?: number | null;
  diagnostics?: Diagnostics;
}

export const heatmapTitle = (metric: string, h: Heatmaps) =>
  `${METRIC_LABEL[metric]} (${h.x.name.toLowerCase().replace(/_/g, " ")}, ${h.y.name.toLowerCase().replace(/_/g, " ")})`;

export default function Heatmap({ metric, heatmaps: h, selectedId, onSelect, onClose, emphasized, runs, bestId, diagnostics }: Props) {
  const z = h[metric];
  const xs = h.x.values;
  const ys = h.y.values;
  const shortLabel = METRIC_LABEL[metric].replace("Compounding Annual Return", "CAR");

  const { data, layout } = useMemo(() => {
    const text = ys.map((y, i) =>
      xs.map((x, j) => {
        const v = z[i]?.[j];
        const head = `${h.x.name}: ${fmtParam(x)}, ${h.y.name}: ${fmtStd(y)} → ${shortLabel}: ${fmtMetric(metric, v)}`;
        const run = runs.find((r) => r.id === h.run_ids[i]?.[j]);
        if (!run) return head;
        const m = run.metrics;
        const extra = [
          `Sharpe 95% CI [${fmtMetric("sharpe", m.sharpe_ci_low)}, ${fmtMetric("sharpe", m.sharpe_ci_high)}] · PSR ${m.psr == null ? "–" : (m.psr * 100).toFixed(0) + "%"}`,
          m.is_sharpe != null ? `IS Sharpe ${fmtMetric("sharpe", m.is_sharpe)} → OOS ${fmtMetric("sharpe", m.oos_sharpe)}` : "",
          `Turnover ${m.turnover == null ? "–" : m.turnover.toFixed(1) + "×/yr"} · breakeven ${m.breakeven_bps == null ? "–" : m.breakeven_bps.toFixed(0) + " bps"}`,
          `β ${m.beta == null ? "–" : m.beta.toFixed(2)} · α ${fmtMetric("car", m.alpha)} · IR ${fmtMetric("sharpe", m.information_ratio)}`,
        ].filter(Boolean);
        return `<b>${head}</b><br><span style="color:#777">${extra.join("<br>")}</span>`;
      }),
    );
    const flat = z.flat().filter((v): v is number => v !== null && v !== undefined);
    const zmin = flat.length ? Math.min(...flat) : 0;
    const zmax = flat.length ? Math.max(...flat) : 1;

    // outline the cell of the selected run
    const shapes: any[] = [];
    if (selectedId !== null) {
      ys.forEach((y, i) =>
        xs.forEach((x, j) => {
          if (h.run_ids[i]?.[j] === selectedId) {
            const dx = xs.length > 1 ? (xs[1] - xs[0]) / 2 : 0.5;
            const dy = ys.length > 1 ? (ys[1] - ys[0]) / 2 : 0.5;
            shapes.push({
              type: "rect", x0: x - dx, x1: x + dx, y0: y - dy, y1: y + dy,
              line: { color: "#1f1f1f", width: 2 }, fillcolor: "rgba(0,0,0,0)",
            });
          }
        }),
      );
    }

    // ★ = objective best (full sample), ◆ = plateau best (3×3 neighbourhood mean)
    const marks: any[] = [];
    const plateauId = diagnostics?.plateau_best?.id;
    ys.forEach((y, i) =>
      xs.forEach((x, j) => {
        const id = h.run_ids[i]?.[j];
        if (id == null) return;
        if (id === bestId) marks.push({ x, y, text: "★", showarrow: false, font: { size: 15, color: "#1f1f1f" }, xshift: id === plateauId ? -7 : 0, hovertext: "Best by objective" });
        if (id === plateauId) marks.push({ x, y, text: "◆", showarrow: false, font: { size: 11, color: "#1f1f1f" }, xshift: id === bestId ? 8 : 0, hovertext: "Plateau best" });
      }),
    );

    const data = [
      {
        type: "heatmap",
        x: xs,
        y: ys,
        z,
        text,
        hovertemplate: "%{text}<extra></extra>",
        colorscale: HEAT_SCALE,
        zmin,
        zmax: zmax === zmin ? zmin + 1e-9 : zmax,
        showscale: false,
        xgap: 0,
        ygap: 0,
        hoverongaps: false,
      },
    ];
    const layout = {
      margin: { l: 58, r: 14, t: 10, b: 44 },
      paper_bgcolor: "#ffffff",
      plot_bgcolor: "#ffffff",
      font: { family: "Segoe UI, Inter, -apple-system, Roboto, sans-serif", size: 11, color: "#555" },
      xaxis: {
        tickvals: xs,
        ticktext: xs.map(fmtParam),
        title: { text: h.x.name, font: { size: 11, color: "#555" }, standoff: 6 },
        showgrid: false, zeroline: false, ticks: "", fixedrange: true,
      },
      yaxis: {
        tickvals: ys,
        ticktext: ys.map((y) => fmtParam(y)),
        title: { text: h.y.name, font: { size: 11, color: "#555" }, standoff: 10 },
        showgrid: false, zeroline: false, ticks: "", fixedrange: true,
      },
      shapes,
      annotations: marks,
      hoverlabel: { bgcolor: "#fff", bordercolor: "#bbb", font: { size: 11, color: "#222" } },
    };
    return { data, layout };
  }, [z, xs, ys, h, metric, selectedId, shortLabel, runs, bestId, diagnostics]);

  const title = heatmapTitle(metric, h);
  return (
    <section className={`ql-panel ql-panel--heat ${emphasized ? "is-emphasized" : ""}`}>
      <div className="ql-panel__head">
        <span className="ql-panel__title ql-ellipsis" title={title}>
          {title}
        </span>
        <div className="ql-panel__tools">
          <button className="ql-x" onClick={onClose} aria-label={`Close ${METRIC_LABEL[metric]}`} title="Hide chart">
            ✕
          </button>
        </div>
      </div>
      <div className="ql-panel__body">
        <Plot
          data={data}
          layout={layout}
          onClick={(ev) => {
            const p = ev?.points?.[0];
            if (!p) return;
            const i = ys.indexOf(p.y);
            const j = xs.indexOf(p.x);
            const id = h.run_ids[i]?.[j] ?? null;
            if (id !== null) onSelect(id === selectedId ? null : id);
          }}
        />
      </div>
    </section>
  );
}
