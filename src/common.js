import fsSync from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  mergeConfigLayers,
  resolveConfiguredDocument
} from "./config-runtime.js";

export const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const MAX_RUN_LOG_BYTES = 5 * 1024 * 1024;
let runLogStream = null;
let runLogWriter = null;
let stdoutBroken = false;

export function isBrokenPipeError(error) {
  const code = error?.code ?? error?.errno;
  return code === "EPIPE" || code === "ERR_STREAM_DESTROYED";
}

if (typeof process !== "undefined" && process.stdout?.on) {
  process.stdout.on("error", (error) => {
    if (isBrokenPipeError(error)) {
      stdoutBroken = true;
    }
  });
}

export function createCappedLogWriter(writeChunk, options = {}) {
  const maxBytes = Math.max(256, Number(options.maxBytes ?? MAX_RUN_LOG_BYTES));
  const onClose = typeof options.onClose === "function" ? options.onClose : () => {};
  let bytesWritten = 0;
  let truncated = false;

  return {
    get bytesWritten() {
      return bytesWritten;
    },
    get truncated() {
      return truncated;
    },
    write(line) {
      if (truncated) {
        return false;
      }

      const entry = `${line}\n`;
      const entryBytes = Buffer.byteLength(entry, "utf8");

      if (bytesWritten + entryBytes > maxBytes) {
        truncated = true;
        const limitLabel = maxBytes >= 1024 * 1024
          ? `${Math.round(maxBytes / (1024 * 1024))}MB`
          : `${Math.round(maxBytes / 1024)}KB`;
        const notice = `[Run log reached ${limitLabel} safety limit; further file logging suppressed.]\n`;
        try {
          writeChunk(notice);
        } catch {
          // Ignore file write errors after cap.
        }
        onClose();
        return false;
      }

      bytesWritten += entryBytes;
      writeChunk(entry);
      return true;
    }
  };
}

export const SHANGHAI_TIME_ZONE = "Asia/Shanghai";
const SHANGHAI_UTC_OFFSET_MS = 8 * 60 * 60 * 1000;

export function shanghaiDateParts(input = Date.now()) {
  const unixMs = input instanceof Date ? input.getTime() : Number(input);
  const shifted = new Date(unixMs + SHANGHAI_UTC_OFFSET_MS);
  return {
    day: shifted.getUTCDate(),
    hours: shifted.getUTCHours(),
    milliseconds: shifted.getUTCMilliseconds(),
    minutes: shifted.getUTCMinutes(),
    month: shifted.getUTCMonth() + 1,
    seconds: shifted.getUTCSeconds(),
    year: shifted.getUTCFullYear()
  };
}

function getRunLogWriter() {
  if (runLogWriter) {
    return runLogWriter;
  }

  const dir = resolveFromRoot("output", "runs");
  fsSync.mkdirSync(dir, { recursive: true });
  const parts = shanghaiDateParts();
  const yyyy = parts.year;
  const mm = String(parts.month).padStart(2, "0");
  const dd = String(parts.day).padStart(2, "0");
  const filePath = path.join(dir, `${yyyy}-${mm}-${dd}_${process.pid}.log`);
  runLogStream = fsSync.createWriteStream(filePath, { flags: "a" });
  runLogStream.on("error", () => {
    runLogStream = null;
  });
  runLogWriter = createCappedLogWriter(
    (chunk) => {
      runLogStream?.write(chunk);
    },
    {
      maxBytes: MAX_RUN_LOG_BYTES,
      onClose: () => {
        try {
          runLogStream?.end();
        } catch {
          // Ignore close failures.
        }
        runLogStream = null;
      }
    }
  );
  return runLogWriter;
}

function writeRunLogLine(line) {
  getRunLogWriter()?.write(line);
}

export function resolveFromRoot(...parts) {
  return path.resolve(rootDir, ...parts);
}

export async function readJson(filePath) {
  const raw = await fs.readFile(filePath, "utf8");
  return JSON.parse(raw);
}

export function cliOption(name) {
  const prefix = `--${name}=`;
  const index = process.argv.indexOf(`--${name}`);

  if (index >= 0 && process.argv[index + 1]) {
    return process.argv[index + 1];
  }

  const inline = process.argv.find((arg) => arg.startsWith(prefix));
  return inline ? inline.slice(prefix.length) : "";
}

