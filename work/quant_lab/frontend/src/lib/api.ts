// All URLs are relative so the app works standalone and behind jupyter-server-proxy.
const base = "api/";

function xsrf(): Record<string, string> {
  const m = document.cookie.match(/(?:^|;\s*)_xsrf=([^;]+)/);
  return m ? { "X-XSRFToken": decodeURIComponent(m[1]) } : {};
}

export async function req<T = any>(path: string, init?: RequestInit): Promise<T> {
  const r = await fetch(base + path, {
    credentials: "same-origin",
    ...init,
    headers: {
      ...(init?.body && !(init.body instanceof FormData) ? { "Content-Type": "application/json" } : {}),
      ...xsrf(),
      ...(init?.headers || {}),
    },
  });
  if (!r.ok) {
    let msg = `${r.status} ${r.statusText}`;
    try {
      const j = await r.json();
      msg = typeof j.detail === "string" ? j.detail : JSON.stringify(j.detail ?? j);
    } catch {
      /* not json */
    }
    throw new Error(msg);
  }
  return r.json() as Promise<T>;
}

export const get = <T = any>(p: string) => req<T>(p);
export const post = <T = any>(p: string, body: object = {}) => req<T>(p, { method: "POST", body: JSON.stringify(body) });
export const del = <T = any>(p: string) => req<T>(p, { method: "DELETE" });

export const api = {
  state: (since?: number) => get(`state${since ? `?since=${since}` : ""}`),
  optimize: (body: object = {}) => post("optimize", body),
  config: (body: object) => post("config", body),
  reset: () => post("reset"),
  serverStats: () => get("server-stats"),
  symbols: () => get("prisms/symbols"),
  upload: (file: File) => {
    const fd = new FormData();
    fd.append("file", file);
    return req("data/upload", { method: "POST", body: fd });
  },
};
