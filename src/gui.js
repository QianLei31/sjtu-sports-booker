import http from "node:http";
import fs from "node:fs/promises";
import path from "node:path";
import { spawn } from "node:child_process";
import { ensureDir, loadConfig, resolveFromRoot, timestamp } from "./common.js";
import { createTaskConfigDocument } from "./config-runtime.js";
import { parseRunLog } from "./run-summary.js";

const requestedPort = Number(process.env.GUI_PORT ?? 4317);
const strictPort = process.env.GUI_PORT_STRICT === "1";
const maxPortFallbackAttempts = 15;
const publicDir = resolveFromRoot("public");
const logsDir = resolveFromRoot("output", "gui");
const serverStatePath = path.join(logsDir, "server.json");
const runsDir = resolveFromRoot("output", "runs");
const tasksDir = resolveFromRoot("tasks");
const configPath = resolveFromRoot("config.json");
const pickupConfigPath = resolveFromRoot(".auth", "pickup-runtime-config.json");
const pickupProfileDir = resolveFromRoot(".auth", "pickup-monitor");
const sportsStoragePath = resolveFromRoot(".auth", "sjtu-sports-storage.json");
const maxLogLength = 60000;
let activeProcess = null;
let lastRun = {
  command: "",
  exitCode: null,
  finishedAt: "",
  mode: "",
  output: "",
  running: false,
  startedAt: "",
  stoppedByUser: false
};

const contentTypes = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml"
};

function normalizeVenueKeyword(sportName) {
  const text = String(sportName ?? "")
    .replace(/[（(].*?[）)]/g, "")
    .trim();

  if (text === "健身房") {
    return "健身";
  }

  return text;
}

async function readSportsCookieHeader() {
  let state;

  try {
    state = JSON.parse(await fs.readFile(sportsStoragePath, "utf8"));
  } catch {
    return "";
  }

  return (state.cookies ?? [])
    .filter((cookie) => String(cookie.domain ?? "").replace(/^\./, "").endsWith("sports.sjtu.edu.cn"))
    .map((cookie) => `${cookie.name}=${cookie.value}`)
    .join("; ");
}

async function fetchOfficialVenueRows(keyword = "") {
  const body = new URLSearchParams();
  body.set("venueName", keyword);
  body.set("pageNum", "1");
  body.set("pageSize", "200");
  body.set("flag", "0");

  const cookieHeader = await readSportsCookieHeader();
  const headers = {
    "Content-Type": "application/x-www-form-urlencoded",
    Referer: "https://sports.sjtu.edu.cn/pc/#/"
  };

  if (cookieHeader) {
    headers.Cookie = cookieHeader;
  }

  const response = await fetch("https://sports.sjtu.edu.cn/manage/venue/list", {
    body,
    headers,
    method: "POST"
  });

  if (!response.ok) {
    throw new Error(`官网场馆接口返回 HTTP ${response.status}`);
  }

  const data = await response.json();
  const message = String(data?.msg ?? "");

  if (data?.code === 401 || message.includes("登录超时") || message.includes("还未登录")) {
    throw new Error(`官网场馆接口需要重新登录：${message || "登录态无效"}`);
  }

  return Array.isArray(data?.rows) ? data.rows : [];
}

async function loadOfficialVenues(sportName, campusName) {
  const keyword = normalizeVenueKeyword(sportName);
  let rows = await fetchOfficialVenueRows(keyword);

  if (!rows.length && keyword) {
    rows = await fetchOfficialVenueRows("");
  }

  const campus = String(campusName ?? "").trim();
  const venues = rows
    .filter((row) => row?.venueName)
    .filter((row) => !campus || row.campusName === campus)
    .map((row) => ({
      campusName: row.campusName ?? "",
      venueId: row.venueId ?? "",
      venueName: row.venueName
    }));
  const seen = new Set();

  return venues.filter((venue) => {
    const key = `${venue.campusName}|${venue.venueName}`;

    if (seen.has(key)) {
      return false;
    }

    seen.add(key);
    return true;
  });
}

