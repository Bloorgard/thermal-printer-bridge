#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
BACKEND_SRC="$ROOT_DIR/cups/thermal-bridge"
BACKEND_DST="/usr/libexec/cups/backend/thermal-bridge"

install -m 755 "$BACKEND_SRC" "$BACKEND_DST"
launchctl kickstart -k system/org.cups.cupsd 2>/dev/null || true

echo "Installed CUPS backend: $BACKEND_DST"
echo "Add printer URI: thermal-bridge://default"
echo "Example URI with width: thermal-bridge://default?width=384"
echo "Node runtime: $(head -n 1 "$BACKEND_SRC")"
