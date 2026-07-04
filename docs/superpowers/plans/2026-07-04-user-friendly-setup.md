# User-Friendly Setup Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Бридж ставится одной командой, живёт как launchd-сервис и настраивается через веб-страницу вместо env-переменных.

**Architecture:** Новый модуль `src/config.js` — единственный источник настроек (`~/.thermal-bridge/config.json`, приоритет query > file > env > defaults). Сервер получает роутер и API настроек (`/config`, `/status`, `/scan`), страница настроек — статический HTML на `GET /`. BLE-хелпер получает режим `--scan`. install.sh собирает всё: LaunchAgent + CUPS + конфиг.

**Tech Stack:** Node 18+ (ESM, node:test), vanilla HTML/JS, Swift (CoreBluetooth), bash, launchd, CUPS.

Спека: `docs/superpowers/specs/2026-07-04-user-friendly-setup-design.md`.

---

### Task 1: Модуль конфигурации `src/config.js`

**Files:**
- Create: `src/config.js`
- Create: `test/config.test.js`
- Modify: `package.json` (скрипт `test`)

- [ ] **Step 1: Добавить test-скрипт в package.json**

В `package.json` в `"scripts"` добавить:

```json
"test": "node --test test/"
```

- [ ] **Step 2: Написать падающий тест**

Создать `test/config.test.js`:

```js
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tb-config-"));
process.env.THERMAL_BRIDGE_CONFIG_DIR = dir;
const { loadConfig, saveConfig, DEFAULTS } = await import("../src/config.js");
const configFile = path.join(dir, "config.json");

test("defaults without file", () => {
  fs.rmSync(configFile, { force: true });
  const { config, warning } = loadConfig();
  assert.equal(config.width, 384);
  assert.equal(config.printer.name, "Mifa_A20");
  assert.equal(config.trimHorizontal, true);
  assert.equal(warning, null);
});

test("env overrides defaults, file overrides env", () => {
  process.env.THERMAL_BRIDGE_WIDTH = "576";
  fs.rmSync(configFile, { force: true });
  assert.equal(loadConfig().config.width, 576);
  fs.writeFileSync(configFile, JSON.stringify({ width: 384 }));
  assert.equal(loadConfig().config.width, 384);
  delete process.env.THERMAL_BRIDGE_WIDTH;
});

test("broken json falls back to defaults with warning", () => {
  fs.writeFileSync(configFile, "{oops");
  const { config, warning } = loadConfig();
  assert.equal(config.width, DEFAULTS.width);
  assert.ok(warning);
  fs.rmSync(configFile, { force: true });
});

test("saveConfig merges partial updates", () => {
  fs.rmSync(configFile, { force: true });
  saveConfig({ width: 576 });
  saveConfig({ energy: 30000 });
  const stored = JSON.parse(fs.readFileSync(configFile, "utf8"));
  assert.equal(stored.width, 576);
  assert.equal(stored.energy, 30000);
});

test("saveConfig merges printer fields", () => {
  fs.rmSync(configFile, { force: true });
  saveConfig({ printer: { name: "MX10" } });
  saveConfig({ printer: { id: "ABC-123" } });
  const { config } = loadConfig();
  assert.equal(config.printer.name, "MX10");
  assert.equal(config.printer.id, "ABC-123");
});

test("saveConfig rejects invalid values", () => {
  assert.throws(() => saveConfig({ width: 100 }));
  assert.throws(() => saveConfig({ energy: 5 }));
  assert.throws(() => saveConfig({ profile: "warp" }));
  assert.throws(() => saveConfig({ transport: "carrier-pigeon" }));
  assert.throws(() => saveConfig({ tearOffFeed: 999 }));
});
```

- [ ] **Step 3: Убедиться, что тест падает**

Run: `npm test`
Expected: FAIL — `Cannot find module '../src/config.js'`

- [ ] **Step 4: Реализовать `src/config.js`**

