import zlib from "node:zlib";

const PAPER_TYPES = Object.freeze({
  continuous: 0x10,
  gap: 0x20,
  mark: 0x30
});

export function buildPrintMasterJob(raster, options = {}) {
  if (!raster || !Array.isArray(raster.rows) || raster.rows.length !== raster.height) {
    throw new Error("invalid raster");
  }
  if (raster.width !== 384) {
    throw new Error("Print Master printers require a 384 dot raster");
  }

  const density = clamp(Number(options.density ?? 3), 1, 15);
  const speed = clamp(Number(options.speed ?? 1), 0, 2);
  const paperType = PAPER_TYPES[options.paperType || "gap"];
  if (!paperType) {
    throw new Error(`paperType must be one of: ${Object.keys(PAPER_TYPES).join(", ")}`);
  }

  const bitmap = Buffer.concat(raster.rows.map(reverseRowBits));
  const compressed = zlib.deflateSync(bitmap, { windowBits: 10 });
  const widthBytes = Math.ceil(raster.width / 8);
  const imageHeader = Buffer.alloc(10);
  imageHeader.set([0x1f, 0x10]);
  imageHeader.writeUInt16BE(widthBytes, 2);
  imageHeader.writeUInt16BE(raster.height, 4);
  imageHeader.writeUInt32BE(compressed.length, 6);

  return Buffer.concat([
    Buffer.from([0x1f, 0xb2, 0x00]),
    Buffer.from([0x1f, 0x80, 0x01, paperType]),
    Buffer.from([0x1f, 0x70, 0x01, density]),
    Buffer.from([0x1f, 0x60, 0x01, speed]),
    Buffer.from([0x1f, 0xc0, 0x01, 0x00]),
    Buffer.from([0x1f, 0x11, 0x51]),
    imageHeader,
    compressed,
    Buffer.from([0x1f, 0xc0, 0x01, 0x01]),
    Buffer.from([0x1f, 0x11, 0x50])
  ]);
}

export function alignPrintMasterRaster(raster, options = {}) {
  if (raster.width < 1 || raster.width > 384) {
    throw new Error("Print Master raster width must be between 1 and 384 dots");
  }

  const offsetX = Math.round(Number(options.offsetXDots ?? 0));
  const offsetY = Math.round(Number(options.offsetYDots ?? 0));
  const targetHeight = Math.round(Number(options.heightDots ?? raster.height));
  if (!Number.isFinite(offsetX) || !Number.isFinite(offsetY) || !Number.isInteger(targetHeight) || targetHeight < 1) {
    throw new Error("invalid Print Master placement");
  }
  if (raster.width === 384 && raster.height === targetHeight && offsetX === 0 && offsetY === 0) return raster;

  const baseX = 384 - raster.width + offsetX;
  const rows = Array.from({ length: targetHeight }, () => Buffer.alloc(48));

  for (let sourceY = 0; sourceY < raster.height; sourceY += 1) {
    const targetY = sourceY + offsetY;
    if (targetY < 0 || targetY >= targetHeight) continue;
    const sourceRow = raster.rows[sourceY];
    const targetRow = rows[targetY];
    for (let sourceX = 0; sourceX < raster.width; sourceX += 1) {
      if ((sourceRow[sourceX >> 3] & (1 << (sourceX & 7))) === 0) continue;
      const targetX = baseX + sourceX;
      if (targetX < 0 || targetX >= 384) continue;
      targetRow[targetX >> 3] |= 1 << (targetX & 7);
    }
  }

  return {
    width: 384,
    height: targetHeight,
    rows
  };
}

function reverseRowBits(row) {
  const out = Buffer.alloc(row.length);
  for (let i = 0; i < row.length; i += 1) {
    let value = row[i];
    value = ((value & 0x55) << 1) | ((value & 0xaa) >> 1);
    value = ((value & 0x33) << 2) | ((value & 0xcc) >> 2);
    out[i] = ((value & 0x0f) << 4) | ((value & 0xf0) >> 4);
  }
  return out;
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, Math.round(value)));
}
