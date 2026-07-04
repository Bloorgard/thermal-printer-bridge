import { fileToPixels } from "./rasterize.js";

export async function fileToRows(inputPath, options = {}) {
  const raster = await fileToPixels(inputPath, options);

  return {
    width: raster.width,
    height: raster.height,
    rows: pixelsToRows(raster.pixels, raster.width, raster.height)
  };
}

function pixelsToRows(pixels, width, height) {
  const widthBytes = Math.ceil(width / 8);
  const rows = [];

  for (let y = 0; y < height; y += 1) {
    const row = Buffer.alloc(widthBytes);
    for (let x = 0; x < width; x += 1) {
      if (pixels[y * width + x]) {
        row[x >> 3] |= 1 << (x & 7);
      }
    }
    rows.push(row);
  }

  return rows;
}
