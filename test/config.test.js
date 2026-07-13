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

test("saveConfig keeps scalar fields when printer is added later", () => {
  fs.rmSync(configFile, { force: true });
  saveConfig({ width: 576 });
  saveConfig({ printer: { name: "X" } });
  const { config } = loadConfig();
  assert.equal(config.width, 576);
  assert.equal(config.printer.name, "X");
});

test("saveConfig rejects invalid values", () => {
  assert.throws(() => saveConfig({ width: 100 }));
  assert.throws(() => saveConfig({ energy: 5 }));
  assert.throws(() => saveConfig({ profile: "warp" }));
  assert.throws(() => saveConfig({ transport: "carrier-pigeon" }));
  assert.throws(() => saveConfig({ density: 16 }));
  assert.throws(() => saveConfig({ paperType: "receipt" }));
  assert.throws(() => saveConfig({ labelWidthMm: 60 }));
  assert.throws(() => saveConfig({ labelHeightMm: 5 }));
  assert.throws(() => saveConfig({ offsetXmm: 11 }));
  assert.throws(() => saveConfig({ offsetYmm: -11 }));
  assert.throws(() => saveConfig({ tearOffFeed: 999 }));
});

test("supports Print Master settings", () => {
  fs.rmSync(configFile, { force: true });
  saveConfig({ transport: "printmaster", density: 5, paperType: "gap", labelWidthMm: 40, labelHeightMm: 30, offsetXmm: -0.4, offsetYmm: 0.3 });
  const { config } = loadConfig();
  assert.equal(config.transport, "printmaster");
  assert.equal(config.density, 5);
  assert.equal(config.paperType, "gap");
  assert.equal(config.labelWidthMm, 40);
  assert.equal(config.labelHeightMm, 30);
  assert.equal(config.offsetXmm, -0.375);
  assert.equal(config.offsetYmm, 0.25);
});
