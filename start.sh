#!/usr/bin/env bash
# Local (non-Docker) launcher: JupyterLab on :8888 with the Quant Lab registered.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
[[ -x "$ROOT/.venv/bin/python" ]] || python3.11 -m venv "$ROOT/.venv"
export PATH="$ROOT/.venv/bin:$PATH"
export JUPYTER_CONFIG_DIR="$ROOT/.jupyter"          # keep config local to this project
export QUANTLAB_DATA_DIR="$ROOT/work/data"
if [[ ! -f "$JUPYTER_CONFIG_DIR/jupyter_server_config.d/prisms_quant_lab.json" ]]; then
  PYTHON="$ROOT/.venv/bin/python" "$ROOT/work/quant_lab/install_extension.sh"
fi
exec jupyter lab --no-browser --ip=127.0.0.1 --port="${PORT:-8888}" \
  --ServerApp.root_dir="$ROOT/work" \
  --IdentityProvider.token="${QUANTLAB_TOKEN:-}" \
  --ServerApp.default_url="/quant-lab/" --LabApp.default_url="/quant-lab/"
