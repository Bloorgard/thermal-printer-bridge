import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { SerialPort } from "serialport";
import { spawnFile } from "./spawn-file.js";

export async function sendEscpos(buffer, options = {}) {
  const output = options.output || process.env.THERMAL_BRIDGE_OUTPUT;
  if (output) {
    await fs.writeFile(output, buffer);
    return { mode: "file", output };
  }

  const device = options.device || process.env.THERMAL_BRIDGE_DEVICE;
  if (!device) {
    throw new Error("Set THERMAL_BRIDGE_DEVICE=/dev/cu.* or THERMAL_BRIDGE_OUTPUT=/tmp/job.escpos");
  }

  const baudRate = Number(options.baudRate || process.env.THERMAL_BRIDGE_BAUD || 9600);
  const port = new SerialPort({ path: device, baudRate, autoOpen: false, lock: false });
  const chunkSize = Number(options.chunkSize || process.env.THERMAL_BRIDGE_CHUNK_SIZE || 512);
  const chunkDelay = Number(options.chunkDelay || process.env.THERMAL_BRIDGE_CHUNK_DELAY || 25);

  await withTimeout(callback => port.open(callback), 10000, "open serial port");

  for (let offset = 0; offset < buffer.length; offset += chunkSize) {
    const chunk = buffer.subarray(offset, offset + chunkSize);
    await withTimeout(callback => port.write(chunk, callback), 10000, "write serial data");
    await new Promise(resolve => setTimeout(resolve, chunkDelay));
  }

  if (process.env.THERMAL_BRIDGE_DRAIN === "0") {
    await new Promise(resolve => setTimeout(resolve, 1000));
  } else {
    await withTimeout(callback => port.drain(callback), 15000, "drain serial data");
  }

  await withTimeout(callback => port.close(callback), 10000, "close serial port");

  return { mode: "serial", device, baudRate, bytes: buffer.length, chunkSize, chunkDelay };
}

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
  let result;
  try {
    result = await spawnFile(helperPath, ["--scan", "--timeout", timeout]);
  } catch (error) {
    if (error.message.includes("not powered on")) {
      throw new Error("Bluetooth выключен. Включи его и попробуй снова.");
    }
    throw error;
  }
  return result.stdout
    .split("\n")
    .map(line => line.trim())
    .filter(Boolean)
    .map(line => JSON.parse(line));
}

export async function sendMifaBle(buffer, options = {}) {
  return sendBle(buffer, "mifa", options);
}

export async function sendPrintMasterBle(buffer, options = {}) {
  return sendBle(buffer, "printmaster", options);
}

async function sendBle(buffer, protocol, options = {}) {
  const output = options.output || process.env.THERMAL_BRIDGE_OUTPUT;
  if (output) {
    await fs.writeFile(output, buffer);
    return { mode: "file", output, protocol };
  }

  const jobPath = path.join(os.tmpdir(), `thermal-bridge-${protocol}-${Date.now()}-${process.pid}-${Math.random().toString(36).slice(2, 8)}.bin`);
  await fs.writeFile(jobPath, buffer);

  const name = options.name || process.env.THERMAL_BRIDGE_BLE_NAME || (protocol === "printmaster" ? "P50" : "Mifa_A20");
  const id = options.id || process.env.THERMAL_BRIDGE_BLE_ID || "";
  const chunkSize = String(options.chunkSize || process.env.THERMAL_BRIDGE_BLE_CHUNK_SIZE || (protocol === "printmaster" ? 90 : 60));
  const chunkPause = String(options.chunkPause || process.env.THERMAL_BRIDGE_BLE_CHUNK_PAUSE || (protocol === "printmaster" ? 8 : 18));
  const rowPause = String(options.rowPause || process.env.THERMAL_BRIDGE_BLE_ROW_PAUSE || 16);
  const batchRows = String(options.batchRows || process.env.THERMAL_BRIDGE_BLE_BATCH_ROWS || 48);
  const batchPause = String(options.batchPause || process.env.THERMAL_BRIDGE_BLE_BATCH_PAUSE || 420);
  const timeout = String(options.timeout || process.env.THERMAL_BRIDGE_BLE_TIMEOUT || 60);

  const helperPath = bleHelperPath(options);
  try {
    await fs.access(helperPath);
  } catch {
    throw new Error(`BLE helper is not built. Run: ./scripts/build-ble-helper.sh`);
  }

  let result;
  try {
    result = await spawnFile(helperPath, [
      "--file",
      jobPath,
      "--name",
      name,
      "--id",
      id,
      "--protocol",
      protocol,
      "--chunk-size",
      chunkSize,
      "--chunk-pause",
      chunkPause,
      "--row-pause",
      rowPause,
      "--batch-rows",
      batchRows,
      "--batch-pause",
      batchPause,
      "--timeout",
      timeout
    ]);
  } finally {
    await fs.unlink(jobPath).catch(() => {});
  }

  return {
    mode: "ble",
    protocol,
    name,
    id,
    bytes: buffer.length,
    chunkSize: Number(chunkSize),
    chunkPause: Number(chunkPause),
    rowPause: Number(rowPause),
    batchRows: Number(batchRows),
    batchPause: Number(batchPause),
    stdout: result.stdout.trim(),
    stderr: result.stderr.trim()
  };
}

function withTimeout(run, ms, label) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Timed out while trying to ${label}`)), ms);

    run(error => {
      clearTimeout(timer);
      if (error) {
        reject(error);
        return;
      }

      resolve();
    });
  });
}
