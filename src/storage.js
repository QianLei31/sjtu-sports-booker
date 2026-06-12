import fs from "node:fs/promises";
import path from "node:path";
import { ensureDir, log, resolveFromRoot } from "./common.js";

const storageFile = resolveFromRoot(".auth", "sjtu-sports-storage.json");

async function withFileLock(lockFile, action, options = {}) {
  const timeoutMs = Math.max(500, Number(options.timeoutMs ?? 5000));
  const staleMs = Math.max(timeoutMs, Number(options.staleMs ?? 30000));
  const deadline = Date.now() + timeoutMs;
  let handle = null;

  while (!handle) {
    try {
      handle = await fs.open(lockFile, "wx");
    } catch (error) {
      if (error.code !== "EEXIST") {
        throw error;
      }

      const stat = await fs.stat(lockFile).catch(() => null);

      if (stat && Date.now() - stat.mtimeMs > staleMs) {
        await fs.rm(lockFile, { force: true }).catch(() => {});
        continue;
      }

      if (Date.now() >= deadline) {
        throw new Error(`Timed out waiting for browser-state lock ${lockFile}.`);
      }

      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }

  try {
    return await action();
  } finally {
    await handle.close().catch(() => {});
    await fs.rm(lockFile, { force: true }).catch(() => {});
  }
}

export async function captureBrowserState(context, page) {
  const originState = await page.evaluate(() => ({
    origin: location.origin,
    localStorage: Object.fromEntries(
      Object.entries(localStorage).filter(([key]) => !key.startsWith("__sjtuBooking"))
    ),
    sessionStorage: Object.fromEntries(
      Object.entries(sessionStorage).filter(([key]) => !key.startsWith("__sjtuBooking"))
    )
  }));

  return {
    savedAt: new Date().toISOString(),
    cookies: await context.cookies(),
    origins: {
      [originState.origin]: {
        localStorage: originState.localStorage,
        sessionStorage: originState.sessionStorage
      }
    }
  };
}

export async function applyBrowserState(context, state) {
  if (Array.isArray(state?.cookies) && state.cookies.length) {
    await context.addCookies(state.cookies).catch(() => {});
  }

  await context.addInitScript((savedState) => {
    const originState = savedState.origins?.[location.origin];

    if (!originState) {
      return;
    }

    if (sessionStorage.getItem("__sjtuBookingRestoreApplied") === "1") {
      return;
    }

    for (const [key, value] of Object.entries(originState.localStorage ?? {})) {
      localStorage.setItem(key, value);
    }

    for (const [key, value] of Object.entries(originState.sessionStorage ?? {})) {
      sessionStorage.setItem(key, value);
    }

    sessionStorage.setItem("__sjtuBookingRestoreApplied", "1");
  }, state);
}

export async function writeBrowserStateFile(filePath, state) {
  await ensureDir(path.dirname(filePath));
  await withFileLock(`${filePath}.lock`, async () => {
    const temporaryFile = `${filePath}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`;
    await fs.writeFile(temporaryFile, JSON.stringify(state, null, 2), "utf8");

    try {
      await fs.rename(temporaryFile, filePath);
    } finally {
      await fs.rm(temporaryFile, { force: true }).catch(() => {});
    }
  });
}

export async function saveBrowserState(context, page) {
  const state = await captureBrowserState(context, page);

  await writeBrowserStateFile(storageFile, state);
  log(`Saved browser storage to ${storageFile}.`);
  return state;
}

export async function restoreBrowserState(context) {
  let state;

  try {
    state = JSON.parse(await fs.readFile(storageFile, "utf8"));
  } catch {
    return false;
  }

  await applyBrowserState(context, state);

  log(`Restored browser storage saved at ${state.savedAt}.`);
  return true;
}
