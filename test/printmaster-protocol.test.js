import test from "node:test";
import assert from "node:assert/strict";
import zlib from "node:zlib";
import { alignPrintMasterRaster, buildPrintMasterJob } from "../src/printmaster-protocol.js";

test("builds a P50 Print Master job with compressed MSB-first raster", () => {
  const rows = [Buffer.alloc(48), Buffer.alloc(48)];
  rows[0][0] = 0x01;
  const job = buildPrintMasterJob({ width: 384, height: 2, rows }, {
    density: 5,
    paperType: "gap"
  });

  assert.deepEqual(job.subarray(0, 3), Buffer.from([0x1f, 0xb2, 0x00]));
  assert.deepEqual(job.subarray(3, 7), Buffer.from([0x1f, 0x80, 0x01, 0x20]));
  assert.deepEqual(job.subarray(7, 11), Buffer.from([0x1f, 0x70, 0x01, 0x05]));
  assert.deepEqual(job.subarray(11, 15), Buffer.from([0x1f, 0x60, 0x01, 0x01]));
  assert.deepEqual(job.subarray(15, 19), Buffer.from([0x1f, 0xc0, 0x01, 0x00]));
  assert.deepEqual(job.subarray(19, 22), Buffer.from([0x1f, 0x11, 0x51]));
  assert.deepEqual(job.subarray(22, 28), Buffer.from([0x1f, 0x10, 0x00, 0x30, 0x00, 0x02]));

  const compressedLength = job.readUInt32BE(28);
  const bitmap = zlib.inflateSync(job.subarray(32, 32 + compressedLength));
  assert.equal(bitmap.length, 96);
  assert.equal(bitmap[0], 0x80);
  assert.deepEqual(job.subarray(-7), Buffer.from([0x1f, 0xc0, 0x01, 0x01, 0x1f, 0x11, 0x50]));
});

test("rejects unsupported width and paper type", () => {
  assert.throws(() => buildPrintMasterJob({ width: 576, height: 1, rows: [Buffer.alloc(72)] }));
  assert.throws(() => buildPrintMasterJob({ width: 384, height: 1, rows: [Buffer.alloc(48)] }, { paperType: "roll" }));
});

test("right-aligns narrow labels on the P50S print head", () => {
  const row = Buffer.alloc(40);
  row[0] = 0x01;
  row[39] = 0x80;
  const raster = alignPrintMasterRaster({ width: 320, height: 1, rows: [row] });
  assert.equal(raster.width, 384);
  assert.equal(raster.rows[0].subarray(0, 8).equals(Buffer.alloc(8)), true);
  assert.equal(raster.rows[0][8], 0x01);
  assert.equal(raster.rows[0][47], 0x80);
});

test("applies horizontal and vertical calibration in printer dots", () => {
  const row = Buffer.from([0x81]);
  const raster = alignPrintMasterRaster({ width: 8, height: 1, rows: [row] }, {
    heightDots: 3,
    offsetXDots: -8,
    offsetYDots: 1
  });
  assert.equal(raster.height, 3);
  assert.equal(raster.rows[0].equals(Buffer.alloc(48)), true);
  assert.equal(raster.rows[1][46], 0x81);
  assert.equal(raster.rows[2].equals(Buffer.alloc(48)), true);
});
