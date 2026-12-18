import { useEffect, useState, type ReactNode } from "react";
import { ViewHeader } from "../../components/ui";
import { money, num, signed } from "../../lib/fmt";
import { useResource } from "../../lib/hooks";

export const ES_GREEN = "#26a69a";
export const ES_RED = "#ef5350";

/** Live ES ticker used as the header of every ES page. */
export function EsHeader({ title, sub, tabs }: { title: string; sub: string; tabs?: ReactNode }) {
  const q = useResource<any>("es/quote", 500).data;
  return (
    <>
      <ViewHeader title={title} sub={sub} cells={q ? [
        { label: `${q.symbol} Last`, value: q.last.toFixed(2), tone: q.change >= 0 ? "green" : "red" },
        { label: "Change", value: `${q.change >= 0 ? "+" : ""}${q.change.toFixed(2)} (${signed(q.change_pct)})`, tone: q.change >= 0 ? "green" : "red" },
        { label: "Bid × Ask", value: `${q.bid.toFixed(2)} × ${q.ask.toFixed(2)}`, tone: "dark", title: `${q.bid_size} × ${q.ask_size}` },
        { label: "Volume", value: q.volume.toLocaleString(), tone: "dark" },
        { label: "VWAP", value: num(q.vwap, 2), tone: "blue" },
        { label: "Cum Δ", value: `${q.cum_delta >= 0 ? "+" : ""}${q.cum_delta.toLocaleString()}`, tone: q.cum_delta >= 0 ? "green" : "red" },
        { label: "Regime", value: q.regime, tone: q.regime === "Volatile" ? "red" : q.regime === "Trending" ? "amber" : "green" },
        { label: `${q.date} ET`, value: q.time, tone: "muted", title: "Simulated exchange clock (4× real time)" },
      ] : []} />
      {tabs}
    </>
  );
}

/** Tab state mirrored into the URL (#/view?tab=x) so refresh/back keep the sub-page. */
export function useTab<T extends string>(def: T, allowed: readonly T[]): [T, (t: T) => void] {
  const read = () => {
    const m = window.location.hash.match(/[?&]tab=([a-z0-9_-]+)/i);
    return (m && (allowed as readonly string[]).includes(m[1]) ? m[1] : def) as T;
  };
  const [tab, setTab] = useState<T>(read);
  useEffect(() => {
    const h = () => setTab(read());
    window.addEventListener("hashchange", h);
    return () => window.removeEventListener("hashchange", h);
  }, []);
  const set = (t: T) => {
    const base = window.location.hash.split("?")[0] || "#/";
    history.replaceState(null, "", `${base}?tab=${t}`);
    setTab(t);
  };
  return [tab, set];
}

export function SubTabs<T extends string>({ tabs, value, onChange }: { tabs: { id: T; label: string; hint?: string }[]; value: T; onChange: (t: T) => void }) {
  return (
    <div className="ql-subtabs">
      {tabs.map((t) => (
        <button key={t.id} className={`ql-subtab ${t.id === value ? "is-active" : ""}`} onClick={() => onChange(t.id)} title={t.hint}>{t.label}</button>
      ))}
    </div>
  );
}

export function Formula({ children }: { children: ReactNode }) {
  return <div className="ql-formula">{children}</div>;
}

export const usd = money;
