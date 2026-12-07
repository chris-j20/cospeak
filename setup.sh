#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
python_bin="${PYTHON_BIN:-python3.13}"
for tool in "$python_bin" swift ffmpeg ffprobe; do
  command -v "$tool" >/dev/null || { echo "Install $tool and run setup again." >&2; exit 1; }
done
"$python_bin" -m venv .venv
.venv/bin/python -m pip install --cache-dir .cache/pip -r requirements.lock.txt
