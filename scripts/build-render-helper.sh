#!/bin/bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"

env CLANG_MODULE_CACHE_PATH="${TMPDIR:-/tmp}/thermal-bridge-clang-cache" \
  swiftc "$ROOT/tools/render-pdf.swift" \
    -o "$ROOT/tools/thermal-bridge-render-pdf"

chmod +x "$ROOT/tools/thermal-bridge-render-pdf"
echo "Built PDF render helper: $ROOT/tools/thermal-bridge-render-pdf"
