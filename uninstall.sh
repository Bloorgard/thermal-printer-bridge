#!/usr/bin/env bash
set -uo pipefail

launchctl bootout "gui/$(id -u)/local.thermal-bridge" 2>/dev/null || true
rm -f "$HOME/Library/LaunchAgents/local.thermal-bridge.plist"
echo "Сервис остановлен и удалён."

echo "Для удаления системного принтера потребуется пароль администратора."
sudo lpadmin -x Thermal_Bridge 2>/dev/null || true
sudo rm -f /usr/libexec/cups/backend/thermal-bridge
echo "Принтер удалён."

read -r -p "Удалить настройки и приложение ($HOME/.thermal-bridge)? [y/N] " answer
if [ "${answer:-n}" = "y" ] || [ "${answer:-n}" = "Y" ]; then
  rm -rf "$HOME/.thermal-bridge"
  echo "Файлы удалены."
fi
echo "Готово."
