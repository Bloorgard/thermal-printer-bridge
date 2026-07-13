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
  const stub = path.join(dir, "ble-stub.sh");
  fs.writeFileSync(stub, `#!/bin/sh\necho '{"name":"Mifa_A20","id":"AAAA-BBBB","rssi":-55}'\necho '{"name":"Other","id":"CCCC-DDDD","rssi":-80}'\n`);
  fs.chmodSync(stub, 0o755);

  child = spawn(process.execPath, [fileURLToPath(new URL("../src/server.js", import.meta.url))], {
    env: {
      ...process.env,
      THERMAL_BRIDGE_PORT: String(port),
      THERMAL_BRIDGE_CONFIG_DIR: dir,
      THERMAL_BRIDGE_LOG: path.join(dir, "server.log"),
      THERMAL_BRIDGE_BLE_HELPER: stub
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

test("POST /scan returns devices from helper", async () => {
  const res = await fetch(`${base}/scan`, { method: "POST" });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(body.devices.length, 2);
  assert.equal(body.devices[0].name, "Mifa_A20");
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

test("POST /jobs builds a Print Master job for P50", async () => {
  const png = new PNG({ width: 40, height: 30 });
  png.data.fill(255);
  const out = path.join(dir, "out-printmaster.bin");
  const res = await fetch(
    `${base}/jobs?ext=png&transport=printmaster&labelWidthMm=40&output=${encodeURIComponent(out)}`,
    { method: "POST", body: PNG.sync.write(png) }
  );
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(body.result.protocol, "printmaster");
  const job = fs.readFileSync(out);
  assert.deepEqual(job.subarray(0, 3), Buffer.from([0x1f, 0xb2, 0x00]));
  assert.ok(job.includes(Buffer.from([0x1f, 0x80, 0x01, 0x20])));
  assert.ok(job.includes(Buffer.from([0x1f, 0x10, 0x00, 0x30])));
});
