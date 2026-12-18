import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { api } from "./api";
import type { QuantState } from "./types";

export type ViewId =
  | "overview" | "optimize" | "backtest" | "walkforward" | "strategies"
  | "data" | "portfolio" | "paper" | "experiments" | "research"
  | "eslive" | "esoptions" | "esquant";

export interface Intent {
  strategy_key?: string;
  params?: Record<string, any>;
  data_source?: string;
  autorun?: boolean;
  notebook?: string;
}

interface Ctx {
  state: QuantState | null;
  error: string | null;
  view: ViewId;
  intent: Intent | null;
  go: (v: ViewId, intent?: Intent) => void;
  notify: (msg: string, kind?: "ok" | "err") => void;
  refresh: () => void;
}

const C = createContext<Ctx>(null as any);
export const useApp = () => useContext(C);

const parseHash = (): ViewId => {
  const v = window.location.hash.replace(/^#\/?/, "").split("?")[0] as ViewId;
  return (["overview", "optimize", "backtest", "walkforward", "strategies", "data", "portfolio", "paper", "experiments", "research",
    "eslive", "esoptions", "esquant"] as ViewId[]).includes(v) ? v : "optimize";
};

export function AppProvider({ children, notify }: { children: ReactNode; notify: Ctx["notify"] }) {
  const [state, setState] = useState<QuantState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [view, setView] = useState<ViewId>(parseHash());
  const [intent, setIntent] = useState<Intent | null>(null);
  const versionRef = useRef<number | undefined>(undefined);
  const statusRef = useRef("Completed");
  const kick = useRef<() => void>(() => {});

  useEffect(() => {
    // back/forward or a typed URL: drop any cross-module intent so views start from clean defaults
    const onHash = () => {
      setIntent(null);
      setView(parseHash());
    };
    window.addEventListener("hashchange", onHash);
    window.addEventListener("popstate", onHash);
    return () => {
      window.removeEventListener("hashchange", onHash);
      window.removeEventListener("popstate", onHash);
    };
  }, []);

  // Poll the shared optimisation state (notebook runs and dashboard runs both land here)
  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      clearTimeout(timer);
      try {
        const s = await api.state(versionRef.current);
        if (!alive) return;
        if (s.changed !== false) {
          versionRef.current = s.version;
          statusRef.current = s.status;
          setState(s as QuantState);
        }
        setError(null);
      } catch (e: any) {
        if (alive) setError(e.message || "Backend unreachable");
      }
      if (alive) timer = setTimeout(poll, statusRef.current === "Running" ? 400 : 1000);
    };
    kick.current = poll;
    poll();
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, []);

  const go = useCallback((v: ViewId, i?: Intent) => {
    // pushState doesn't fire hashchange, so the intent set here survives the navigation
    if (window.location.hash !== `#/${v}`) history.pushState(null, "", `#/${v}`);
    setIntent(i ?? null);
    setView(v);
  }, []);

  return (
    <C.Provider value={{ state, error, view, intent, go, notify, refresh: () => kick.current() }}>{children}</C.Provider>
  );
}
