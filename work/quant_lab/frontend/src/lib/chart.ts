export const C = {
  strategy: "#3d7be0",
  benchmark: "rgba(70,70,70,0.75)",
  hindsight: "#f0a030",
  green: "#4caf50",
  red: "#e53935",
  grid: "#ececec",
  text: "#555",
  purple: "#8e7cc3",
};

export const FONT = "Segoe UI, Inter, -apple-system, Roboto, sans-serif";

export function baseLayout(o: any = {}) {
  return {
    margin: { l: 48, r: 16, t: 10, b: 30, ...(o.margin || {}) },
    paper_bgcolor: "#fff",
    plot_bgcolor: "#fff",
    font: { family: FONT, size: 11, color: C.text },
    showlegend: o.showlegend ?? false,
    legend: { orientation: "h", x: 0, y: 1.12, font: { size: 10 }, bgcolor: "rgba(0,0,0,0)" },
    hovermode: o.hovermode ?? "x unified",
    hoverlabel: { bgcolor: "#fff", bordercolor: "#ccc", font: { size: 11, color: "#333" } },
    xaxis: { showgrid: false, zeroline: false, ticks: "", linecolor: "#ddd", ...(o.xaxis || {}) },
    yaxis: { gridcolor: C.grid, zeroline: false, ticks: "", ...(o.yaxis || {}) },
    ...Object.fromEntries(Object.entries(o).filter(([k]) => !["margin", "xaxis", "yaxis"].includes(k))),
  };
}

// Diverging red→white→green for returns; reused for correlation (blue/red)
export const RET_SCALE: [number, string][] = [[0, "#d73027"], [0.35, "#f6a582"], [0.5, "#f7f7f7"], [0.65, "#a6d96a"], [1, "#1a9850"]];
export const CORR_SCALE: [number, string][] = [[0, "#2166ac"], [0.5, "#f7f7f7"], [1, "#b2182b"]];
