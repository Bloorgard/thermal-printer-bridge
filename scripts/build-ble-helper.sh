#!/bin/bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"

env CLANG_MODULE_CACHE_PATH="${TMPDIR:-/tmp}/thermal-bridge-clang-cache" \
  swiftc "$ROOT/tools/ble-send.swift" \
    -o "$ROOT/tools/thermal-bridge-ble-send" \
    -Xlinker -sectcreate \
    -Xlinker __TEXT \
    -Xlinker __info_plist \
    -Xlinker "$ROOT/tools/ble-send-info.plist"

chmod +x "$ROOT/tools/thermal-bridge-ble-send"
codesign --force --sign - --identifier local.thermal-bridge.ble-send "$ROOT/tools/thermal-bridge-ble-send"
echo "Built BLE helper: $ROOT/tools/thermal-bridge-ble-send"
