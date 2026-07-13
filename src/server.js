import http from "node:http";
import fs from "node:fs/promises";
import syncFs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { fileToEscpos } from "./image-to-escpos.js";
import { fileToRows } from "./image-to-rows.js";
import { buildMifaJob, PRINT_SPEEDS } from "./mifa-protocol.js";
import { alignPrintMasterRaster, buildPrintMasterJob } from "./printmaster-protocol.js";
import { sendEscpos, sendMifaBle, sendPrintMasterBle, scanBle } from "./send.js";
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
  "POST /jobs": handleJob,
  "POST /scan": handleScan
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
    if (transport === "printmaster") {
      log(`convert start input=${inputPath} protocol=printmaster`);
      const labelWidthMm = Number(params.get("labelWidthMm") ?? config.labelWidthMm);
      const labelHeightMm = Number(params.get("labelHeightMm") ?? config.labelHeightMm);
      const offsetXmm = Number(params.get("offsetXmm") ?? config.offsetXmm);
      const offsetYmm = Number(params.get("offsetYmm") ?? config.offsetYmm);
      const contentWidth = Math.min(384, Math.round(labelWidthMm * 8));
      const raster = await fileToRows(inputPath, {
        ...convertOptions,
        width: contentWidth,
        trim: "0",
        trimHorizontal: "0"
      });
      const alignedRaster = alignPrintMasterRaster(raster, {
        heightDots: Math.round(labelHeightMm * 8),
        offsetXDots: Math.round(offsetXmm * 8),
        offsetYDots: Math.round(offsetYmm * 8)
      });
      bytes = buildPrintMasterJob(alignedRaster, {
        density: params.get("density") ?? config.density,
        paperType: params.get("paperType") ?? config.paperType
      });
      log(`convert done bytes=${bytes.length} rows=${alignedRaster.rows.length} offset=${offsetXmm},${offsetYmm}mm`);
      log("send start");
      result = await enqueueSend(() => sendPrintMasterBle(bytes, {
        output: params.get("output"),
        name: params.get("name") || config.printer.name,
        id: params.get("id") || config.printer.id
      }));
    } else if (transport === "ble" || transport === "mifa") {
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

async function handleScan(req, res) {
  const params = new URL(req.url, `http://${host}`).searchParams;
  const devices = await enqueueSend(() => scanBle({ timeout: params.get("timeout") }));
  respondJson(res, 200, { ok: true, devices });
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
