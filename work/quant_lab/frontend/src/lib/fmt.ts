export const isNum = (v: any): v is number => typeof v === "number" && Number.isFinite(v);
export const pct = (v: any, d = 1) => (isNum(v) ? `${(v * 100).toFixed(d)}%` : "–");
export const num = (v: any, d = 2) => (isNum(v) ? v.toFixed(d) : "–");
export const money = (v: any, d = 0) =>
  isNum(v) ? `${v < 0 ? "-" : ""}$${Math.abs(v).toLocaleString(undefined, { maximumFractionDigits: d, minimumFractionDigits: d })}` : "–";
export const signed = (v: any, d = 2) => (isNum(v) ? `${v >= 0 ? "+" : ""}${(v * 100).toFixed(d)}%` : "–");
export const tone = (v: any, good = 0) => (isNum(v) ? (v > good ? "pos" : v < good ? "neg" : "") : "");
export const ago = (ts?: number) => {
  if (!ts) return "–";
  const s = Date.now() / 1000 - ts;
  if (s < 60) return `${Math.round(s)}s ago`;
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  if (s < 86400) return `${Math.round(s / 3600)}h ago`;
  return new Date(ts * 1000).toLocaleDateString();
};
export const paramStr = (p?: Record<string, any>) =>
  p ? Object.entries(p).map(([k, v]) => `${k}=${typeof v === "number" && !Number.isInteger(v) ? +v.toFixed(3) : v}`).join(", ") : "";

/** Keep only parameters the strategy declares; fill the rest from its defaults. */
export const fitParams = (defaults: Record<string, any> | undefined, given: Record<string, any> | undefined) =>
  defaults ? Object.fromEntries(Object.entries(defaults).map(([k, v]) => [k, given && k in given ? given[k] : v])) : given || {};