export async function loadConfig(options = {}) {
  const configuredPath = options.configuredPath ??
    process.env.BOOKING_CONFIG ??
    cliOption("config");
  const filePath = configuredPath
    ? path.resolve(configuredPath)
    : resolveFromRoot("config.json");
  const defaults = await readJson(resolveFromRoot("config.example.json"));

  try {
    const document = await readJson(filePath);

    if (!configuredPath) {
      return mergeConfigLayers(defaults, document);
    }

    let globalConfig = {};

    try {
      globalConfig = await readJson(resolveFromRoot("config.json"));
    } catch {
      // Task configs still work from defaults when the GUI config is absent.
    }

    return resolveConfiguredDocument(defaults, globalConfig, document);
  } catch (error) {
    if (configuredPath) {
      throw error;
    }

    return defaults;
  }
}

export async function ensureDir(dirPath) {
  await fs.mkdir(dirPath, { recursive: true });
}

export function timestamp(date = new Date()) {
  const pad = (value) => String(value).padStart(2, "0");
  const parts = shanghaiDateParts(date);
  return [
    parts.year,
    pad(parts.month),
    pad(parts.day)
  ].join("-") + "_" + [
    pad(parts.hours),
    pad(parts.minutes),
    pad(parts.seconds)
  ].join("-");
}

export function log(message) {
  const pad = (value) => String(value).padStart(2, "0");
  const parts = shanghaiDateParts();
  const milliseconds = String(parts.milliseconds).padStart(3, "0");
  const datePart = `${parts.year}-${pad(parts.month)}-${pad(parts.day)}`;
  const timePart = `${pad(parts.hours)}:${pad(parts.minutes)}:${pad(parts.seconds)}.${milliseconds}`;
  const line = `[${datePart} ${timePart} ${SHANGHAI_TIME_ZONE}] ${message}`;

  if (!stdoutBroken && process.stdout?.writable) {
    try {
      console.log(line);
    } catch (error) {
      if (isBrokenPipeError(error)) {
        stdoutBroken = true;
      }
    }
  }

  writeRunLogLine(line);
}

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function parseClock(clockText) {
  const match = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(clockText);
  if (!match) {
    throw new Error(`Invalid releaseTime "${clockText}". Use HH:mm or HH:mm:ss.`);
  }

  return {
    hours: Number(match[1]),
    minutes: Number(match[2]),
    seconds: Number(match[3] ?? 0)
  };
}

export function targetClockEpochMs(clockText, nowMs = Date.now(), options = {}) {
  const { hours, minutes, seconds } = parseClock(clockText);

  if (options?.timeZone === "local") {
    const target = new Date(nowMs);
    target.setHours(hours, minutes, seconds, 0);
    return target.getTime();
  }

  const parts = shanghaiDateParts(nowMs);
  return Date.UTC(parts.year, parts.month - 1, parts.day, hours, minutes, seconds, 0) -
    SHANGHAI_UTC_OFFSET_MS;
}

export async function waitUntilClock(clockText, options = {}) {
  const clockOffsetMs = Number(options.clockOffsetMs ?? 0);
  const advanceMs = Math.max(0, Number(options.advanceMs ?? 0));
  const timeZone = options.timeZone ?? SHANGHAI_TIME_ZONE;
  const adjustedStartMs = Date.now() + clockOffsetMs;
  const targetMs = targetClockEpochMs(clockText, adjustedStartMs, { timeZone });
  const initialWaitMs = targetMs - adjustedStartMs - advanceMs;

  if (initialWaitMs <= 0) {
    log(`Release time ${clockText} (including advance) has already passed today; continuing immediately.`);
    return false;
  }

  const advanceLabel = String(options.advanceLabel ?? "advance");
  const timingDetails = [
    clockOffsetMs ? `clock offset ${clockOffsetMs >= 0 ? "+" : ""}${clockOffsetMs.toFixed(1)}ms` : "",
    advanceMs ? `${advanceLabel} ${advanceMs}ms` : ""
  ].filter(Boolean).join(", ");
  log(`Waiting until ${clockText}${timingDetails ? ` (${timingDetails})` : ""} (${Math.ceil(initialWaitMs / 1000)}s).`);

  while (true) {
    const remainingMs = targetMs - (Date.now() + clockOffsetMs) - advanceMs;

    if (remainingMs <= 0) {
      break;
    }

    if (remainingMs > 2000) {
      const chunkMs = Math.min(remainingMs - 1000, 15000);
      await sleep(Math.max(50, chunkMs));
      if (typeof options.onWaitTick === "function") {
        await options.onWaitTick();
      }
      continue;
    }

    if (remainingMs > 120) {
      await sleep(Math.min(remainingMs - 40, 250));
      continue;
    }

    await sleep(Math.max(1, remainingMs));
  }

  return true;
}

