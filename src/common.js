import fsSync from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  mergeConfigLayers,
  resolveConfiguredDocument
} from "./config-runtime.js";

export const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
let runLogStream = null;

function getRunLogStream() {
  if (runLogStream) {
    return runLogStream;
  }

  const dir = resolveFromRoot("output", "runs");
  fsSync.mkdirSync(dir, { recursive: true });
  const date = new Date();
  const yyyy = date.getFullYear();
  const mm = String(date.getMonth() + 1).padStart(2, "0");
  const dd = String(date.getDate()).padStart(2, "0");
  const filePath = path.join(dir, `${yyyy}-${mm}-${dd}_${process.pid}.log`);
  runLogStream = fsSync.createWriteStream(filePath, { flags: "a" });
  runLogStream.on("error", () => {
    runLogStream = null;
  });
  return runLogStream;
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
  return [
    date.getFullYear(),
    pad(date.getMonth() + 1),
    pad(date.getDate())
  ].join("-") + "_" + [
    pad(date.getHours()),
    pad(date.getMinutes()),
    pad(date.getSeconds())
  ].join("-");
}

export function log(message) {
  const now = new Date();
  const milliseconds = String(now.getMilliseconds()).padStart(3, "0");
  const line = `[${now.toLocaleString()}.${milliseconds}] ${message}`;
  console.log(line);
  getRunLogStream()?.write(`${line}\n`);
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

export async function waitUntilClock(clockText, options = {}) {
  const { hours, minutes, seconds } = parseClock(clockText);
  const now = new Date();
  const target = new Date(now);
  target.setHours(hours, minutes, seconds, 0);
  const clockOffsetMs = Number(options.clockOffsetMs ?? 0);
  const advanceMs = Math.max(0, Number(options.advanceMs ?? 0));
  const adjustedNowMs = Date.now() + clockOffsetMs;
  const waitMs = target.getTime() - adjustedNowMs - advanceMs;

  if (waitMs <= 0) {
    log(`Release time ${clockText} (including advance) has already passed today; continuing immediately.`);
    return false;
  }

  const advanceLabel = String(options.advanceLabel ?? "advance");
  const timingDetails = [
    clockOffsetMs ? `clock offset ${clockOffsetMs >= 0 ? "+" : ""}${clockOffsetMs.toFixed(1)}ms` : "",
    advanceMs ? `${advanceLabel} ${advanceMs}ms` : ""
  ].filter(Boolean).join(", ");
  log(`Waiting until ${clockText}${timingDetails ? ` (${timingDetails})` : ""} (${Math.ceil(waitMs / 1000)}s).`);
  await sleep(waitMs);
  return true;
}

export function dateCandidates(offsetDays) {
  const date = new Date();
  date.setDate(date.getDate() + Number(offsetDays));

  const yyyy = date.getFullYear();
  const mm = String(date.getMonth() + 1).padStart(2, "0");
  const dd = String(date.getDate()).padStart(2, "0");
  const month = date.getMonth() + 1;
  const day = date.getDate();

  return [
    `${mm}月${dd}日`,
    `${month}月${day}日`,
    `${yyyy}-${mm}-${dd}`,
    `${mm}-${dd}`,
    `${month}/${day}`
  ];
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
  const timeout = options.timeout ?? 8000;
  const exact = options.exact ?? true;
  const label = options.label ?? text;
  const locator = textLocator(page, text, exact);

  await locator.first().waitFor({ state: "visible", timeout });
  const count = await locator.count();

  for (let index = 0; index < count; index += 1) {
    const item = locator.nth(index);
    if (await item.isVisible().catch(() => false)) {
      await item.click({ timeout });
      log(`Clicked ${label}.`);
      return true;
    }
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
