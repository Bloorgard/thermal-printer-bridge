import fs from "node:fs/promises";
import { fileToEscpos } from "./image-to-escpos.js";

const [, , input, output, width = "384"] = process.argv;

if (!input || !output) {
  console.error("Usage: node src/cli-convert.js input.pdf output.escpos [width]");
  process.exit(1);
}

const escpos = await fileToEscpos(input, { width });
await fs.writeFile(output, escpos);
console.log(`wrote ${escpos.length} bytes to ${output}`);