```js
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PRINT_SPEEDS } from "./mifa-protocol.js";

export const DEFAULTS = Object.freeze({
  transport: "ble",
  printer: Object.freeze({ name: "Mifa_A20", id: "" }),
  width: 384,
  energy: 40000,
  profile: "safe",
  trim: true,
  trimHorizontal: true,
  dither: true,
  tearOffFeed: 40
});

export function configPath() {
  const dir = process.env.THERMAL_BRIDGE_CONFIG_DIR || path.join(os.homedir(), ".thermal-bridge");
  return path.join(dir, "config.json");
}

export function loadConfig() {
  const config = applyEnv(structuredClone(DEFAULTS));
  let warning = null;

  try {
    const stored = validate(JSON.parse(fs.readFileSync(configPath(), "utf8")));
    const printer = { ...config.printer, ...stored.printer };
    Object.assign(config, stored, { printer });
  } catch (error) {
    if (error.code !== "ENOENT") {
      warning = `config.json: ${error.message}`;
    }
  }

  return { config, warning };
}

export function saveConfig(partial) {
  const patch = validate(partial);
  let stored = {};
  try {
    stored = JSON.parse(fs.readFileSync(configPath(), "utf8"));
  } catch {
    stored = {};
  }

  const next = { ...stored, ...patch };
  if (patch.printer) {
    next.printer = { ...stored.printer, ...patch.printer };
  }

  fs.mkdirSync(path.dirname(configPath()), { recursive: true });
  fs.writeFileSync(configPath(), `${JSON.stringify(next, null, 2)}\n`);
  return loadConfig().config;
}

function applyEnv(config) {
  const env = process.env;
  if (env.THERMAL_BRIDGE_TRANSPORT) config.transport = env.THERMAL_BRIDGE_TRANSPORT;
  if (env.THERMAL_BRIDGE_BLE_NAME) config.printer.name = env.THERMAL_BRIDGE_BLE_NAME;
  if (env.THERMAL_BRIDGE_BLE_ID) config.printer.id = env.THERMAL_BRIDGE_BLE_ID;
  if (env.THERMAL_BRIDGE_WIDTH) config.width = Number(env.THERMAL_BRIDGE_WIDTH);
  if (env.THERMAL_BRIDGE_ENERGY) config.energy = Number(env.THERMAL_BRIDGE_ENERGY);
  if (env.THERMAL_BRIDGE_PRINT_PROFILE) config.profile = env.THERMAL_BRIDGE_PRINT_PROFILE;
  if (env.THERMAL_BRIDGE_TRIM !== undefined) config.trim = env.THERMAL_BRIDGE_TRIM !== "0";
  if (env.THERMAL_BRIDGE_TRIM_HORIZONTAL !== undefined) config.trimHorizontal = env.THERMAL_BRIDGE_TRIM_HORIZONTAL === "1";
  if (env.THERMAL_BRIDGE_DITHER !== undefined) config.dither = env.THERMAL_BRIDGE_DITHER !== "0";
  return config;
}

function validate(input) {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    throw new Error("config must be an object");
  }

  const out = {};

  if (input.transport !== undefined) {
    if (!["ble", "mifa", "escpos"].includes(input.transport)) {
      throw new Error("transport must be ble, mifa or escpos");
    }
    out.transport = input.transport;
  }

  if (input.printer !== undefined) {
    if (typeof input.printer !== "object" || input.printer === null) {
      throw new Error("printer must be an object");
    }
    out.printer = {};
    if (input.printer.name !== undefined) out.printer.name = String(input.printer.name);
    if (input.printer.id !== undefined) out.printer.id = String(input.printer.id);
  }

  if (input.width !== undefined) {
    if (![384, 576].includes(Number(input.width))) {
      throw new Error("width must be 384 or 576");
    }
    out.width = Number(input.width);
  }

  if (input.energy !== undefined) {
    const energy = Number(input.energy);
    if (!Number.isFinite(energy) || energy < 12000 || energy > 65535) {
      throw new Error("energy must be between 12000 and 65535");
    }
    out.energy = Math.round(energy);
  }

  if (input.profile !== undefined) {
    if (!PRINT_SPEEDS[input.profile]) {
      throw new Error(`profile must be one of: ${Object.keys(PRINT_SPEEDS).join(", ")}`);
    }
    out.profile = input.profile;
  }

  for (const key of ["trim", "trimHorizontal", "dither"]) {
    if (input[key] !== undefined) out[key] = Boolean(input[key]);
  }

  if (input.tearOffFeed !== undefined) {
    const feed = Number(input.tearOffFeed);
    if (!Number.isFinite(feed) || feed < 0 || feed > 255) {
      throw new Error("tearOffFeed must be 0..255");
    }
    out.tearOffFeed = Math.round(feed);
  }

  return out;
}
```

- [ ] **Step 5: Прогнать тесты**

Run: `npm test`
Expected: PASS (6 тестов config)

- [ ] **Step 6: Commit**

```bash
git add package.json src/config.js test/config.test.js
git commit -m "feat: config module with file/env/defaults precedence"
```

---

### Task 2: Сервер читает конфиг, API `/config` и `/status`

**Files:**
- Modify: `src/server.js` (полная замена, листинг ниже)
- Modify: `src/mifa-protocol.js` (опция `feed`)
- Create: `test/server.test.js`

- [ ] **Step 1: Опция `feed` в buildMifaJob**

В `src/mifa-protocol.js` заменить начало `buildMifaJob` и вызов `cmdFeedPaper`:

```js
export function buildMifaJob(rows, options = {}) {
  const parsed = Number(options.energy);
  const energy = clamp(Number.isFinite(parsed) && parsed > 0 ? parsed : 40000, 12000, 0xffff);
  const feedParsed = Number(options.feed);
  const feed = clamp(Number.isFinite(feedParsed) ? Math.round(feedParsed) : TEAR_OFF_FEED, 0, 255);
```

и ниже `cmdFeedPaper(TEAR_OFF_FEED)` → `cmdFeedPaper(feed)`.

- [ ] **Step 2: Написать падающие тесты API**

Создать `test/server.test.js`:

```js
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PNG } from "pngjs";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tb-server-"));
const port = 3777;
const base = `http://127.0.0.1:${port}`;
let child;

test.before(async () => {
  child = spawn(process.execPath, [fileURLToPath(new URL("../src/server.js", import.meta.url))], {
    env: {
      ...process.env,
      THERMAL_BRIDGE_PORT: String(port),
      THERMAL_BRIDGE_CONFIG_DIR: dir,
      THERMAL_BRIDGE_LOG: path.join(dir, "server.log")
    },
    stdio: "ignore"
  });
  for (let i = 0; i < 50; i += 1) {
    try {
      await fetch(`${base}/status`);
      return;
    } catch {
      await new Promise(resolve => setTimeout(resolve, 100));
    }
  }
  throw new Error("server did not start");
});

