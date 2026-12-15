import assert from "node:assert/strict";
import http from "node:http";
import { spawn } from "node:child_process";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");

function startForeignServer() {
  return new Promise((resolve, reject) => {
    const server = http.createServer((_req, res) => {
      res.writeHead(404, { "Content-Type": "text/plain" });
      res.end("Foreign service 404");
    });
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      resolve({
        close: () => new Promise((done) => server.close(() => done())),
        port: typeof address === "object" && address ? address.port : 0
      });
    });
  });
}

test("gui.js automatically hops to next free port when preferred port is occupied by another app", async () => {
  const foreign = await startForeignServer();
  let child = null;

  try {
    const readyPort = await new Promise((resolve, reject) => {
      child = spawn(process.execPath, ["src/gui.js"], {
        cwd: rootDir,
        env: {
          ...process.env,
          GUI_PORT: String(foreign.port)
        },
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true
      });

      let stdout = "";
      let stderr = "";
      const timer = setTimeout(() => {
        reject(new Error(`Timed out waiting for GUI ready. stdout=${stdout} stderr=${stderr}`));
      }, 10000);

      child.stdout.on("data", (chunk) => {
        stdout += chunk.toString("utf8");
        const match = stdout.match(/GUI ready:\s*http:\/\/127\.0\.0\.1:(\d+)/i);
        if (match) {
          clearTimeout(timer);
          resolve(Number(match[1]));
        }
      });

      child.stderr.on("data", (chunk) => {
        stderr += chunk.toString("utf8");
      });

      child.once("exit", (code) => {
        clearTimeout(timer);
        reject(new Error(`gui.js exited unexpectedly with code ${code}: ${stderr}`));
      });
    });

    assert.notEqual(readyPort, foreign.port, "GUI should hop off the occupied port");
    assert.ok(readyPort > foreign.port, "GUI should pick a subsequent free port");

    const response = await fetch(`http://127.0.0.1:${readyPort}/api/config`);
    assert.equal(response.status, 200);
    const payload = await response.json();
    assert.equal(payload.app, "sjtu-sports-booking");
    assert.equal(typeof payload.config?.baseUrl, "string");
  } finally {
    if (child && !child.killed) {
      child.kill();
    }
    await foreign.close();
  }
});