function send(response, status, body, type = "application/json; charset=utf-8") {
  response.writeHead(status, {
    "Cache-Control": "no-store",
    "Content-Type": type
  });
  response.end(body);
}

function sendJson(response, status, body) {
  send(response, status, JSON.stringify(body, null, 2));
}

async function readRequestJson(request) {
  const chunks = [];

  for await (const chunk of request) {
    chunks.push(chunk);
  }

  const raw = Buffer.concat(chunks).toString("utf8");
  return raw ? JSON.parse(raw) : {};
}

function mergeConfig(base, patch) {
  const next = {
    ...base,
    ...patch
  };

  if (patch.timeouts) {
    next.timeouts = {
      ...(base.timeouts ?? {}),
      ...patch.timeouts
    };
  }

  if (!Array.isArray(next.timeSlotTexts)) {
    next.timeSlotTexts = [];
  }

  next.timeSlotTexts = next.timeSlotTexts
    .map((item) => String(item).trim())
    .filter(Boolean);

  next.extraClickTexts = Array.isArray(next.extraClickTexts)
    ? next.extraClickTexts.map((item) => String(item).trim()).filter(Boolean)
    : [];

  next.agreeTexts = Array.isArray(next.agreeTexts)
    ? next.agreeTexts.map((item) => String(item).trim()).filter(Boolean)
    : [];

  next.confirmTexts = Array.isArray(next.confirmTexts)
    ? next.confirmTexts.map((item) => String(item).trim()).filter(Boolean)
    : [];

  return next;
}

function appendRunOutput(text) {
  lastRun.output += text;

  if (lastRun.output.length > maxLogLength) {
    lastRun.output = lastRun.output.slice(-maxLogLength);
  }
}

function quoteCmdArg(value) {
  const text = String(value);

  if (/^[A-Za-z0-9_./:=@-]+$/.test(text)) {
    return text;
  }

  return `"${text.replaceAll("\"", "\\\"")}"`;
}

function buildSpawn(command, args, options = {}) {
  if (process.platform !== "win32" || options.direct) {
    return {
      args,
      command,
      display: [command, ...args].join(" ")
    };
  }

  const display = [command, ...args].map(quoteCmdArg).join(" ");
  return {
    args: ["/d", "/s", "/c", display],
    command: "cmd.exe",
    display
  };
}

function normalizeScheduleTime(value) {
  const text = String(value ?? "").trim();

  if (!/^\d{1,2}:\d{2}(:\d{2})?$/.test(text)) {
    return "11:55:00";
  }

  const [rawHours, rawMinutes, rawSeconds = "0"] = text.split(":");
  const hours = Number(rawHours);
  const minutes = Number(rawMinutes);
  const seconds = Number(rawSeconds);

  if (
    hours < 0 ||
    hours > 23 ||
    minutes < 0 ||
    minutes > 59 ||
    seconds < 0 ||
    seconds > 59
  ) {
    return "11:55:00";
  }

  return [hours, minutes, seconds]
    .map((part) => String(part).padStart(2, "0"))
    .join(":");
}

