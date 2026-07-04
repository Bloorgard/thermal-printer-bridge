# Thermal Printer Bridge

MVP-бридж для печати из системного диалога macOS/CUPS на ESC/POS термопринтер.

Схема:

```text
Любое приложение
  -> Print
  -> CUPS virtual printer
  -> cups/backend/thermal-bridge
  -> local Node bridge
  -> PDF/PNG/JPEG -> monochrome ESC/POS raster
  -> Bluetooth serial / USB serial
  -> thermal printer
```

## Что уже есть

- локальный HTTP bridge-сервис;
- CUPS backend-скрипт;
- конвертация PDF/PNG/JPEG в ESC/POS raster;
- отправка в serial-порт через `serialport`;
- debug-режим, который пишет ESC/POS bytes в файл вместо принтера.

## Ограничения MVP

- рассчитано на macOS/CUPS;
- PDF рендерится через системный `sips`, поэтому сложные многостраничные PDF пока лучше проверять отдельно;
- BLE GATT-принтеры не поддержаны напрямую, нужен serial-like порт `/dev/tty.*` или USB serial;
- ширина печати задаётся в пикселях: часто `384`, `576` или `832`.

## Установка зависимостей

```bash
npm install
```

## Локальный запуск

Для debug без реального принтера:

```bash
THERMAL_BRIDGE_OUTPUT=/tmp/thermal-job.escpos npm start
```

Bridge по умолчанию слушает `127.0.0.1:3034`.

Для реального serial-порта:

```bash
THERMAL_BRIDGE_DEVICE=/dev/tty.YOUR_PRINTER THERMAL_BRIDGE_WIDTH=384 npm start
```

Список портов:

```bash
ls /dev/tty.*
```

## Проверка конвертации

```bash
npm run test:convert -- ./sample.pdf /tmp/sample.escpos 384
```

## Установка CUPS backend

Скрипт требует `sudo`, потому что CUPS backend кладётся в системную папку:

```bash
sudo ./scripts/install-macos-cups.sh
```

После этого в macOS можно добавить принтер:

```bash
sudo ./scripts/add-macos-printer.sh
```

Для MVP удобнее сначала держать `npm start` открытым в отдельном терминале.

macOS больше не поддерживает raw queues, поэтому команда с `-m raw` не используется.