test.after(() => child.kill());

test("GET /status reports version and empty lastJob", async () => {
  const body = await (await fetch(`${base}/status`)).json();
  assert.ok(body.version);
  assert.equal(body.lastJob, null);
});

test("GET /config returns defaults", async () => {
  const body = await (await fetch(`${base}/config`)).json();
  assert.equal(body.config.width, 384);
  assert.equal(body.warning, null);
});

test("POST /config persists, invalid input is 400", async () => {
  let res = await fetch(`${base}/config`, { method: "POST", body: JSON.stringify({ width: 576 }) });
  assert.equal(res.status, 200);
  res = await fetch(`${base}/config`);
  assert.equal((await res.json()).config.width, 576);

  res = await fetch(`${base}/config`, { method: "POST", body: JSON.stringify({ width: 100 }) });
  assert.equal(res.status, 400);

  res = await fetch(`${base}/config`, { method: "POST", body: JSON.stringify({ width: 384 }) });
  assert.equal(res.status, 200);
});

test("POST /jobs prints and updates lastJob", async () => {
  const png = new PNG({ width: 10, height: 10 });
  png.data.fill(0);
  for (let i = 3; i < png.data.length; i += 4) png.data[i] = 255;
  const out = path.join(dir, "out.escpos");
  const res = await fetch(
    `${base}/jobs?ext=png&transport=escpos&output=${encodeURIComponent(out)}`,
    { method: "POST", body: PNG.sync.write(png) }
  );
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.ok(fs.existsSync(out));

  const status = await (await fetch(`${base}/status`)).json();
  assert.equal(status.lastJob.ok, true);
});
```

- [ ] **Step 3: Убедиться, что тесты падают**

Run: `npm test`
Expected: server.test.js FAIL (нет `/status`), config.test.js PASS

- [ ] **Step 4: Переписать `src/server.js`**

Полный новый листинг:

```js
import http from "node:http";
import fs from "node:fs/promises";
import syncFs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { fileToEscpos } from "./image-to-escpos.js";
import { fileToRows } from "./image-to-rows.js";
import { buildMifaJob, PRINT_SPEEDS } from "./mifa-protocol.js";
import { sendEscpos, sendMifaBle } from "./send.js";
import { loadConfig, saveConfig } from "./config.js";

const host = process.env.THERMAL_BRIDGE_HOST || "127.0.0.1";
const port = Number(process.env.THERMAL_BRIDGE_PORT || 3034);
const logPath = process.env.THERMAL_BRIDGE_LOG || "/tmp/thermal-bridge-server.log";
const version = JSON.parse(
  syncFs.readFileSync(fileURLToPath(new URL("../package.json", import.meta.url)), "utf8")
).version;
let sendQueue = Promise.resolve();
let lastJob = null;

const routes = {
  "GET /": servePage("settings.html"),
  "GET /test": servePage("test-page.html"),
  "GET /config": handleGetConfig,
  "POST /config": handlePostConfig,
  "GET /status": handleStatus,
  "POST /jobs": handleJob
};

const server = http.createServer(async (req, res) => {
  const pathname = req.url.split("?")[0];
  const handler = routes[`${req.method} ${pathname}`];
  if (!handler) {
    res.writeHead(404);
    res.end("not found");
    return;
  }

  try {
    await handler(req, res);
  } catch (error) {
    log(`error ${error.stack || error.message}`);
    res.writeHead(500, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: false, error: error.message }));
  }
});

server.listen(port, host, () => {
  console.log(`thermal bridge listening on http://${host}:${port}`);
});

function servePage(name) {
  return async (req, res) => {
    const page = await fs.readFile(fileURLToPath(new URL(`../public/${name}`, import.meta.url)));
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(page);
  };
}

async function handleGetConfig(req, res) {
  const { config, warning } = loadConfig();
  respondJson(res, 200, { config, warning });
}

async function handlePostConfig(req, res) {
  const body = await readBody(req);
  try {
    const config = saveConfig(JSON.parse(body.toString("utf8")));
    log(`config saved ${JSON.stringify(config)}`);
    respondJson(res, 200, { ok: true, config });
  } catch (error) {
    respondJson(res, 400, { ok: false, error: error.message });
  }
}

async function handleStatus(req, res) {
  const { warning } = loadConfig();
  respondJson(res, 200, { version, warning, lastJob });
}

