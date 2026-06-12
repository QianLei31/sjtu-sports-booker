const { app, BrowserWindow, dialog, shell } = require("electron");
const http = require("node:http");
const path = require("node:path");
const { spawn } = require("node:child_process");

const rootDir = path.resolve(__dirname, "..");
const port = Number(process.env.GUI_PORT ?? 4317);
const guiUrl = `http://127.0.0.1:${port}/`;
const configUrl = `http://127.0.0.1:${port}/api/config`;
let guiProcess = null;

function requestOk(url, timeoutMs = 3000) {
  return new Promise((resolve) => {
    const request = http.get(url, (response) => {
      response.resume();
      resolve(response.statusCode >= 200 && response.statusCode < 300);
    });

    request.setTimeout(timeoutMs, () => {
      request.destroy();
      resolve(false);
    });

    request.on("error", () => resolve(false));
  });
}

async function waitForGui(timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    if (await requestOk(configUrl, 2000)) {
      return true;
    }

    await new Promise((resolve) => setTimeout(resolve, 500));
  }

  return false;
}

async function ensureGuiServer() {
  if (await requestOk(configUrl, 2000)) {
    return;
  }

  const node = process.platform === "win32" ? "node.exe" : "node";
  guiProcess = spawn(node, ["src/gui.js"], {
    cwd: rootDir,
    detached: false,
    env: {
      ...process.env,
      GUI_PORT: String(port)
    },
    shell: false,
    windowsHide: true
  });

  guiProcess.on("exit", () => {
    guiProcess = null;
  });

  if (!await waitForGui()) {
    throw new Error(`GUI did not become ready at ${guiUrl}`);
  }
}

function createWindow() {
  const window = new BrowserWindow({
    autoHideMenuBar: true,
    backgroundColor: "#f5f7fb",
    height: 900,
    minHeight: 720,
    minWidth: 1040,
    show: false,
    title: "SJTU 场馆预约",
    width: 1180,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  window.once("ready-to-show", () => {
    window.show();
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
