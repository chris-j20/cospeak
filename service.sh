#!/bin/sh
set -eu
cd "$(dirname "$0")"
export PATH="$PWD/.venv/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
exec .venv/bin/python -m uvicorn server:app --host 127.0.0.1 --port "${COSPEAK_PORT:-8825}" \
  --workers 1 --no-access-log --ws-max-size 131072
