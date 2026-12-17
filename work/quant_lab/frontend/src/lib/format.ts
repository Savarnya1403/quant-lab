// 30 distinct, slightly muted rainbow hues (blues, greens, oranges, purples, pinks).
export const LINE_COLORS: string[] = Array.from({ length: 30 }, (_, i) => {
  const hue = Math.round((i * 137.508) % 360); // golden-angle spacing → neighbours never look alike
  const sat = [62, 52, 70][i % 3];
  const light = [56, 50, 62][(i >> 1) % 3];
  return `hsl(${hue}, ${sat}%, ${light}%)`;
});

// Red → orange → yellow → green → cyan → blue (worst → best)
export const HEAT_SCALE: [number, string][] = [
  [0.0, "#ee4a1c"],
  [0.15, "#f47f20"],
  [0.3, "#f2b32a"],
  [0.45, "#e2d83a"],
  [0.6, "#b4e24c"],
  [0.75, "#7ef06a"],
  [0.88, "#5fc8a8"],
  [1.0, "#5a8ef0"],
];

export const fmtParam = (v: number) => (Number.isInteger(v) ? String(v) : v.toFixed(1));
export const fmtStd = (v: number) => v.toFixed(1);

export function fmtMetric(metric: string, v: number | null | undefined): string {
  if (v === null || v === undefined || Number.isNaN(v)) return "–";
  if (metric === "drawdown" || metric === "car" || metric === "total_return" || metric === "volatility")
    return `${(v * 100).toFixed(2)}%`;
  return v.toFixed(2);
}

export const truncate = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1).trimEnd() + " …" : s);
