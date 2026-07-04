import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PNG } from "pngjs";
import { spawnFile } from "./spawn-file.js";

export async function fileToPixels(inputPath, options = {}) {
  const width = Number(options.width || 384);
  const threshold = Number(options.threshold || 170);
  const dither = String(options.dither ?? process.env.THERMAL_BRIDGE_DITHER ?? "1") !== "0";
  const trim = String(options.trim ?? process.env.THERMAL_BRIDGE_TRIM ?? "1") !== "0";
  const trimHorizontal = String(options.trimHorizontal ?? process.env.THERMAL_BRIDGE_TRIM_HORIZONTAL ?? "0") === "1";
  const trimPadding = Number(options.trimPadding ?? process.env.THERMAL_BRIDGE_TRIM_PADDING ?? 8);
  const pngPath = await normalizeToPng(inputPath, width);
  let png;
  try {
    png = PNG.sync.read(await fs.readFile(pngPath));
  } finally {
    if (pngPath !== inputPath) {
      await fs.unlink(pngPath).catch(() => {});
    }
  }
  let gray = toGrayscale(png, width);

  if (trim) {
    const box = findBounds(gray, threshold);
    if (box) {
      const top = Math.max(0, box.top - trimPadding);
      const bottom = Math.min(gray.height - 1, box.bottom + trimPadding);
      const left = trimHorizontal ? Math.max(0, box.left - trimPadding) : 0;
      const right = trimHorizontal ? Math.min(gray.width - 1, box.right + trimPadding) : gray.width - 1;
      gray = cropGrayscale(gray, left, top, right, bottom);
      if (gray.width !== width) {
        gray = scaleToWidth(gray, width);
      }
    }
  }

  return {
    width: gray.width,
    height: gray.height,
    pixels: dither ? ditherAtkinson(gray, threshold) : thresholdGrayscale(gray, threshold)
  };
}

async function normalizeToPng(inputPath, width) {
  const ext = path.extname(inputPath).toLowerCase();
  if (ext === ".png") {
    return normalizePng(inputPath, width);
  }

  if (ext === ".pdf") {
    return renderPdf(inputPath, width);
  }

  const out = tmpPngPath();
  await spawnFile("sips", [
    "--resampleWidth",
    String(width),
    "-s",
    "format",
    "png",
    inputPath,
    "--out",
    out
  ]);

  return out;
}

async function renderPdf(inputPath, width) {
  const out = tmpPngPath();
  const helperPath = fileURLToPath(new URL("../tools/thermal-bridge-render-pdf", import.meta.url));

  try {
    await fs.access(helperPath);
  } catch {
    throw new Error("PDF render helper is not built. Run: ./scripts/build-render-helper.sh");
  }

  await spawnFile(helperPath, [
    "--input",
    inputPath,
    "--output",
    out,
    "--width",
    String(width)
  ]);

  return out;
}

async function normalizePng(inputPath, width) {
  const png = PNG.sync.read(await fs.readFile(inputPath));
  if (png.width === width) {
    return inputPath;
  }

  const height = Math.max(1, Math.round(png.height * width / png.width));
  const out = tmpPngPath();
  await spawnFile("sips", [
    "--resampleHeightWidth",
    String(height),
    String(width),
    "-s",
    "format",
    "png",
    inputPath,
    "--out",
    out
  ]);

  return out;
}

function tmpPngPath() {
  return path.join(os.tmpdir(), `thermal-bridge-${Date.now()}-${process.pid}-${Math.random().toString(36).slice(2, 8)}.png`);
}

function toGrayscale(png, targetWidth) {
  const values = new Uint8ClampedArray(targetWidth * png.height);
  const xScale = png.width / targetWidth;

  for (let y = 0; y < png.height; y += 1) {
    for (let x = 0; x < targetWidth; x += 1) {
      const srcX = Math.min(png.width - 1, Math.floor(x * xScale));
      const idx = (y * png.width + srcX) * 4;
      const alpha = png.data[idx + 3] / 255;
      const r = 255 + (png.data[idx] - 255) * alpha;
      const g = 255 + (png.data[idx + 1] - 255) * alpha;
      const b = 255 + (png.data[idx + 2] - 255) * alpha;
      values[y * targetWidth + x] = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    }
  }

  return { width: targetWidth, height: png.height, values };
}

function thresholdGrayscale(gray, threshold) {
  const pixels = new Uint8Array(gray.width * gray.height);
  for (let i = 0; i < gray.values.length; i += 1) {
    pixels[i] = gray.values[i] < threshold ? 1 : 0;
  }
  return pixels;
}

function ditherAtkinson(gray, threshold) {
  const { width, height } = gray;
  const values = Float32Array.from(gray.values);
  const pixels = new Uint8Array(width * height);

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const i = y * width + x;
      const black = values[i] < threshold;
      pixels[i] = black ? 1 : 0;
      const error = (values[i] - (black ? 0 : 255)) / 8;

      if (x + 1 < width) values[i + 1] += error;
      if (x + 2 < width) values[i + 2] += error;
      if (y + 1 < height) {
        if (x > 0) values[i + width - 1] += error;
        values[i + width] += error;
        if (x + 1 < width) values[i + width + 1] += error;
      }
      if (y + 2 < height) values[i + width * 2] += error;
    }
  }

  return pixels;
}

function cropGrayscale(gray, left, top, right, bottom) {
  if (left === 0 && top === 0 && right === gray.width - 1 && bottom === gray.height - 1) {
    return gray;
  }

  const width = right - left + 1;
  const height = bottom - top + 1;
  const values = new Uint8ClampedArray(width * height);

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      values[y * width + x] = gray.values[(top + y) * gray.width + left + x];
    }
  }

  return { width, height, values };
}

function scaleToWidth(gray, targetWidth) {
  const scale = targetWidth / gray.width;
  const targetHeight = Math.max(1, Math.round(gray.height * scale));
  const values = new Uint8ClampedArray(targetWidth * targetHeight);

  for (let y = 0; y < targetHeight; y += 1) {
    const srcY = Math.min(gray.height - 1, Math.max(0, (y + 0.5) / scale - 0.5));
    const y0 = Math.floor(srcY);
    const y1 = Math.min(gray.height - 1, y0 + 1);
    const fy = srcY - y0;

    for (let x = 0; x < targetWidth; x += 1) {
      const srcX = Math.min(gray.width - 1, Math.max(0, (x + 0.5) / scale - 0.5));
      const x0 = Math.floor(srcX);
      const x1 = Math.min(gray.width - 1, x0 + 1);
      const fx = srcX - x0;

      const topRow = gray.values[y0 * gray.width + x0] * (1 - fx) + gray.values[y0 * gray.width + x1] * fx;
      const bottomRow = gray.values[y1 * gray.width + x0] * (1 - fx) + gray.values[y1 * gray.width + x1] * fx;
      values[y * targetWidth + x] = topRow * (1 - fy) + bottomRow * fy;
    }
  }

  return { width: targetWidth, height: targetHeight, values };
}

function findBounds(gray, threshold) {
  let left = gray.width;
  let top = gray.height;
  let right = -1;
  let bottom = -1;

  for (let y = 0; y < gray.height; y += 1) {
    for (let x = 0; x < gray.width; x += 1) {
      if (gray.values[y * gray.width + x] >= threshold) {
        continue;
      }

      left = Math.min(left, x);
      top = Math.min(top, y);
      right = Math.max(right, x);
      bottom = Math.max(bottom, y);
    }
  }

  if (right === -1) {
    return null;
  }

  return { left, top, right, bottom };
}