function compactTaskPart(value) {
  return String(value ?? "")
    .replace(/[\\/:*?"<>|]/g, "-")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 28);
}

function taskFileSlug(value) {
  return String(value)
    .replace(/[^\p{L}\p{N}._-]+/gu, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 120);
}

function firstTimeSlot(config) {
  if (Array.isArray(config.timeSlotTexts) && config.timeSlotTexts.length) {
    return config.timeSlotTexts[0];
  }

  return config.timeSlotText ?? "";
}

function buildScheduledTaskName(config, at, id) {
  const slot = compactTaskPart(firstTimeSlot(config).replace(":", "-"));
  const time = compactTaskPart(at.replaceAll(":", "-"));
  const suffix = id.slice(-6);
  return `SJTU Booking ${time} ${slot} ${suffix}`;
}

async function createScheduledTaskSnapshot(at, schedulePatch = null) {
  const baseConfig = await loadConfig();
  const config = schedulePatch && typeof schedulePatch === "object"
    ? mergeConfig(baseConfig, {
        ...schedulePatch,
        dateText: "",
        dryRun: false
      })
    : baseConfig;
  const id = `${timestamp()}-${Math.random().toString(36).slice(2, 8)}`;
  const taskName = buildScheduledTaskName(config, at, id);
  const slug = taskFileSlug(id) || id;
  const taskConfigPath = path.join(tasksDir, `${slug}.json`);
  const profileDir = path.join(".auth", "task-profiles", slug);
  const sourceProfileDir = resolveFromRoot(config.profileDir);
  const targetProfileDir = resolveFromRoot(profileDir);
  const taskConfig = createTaskConfigDocument(config, {
    dateText: "",
    dryRun: false,
    profileDir,
    taskName,
    taskStartTime: at
  });

  await ensureDir(tasksDir);
  await fs.rm(targetProfileDir, {
    force: true,
    recursive: true
  }).catch(() => {});
  await fs.cp(sourceProfileDir, targetProfileDir, {
    force: true,
    recursive: true
  }).catch(async () => {
    await ensureDir(targetProfileDir);
  });
  await fs.writeFile(taskConfigPath, JSON.stringify(taskConfig, null, 2) + "\n", "utf8");

  return {
    taskConfigPath,
    taskName
  };
}

async function maybeRemoveTaskConfig(configFilePath) {
  if (!configFilePath) {
    return;
  }

  const resolved = path.resolve(configFilePath);
  const allowedRoot = path.resolve(tasksDir);

  if (!resolved.startsWith(allowedRoot + path.sep)) {
    return;
  }

  await fs.rm(resolved, { force: true }).catch(() => {});
}

async function readTaskConfig(configFilePath) {
  if (!configFilePath) {
    return null;
  }

  const resolved = path.resolve(configFilePath);
  const allowedRoot = path.resolve(tasksDir);

  if (!resolved.startsWith(allowedRoot + path.sep)) {
    return null;
  }

  try {
    return await loadConfig({
      configuredPath: resolved
    });
  } catch {
    return null;
  }
}

function buildTaskDisplayName(task, config) {
  if (!config) {
    return task.taskName;
  }

  const venue = config.venueName || `${config.campusName || ""}任意场馆`;
  const slots = Array.isArray(config.timeSlotTexts) && config.timeSlotTexts.length
    ? config.timeSlotTexts.slice(0, 2).join(" / ")
    : (firstTimeSlot(config) || "未选时段");
  const startClock = String(config.taskStartTime || "未设置").slice(0, 5);
  const releaseClock = String(config.releaseTime || "12:00:00").slice(0, 5);
  return `${config.sportName || "预约"} · ${venue} · ${slots}（每日 ${startClock} 启动 / ${releaseClock} 放场）`;
}

function quotePowerShellString(value) {
  return `'${String(value).replaceAll("'", "''")}'`;
}

function runPowerShell(script) {
  return new Promise((resolve, reject) => {
    const utf8Script = `[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; $OutputEncoding = [Console]::OutputEncoding; ${script}`;
    const child = spawn("powershell.exe", [
      "-NoProfile",
      "-ExecutionPolicy",
      "Bypass",
      "-Command",
      utf8Script
    ], {
      cwd: resolveFromRoot(),
      windowsHide: true
    });

    let stdout = "";
    let stderr = "";

    child.stdout.on("data", (chunk) => {
      stdout += chunk.toString("utf8");
    });

    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString("utf8");
    });

    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) {
        resolve(stdout);
        return;
      }

      reject(new Error(stderr.trim() || `PowerShell exited with code ${code}`));
    });
  });
}

