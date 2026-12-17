import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// base "./" → all asset + API URLs are relative, so the same build works standalone
// (http://localhost:8765/) and behind jupyter-server-proxy (http://localhost:8888/quant-lab/).
export default defineConfig({
  base: "./",
  plugins: [react()],
  server: { port: 5173, proxy: { "/api": "http://127.0.0.1:8765" } },
  build: { outDir: "dist", chunkSizeWarningLimit: 4000 },
});
