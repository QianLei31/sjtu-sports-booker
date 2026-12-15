import { chromium } from "playwright";
import {
  dateCandidates,
  log,
  waitUntilClock
} from "./common.js";
import { clickVisibleDateCandidate } from "./booking-runtime.js";
import {
  applyBrowserState,
  captureBrowserState
} from "./storage.js";

function observerDateCandidates(config) {
  return config.dateText
    ? [config.dateText]
    : dateCandidates(config.dateOffsetDays ?? 1);
}

async function waitForObserverDate(page, config, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  const candidates = observerDateCandidates(config);

  while (Date.now() < deadline) {
    const result = await clickVisibleDateCandidate(page, candidates);

    if (result.clicked) {
      return result;
    }

    await page.waitForTimeout(20);
  }

  return clickVisibleDateCandidate(page, candidates);
}

export async function probeReleaseWithObserver(
  page,
  config,
  clockOffsetMs,
  control = {}
) {
  await waitUntilClock(config.releaseTime, {
    advanceLabel: "observer browser release lead",
    advanceMs: 0,
    clockOffsetMs
  });

  if (control.cancelled) {
    return null;
  }

  const timeoutMs = Math.max(1000, Number(
    config.releaseObserverTimeoutMs ??
    config.releaseApiPollTimeoutMs ??
    config.dateAppearWaitMs ??
    180000
  ));
  const pageWaitMs = Math.max(100, Number(
    config.releaseObserverPageWaitMs ??
    config.releaseExactPageWaitMs ??
    350
  ));
  const reloadIntervalMs = Math.max(0, Number(
    config.releaseObserverReloadIntervalMs ?? 80
  ));
  const startedAt = Date.now();
  let attempts = 0;

  while (Date.now() - startedAt < timeoutMs) {
    if (control.cancelled) {
      return null;
    }

    attempts += 1;
    log(`Observer browser is probing the target date (page load ${attempts}).`);
    await page.reload({
      timeout: Number(config.releaseReloadTimeoutMs ?? 5000),
      waitUntil: config.releaseReloadWaitUntil ?? "commit"
    });
    await page.waitForSelector(".inner-seat, .leftUl li", {
      timeout: Number(config.releaseGridWaitMs ?? 1200)
    }).catch(() => {});

    const hasSportsToken = await page.evaluate(() =>
      Boolean(sessionStorage.getItem("token"))
    ).catch(() => false);

    if (page.url().includes("/login") || !hasSportsToken) {
      throw new Error("Observer browser was redirected to login.");
    }

    const selected = await waitForObserverDate(page, config, pageWaitMs);

    if (selected.clicked) {
      log(
        `Observer browser exposed the target date after ${attempts} page load(s) ` +
        `(${Date.now() - startedAt}ms).`
      );
      return {
        attempts,
        source: "observer"
      };
    }

    if (reloadIntervalMs) {
      await page.waitForTimeout(reloadIntervalMs);
    }
  }

  throw new Error(
    `Observer browser did not expose the target date within ${timeoutMs}ms.`
  );
}

export async function createReleaseObserver(mainPage, config) {
  if (config.releaseExactPageProbeEnabled === false) {
    return null;
  }

  const browser = await chromium.launch({
    args: ["--disable-dev-shm-usage"],
    headless: Boolean(config.headless)
  });

  try {
    const context = await browser.newContext({
      locale: "zh-CN",
      viewport: { width: 1440, height: 950 }
    });
    const state = await captureBrowserState(mainPage.context(), mainPage);
    await applyBrowserState(context, state);

    if (config.blockSportsImages !== false) {
      await context.route("https://sports.sjtu.edu.cn/**/*", (route) => {
        if (route.request().resourceType() === "image") {
          void route.abort().catch(() => {});
          return;
        }

        void route.continue().catch(() => {});
      });
    }

    const page = await context.newPage();
    await page.goto(mainPage.url(), {
      timeout: Number(config.releaseReloadTimeoutMs ?? 5000),
      waitUntil: "commit"
    });
    await page.waitForSelector(".inner-seat, .leftUl li", {
      timeout: Math.max(500, Number(config.preReleaseVenueLoadMs ?? 3500))
    });
    log("Independent observer browser is preloaded on the target venue.");
    return {
      browser,
      context,
      page
    };
  } catch (error) {
    await browser.close().catch(() => {});
    throw error;
  }
}
