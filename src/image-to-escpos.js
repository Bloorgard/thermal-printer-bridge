import { buildEscposRaster } from "./escpos.js";
import { fileToPixels } from "./rasterize.js";

export async function fileToEscpos(inputPath, options = {}) {
  const raster = await fileToPixels(inputPath, options);

  return buildEscposRaster({
    width: raster.width,
    height: raster.height,
    pixels: raster.pixels,
    feedLines: Number(options.feedLines || 4)
  });
}