async function listScheduledTasks() {
  const root = quotePowerShellString(resolveFromRoot());
  const script = `
    $ErrorActionPreference = "Stop"
    $Root = ${root}
    $Tasks = Get-ScheduledTask | Where-Object {
      $_.TaskName -like 'SJTU *' -or
      ($_.Actions | Where-Object {
        $_.WorkingDirectory -eq $Root -or
        $_.Arguments -like '*run book*'
      })
    } | ForEach-Object {
      $Task = $_
      $Info = Get-ScheduledTaskInfo -TaskName $Task.TaskName -TaskPath $Task.TaskPath -ErrorAction SilentlyContinue
      $Arguments = (($Task.Actions | ForEach-Object { $_.Arguments }) -join " ")
      $ConfigPath = ""
      if ($Arguments -match '(?:--config|-ConfigPath)\\s+(?:"([^"]+)"|(\\S+))') {
        $ConfigPath = if ($Matches[1]) { $Matches[1] } else { $Matches[2] }
      }
      $ChinaZone = [System.TimeZoneInfo]::FindSystemTimeZoneById("China Standard Time")
      $LocalZone = [System.TimeZoneInfo]::Local
      $FormatChina = {
        param($Dt)
        if (-not $Dt -or $Dt.Year -lt 2000) { return "" }
        $China = [System.TimeZoneInfo]::ConvertTime($Dt, $LocalZone, $ChinaZone)
        return $China.ToString("yyyy-MM-dd HH:mm:ss") + " (北京时间)"
      }
      [pscustomobject]@{
        actions = (($Task.Actions | ForEach-Object { ($_.Execute + ' ' + $_.Arguments).Trim() }) -join "\\n")
        configPath = $ConfigPath
        description = $Task.Description
        lastRunTime = if ($Info -and $Info.LastRunTime) { & $FormatChina $Info.LastRunTime } else { "" }
        lastTaskResult = if ($Info) { $Info.LastTaskResult } else { $null }
        nextRunTime = if ($Info -and $Info.NextRunTime) { & $FormatChina $Info.NextRunTime } else { "" }
        logonType = $Task.Principal.LogonType.ToString()
        runWhenLoggedOff = $Task.Principal.LogonType.ToString() -notin @("Interactive", "InteractiveToken", "None")
        state = $Task.State.ToString()
        taskName = $Task.TaskName
        taskPath = $Task.TaskPath
        triggers = (($Task.Triggers | ForEach-Object {
          if ($_.CimClass.CimClassName -eq "MSFT_TaskLogonTrigger") {
            "登录时补跑"
          } else {
            $_.StartBoundary
          }
        }) -join "\\n")
        workingDirectory = (($Task.Actions | ForEach-Object { $_.WorkingDirectory }) -join "\\n")
      }
    }
    @($Tasks) | ConvertTo-Json -Depth 5
  `;
  const stdout = await runPowerShell(script);
  const parsed = stdout.trim() ? JSON.parse(stdout) : [];
  const tasks = Array.isArray(parsed) ? parsed : [parsed];

  return Promise.all(tasks.map(async (task) => {
    const config = await readTaskConfig(task.configPath);
    return {
      ...task,
      displayName: buildTaskDisplayName(task, config),
      taskConfig: config ? {
        campusName: config.campusName ?? "闵行校区",
        dateOffsetDays: Number(config.dateOffsetDays ?? 7),
        postReleasePickupDelayMs: Number(config.postReleasePickupDelayMs ?? 900000),
        postReleasePickupWindowMs: Number(config.postReleasePickupWindowMs ?? 300000),
        releaseTime: config.releaseTime ?? "12:00:00",
        sportName: config.sportName ?? "健身房",
        taskStartTime: config.taskStartTime ?? "11:58:00",
        timeSlotTexts: Array.isArray(config.timeSlotTexts) && config.timeSlotTexts.length
          ? config.timeSlotTexts
          : (config.timeSlotText ? [config.timeSlotText] : []),
        venueName: config.venueName ?? ""
      } : null
    };
  }));
}

async function deleteScheduledTask(taskName, taskPath = "\\") {
  if (!taskName) {
    throw new Error("缺少任务名。");
  }

  const script = `
    $ErrorActionPreference = "Stop"
    $TaskName = ${quotePowerShellString(taskName)}
    $TaskPath = ${quotePowerShellString(taskPath || "\\")}
    Unregister-ScheduledTask -TaskName $TaskName -TaskPath $TaskPath -Confirm:$false
    Write-Output "Removed task '$TaskName'."
  `;
  return runPowerShell(script);
}

