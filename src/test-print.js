import { sendEscpos } from "./send.js";

const text = "Thermal bridge test\n\n\n";
const data = Buffer.concat([
  Buffer.from([0x1b, 0x40]),
  Buffer.from(text, "ascii"),
  Buffer.from([0x1b, 0x64, 0x03])
]);

const result = await sendEscpos(data);
console.log(JSON.stringify(result, null, 2));
