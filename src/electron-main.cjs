const { app, BrowserWindow, dialog, shell } = require("electron");
const fs = require("node:fs");
const http = require("node:http");
const net = require("node:net");
const path = require("node:path");
const { spawn } = require("node:child_process");

const rootDir = path.resolve(__dirname, "..");
const preferredPort = Number(process.env.GUI_PORT ?? 4317);
const serverStatePath = path.join(rootDir, "output", "gui", "server.json");

let activePort = Number.isFinite(preferredPort) && preferredPort > 0 ? preferredPort : 4317;
let guiProcess = null;
let mainWindow = null;

function buildGuiUrl(port = activePort) {
  return `http://127.0.0.1:${port}/`;
}

function buildConfigUrl(port = activePort) {
  return `http://127.0.0.1:${port}/api/config`;
}

function probeSjtuGui(port, timeoutMs = 1500) {
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    return Promise.resolve(false);
  }

  return new Promise((resolve) => {
    const request = http.get(buildConfigUrl(port), (response) => {
      if (response.statusCode !== 200) {
        response.resume();
        resolve(false);
        return;
      }

      const chunks = [];
      let totalBytes = 0;

      response.on("data", (chunk) => {
        totalBytes += chunk.length;
        if (totalBytes <= 262144) {
          chunks.push(chunk);
        }
      });

      response.on("end", () => {
        try {
          const payload = JSON.parse(Buffer.concat(chunks).toString("utf8"));
          const isSjtuGui =
            payload?.app === "sjtu-sports-booking" ||
            typeof payload?.config?.baseUrl === "string";
          resolve(Boolean(isSjtuGui));
        } catch {
          resolve(false);
        }
      });
    });

    request.setTimeout(timeoutMs, () => {
      request.destroy();
      resolve(false);
    });

    request.on("error", () => resolve(false));
  });
}

function readSavedGuiPort() {
  try {
    const raw = fs.readFileSync(serverStatePath, "utf8");
    const parsed = JSON.parse(raw);
    const savedPort = Number(parsed?.port);
    return Number.isInteger(savedPort) && savedPort > 0 && savedPort <= 65535 ? savedPort : null;
  } catch {
    return null;
  }
}

function tryBindPort(port) {
  return new Promise((resolve) => {
    const tester = net.createServer();
    tester.unref();

    tester.once("error", () => {
      resolve(null);
    });

    tester.listen(port, "127.0.0.1", () => {
      const address = tester.address();
      const boundPort = typeof address === "object" && address ? address.port : port;
      tester.close(() => resolve(boundPort));
    });
  });
}

async function findAvailablePort(startPort, maxAttempts = 15) {
  const base = Number.isInteger(startPort) && startPort > 0 ? startPort : 4317;

  for (let offset = 0; offset < maxAttempts; offset += 1) {
    const candidate = base + offset;
    if (candidate > 65535) {
      break;
    }
    const bound = await tryBindPort(candidate);
    if (bound) {
      return bound;
    }
  }

  const ephemeral = await tryBindPort(0);
  if (ephemeral) {
    return ephemeral;
  }

  throw new Error("无法在本机 127.0.0.1 分配可用本地端口");
}

async function findRunningSjtuGuiPort() {
  const candidates = [];
  if (Number.isInteger(preferredPort) && preferredPort > 0) {
    candidates.push(preferredPort);
  }

  const savedPort = readSavedGuiPort();
  if (savedPort && !candidates.includes(savedPort)) {
    candidates.push(savedPort);
  }

  for (const candidate of candidates) {
    if (await probeSjtuGui(candidate)) {
      return candidate;
    }
  }

  return null;
}

async function ensureGuiServer() {
  const existingPort = await findRunningSjtuGuiPort();
  if (existingPort) {
    activePort = existingPort;
    return;
  }

  activePort = await findAvailablePort(activePort);

  const node = process.platform === "win32" ? "node.exe" : "node";
  const childState = {
    code: null,
    error: null,
    exited: false,
    stderr: ""
  };

  const childEnv = {
    ...process.env,
    GUI_PORT: String(activePort),
    TZ: process.env.TZ || "Asia/Shanghai"
  };
  delete childEnv.ELECTRON_RUN_AS_NODE;

  guiProcess = spawn(node, ["src/gui.js"], {
    cwd: rootDir,
    detached: false,
    env: childEnv,
    shell: false,
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true
  });

  guiProcess.stdout.on("data", (chunk) => {
    const text = chunk.toString("utf8");
    const match = text.match(/GUI ready:\s*http:\/\/127\.0\.0\.1:(\d+)/i);
    if (match) {
      const reportedPort = Number(match[1]);
      if (Number.isInteger(reportedPort) && reportedPort > 0) {
        activePort = reportedPort;
      }
    }
  });

  guiProcess.stderr.on("data", (chunk) => {
    childState.stderr = (childState.stderr + chunk.toString("utf8")).slice(-4000);
  });

  guiProcess.on("error", (error) => {
    childState.error = error;
    childState.exited = true;
  });

  guiProcess.on("exit", (code) => {
    childState.code = code;
    childState.exited = true;
    guiProcess = null;
  });

  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    if (await probeSjtuGui(activePort, 1500)) {
      return;
    }

    if (childState.exited) {
      const detail = childState.error?.message || childState.stderr.trim() || `exit code ${childState.code ?? "unknown"}`;
      throw new Error(`本地后台服务启动失败 (${detail})`);
    }

    await new Promise((resolve) => setTimeout(resolve, 200));
  }

  const extra = childState.stderr.trim() ? `\n${childState.stderr.trim()}` : "";
  throw new Error(`GUI did not become ready at ${buildGuiUrl(activePort)}${extra}`);
}

function createWindow() {
  const guiUrl = buildGuiUrl(activePort);
  const window = new BrowserWindow({
    autoHideMenuBar: true,
    backgroundColor: "#f4f6fb",
    height: 900,
    minHeight: 760,
    minWidth: 1120,
    show: false,
    title: "SJTU 场馆下单与预定",
    width: 1280,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  mainWindow = window;

  window.once("ready-to-show", () => {
    window.show();
  });

  window.on("closed", () => {
    if (mainWindow === window) {
      mainWindow = null;
    }
  });

  window.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith(guiUrl)) {
      return { action: "allow" };
    }

    void shell.openExternal(url);
    return { action: "deny" };
  });

  window.loadURL(guiUrl);
}

const gotSingleInstanceLock = app.requestSingleInstanceLock();

if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (!mainWindow) {
      return;
    }
    if (mainWindow.isMinimized()) {
      mainWindow.restore();
    }
    mainWindow.show();
    mainWindow.focus();
  });

  app.whenReady().then(async () => {
    try {
      await ensureGuiServer();
      createWindow();
    } catch (error) {
      dialog.showErrorBox("启动失败", error.message);
      app.quit();
    }
  });

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });

  app.on("window-all-closed", () => {
    app.quit();
  });

  app.on("before-quit", () => {
    if (guiProcess && !guiProcess.killed) {
      guiProcess.kill();
    }
  });
}