async function setScheduledTaskEnabled(taskName, taskPath = "\\", enabled = true) {
  if (!taskName) {
    throw new Error("缺少任务名。");
  }

  const command = enabled ? "Enable-ScheduledTask" : "Disable-ScheduledTask";
  const script = `
    $ErrorActionPreference = "Stop"
    $TaskName = ${quotePowerShellString(taskName)}
    $TaskPath = ${quotePowerShellString(taskPath || "\\")}
    ${command} -TaskName $TaskName -TaskPath $TaskPath | Out-Null
    Write-Output "Updated task '$TaskName'."
  `;
  return runPowerShell(script);
}

const MAX_RECENT_LOG_FILE_BYTES = 10 * 1024 * 1024;
const MAX_RECENT_LOG_READ_BYTES = 128 * 1024;

async function readLogTail(filePath, fileSize, maxBytes = MAX_RECENT_LOG_READ_BYTES) {
  if (fileSize <= maxBytes) {
    return fs.readFile(filePath, "utf8");
  }

  const handle = await fs.open(filePath, "r");
  try {
    const buffer = Buffer.alloc(maxBytes);
    const { bytesRead } = await handle.read(buffer, 0, maxBytes, fileSize - maxBytes);
    return buffer.subarray(0, bytesRead).toString("utf8");
  } finally {
    await handle.close();
  }
}

async function listRecentRuns(limit = 8) {
  let entries = [];

  try {
    entries = await fs.readdir(runsDir, { withFileTypes: true });
  } catch {
    return [];
  }

  const files = await Promise.all(
    entries
      .filter((entry) => entry.isFile() && entry.name.endsWith(".log"))
      .map(async (entry) => {
        const filePath = path.join(runsDir, entry.name);
        const stat = await fs.stat(filePath).catch(() => null);
        return stat ? { filePath, mtimeMs: stat.mtimeMs, name: entry.name, size: stat.size } : null;
      })
  );

  const candidates = files
    .filter((item) => item && item.size >= 400 && item.size <= MAX_RECENT_LOG_FILE_BYTES)
    .sort((left, right) => right.mtimeMs - left.mtimeMs)
    .slice(0, 30);

  const results = [];

  for (const item of candidates) {
    const output = await readLogTail(item.filePath, item.size).catch(() => "");

    if (!output || output.includes("local-fixture") || output.includes("diagnostic-order")) {
      continue;
    }

    const summary = parseRunLog(output, {
      exitCode: output.includes("Failed:") ? 1 : (output.includes("human verification") ? 2 : 0),
      running: false
    });

    if (summary.status === "idle") {
      continue;
    }

    results.push({
      fileName: item.name,
      mtimeMs: item.mtimeMs,
      output: output.length > maxLogLength ? output.slice(-maxLogLength) : output,
      summary
    });

    if (results.length >= limit) {
      break;
    }
  }

  return results;
}

function notifyWindowsDesktop(title, bodyText) {
  if (process.platform !== "win32") {
    return;
  }

  const script = `
    try {
      [System.Media.SystemSounds]::Exclamation.Play()
      Add-Type -AssemblyName System.Windows.Forms
      $n = New-Object System.Windows.Forms.NotifyIcon
      $n.Icon = [System.Drawing.SystemIcons]::Information
      $n.BalloonTipIcon = 'Info'
      $n.BalloonTipTitle = ${quotePowerShellString(title)}
      $n.BalloonTipText = ${quotePowerShellString(bodyText)}
      $n.Visible = $true
      $n.ShowBalloonTip(15000)
      Start-Sleep -Seconds 3
      $n.Dispose()
    } catch {}
  `;
  void runPowerShell(script).catch(() => {});
}

