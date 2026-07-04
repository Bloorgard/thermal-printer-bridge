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
  if (env.THERMAL_BRIDGE_TRIM_HORIZONTAL !== undefined) config.trimHorizontal = env.THERMAL_BRIDGE_TRIM_HORIZONTAL !== "0";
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
