const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");

const logPath = "/tmp/thermal-bridge-backend.log";
function log(message) {
  const line = `[${new Date().toISOString()}] ${message}`;
  try {
    fs.appendFileSync(logPath, `${line}\n`);
  } catch {
    console.error(line);
  }
}

process.on("uncaughtException", error => {
  console.error(`uncaught: ${error.stack || error.message}`);
  process.exit(1);
});

if (process.argv.length === 2) {
  console.log('network thermal-bridge "Unknown" "Thermal Bridge" "Thermal Printer Bridge"');
  process.exit(0);
}

const [, , jobId, user, title, copies, options, filePath] = process.argv;
const uri = process.env.DEVICE_URI || "thermal-bridge://default";
const params = new URLSearchParams(parseOptions(options));
const bridgeUrl = new URL(process.env.THERMAL_BRIDGE_URL || "http://127.0.0.1:3034/jobs");

log(`node start job=${jobId} user=${user} title=${title} copies=${copies} file=${filePath || "stdin"} uri=${uri}`);

for (const [key, value] of params.entries()) {
  bridgeUrl.searchParams.set(key, value);
}

bridgeUrl.searchParams.set("title", title || `job-${jobId}`);
bridgeUrl.searchParams.set("ext", filePath ? extFromPath(filePath) : "pdf");

if (uri.startsWith("thermal-bridge://") && uri.includes("?")) {
  const uriParams = new URL(uri).searchParams;
  for (const [key, value] of uriParams.entries()) {
    bridgeUrl.searchParams.set(key, value);
  }
}

const body = filePath ? fs.createReadStream(filePath) : process.stdin;

const req = http.request(bridgeUrl, { method: "POST" }, res => {
  log(`bridge status=${res.statusCode} url=${bridgeUrl}`);
  if (res.statusCode >= 200 && res.statusCode < 300) {
    res.resume();
    res.on("end", () => {
      log(`job=${jobId} done`);
      process.exit(0);
    });
    return;
  }

  res.setEncoding("utf8");
  let message = "";
  res.on("data", chunk => {
    message += chunk;
  });
  res.on("end", () => {
    log(`bridge failed: ${res.statusCode} ${message}`);
    console.error(`Bridge failed: ${res.statusCode} ${message}`);
    process.exit(1);
  });
});

req.on("error", error => {
  log(`request failed: ${error.stack || error.message}`);
  console.error(`Bridge request failed for ${user || "unknown user"}: ${error.message}`);
  process.exit(1);
});

body.pipe(req);

function parseOptions(raw = "") {
  const result = {};
  for (const item of raw.split(/\s+/)) {
    const [key, value] = item.split("=");
    if (key && value) {
      result[key] = value;
    }
  }
  return result;
}

function extFromPath(file) {
  const ext = path.extname(file).replace(".", "").toLowerCase();
  return ext || "pdf";
}
