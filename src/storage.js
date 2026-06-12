import fs from "node:fs/promises";
import path from "node:path";
import { ensureDir, log, resolveFromRoot } from "./common.js";

const storageFile = resolveFromRoot(".auth", "sjtu-sports-storage.json");

export async function saveBrowserState(context, page) {
  const originState = await page.evaluate(() => ({
    origin: location.origin,
    localStorage: Object.fromEntries(
      Object.entries(localStorage).filter(([key]) => !key.startsWith("__sjtuBooking"))
    ),
    sessionStorage: Object.fromEntries(
      Object.entries(sessionStorage).filter(([key]) => !key.startsWith("__sjtuBooking"))
    )
  }));

  const state = {
    savedAt: new Date().toISOString(),
    cookies: await context.cookies(),
    origins: {
      [originState.origin]: {
        localStorage: originState.localStorage,
        sessionStorage: originState.sessionStorage
      }
    }
  };

  await ensureDir(path.dirname(storageFile));
  await fs.writeFile(storageFile, JSON.stringify(state, null, 2), "utf8");
  log(`Saved browser storage to ${storageFile}.`);
}

export async function restoreBrowserState(context) {
  let state;

  try {
    state = JSON.parse(await fs.readFile(storageFile, "utf8"));
  } catch {
    return false;
  }

  if (Array.isArray(state.cookies) && state.cookies.length) {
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

  log(`Restored browser storage saved at ${state.savedAt}.`);
  return true;
}
