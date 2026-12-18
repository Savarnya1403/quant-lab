import { useApp, type ViewId } from "../lib/store";

const I = (d: string) => <svg width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" strokeLinecap="round"><path d={d} /></svg>;

export const NAV: { id: ViewId; label: string; icon: JSX.Element; group: number }[] = [
  { id: "overview", label: "Overview", group: 0, icon: I("M3 3h6v6H3zM11 3h6v4h-6zM11 9h6v8h-6zM3 11h6v6H3z") },
  { id: "optimize", label: "Optimize", group: 1, icon: I("M3 3h4v4H3zM8 3h4v4H8zM13 3h4v4h-4zM3 8h4v4H3zM8 8h4v4H8zM13 8h4v4h-4zM3 13h4v4H3zM8 13h4v4H8zM13 13h4v4h-4z") },
  { id: "backtest", label: "Backtest", group: 1, icon: I("M2 16l5-6 3 3 7-9M13 4h4v4") },
  { id: "walkforward", label: "Walk-Fwd", group: 1, icon: I("M2 5h6v10H2zM8 5h4v10M12 5h6v10h-6M14 10h2") },
  { id: "strategies", label: "Strategies", group: 1, icon: I("M7 5L3 10l4 5M13 5l4 5-4 5M11 3L9 17") },
  { id: "data", label: "Data", group: 2, icon: I("M10 2c4 0 7 1.3 7 3s-3 3-7 3-7-1.3-7-3 3-3 7-3zM3 5v10c0 1.7 3 3 7 3s7-1.3 7-3V5M3 10c0 1.7 3 3 7 3s7-1.3 7-3") },
  { id: "portfolio", label: "Portfolio", group: 2, icon: I("M10 2a8 8 0 108 8h-8zM12 1v7h7a7 7 0 00-7-7z") },
  { id: "paper", label: "Paper", group: 2, icon: I("M10 2v3M10 15v3M4 10H1M19 10h-3M5 5l2 2M13 13l2 2M15 5l-2 2M7 13l-2 2M10 7a3 3 0 110 6 3 3 0 010-6z") },
  { id: "eslive", label: "ES Live", group: 4, icon: I("M3 4h5M3 8h8M3 12h4M3 16h9M13 4h4M15 8h2M12 12h5M14 16h3") },
  { id: "esoptions", label: "ES Options", group: 4, icon: I("M2 16c3 0 4-10 8-10s5 10 8 10M2 18h16") },
  { id: "esquant", label: "ES Quant", group: 4, icon: I("M2 15l3-5 3 3 3-8 3 6 4-4M2 18h16") },
  { id: "experiments", label: "History", group: 3, icon: I("M10 4v6l4 2M10 1a9 9 0 11-9 9") },
  { id: "research", label: "Research", group: 3, icon: I("M4 2h9l3 3v13H4zM7 8h6M7 11h6M7 14h4") },
];

export default function Rail() {
  const { view, go, state } = useApp();
  const running = state?.status === "Running";
  return (
    <nav className="ql-rail" aria-label="Modules">
      <div className="ql-rail__logo" title="PRISMS Quant Lab">
        <svg width="26" height="26" viewBox="0 0 48 48"><rect x="6" y="30" width="8" height="8" fill="#ee4a1c" /><rect x="14" y="30" width="8" height="8" fill="#f2b32a" /><rect x="22" y="30" width="8" height="8" fill="#7ef06a" /><rect x="30" y="30" width="8" height="8" fill="#5a8ef0" /><path d="M6 24 L14 15 L21 19 L30 8 L42 12" fill="none" stroke="#4caf50" strokeWidth="3.5" /></svg>
      </div>
      {NAV.map((n, i) => (
        <div key={n.id}>
          {i > 0 && NAV[i - 1].group !== n.group && <div className="ql-rail__sep" />}
          <button className={`ql-rail__item ${view === n.id ? "is-active" : ""}`} onClick={() => go(n.id)} title={n.label}>
            {n.icon}
            <span>{n.label}</span>
            {n.id === "optimize" && running && <i className="ql-rail__dot" />}
          </button>
        </div>
      ))}
    </nav>
  );
}
