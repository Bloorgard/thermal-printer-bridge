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

const host = process.env.THERMAL_BRIDGE_HOST || "127.0.0.1";
const port = Number(process.env.THERMAL_BRIDGE_PORT || 3034);
const logPath = process.env.THERMAL_BRIDGE_LOG || "/tmp/thermal-bridge-server.log";
let sendQueue = Promise.resolve();

const server = http.createServer(async (req, res) => {
  let inputPath;
  try {
    if (req.method !== "POST" || req.url.split("?")[0] !== "/jobs") {
      if (req.method === "GET" && req.url.split("?")[0] === "/") {
        const pagePath = fileURLToPath(new URL("../public/test-page.html", import.meta.url));
        const page = await fs.readFile(pagePath);
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        res.end(page);
        return;
      }

      res.writeHead(404);
      res.end("not found");
      return;
    }

    const params = new URL(req.url, `http://${host}`).searchParams;
    const rawExt = params.get("ext") || "pdf";
    const ext = /^[a-z0-9]{1,8}$/i.test(rawExt) ? rawExt.toLowerCase() : "pdf";
    inputPath = path.join(os.tmpdir(), `thermal-bridge-job-${tmpSuffix()}.${ext}`);
    log(`request start url=${req.url}`);
    const body = await readBody(req);
    log(`request body bytes=${body.length}`);
    await fs.writeFile(inputPath, body);

    const transport = params.get("transport") || process.env.THERMAL_BRIDGE_TRANSPORT || "escpos";
    const convertOptions = {
      width: params.get("width") || process.env.THERMAL_BRIDGE_WIDTH,
      threshold: params.get("threshold") || process.env.THERMAL_BRIDGE_THRESHOLD,
      dither: params.get("dither") ?? process.env.THERMAL_BRIDGE_DITHER,
      feedLines: params.get("feedLines") || process.env.THERMAL_BRIDGE_FEED_LINES,
      trim: params.get("trim") ?? process.env.THERMAL_BRIDGE_TRIM,
      trimHorizontal: params.get("trimHorizontal") ?? process.env.THERMAL_BRIDGE_TRIM_HORIZONTAL,
      trimPadding: params.get("trimPadding") ?? process.env.THERMAL_BRIDGE_TRIM_PADDING
    };

    let bytes;
    let result;
    if (transport === "ble" || transport === "mifa") {
      log(`convert start input=${inputPath} protocol=mifa`);
      const raster = await fileToRows(inputPath, convertOptions);
      const profileName = params.get("profile") || process.env.THERMAL_BRIDGE_PRINT_PROFILE || "safe";
      const profile = PRINT_SPEEDS[profileName] || PRINT_SPEEDS.safe;
      bytes = buildMifaJob(raster.rows, {
        energy: params.get("energy") || process.env.THERMAL_BRIDGE_ENERGY
      });
      log(`convert done bytes=${bytes.length} rows=${raster.rows.length} profile=${profileName}`);
      log("send start");
      result = await enqueueSend(() => sendMifaBle(bytes, {
        output: params.get("output"),
        name: params.get("name"),
        id: params.get("id"),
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

    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: true, bytes: bytes.length, result }));
  } catch (error) {
    log(`error ${error.stack || error.message}`);
    res.writeHead(500, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: false, error: error.message }));
  } finally {
    if (inputPath) {
      await fs.unlink(inputPath).catch(() => {});
    }
  }
});

server.listen(port, host, () => {
  console.log(`thermal bridge listening on http://${host}:${port}`);
});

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
