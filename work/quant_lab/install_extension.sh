#!/usr/bin/env bash
# Registers the PRISMS Quant Lab dashboard in JupyterLab:
#   * Launcher tile "PRISMS Quant Lab" that opens the dashboard as a main-area tab
#     (jupyter-server-proxy, new_browser_tab=false) at /quant-lab/
#   * FastAPI backend is launched on demand by jupyter-server-proxy
#   * prisms_quant is pip-installed (editable) so every kernel can import it
# Usage: ./install_extension.sh            (uses `python` / `jupyter` on PATH)
#        PYTHON=/path/to/python ./install_extension.sh
set -euo pipefail
QL_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PY="${PYTHON:-$(command -v python3 || command -v python)}"
DATA_DIR="${QUANTLAB_DATA_DIR:-$(cd "$QL_DIR/.." && pwd)/data}"
mkdir -p "$DATA_DIR"

echo "==> Installing prisms_quant (editable) with $PY"
"$PY" -m pip install -q -e "$QL_DIR"
if [[ "${SKIP_REQUIREMENTS:-0}" != "1" ]]; then
  "$PY" -m pip install -q -r "$QL_DIR/requirements.txt"
fi

if [[ ! -f "$QL_DIR/frontend/dist/index.html" ]]; then
  if command -v npm >/dev/null; then
    echo "==> Building dashboard frontend"
    (cd "$QL_DIR/frontend" && npm ci --no-audit --no-fund && npm run build)
  else
    echo "!! npm not found and frontend/dist missing — build the frontend first" >&2; exit 1
  fi
fi

# The proxy is registered via the `jupyter_serverproxy_servers` entry point in pyproject.toml
"$PY" - <<'PYCHK'
from importlib.metadata import entry_points
eps = [e.name for e in entry_points(group="jupyter_serverproxy_servers")]
assert "quant-lab" in eps, f"entry point missing: {eps}"
print("==> jupyter-server-proxy entry point registered:", eps)
PYCHK
"$PY" -m jupyter labextension disable "@jupyterlab/apputils-extension:announcements" >/dev/null 2>&1 || true
echo "    App:        http://localhost:8888/  (PRISMS Quant Lab is the landing page)"
echo "    Dashboard:  http://localhost:8888/quant-lab/"
echo "    Notebook:   http://localhost:8888/lab/tree/quant_lab/templates/starter_momentum.ipynb"