async function handleJob(req, res) {
  const { config } = loadConfig();
  const params = new URL(req.url, `http://${host}`).searchParams;
  const rawExt = params.get("ext") || "pdf";
  const ext = /^[a-z0-9]{1,8}$/i.test(rawExt) ? rawExt.toLowerCase() : "pdf";
  const inputPath = path.join(os.tmpdir(), `thermal-bridge-job-${tmpSuffix()}.${ext}`);

  try {
    log(`request start url=${req.url}`);
    const body = await readBody(req);
    log(`request body bytes=${body.length}`);
    await fs.writeFile(inputPath, body);

    const transport = params.get("transport") || config.transport;
    const convertOptions = {
      width: params.get("width") ?? config.width,
      threshold: params.get("threshold") || process.env.THERMAL_BRIDGE_THRESHOLD,
      dither: boolFlag(params.get("dither"), config.dither),
      trim: boolFlag(params.get("trim"), config.trim),
      trimHorizontal: boolFlag(params.get("trimHorizontal"), config.trimHorizontal),
      trimPadding: params.get("trimPadding") ?? process.env.THERMAL_BRIDGE_TRIM_PADDING,
      feedLines: params.get("feedLines") ?? process.env.THERMAL_BRIDGE_FEED_LINES
    };

    let bytes;
    let result;
    if (transport === "ble" || transport === "mifa") {
      log(`convert start input=${inputPath} protocol=mifa`);
      const raster = await fileToRows(inputPath, convertOptions);
      const profileName = params.get("profile") || config.profile;
      const profile = PRINT_SPEEDS[profileName] || PRINT_SPEEDS.safe;
      bytes = buildMifaJob(raster.rows, {
        energy: params.get("energy") ?? config.energy,
        feed: params.get("feed") ?? config.tearOffFeed
      });
      log(`convert done bytes=${bytes.length} rows=${raster.rows.length} profile=${profileName}`);
      log("send start");
      result = await enqueueSend(() => sendMifaBle(bytes, {
        output: params.get("output"),
        name: params.get("name") || config.printer.name,
        id: params.get("id") || config.printer.id,
        chunkSize: profile.chunkSize,
        chunkPause: profile.chunkPause,
        rowPause: profile.rowPause,
        batchRows: profile.batchRows,
        batchPause: profile.batchPause
      }));
    } else {
      log(`convert start input=${inputPath} protocol=escpos`);
      bytes = await fileToEscpos(inputPath, convertOptions);
      log(`convert done bytes=${bytes.length}`);
      log("send start");
      result = await enqueueSend(() => sendEscpos(bytes, {
        device: params.get("device"),
        output: params.get("output"),
        baudRate: params.get("baudRate")
      }));
    }
    log(`send done ${JSON.stringify(result)}`);
    lastJob = { at: new Date().toISOString(), ok: true, transport, bytes: bytes.length };

    respondJson(res, 200, { ok: true, bytes: bytes.length, result });
  } catch (error) {
    lastJob = { at: new Date().toISOString(), ok: false, error: error.message };
    throw error;
  } finally {
    await fs.unlink(inputPath).catch(() => {});
  }
}

function respondJson(res, status, body) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

function boolFlag(value, fallback) {
  if (value === null || value === undefined) {
    return fallback ? "1" : "0";
  }
  return value;
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const maxBytes = 50 * 1024 * 1024;
    const chunks = [];
    let received = 0;
    const timer = setTimeout(() => {
      req.destroy(new Error("Request body timeout"));
    }, 30000);

    req.on("data", chunk => {
      received += chunk.length;
      if (received > maxBytes) {
        req.destroy(new Error(`Request body exceeds ${maxBytes} bytes`));
        return;
      }
      chunks.push(chunk);
    });
    req.on("error", error => {
      clearTimeout(timer);
      reject(error);
    });
    req.on("end", () => {
      clearTimeout(timer);
      resolve(Buffer.concat(chunks));
    });
  });
}

function log(message) {
  syncFs.appendFileSync(logPath, `[${new Date().toISOString()}] ${message}\n`);
}

function enqueueSend(send) {
  const result = sendQueue.then(send, send);
  sendQueue = result.then(() => {}, () => {});
  return result;
}

