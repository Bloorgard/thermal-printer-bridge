import { spawn } from "node:child_process";

export function spawnFile(command, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"] });
    const stdout = [];
    const stderr = [];

    child.stdout.on("data", chunk => stdout.push(chunk));
    child.stderr.on("data", chunk => stderr.push(chunk));
    child.on("error", reject);
    child.on("close", (code, signal) => {
      if (code === 0) {
        resolve({
          stdout: Buffer.concat(stdout).toString(),
          stderr: Buffer.concat(stderr).toString()
        });
        return;
      }

      const stderrText = Buffer.concat(stderr).toString();
      reject(new Error(`${command} exited with code=${code ?? "null"} signal=${signal ?? "null"}: ${stderrText}`));
    });
  });
}
