#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
PPD="$ROOT_DIR/cups/thermal-bridge.ppd"

lpadmin \
  -p Thermal_Bridge \
  -E \
  -v thermal-bridge://default \
  -P "$PPD" \
  -o printer-is-shared=false \
  -o printer-error-policy=retry-current-job

lpoptions -p Thermal_Bridge -o PageSize=Receipt58
echo "Added printer: Thermal_Bridge"
