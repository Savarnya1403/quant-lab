import { useCallback, useEffect, useRef, useState } from "react";
import { get } from "./api";

/** GET a resource, optionally re-polling every `every` ms. */
export function useResource<T = any>(path: string | null, every?: number) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const alive = useRef(true);
  const load = useCallback(async () => {
    if (!path) return;
    setLoading(true);
    try {
      const d = await get<T>(path);
      if (alive.current) {
        setData(d);
        setError(null);
      }
    } catch (e: any) {
      if (alive.current) setError(e.message);
    } finally {
      if (alive.current) setLoading(false);
    }
  }, [path]);
  useEffect(() => {
    alive.current = true;
    load();
    if (!every) return () => { alive.current = false; };
    const t = setInterval(load, every);
    return () => {
      alive.current = false;
      clearInterval(t);
    };
  }, [load, every]);
  return { data, error, loading, reload: load, setData };
}

/** Wrap an async action with busy/error state. */
export function useAction<A extends any[], T>(fn: (...a: A) => Promise<T>) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = useCallback(async (...a: A) => {
    setBusy(true);
    setError(null);
    try {
      return await fn(...a);
    } catch (e: any) {
      setError(e.message);
      throw e;
    } finally {
      setBusy(false);
    }
  }, [fn]);
  return { run, busy, error };
}
