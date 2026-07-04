const BAND_HEIGHT = 128;

export function buildEscposRaster({ width, height, pixels, feedLines = 4 }) {
  const widthBytes = Math.ceil(width / 8);
  const parts = [Buffer.from([0x1b, 0x40])];

  for (let start = 0; start < height; start += BAND_HEIGHT) {
    const bandRows = Math.min(BAND_HEIGHT, height - start);
    const data = Buffer.alloc(widthBytes * bandRows);

    for (let y = 0; y < bandRows; y += 1) {
      for (let x = 0; x < width; x += 1) {
        if (pixels[(start + y) * width + x]) {
          data[y * widthBytes + (x >> 3)] |= 0x80 >> (x & 7);
        }
      }
    }

    parts.push(
      Buffer.from([
        0x1d, 0x76, 0x30, 0x00,
        widthBytes & 0xff,
        (widthBytes >> 8) & 0xff,
        bandRows & 0xff,
        (bandRows >> 8) & 0xff
      ]),
      data
    );
  }

  parts.push(Buffer.from([0x1b, 0x64, feedLines]));
  return Buffer.concat(parts);
}