async function preparePickupRuntimeConfig(pickupDates = []) {
  const baseConfig = await loadConfig();
  const sourceProfileDir = resolveFromRoot(baseConfig.profileDir || ".auth/sjtu-sports-profile");

  await fs.rm(pickupProfileDir, { force: true, recursive: true }).catch(() => {});
  await fs.cp(sourceProfileDir, pickupProfileDir, { force: true, recursive: true }).catch(async () => {
    await ensureDir(pickupProfileDir);
  });

  const cleanDates = Array.isArray(pickupDates)
    ? [...new Set(pickupDates.map((d) => String(d ?? "").trim()).filter(Boolean))]
    : [];

  const runtimeDoc = {
    ...baseConfig,
    dateText: "",
    dryRun: false,
    headless: true,
    humanVerificationWaitMs: 0,
    paymentHandoffWaitMs: 0,
    pickupMonitor: {
      ...(cleanDates.length ? { dates: cleanDates } : { dateOffsets: [0, 1] }),
      enabled: true,
      fullReloadEveryMs: 600000,
      heartbeatEveryMs: 300000,
      jitterMs: 1500,
      stepDelayMs: 4500
    },
    profileDir: ".auth/pickup-monitor"
  };

  await ensureDir(path.dirname(pickupConfigPath));
  await fs.writeFile(pickupConfigPath, JSON.stringify(runtimeDoc, null, 2) + "\n", "utf8");
  return pickupConfigPath;
}

async function stopActiveCommand() {
  const child = activeProcess;
  if (!child) {
    return false;
  }

  lastRun.stoppedByUser = true;
  appendRunOutput("\n[GUI] 已按你的操作停止当前任务。\n");

  if (process.platform === "win32" && child.pid) {
    await new Promise((resolve) => {
      const killer = spawn("taskkill.exe", ["/PID", String(child.pid), "/T", "/F"], {
        windowsHide: true
      });
      killer.on("close", () => resolve());
      killer.on("error", () => resolve());
    });
  } else {
    try {
      child.kill("SIGTERM");
    } catch {
      // Ignore already exited child.
    }
  }

  activeProcess = null;
  lastRun.running = false;
  lastRun.finishedAt = new Date().toISOString();
  return true;
}

async function startCommand(command, args, options = {}) {
  if (activeProcess) {
    throw new Error("已有任务正在运行，请先停止或等待结束。");
  }

  await ensureDir(logsDir);

  const spawnSpec = buildSpawn(command, args, options);
  const child = spawn(spawnSpec.command, spawnSpec.args, {
    cwd: resolveFromRoot(),
    env: {
      ...process.env,
      TZ: process.env.TZ || "Asia/Shanghai",
      ...(options.env ?? {})
    },
    shell: false,
    windowsHide: true
  });

  activeProcess = child;
  lastRun = {
    command: spawnSpec.display,
    exitCode: null,
    finishedAt: "",
    mode: options.name ?? "",
    output: "",
    running: true,
    startedAt: new Date().toISOString(),
    stoppedByUser: false
  };

  const logFile = path.join(logsDir, `${Date.now()}-${options.name ?? "run"}.log`);
  const writeLog = async (text) => {
    appendRunOutput(text);
    await fs.appendFile(logFile, text, "utf8").catch(() => {});
  };

  child.stdout.on("data", (chunk) => {
    void writeLog(chunk.toString("utf8"));
  });

  child.stderr.on("data", (chunk) => {
    void writeLog(chunk.toString("utf8"));
  });

  child.on("close", (code) => {
    if (activeProcess === child) {
      activeProcess = null;
    }
    lastRun.exitCode = code;
    lastRun.finishedAt = new Date().toISOString();
    lastRun.running = false;
  });

  return {
    pid: child.pid,
    logFile
  };
}

async function readAuthStatus() {
  try {
    const raw = await fs.readFile(sportsStoragePath, "utf8");
    const parsed = JSON.parse(raw);
    const hasCookies = Array.isArray(parsed?.cookies) && parsed.cookies.length > 0;
    return {
      loggedIn: hasCookies,
      savedAt: parsed?.savedAt ?? ""
    };
  } catch {
    return {
      loggedIn: false,
      savedAt: ""
    };
  }
}

async function clearLocalAuthState() {
  if (activeProcess) {
    throw new Error("请先停止当前正在运行的任务，再切换或退出账号。");
  }

  const targets = [
    sportsStoragePath,
    resolveFromRoot(".auth", "sjtu-login.json"),
    resolveFromRoot(".auth", "sjtu-sports-profile"),
    pickupProfileDir
  ];

  for (const target of targets) {
    await fs.rm(target, { force: true, recursive: true }).catch(() => {});
  }
}

