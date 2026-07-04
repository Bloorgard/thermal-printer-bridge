const TEAR_OFF_FEED = 40;

export const PRINT_SPEEDS = {
  short: { chunkSize: 100, chunkPause: 14, rowPause: 4, batchRows: 0, batchPause: 0 },
  fast: { chunkSize: 90, chunkPause: 10, rowPause: 3, batchRows: 96, batchPause: 120 },
  balanced: { chunkSize: 80, chunkPause: 12, rowPause: 6, batchRows: 64, batchPause: 180 },
  safe: { chunkSize: 60, chunkPause: 18, rowPause: 16, batchRows: 48, batchPause: 420 },
  slow: { chunkSize: 40, chunkPause: 24, rowPause: 28, batchRows: 32, batchPause: 650 }
};

export function buildMifaJob(rows, options = {}) {
  const parsed = Number(options.energy);
  const energy = clamp(Number.isFinite(parsed) && parsed > 0 ? parsed : 40000, 12000, 0xffff);
  const feedParsed = Number(options.feed);
  const feed = clamp(Number.isFinite(feedParsed) ? Math.round(feedParsed) : TEAR_OFF_FEED, 0, 255);
  const packets = [
    cmdGetState(),
    cmdSetQuality(),
    cmdSetEnergy(energy),
    cmdApplyEnergy(),
    cmdLatticeStart()
  ];

  for (const row of rows) {
    packets.push(rowPacket(row));
  }

  packets.push(
    cmdFeedPaper(feed),
    cmdSetPaper(),
    cmdSetPaper(),
    cmdSetPaper(),
    cmdLatticeEnd(),
    cmdGetState()
  );

  return Buffer.concat(packets.map(packet => Buffer.from(packet)));
}

function crc8(bytes) {
  let crc = 0;
  for (const byte of bytes) {
    crc ^= byte;
    for (let i = 0; i < 8; i += 1) {
      crc = (crc & 0x80) ? (((crc << 1) ^ 0x07) & 0xff) : ((crc << 1) & 0xff);
    }
  }
  return crc;
}

function buildPacket(commandId, payload) {
  const body = Uint8Array.from(payload);
  const packet = new Uint8Array(2 + 1 + 1 + 2 + body.length + 1 + 1);
  let i = 0;
  packet[i++] = 0x51;
  packet[i++] = 0x78;
  packet[i++] = commandId;
  packet[i++] = 0x00;
  packet[i++] = body.length & 0xff;
  packet[i++] = (body.length >> 8) & 0xff;
  packet.set(body, i);
  i += body.length;
  packet[i++] = crc8(body);
  packet[i++] = 0xff;
  return packet;
}

function cmdSetQuality() {
  return buildPacket(0xa4, [0x32]);
}

function cmdSetEnergy(value) {
  return buildPacket(0xaf, [(value >> 8) & 0xff, value & 0xff]);
}

function cmdApplyEnergy() {
  return buildPacket(0xbe, [0x01]);
}

function cmdGetState() {
  return buildPacket(0xa3, [0x00]);
}

function cmdFeedPaper(amount) {
  return buildPacket(0xbd, [amount & 0xff]);
}

function cmdSetPaper() {
  return buildPacket(0xa1, [0x30, 0x00]);
}

function cmdLatticeStart() {
  return Uint8Array.from([
    0x51, 0x78, 0xa6, 0x00, 0x0b, 0x00, 0xaa, 0x55, 0x17, 0x38,
    0x44, 0x5f, 0x5f, 0x5f, 0x44, 0x38, 0x2c, 0xa1, 0xff
  ]);
}

function cmdLatticeEnd() {
  return Uint8Array.from([
    0x51, 0x78, 0xa6, 0x00, 0x0b, 0x00, 0xaa, 0x55, 0x17, 0x00,
    0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x17, 0x11, 0xff
  ]);
}

function rowPacket(rowBytes) {
  return buildPacket(0xa2, rowBytes);
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}
