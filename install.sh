#!/usr/bin/env bash
set -euo pipefail

TARBALL_URL="${THERMAL_BRIDGE_TARBALL:-https://github.com/Bloorgard/thermal-printer-bridge/archive/refs/heads/main.tar.gz}"
BASE_DIR="$HOME/.thermal-bridge"
APP_DIR="$BASE_DIR/app"
PLIST_PATH="$HOME/Library/LaunchAgents/local.thermal-bridge.plist"
LOG_DIR="$HOME/Library/Logs"
LOCAL_MODE=0
[ "${1:-}" = "--local" ] && LOCAL_MODE=1

if [ "$(uname)" != "Darwin" ]; then
  echo "Thermal Bridge работает только на macOS." >&2
  exit 1
fi

if ! command -v node >/dev/null; then
  if command -v brew >/dev/null; then
    echo "Node.js не найден — ставлю через Homebrew…"
    brew install node
  else
    echo "Нужен Node.js. Установи https://nodejs.org или Homebrew (https://brew.sh) и запусти скрипт снова." >&2
    exit 1
  fi
fi
NODE_BIN="$(command -v node)"

mkdir -p "$APP_DIR" "$LOG_DIR"
if [ "$LOCAL_MODE" = "1" ]; then
  SRC_DIR="$(cd "$(dirname "$0")" && pwd)"
  rsync -a --delete --exclude node_modules --exclude .git --exclude .claude "$SRC_DIR/" "$APP_DIR/"
else
  TMP_DIR="$(mktemp -d)"
  trap 'rm -rf "$TMP_DIR"' EXIT
  echo "Скачиваю Thermal Bridge…"
  curl -fsSL "$TARBALL_URL" | tar -xz -C "$TMP_DIR" --strip-components 1
  rsync -a --delete --exclude node_modules --exclude .claude "$TMP_DIR/" "$APP_DIR/"
  rm -rf "$TMP_DIR"
fi

echo "Ставлю зависимости…"
(cd "$APP_DIR" && npm install --omit=dev --no-fund --no-audit --silent)

if command -v swiftc >/dev/null && xcode-select -p >/dev/null 2>&1; then
  echo "Пересобираю нативные хелперы…"
  (cd "$APP_DIR" && bash scripts/build-ble-helper.sh && bash scripts/build-render-helper.sh)
else
  echo "swiftc не найден — использую предсобранные хелперы из репозитория."
fi

if [ ! -f "$BASE_DIR/config.json" ]; then
  (cd "$APP_DIR" && "$NODE_BIN" -e "import('./src/config.js').then(m => m.saveConfig({}))")
  echo "Создан конфиг: $BASE_DIR/config.json"
fi

cat > "$PLIST_PATH" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>local.thermal-bridge</string>
  <key>ProgramArguments</key>
  <array>
    <string>$NODE_BIN</string>
    <string>$APP_DIR/src/server.js</string>
  </array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>$LOG_DIR/thermal-bridge.log</string>
  <key>StandardErrorPath</key><string>$LOG_DIR/thermal-bridge.log</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>THERMAL_BRIDGE_LOG</key><string>$LOG_DIR/thermal-bridge-server.log</string>
    <key>PATH</key><string>/usr/bin:/bin:/usr/sbin:/sbin</string>
  </dict>
</dict>
</plist>
PLIST

launchctl bootout "gui/$(id -u)/local.thermal-bridge" 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" "$PLIST_PATH"
echo "Сервис запущен (автостарт при входе в систему)."

echo "Для установки системного принтера потребуется пароль администратора."
echo "(Сервис уже установлен: если этот шаг сорвётся, просто запусти скрипт ещё раз.)"
sudo install -m 755 "$APP_DIR/cups/thermal-bridge" /usr/libexec/cups/backend/thermal-bridge
sudo launchctl kickstart -k system/org.cups.cupsd 2>/dev/null || true
sudo lpadmin -p Thermal_Bridge -E -v "thermal-bridge://default" \
  -P "$APP_DIR/cups/thermal-bridge.ppd" \
  -o printer-is-shared=false -o printer-error-policy=retry-current-job
lpoptions -p Thermal_Bridge -o PageSize=Receipt58 >/dev/null || true
echo "Принтер Thermal_Bridge добавлен."

sleep 1
open "http://127.0.0.1:3034" || true
echo
echo "Готово! Настройки: http://127.0.0.1:3034"
echo "Удаление: bash $APP_DIR/uninstall.sh"