function tmpSuffix() {
  return `${Date.now()}-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
}
```

Примечание: `GET /` теперь отдаёт `public/settings.html` (появится в Task 4). До Task 4 корень будет отвечать 500 — тесты это не проверяют, ок.

- [ ] **Step 5: Прогнать тесты**

Run: `npm test`
Expected: PASS (config + server)

- [ ] **Step 6: Ручная проверка печати с конфигом**

```bash
mkdir -p /tmp/tb-manual && THERMAL_BRIDGE_CONFIG_DIR=/tmp/tb-manual THERMAL_BRIDGE_PORT=3098 node src/server.js &
curl -s -X POST --data '{"width":576}' http://127.0.0.1:3098/config
curl -s http://127.0.0.1:3098/config   # width: 576
kill %1
```

- [ ] **Step 7: Commit**

```bash
git add src/server.js src/mifa-protocol.js test/server.test.js
git commit -m "feat: config-driven server with /config and /status API"
```

---

### Task 3: BLE-скан: `--scan` в хелпере + `POST /scan`

**Files:**
- Modify: `tools/ble-send.swift`
- Modify: `src/send.js` (функция `scanBle`, общий `helperPath`)
- Modify: `src/server.js` (роут `POST /scan`)

- [ ] **Step 1: Режим `--scan` в ble-send.swift**

После строки `let forceWriteResponse = args.contains("--write-response")` добавить:

```swift
let scanMode = args.contains("--scan")
```

Заменить загрузку payload (`guard !filePath.isEmpty ... fail(...)`) на:

```swift
let payload: Data
if scanMode {
  payload = Data()
} else if !filePath.isEmpty, let data = try? Data(contentsOf: URL(fileURLWithPath: filePath)) {
  payload = data
} else {
  fail("usage: swift tools/ble-send.swift --file /tmp/job.bin [--name Mifa_A20] | --scan [--timeout 8]")
}
```

Перед `let sender = Sender(` добавить класс сканера:

```swift
final class Scanner: NSObject, CBCentralManagerDelegate {
  var central: CBCentralManager!
  var seen = [UUID: (name: String, rssi: Int)]()

  override init() {
    super.init()
    central = CBCentralManager(delegate: self, queue: DispatchQueue.main)
  }

  func centralManagerDidUpdateState(_ central: CBCentralManager) {
    guard central.state == .poweredOn else {
      if central.state != .unknown && central.state != .resetting {
        fail("Bluetooth is not powered on: \(central.state.rawValue)")
      }
      return
    }
    central.scanForPeripherals(withServices: nil, options: [CBCentralManagerScanOptionAllowDuplicatesKey: false])
  }

  func centralManager(_ central: CBCentralManager, didDiscover peripheral: CBPeripheral, advertisementData: [String: Any], rssi RSSI: NSNumber) {
    let name = peripheral.name ?? (advertisementData[CBAdvertisementDataLocalNameKey] as? String) ?? ""
    guard !name.isEmpty else { return }
    seen[peripheral.identifier] = (name, RSSI.intValue)
  }

  func printResults() {
    for (id, info) in seen {
      let escaped = info.name
        .replacingOccurrences(of: "\\", with: "\\\\")
        .replacingOccurrences(of: "\"", with: "\\\"")
      print("{\"name\":\"\(escaped)\",\"id\":\"\(id.uuidString)\",\"rssi\":\(info.rssi)}")
    }
  }
}
```

Заменить создание Sender и таймаут в конце файла:

```swift
let sender: Sender? = scanMode ? nil : Sender(
  payload: payload,
  nameFilter: nameFilter,
  idFilter: idFilter,
  preferredServiceUUIDs: preferredServiceUUIDs,
  chunkSize: chunkSize,
  chunkPauseMs: chunkPauseMs,
  rowPauseMs: rowPauseMs,
  batchRows: batchRows,
  batchPauseMs: batchPauseMs
)
let scanner: Scanner? = scanMode ? Scanner() : nil
_ = sender

DispatchQueue.main.asyncAfter(deadline: .now() + timeoutSeconds) {
  if let scanner {
    scanner.central.stopScan()
    scanner.printResults()
    exit(0)
  }
  fail("BLE send timed out")
}
RunLoop.main.run()
```

- [ ] **Step 2: Пересобрать хелпер и проверить скан руками**

```bash
./scripts/build-ble-helper.sh
./tools/thermal-bridge-ble-send --scan --timeout 5
```

Expected: строки JSON `{"name":"...","id":"...","rssi":-60}` (включая принтер, если он включён); exit 0.

- [ ] **Step 3: `scanBle` в src/send.js**

Вынести путь хелпера в функцию и добавить экспорт:

```js
function bleHelperPath(options = {}) {
  return options.helper || process.env.THERMAL_BRIDGE_BLE_HELPER
    || fileURLToPath(new URL("../tools/thermal-bridge-ble-send", import.meta.url));
}

export async function scanBle(options = {}) {
  const helperPath = bleHelperPath(options);
  try {
    await fs.access(helperPath);
  } catch {
    throw new Error("BLE helper is not built. Run: ./scripts/build-ble-helper.sh");
  }

  const timeout = String(options.timeout || 8);
  const result = await spawnFile(helperPath, ["--scan", "--timeout", timeout]);
  return result.stdout
    .split("\n")
    .map(line => line.trim())
    .filter(Boolean)
    .map(line => JSON.parse(line));
}
```

В `sendMifaBle` заменить вычисление `helperPath` на `const helperPath = bleHelperPath(options);` (блок с `fs.access` оставить).

- [ ] **Step 4: Роут `POST /scan` в src/server.js**

В импорт добавить `scanBle`:

```js
import { sendEscpos, sendMifaBle, scanBle } from "./send.js";
```

В `routes` добавить `"POST /scan": handleScan`, рядом с другими хендлерами:

```js
async function handleScan(req, res) {
  const params = new URL(req.url, `http://${host}`).searchParams;
  const devices = await enqueueSend(() => scanBle({ timeout: params.get("timeout") }));
  respondJson(res, 200, { ok: true, devices });
}
```

- [ ] **Step 5: Ручная проверка через сервер**

```bash
THERMAL_BRIDGE_CONFIG_DIR=/tmp/tb-manual THERMAL_BRIDGE_PORT=3098 node src/server.js &
curl -s -X POST http://127.0.0.1:3098/scan | head -c 400
kill %1
```

Expected: `{"ok":true,"devices":[...]}` через ~8 секунд.

- [ ] **Step 6: Прогнать тесты и закоммитить**

Run: `npm test` — PASS.

```bash
git add tools/ble-send.swift tools/thermal-bridge-ble-send src/send.js src/server.js
git commit -m "feat: BLE scan mode and POST /scan endpoint"
```

---

### Task 4: Страница настроек

**Files:**
- Create: `public/settings.html`
- Modify: `docs/superpowers/specs/2026-07-04-user-friendly-setup-design.md` (тест-печать — canvas на клиенте)

- [ ] **Step 1: Создать `public/settings.html`**

```html
<!doctype html>
<html lang="ru">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Thermal Bridge — настройки</title>
  <style>
    * { box-sizing: border-box; }
    body {
      margin: 0; padding: 32px 16px; background: #eef1f4; color: #111;
      font-family: -apple-system, BlinkMacSystemFont, "Helvetica Neue", Arial, sans-serif;
    }
    main { max-width: 560px; margin: 0 auto; display: grid; gap: 16px; }
    section {
      background: #fff; border: 1px solid #d4d9de; border-radius: 8px;
      padding: 18px; display: grid; gap: 12px;
    }
    h1 { margin: 0; font-size: 22px; }
    h2 { margin: 0; font-size: 15px; }
    label { display: flex; align-items: center; justify-content: space-between; gap: 12px; font-size: 14px; }
    select, input[type="number"] { font: inherit; padding: 4px 8px; }
    input[type="range"] { width: 220px; }
    button {
      height: 38px; border: 0; border-radius: 6px; background: #111; color: #fff;
      font: inherit; cursor: pointer; padding: 0 16px;
    }
    button.secondary { background: #e4e8ec; color: #111; }
    button:disabled { opacity: .5; cursor: default; }
    #devices { display: grid; gap: 6px; }
    #devices button { height: 32px; }
    .device { display: flex; align-items: center; justify-content: space-between; gap: 8px; font-size: 14px; }
    .note { margin: 0; color: #59616a; font-size: 13px; line-height: 1.4; }
    .msg { font-size: 13px; min-height: 18px; }
    .msg.ok { color: #1a7f37; }
    .msg.err { color: #b42318; }
  </style>
</head>
<body>
<main>
  <h1>Thermal Bridge</h1>

  <section>
    <h2>Статус</h2>
    <p class="note" id="status">Загрузка…</p>
  </section>

  <section>
    <h2>Принтер</h2>
    <p class="note">Сейчас: <b id="currentPrinter">—</b></p>
    <button id="scanBtn" type="button">Найти принтер</button>
    <div id="devices"></div>
    <p class="msg" id="printerMsg"></p>
  </section>

  <section>
    <h2>Печать</h2>
    <label>Ширина ленты
      <select id="width">
        <option value="384">58 мм (384 точки)</option>
        <option value="576">80 мм (576 точек)</option>
      </select>
    </label>
    <label>Яркость <input id="energy" type="range" min="12000" max="65535" step="500"></label>
    <label>Скорость
      <select id="profile">
        <option value="fast">быстро</option>
        <option value="balanced">сбалансированно</option>
        <option value="safe">надёжно</option>
        <option value="slow">медленно</option>
      </select>
    </label>
    <label>Обрезать белые поля по бокам <input id="trimHorizontal" type="checkbox"></label>
    <label>Дизеринг (полутона для картинок) <input id="dither" type="checkbox"></label>
    <label>Отступ после печати (строк) <input id="tearOffFeed" type="number" min="0" max="255"></label>
    <button id="saveBtn" type="button">Сохранить</button>
    <p class="msg" id="saveMsg"></p>
  </section>

  <section>
    <h2>Проверка</h2>
    <button id="testBtn" type="button" class="secondary">Пробная печать</button>
    <p class="msg" id="testMsg"></p>
    <p class="note">Для печати текста из системного диалога: <a href="/test">страница-чек</a>
      (у неё нет полей). Приложения с жёсткими полями (TextEdit) на узкой ленте
      печатают текст узкой колонкой — это их ограничение, не бриджа.</p>
  </section>
</main>
<script>
const el = id => document.getElementById(id);
let config = null;

async function api(url, options) {
  const res = await fetch(url, options);
  const body = await res.json();
  if (!res.ok || body.ok === false) throw new Error(body.error || res.statusText);
  return body;
}

function show(id, text, ok) {
  el(id).textContent = text;
  el(id).className = `msg ${ok ? "ok" : "err"}`;
}

async function load() {
  const [conf, status] = await Promise.all([api("/config"), api("/status")]);
  config = conf.config;
  el("width").value = String(config.width);
  el("energy").value = config.energy;
  el("profile").value = config.profile;
  el("trimHorizontal").checked = config.trimHorizontal;
  el("dither").checked = config.dither;
  el("tearOffFeed").value = config.tearOffFeed;
  el("currentPrinter").textContent = config.printer.name || config.printer.id || "не выбран";
  const jobText = status.lastJob
    ? `последнее задание: ${status.lastJob.ok ? "ок" : `ошибка — ${status.lastJob.error}`} (${status.lastJob.at})`
    : "заданий ещё не было";
  el("status").textContent = `Бридж работает, версия ${status.version}. ${jobText}`
    + (conf.warning ? ` Внимание: ${conf.warning}` : "");
}

el("saveBtn").onclick = async () => {
  try {
    await api("/config", {
      method: "POST",
      body: JSON.stringify({
        width: Number(el("width").value),
        energy: Number(el("energy").value),
        profile: el("profile").value,
        trimHorizontal: el("trimHorizontal").checked,
        dither: el("dither").checked,
        tearOffFeed: Number(el("tearOffFeed").value)
      })
    });
    show("saveMsg", "Сохранено", true);
    load();
  } catch (error) {
    show("saveMsg", error.message, false);
  }
};

el("scanBtn").onclick = async () => {
  el("scanBtn").disabled = true;
  show("printerMsg", "Ищу принтеры (~8 секунд)…", true);
  el("devices").replaceChildren();
  try {
    const { devices } = await api("/scan", { method: "POST" });
    if (!devices.length) {
      show("printerMsg", "Ничего не найдено. Принтер включён?", false);
      return;
    }
    show("printerMsg", "", true);
    for (const device of devices.sort((a, b) => b.rssi - a.rssi)) {
      const row = document.createElement("div");
      row.className = "device";
      const label = document.createElement("span");
      label.textContent = `${device.name} (сигнал ${device.rssi})`;
      const pick = document.createElement("button");
      pick.type = "button";
      pick.textContent = "Выбрать";
      pick.onclick = async () => {
        await api("/config", {
          method: "POST",
          body: JSON.stringify({ printer: { name: device.name, id: device.id } })
        });
        show("printerMsg", `Выбран ${device.name}`, true);
        load();
      };
      row.append(label, pick);
      el("devices").append(row);
    }
  } catch (error) {
    show("printerMsg", error.message, false);
  } finally {
    el("scanBtn").disabled = false;
  }
};

el("testBtn").onclick = async () => {
  el("testBtn").disabled = true;
  show("testMsg", "Печатаю…", true);
  try {
    const width = config ? config.width : 384;
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = 220;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, width, 220);
    ctx.fillStyle = "#000";
    ctx.font = "bold 28px -apple-system";
    ctx.fillText("Thermal Bridge", 8, 36);
    ctx.font = "16px -apple-system";
    ctx.fillText(new Date().toLocaleString("ru-RU"), 8, 64);
    ctx.fillText("Ширина: " + width + " точек", 8, 88);
    const grad = ctx.createLinearGradient(8, 0, width - 8, 0);
    grad.addColorStop(0, "#000");
    grad.addColorStop(1, "#fff");
    ctx.fillStyle = grad;
    ctx.fillRect(8, 108, width - 16, 40);
    ctx.fillStyle = "#000";
    for (let x = 8; x < width - 8; x += 8) ctx.fillRect(x, 168, 4, 24);
    const blob = await new Promise(resolve => canvas.toBlob(resolve, "image/png"));
    const result = await api("/jobs?ext=png&trim=0", { method: "POST", body: blob });
    show("testMsg", `Отправлено (${result.bytes} байт)`, true);
    load();
  } catch (error) {
    show("testMsg", error.message, false);
  } finally {
    el("testBtn").disabled = false;
  }
};

load().catch(error => show("status", error.message, false));
</script>
</body>
</html>
```

- [ ] **Step 2: Обновить спеку (тест-печать на клиенте)**

В `docs/superpowers/specs/2026-07-04-user-friendly-setup-design.md` удалить строку
`| POST /test-print | печать встроенного образца |` из таблицы API и заменить пункт
блока «Тест» на: «Тест: страница рисует образец (текст + градиент + штрихи) на
canvas и отправляет его как PNG в `POST /jobs` — серверного эндпоинта не нужно».

- [ ] **Step 3: Ручная проверка страницы**

```bash
THERMAL_BRIDGE_CONFIG_DIR=/tmp/tb-manual THERMAL_BRIDGE_OUTPUT=/tmp/tb-manual/test.escpos THERMAL_BRIDGE_PORT=3098 node src/server.js
```

Открыть `http://127.0.0.1:3098/`: статус загружается, настройки видны, сохранение
работает (проверить `cat /tmp/tb-manual/config.json`), «Найти принтер» выводит
список, «Пробная печать» пишет файл `test.escpos`, ссылка `/test` открывает чек.

- [ ] **Step 4: Прогнать тесты и закоммитить**

Run: `npm test` — PASS.

```bash
git add public/settings.html docs/superpowers/specs/2026-07-04-user-friendly-setup-design.md
git commit -m "feat: settings page with printer scan and test print"
```

---

### Task 5: LaunchAgent + install.sh + uninstall.sh

**Files:**
- Create: `install.sh`
- Create: `uninstall.sh`

- [ ] **Step 1: Создать `install.sh`**

```bash
#!/usr/bin/env bash
set -euo pipefail

TARBALL_URL="${THERMAL_BRIDGE_TARBALL:-https://github.com/PLACEHOLDER_USER/thermal-printer-bridge/archive/refs/heads/main.tar.gz}"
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
  rsync -a --delete --exclude node_modules --exclude .git "$SRC_DIR/" "$APP_DIR/"
else
  TMP_DIR="$(mktemp -d)"
  echo "Скачиваю Thermal Bridge…"
  curl -fsSL "$TARBALL_URL" | tar -xz -C "$TMP_DIR" --strip-components 1
  rsync -a --delete --exclude node_modules "$TMP_DIR/" "$APP_DIR/"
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
  </dict>
</dict>
</plist>
PLIST

launchctl bootout "gui/$(id -u)/local.thermal-bridge" 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" "$PLIST_PATH"
echo "Сервис запущен (автостарт при входе в систему)."

echo "Для установки системного принтера потребуется пароль администратора."
sudo install -m 755 "$APP_DIR/cups/thermal-bridge" /usr/libexec/cups/backend/thermal-bridge
sudo launchctl kickstart -k system/org.cups.cupsd 2>/dev/null || true
sudo lpadmin -p Thermal_Bridge -E -v "thermal-bridge://default" \
  -P "$APP_DIR/cups/thermal-bridge.ppd" \
  -o printer-is-shared=false -o printer-error-policy=retry-current-job
lpoptions -p Thermal_Bridge -o PageSize=Receipt58 >/dev/null
echo "Принтер Thermal_Bridge добавлен."

sleep 1
open "http://127.0.0.1:3034" || true
echo
echo "Готово! Настройки: http://127.0.0.1:3034"
echo "Удаление: bash $APP_DIR/uninstall.sh"
```

`PLACEHOLDER_USER` заменить на реальный GitHub-логин при публикации (отдельный
коммит после создания репозитория на GitHub).

- [ ] **Step 2: Создать `uninstall.sh`**

```bash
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
```

- [ ] **Step 3: Сделать исполняемыми**

```bash
chmod +x install.sh uninstall.sh
```

- [ ] **Step 4: Ручная проверка полного цикла на своей машине**

```bash
./install.sh --local
launchctl print "gui/$(id -u)/local.thermal-bridge" | head -5   # state = running
curl -s http://127.0.0.1:3034/status                              # {"version":...}
```

Открыть `http://127.0.0.1:3034`, выбрать принтер сканом, «Пробная печать» —
лента печатается. Напечатать что-нибудь через Cmd+P → Thermal_Bridge.
Затем `bash ~/.thermal-bridge/app/uninstall.sh` (ответить `n` на удаление
настроек), убедиться, что сервис пропал (`launchctl print ...` → ошибка),
и снова `./install.sh --local` — идемпотентность.

Внимание: до этого шага остановить дев-инстансы сервера, чтобы не занять порт 3034.

- [ ] **Step 5: Commit**

```bash
git add install.sh uninstall.sh
git commit -m "feat: one-command install with launchd service and CUPS setup"
```

---

### Task 6: README для конечного пользователя

**Files:**
- Modify: `README.md` (полная замена)

- [ ] **Step 1: Переписать README.md**

```markdown
# Thermal Printer Bridge

Печать на дешёвый BLE-термопринтер (Mifa/catprinter и совместимые ESC/POS)
из любого приложения macOS через обычный диалог печати (Cmd+P).

## Установка (одна команда)

```bash
curl -fsSL https://raw.githubusercontent.com/PLACEHOLDER_USER/thermal-printer-bridge/main/install.sh | bash
```

Скрипт спросит пароль администратора один раз (для установки системного
принтера) и в конце откроет страницу настроек. Дальше:

1. Включите принтер.
2. На странице настроек нажмите «Найти принтер» и выберите свой.
3. Нажмите «Пробная печать».

Готово: в любом приложении Cmd+P → принтер **Thermal_Bridge** →
Paper Size «58 mm receipt».

## Настройки

`http://127.0.0.1:3034` — ширина ленты, яркость, скорость, обрезка полей,
дизеринг. Настройки хранятся в `~/.thermal-bridge/config.json` и применяются
сразу, без перезапуска.

## Ограничения печати текста

Приложения с жёсткими полями документа (например, TextEdit) на узкой ленте
оставляют тексту колонку в несколько миллиметров — переносы строк делает само
приложение, бридж не может это исправить. Что работает хорошо:

- страница-чек `http://127.0.0.1:3034/test` — набрали текст, Cmd+P, полей нет;
- браузер (в диалоге печати поля → «Нет»);
- Pages и другие приложения с настраиваемыми полями;
- картинки и PDF без полей.

## Обновление и удаление

Обновление — повторно выполнить команду установки.
Удаление: `bash ~/.thermal-bridge/app/uninstall.sh`.

## Для разработки

```bash
npm install
THERMAL_BRIDGE_OUTPUT=/tmp/job.escpos npm start   # debug без принтера
npm test
```

Архитектура: приложение → CUPS backend → локальный HTTP-бридж (127.0.0.1:3034)
→ рендер PDF/PNG → монохромный растр (дизеринг Аткинсона) → BLE (протокол
Mifa) или serial ESC/POS. Дизайн: `docs/superpowers/specs/`.
```

`PLACEHOLDER_USER` заменить на реальный логин вместе с install.sh.

- [ ] **Step 2: Прогнать тесты, финальный коммит**

Run: `npm test` — PASS.

```bash
git add README.md
git commit -m "docs: user-facing README with one-command install"
```

---

## Self-Review (выполнен)

- **Покрытие спеки:** конфиг → Task 1–2; страница и API → Task 2–4; скан → Task 3;
  LaunchAgent/install/uninstall/`--local` → Task 5; README с ограничениями → Task 6.
  `POST /test-print` заменён на canvas-печать с клиента — спека правится в Task 4 Step 2.
- **Плейсхолдеры:** единственный намеренный — `PLACEHOLDER_USER` (GitHub-логин
  неизвестен до публикации), помечен в Task 5 и Task 6.
- **Согласованность типов:** `loadConfig()/saveConfig()` (Task 1) используются в
  server.js (Task 2) с теми же сигнатурами; `scanBle` (Task 3) — как в импорте;
  формы страницы (Task 4) шлют ключи, которые принимает `validate` (Task 1).
```