async function handleApi(request, response, url) {
  if (request.method === "GET" && url.pathname === "/api/config") {
    const [config, authStatus] = await Promise.all([
      loadConfig(),
      readAuthStatus()
    ]);
    sendJson(response, 200, {
      app: "sjtu-sports-booking",
      authStatus,
      config
    });
    return;
  }

  if (request.method === "POST" && url.pathname === "/api/auth/logout") {
    await clearLocalAuthState();
    sendJson(response, 200, {
      authStatus: await readAuthStatus(),
      ok: true
    });
    return;
  }

  if (request.method === "GET" && url.pathname === "/api/venues") {
    const sportName = url.searchParams.get("sportName") ?? "";
    const campusName = url.searchParams.get("campusName") ?? "";
    const venues = await loadOfficialVenues(sportName, campusName);

    sendJson(response, 200, {
      fetchedAt: new Date().toISOString(),
      source: "official",
      venueNames: venues.map((venue) => venue.venueName),
      venues
    });
    return;
  }

  if (request.method === "POST" && url.pathname === "/api/config") {
    const body = await readRequestJson(request);
    const current = await loadConfig();
    const next = mergeConfig(current, body.config ?? body);
    await fs.writeFile(configPath, JSON.stringify(next, null, 2) + "\n", "utf8");
    sendJson(response, 200, {
      config: next,
      ok: true
    });
    return;
  }

  if (request.method === "POST" && url.pathname === "/api/run") {
    const body = await readRequestJson(request);
    const mode = String(body.mode ?? "dry-run");
    const npm = process.platform === "win32" ? "npm.cmd" : "npm";

    if (mode === "login") {
      sendJson(response, 202, await startCommand(npm, ["run", "login:auto"], { name: "login" }));
      return;
    }

    if (mode === "schedule") {
      const at = normalizeScheduleTime(body.at);
      const scheduledTask = await createScheduledTaskSnapshot(at, body.taskConfig ?? null);
      sendJson(response, 202, await startCommand("powershell.exe", [
        "-NoProfile",
        "-ExecutionPolicy",
        "Bypass",
        "-File",
        "scripts/register-task.ps1",
        "-TaskName",
        scheduledTask.taskName,
        "-At",
        at,
        "-ConfigPath",
        scheduledTask.taskConfigPath
      ], { direct: true, name: "schedule" }));
      return;
    }

    if (mode === "unschedule") {
      sendJson(response, 202, await startCommand(npm, ["run", "unschedule"], { name: "unschedule" }));
      return;
    }

    if (mode === "pickup") {
      const runtimeConfigPath = await preparePickupRuntimeConfig(body.pickupDates);
      sendJson(
        response,
        202,
        await startCommand(
          process.execPath,
          ["src/book.js", "--now", "--pickup", "--config", runtimeConfigPath],
          { direct: true, name: "pickup" }
        )
      );
      return;
    }

    if (mode === "live") {
      sendJson(response, 202, await startCommand(npm, ["run", "book", "--", "--live", "--now"], { name: "live" }));
      return;
    }

    sendJson(response, 202, await startCommand(npm, ["run", "book", "--", "--dry-run", "--now"], { name: "dry-run" }));
    return;
  }

  if (request.method === "POST" && url.pathname === "/api/run/stop") {
    const stopped = await stopActiveCommand();
    sendJson(response, 200, {
      ok: true,
      stopped
    });
    return;
  }

  if (request.method === "GET" && url.pathname === "/api/tasks") {
    sendJson(response, 200, {
      tasks: await listScheduledTasks()
    });
    return;
  }

  if (request.method === "POST" && url.pathname === "/api/tasks/delete") {
    const body = await readRequestJson(request);
    await deleteScheduledTask(body.taskName, body.taskPath);
    await maybeRemoveTaskConfig(body.configPath);
    sendJson(response, 200, {
      ok: true,
      tasks: await listScheduledTasks()
    });
    return;
  }

  if (request.method === "POST" && url.pathname === "/api/tasks/delete-all") {
    const tasks = await listScheduledTasks();

    for (const task of tasks) {
      await deleteScheduledTask(task.taskName, task.taskPath);
      await maybeRemoveTaskConfig(task.configPath);
    }

    sendJson(response, 200, {
      ok: true,
      tasks: await listScheduledTasks()
    });
    return;
  }

  if (request.method === "POST" && url.pathname === "/api/tasks/state") {
    const body = await readRequestJson(request);
    await setScheduledTaskEnabled(body.taskName, body.taskPath, Boolean(body.enabled));
    sendJson(response, 200, {
      ok: true,
      tasks: await listScheduledTasks()
    });
    return;
  }

  if (request.method === "GET" && url.pathname === "/api/run") {
    sendJson(response, 200, {
      ...lastRun,
      summary: parseRunLog(lastRun.output, {
        exitCode: lastRun.exitCode,
        mode: lastRun.mode,
        running: lastRun.running,
        stoppedByUser: Boolean(lastRun.stoppedByUser)
      })
    });
    return;
  }

  if (request.method === "GET" && url.pathname === "/api/recent-runs") {
    sendJson(response, 200, {
      runs: await listRecentRuns(8)
    });
    return;
  }

  sendJson(response, 404, {
    error: "Not found"
  });
}