export function dateCandidates(offsetDays, options = {}) {
  const baseMs = options?.now instanceof Date
    ? options.now.getTime()
    : Number(options?.now ?? Date.now());
  let yyyy;
  let month;
  let day;

  if (options?.timeZone === "local") {
    const date = new Date(baseMs);
    date.setDate(date.getDate() + Number(offsetDays));
    yyyy = date.getFullYear();
    month = date.getMonth() + 1;
    day = date.getDate();
  } else {
    const shifted = new Date(baseMs + SHANGHAI_UTC_OFFSET_MS);
    shifted.setUTCDate(shifted.getUTCDate() + Number(offsetDays));
    yyyy = shifted.getUTCFullYear();
    month = shifted.getUTCMonth() + 1;
    day = shifted.getUTCDate();
  }

  const mm = String(month).padStart(2, "0");
  const dd = String(day).padStart(2, "0");

  return [...new Set([
    `${mm}月${dd}日`,
    `${month}月${day}日`,
    `${yyyy}-${mm}-${dd}`,
    `${mm}-${dd}`,
    `${month}/${day}`
  ])];
}

export function dateCandidatesForText(dateText) {
  const raw = String(dateText ?? "").trim();

  if (!raw) {
    return [];
  }

  const isoMatch = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(raw);

  if (isoMatch) {
    const yyyy = isoMatch[1];
    const month = Number(isoMatch[2]);
    const day = Number(isoMatch[3]);
    const mm = String(month).padStart(2, "0");
    const dd = String(day).padStart(2, "0");
    return [...new Set([
      `${mm}月${dd}日`,
      `${month}月${day}日`,
      `${yyyy}-${mm}-${dd}`,
      `${mm}-${dd}`,
      `${month}/${day}`
    ])];
  }

  return [raw];
}

export async function screenshot(page, label) {
  const dir = resolveFromRoot("output", "screenshots");
  await ensureDir(dir);
  const filePath = path.join(dir, `${timestamp()}_${process.pid}_${label}.png`);
  await page.screenshot({ path: filePath, fullPage: true });
  log(`Screenshot saved: ${filePath}`);
  return filePath;
}

export async function safeWaitForPage(page, timeoutMs) {
  await page.waitForLoadState("domcontentloaded", { timeout: timeoutMs }).catch(() => {});
  await page.waitForLoadState("networkidle", { timeout: timeoutMs }).catch(() => {});
}

export function textLocator(page, text, exact = true) {
  return page.getByText(text, { exact });
}

export async function clickVisibleText(page, text, options = {}) {
  const timeout = Math.max(100, Number(options.timeout ?? 8000));
  const exact = options.exact ?? true;
  const label = options.label ?? text;
  const locator = textLocator(page, text, exact);
  const deadline = Date.now() + timeout;
  let lastError = null;

  while (Date.now() < deadline) {
    const count = await locator.count().catch(() => 0);

    for (let index = 0; index < count; index += 1) {
      const item = locator.nth(index);
      const visible = await item.isVisible().catch(() => false);

      if (!visible) {
        continue;
      }

      const horizontallyInView = await item.evaluate((element) => {
        const rect = element.getBoundingClientRect();
        return rect.width > 0 &&
          rect.height > 0 &&
          rect.right > 0 &&
          rect.left < window.innerWidth;
      }).catch(() => false);

      if (!horizontallyInView) {
        continue;
      }

      const remaining = Math.max(200, deadline - Date.now());

      try {
        await item.click({ timeout: Math.min(remaining, 2500) });
        log(`Clicked ${label}.`);
        return true;
      } catch (error) {
        lastError = error;
      }
    }

    await page.waitForTimeout(80).catch(() => {});
  }

  if (lastError) {
    throw lastError;
  }

  throw new Error(`Could not find a visible item for "${text}".`);
}

export async function maybeClickVisibleText(page, text, options = {}) {
  try {
    return await clickVisibleText(page, text, {
      ...options,
      timeout: options.timeout ?? 2000
    });
  } catch {
    return false;
  }
}

export async function fillSearchBox(page, value, timeoutMs) {
  const placeholders = [
    "请输入场馆名称或活动类型名称",
    "请输入场馆名称",
    "请输入活动类型名称",
    "搜索"
  ];

  for (const placeholder of placeholders) {
    const input = page.getByPlaceholder(placeholder);
    if (await input.count().catch(() => 0)) {
      const box = input.first();
      if (await box.isVisible().catch(() => false)) {
        await box.fill(value, { timeout: timeoutMs });
        await box.press("Enter", { timeout: timeoutMs }).catch(() => {});
        log(`Searched for ${value}.`);
        return true;
      }
    }
  }

  return false;
}