async function serveStatic(request, response, url) {
  const requestedPath = url.pathname === "/" ? "/index.html" : url.pathname;
  const filePath = path.resolve(publicDir, `.${decodeURIComponent(requestedPath)}`);

  if (!filePath.startsWith(publicDir)) {
    send(response, 403, "Forbidden", "text/plain; charset=utf-8");
    return;
  }

  try {
    const body = await fs.readFile(filePath);
    send(response, 200, body, contentTypes[path.extname(filePath)] ?? "application/octet-stream");
  } catch {
    send(response, 404, "Not found", "text/plain; charset=utf-8");
  }
}

const server = http.createServer(async (request, response) => {
  try {
    const url = new URL(request.url ?? "/", `http://${request.headers.host ?? "localhost"}`);

    if (url.pathname.startsWith("/api/")) {
      await handleApi(request, response, url);
      return;
    }

    await serveStatic(request, response, url);
  } catch (error) {
    sendJson(response, 500, {
      error: error.message
    });
  }
});

async function writeServerState(activePort) {
  try {
    await ensureDir(logsDir);
    await fs.writeFile(
      serverStatePath,
      JSON.stringify(
        {
          app: "sjtu-sports-booking",
          pid: process.pid,
          port: activePort,
          startedAt: new Date().toISOString(),
          url: `http://127.0.0.1:${activePort}/`
        },
        null,
        2
      ) + "\n",
      "utf8"
    );
  } catch {
    // Best-effort runtime port metadata only.
  }
}

function listenWithFallback(basePort, attempt = 0) {
  const candidatePort =
    basePort <= 0
      ? 0
      : attempt < maxPortFallbackAttempts
        ? basePort + attempt
        : 0;

  const onError = (error) => {
    server.removeListener("listening", onListening);
    if (
      error?.code === "EADDRINUSE" &&
      !strictPort &&
      basePort > 0 &&
      attempt < maxPortFallbackAttempts
    ) {
      listenWithFallback(basePort, attempt + 1);
      return;
    }

    console.error(`GUI server failed to bind 127.0.0.1:${candidatePort}: ${error?.message ?? error}`);
    process.exit(1);
  };

  const onListening = () => {
    server.removeListener("error", onError);
    const address = server.address();
    const activePort = typeof address === "object" && address ? address.port : candidatePort;
    void writeServerState(activePort);
    console.log(`GUI ready: http://127.0.0.1:${activePort}`);
  };

  server.once("error", onError);
  server.once("listening", onListening);
  server.listen(candidatePort, "127.0.0.1");
}

listenWithFallback(Number.isFinite(requestedPort) ? requestedPort : 4317);
