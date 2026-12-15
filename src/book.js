import { spawn } from "node:child_process";
import { chromium } from "playwright";
import {
  clickVisibleText,
  dateCandidates,
  dateCandidatesForText,
  ensureDir,
  fillSearchBox,
  isBrokenPipeError,
  loadConfig,
  log,
  maybeClickVisibleText,
  resolveFromRoot,
  safeWaitForPage,
  screenshot,
  SHANGHAI_TIME_ZONE,
  sleep,
  targetClockEpochMs,
  waitUntilClock
} from "./common.js";
import { autoFillLogin, isCaptchaVisible } from "./login-form.js";
import { restoreBrowserState, saveBrowserState } from "./storage.js";
import {
  analyzeDateProbeResponse,
  clickVisibleDateCandidate,
  firstNewSubmitRejection,
  isSeatGridLoading,
  parseSubmitRejections,
  rejectedSelectionForOutcome,
  targetDateIso
} from "./booking-runtime.js";
import { synchronizeClock } from "./time-sync.js";
import {
  clickTaggedElement,
  clearClickTags
} from "./trusted-click.js";
import { submitGapMs } from "./human-pacing.js";
import {
  activeSlotsForDate,
  isInsideScheduledReleaseQuietWindow,
  nextPickupSleepMs,
  resolvePickupTargetDates
} from "./pickup-runtime.js";
import {
  classifyConfirmOrderResponse,
  ConfirmOrderTracker
} from "./submit-runtime.js";
import { findMatchingPersonalOrder } from "./order-reconciliation.js";
import {
  createReleaseObserver,
  probeReleaseWithObserver
} from "./release-observer.js";
import { triggerDirectConfirmOrder } from "./direct-submit.js";

function hasFlag(name) {
  return process.argv.includes(name);
}

function configuredTimeSlots(config) {
  const slots = Array.isArray(config.timeSlotTexts)
    ? config.timeSlotTexts.filter(Boolean)
    : [];

  if (config.timeSlotText && !slots.includes(config.timeSlotText)) {
    slots.push(config.timeSlotText);
  }

  return slots;
}

function normalizeSlotStart(slot) {
  const start = String(slot).split("-")[0].trim();
  const match = /^(\d{1,2}):(\d{2})$/.exec(start);

  if (!match) {
    return start;
  }

  return `${String(Number(match[1])).padStart(2, "0")}:${match[2]}`;
}

function bookingTimeZone(config) {
  return config?.timeZone || SHANGHAI_TIME_ZONE;
}

const venueNetworkState = {
  inFlightSeatByDate: new Map(),
  inFlightSeatRequests: 0,
  inFlightVenueRequests: 0,
  lastSeatResponseAt: 0,
  lastSeatResponseByDate: new Map(),
  lastVenueResponseAt: 0,
  trackedRequests: new WeakMap()
};

function requestDateFromBody(request) {
  const raw = request.postData() ?? "";

  if (!raw) {
    return "";
  }

  try {
    const parsed = JSON.parse(raw);
    return typeof parsed?.date === "string" ? parsed.date.trim() : "";
  } catch {
    const match = /"date"\s*:\s*"(\d{4}-\d{2}-\d{2})"/.exec(raw);
    return match ? match[1] : "";
  }
}

function trackVenueRequestStart(request) {
  const url = request.url();
  let meta = null;

  if (url.includes("/manage/fieldDetail/queryFieldSituation")) {
    const date = requestDateFromBody(request);
    venueNetworkState.inFlightSeatRequests += 1;
    if (date) {
      venueNetworkState.inFlightSeatByDate.set(
        date,
        (venueNetworkState.inFlightSeatByDate.get(date) ?? 0) + 1
      );
    }
    meta = { date, kind: "seat" };
  } else if (
    url.includes("/manage/venue/queryVenueById") ||
    url.includes("/manage/fieldDetail/queryFieldReserveSituationIsFull")
  ) {
    venueNetworkState.inFlightVenueRequests += 1;
    meta = { date: "", kind: "venue" };
  }

  if (meta) {
    venueNetworkState.trackedRequests.set(request, meta);
  }
}

function trackVenueRequestFinish(request, succeeded) {
  const meta = venueNetworkState.trackedRequests.get(request);

  if (!meta) {
    return;
  }

  venueNetworkState.trackedRequests.delete(request);

  if (meta.kind === "seat") {
    venueNetworkState.inFlightSeatRequests = Math.max(
      0,
      venueNetworkState.inFlightSeatRequests - 1
    );
    if (meta.date) {
      const next = Math.max(0, (venueNetworkState.inFlightSeatByDate.get(meta.date) ?? 0) - 1);
      if (next === 0) {
        venueNetworkState.inFlightSeatByDate.delete(meta.date);
      } else {
        venueNetworkState.inFlightSeatByDate.set(meta.date, next);
      }
    }
    if (succeeded) {
      const now = Date.now();
      venueNetworkState.lastSeatResponseAt = now;
      if (meta.date) {
        venueNetworkState.lastSeatResponseByDate.set(meta.date, now);
      }
    }
  } else if (meta.kind === "venue") {
    venueNetworkState.inFlightVenueRequests = Math.max(
      0,
      venueNetworkState.inFlightVenueRequests - 1
    );
    if (succeeded) {
      venueNetworkState.lastVenueResponseAt = Date.now();
    }
  }
}

function resetVenueNetworkState() {
  venueNetworkState.inFlightSeatByDate.clear();
  venueNetworkState.inFlightSeatRequests = 0;
  venueNetworkState.inFlightVenueRequests = 0;
  venueNetworkState.trackedRequests = new WeakMap();
}

function targetBookingDateIso(config) {
  if (config?.dateText) {
    const match = /\d{4}-\d{2}-\d{2}/.exec(String(config.dateText));
    if (match) {
      return match[0];
    }
  }

  return targetDateIso(config?.dateOffsetDays ?? 1, new Date(), {
    timeZone: bookingTimeZone(config)
  });
}

function isTargetSeatRequestPending(config) {
  const targetDate = targetBookingDateIso(config);

  if (targetDate && venueNetworkState.inFlightSeatByDate.size > 0) {
    return (venueNetworkState.inFlightSeatByDate.get(targetDate) ?? 0) > 0;
  }

  return venueNetworkState.inFlightSeatRequests > 0;
}

function hasFreshTargetSeatResponse(config, sinceMs) {
  if (!sinceMs) {
    return false;
  }

  const targetDate = targetBookingDateIso(config);
  const byDate = targetDate
    ? (venueNetworkState.lastSeatResponseByDate.get(targetDate) ?? 0)
    : 0;

  if (byDate >= sinceMs) {
    return true;
  }

  return venueNetworkState.lastSeatResponseByDate.size === 0 &&
    venueNetworkState.lastSeatResponseAt >= sinceMs;
}

class SubmitRejectedError extends Error {
  constructor(reason, action = "reject-selection") {
    super(`Submit rejected: ${reason}`);
    this.name = "SubmitRejectedError";
    this.action = action;
    this.reason = reason;
  }
}

class SubmitRetryableError extends Error {
  constructor(reason, options = {}) {
    super(`Submit should retry the same selection: ${reason}`);
    this.name = "SubmitRetryableError";
    this.rateLimited = Boolean(options.rateLimited);
    this.reason = reason;
  }
}

class SubmitUnknownError extends Error {
  constructor(reason) {
    super(`Submit outcome is unknown: ${reason}`);
    this.name = "SubmitUnknownError";
    this.reason = reason;
  }
}

/**
 * The site asked for human verification. This is not a failure to retry: any
 * automatic retry raises the session's risk score further. The run stops and
 * (when configured) leaves the browser open so a person can solve it.
 */
class SubmitCaptchaError extends Error {
  constructor(reason) {
    super(`Submit requires human verification: ${reason}`);
    this.name = "SubmitCaptchaError";
    this.reason = reason;
  }
}

function rememberRejectedSelection(config, reason, action = "reject-selection") {
  const selection = rejectedSelectionForOutcome(
    reason,
    config.lastSelectedSelection,
    action
  );

  if (!selection) {
    return false;
  }

  config.rejectedSelections ??= [];

  if (!config.rejectedSelections.some((item) => item.slot === selection.slot && item.courtText === selection.courtText)) {
    config.rejectedSelections.push(selection);
  }

  return true;
}

async function clickDate(page, config, options = {}) {
  const logFailure = options.logFailure !== false;
  const silentClick = options.silentClick === true;
  const candidates = config.dateText
    ? dateCandidatesForText(config.dateText)
    : dateCandidates(config.dateOffsetDays ?? 1, {
        timeZone: bookingTimeZone(config)
      });
  const result = await clickVisibleDateCandidate(page, candidates);

  if (result.clicked) {
    config.lastDateClickedAt = Date.now();
    if (!silentClick) {
      log(`Clicked date ${result.text}.`);
    }
    return true;
  }

  if (logFailure) {
    await recordDateFailure(page, config);
    log(config.lastDateFailure);
  }

  return false;
}

async function recordDateFailure(page, config) {
  const visibleDates = await visibleDateLabels(page);
  const targetDates = config.dateText
    ? dateCandidatesForText(config.dateText)
    : dateCandidates(config.dateOffsetDays ?? 1, {
        timeZone: bookingTimeZone(config)
      });
  config.lastDateFailure = `Target date is not visible. Target candidates: ${targetDates.join(", ")}. Visible dates: ${visibleDates.length ? visibleDates.join(", ") : "none"}.`;
}

async function waitForDate(page, config, options = {}) {
  const timeoutMs = Math.max(0, Number(options.timeoutMs ?? config.dateAppearWaitMs ?? 0));
  const pollMs = Math.max(30, Number(config.datePollIntervalMs ?? 50));
  const refreshMs = Math.max(2500, pollMs, Number(config.dateRefreshIntervalMs ?? 8000));
  const refreshEnabled = options.refresh ??
    config.refreshWhileWaitingForDate !== false;
  const startedAt = Date.now();
  const deadline = startedAt + timeoutMs;
  let nextRefreshAt = startedAt + refreshMs;
  let attempts = 0;

  while (true) {
    attempts += 1;

    if (await clickDate(page, config, { logFailure: false })) {
      log(`Target date selected after ${attempts} date checks (${Date.now() - startedAt}ms).`);
      return true;
    }

    if (Date.now() >= deadline) {
      await recordDateFailure(page, config);
      log(config.lastDateFailure);
      return false;
    }

    if (
      refreshEnabled &&
      Date.now() >= nextRefreshAt &&
      (venueNetworkState.inFlightVenueRequests === 0 || Date.now() >= nextRefreshAt + 4000)
    ) {
      log(`Target date is not visible yet; refreshing venue page and retrying (${attempts}).`);
      await page.reload({
        timeout: config.timeouts.pageLoadMs,
        waitUntil: "domcontentloaded"
      }).catch(() => {});
      await page.waitForSelector(".inner-seat, .leftUl li", {
        timeout: config.timeouts.shortMs
      }).catch(() => {});
      nextRefreshAt = Date.now() + refreshMs;
    } else {
      await page.waitForTimeout(pollMs);
    }
  }
}

async function waitForDateWithoutRefresh(page, config, timeoutMs) {
  return waitForDate(page, config, {
    refresh: false,
    timeoutMs
  });
}

async function visibleDateLabels(page) {
  return page.evaluate(() => {
    const pattern = /\d{1,2}月\d{1,2}日(?:\s*\([^)]+\))?/;
    const labels = [];
    const seen = new Set();

    for (const element of document.querySelectorAll("body *")) {
      const text = (element.textContent || "").replace(/\s+/g, " ").trim();

      if (!pattern.test(text) || text.length > 32) {
        continue;
      }

      const rect = element.getBoundingClientRect();
      const style = window.getComputedStyle(element);

      if (!rect.width || !rect.height || style.display === "none" || style.visibility === "hidden") {
        continue;
      }

      const label = text.match(pattern)?.[0] ?? text;

      if (!seen.has(label)) {
        labels.push(label);
        seen.add(label);
      }
    }

    return labels.slice(0, 14);
  });
}

function summarizeScanFailures(result) {
  return (result.results ?? [])
    .map((item) => {
      const counts = item.counts
        ? `available=${item.counts.unselected ?? 0}, unavailable=${item.counts.bought ?? 0}, selected=${item.counts.selected ?? 0}, total=${item.counts.total ?? 0}`
        : "no counts";
      return `${item.slot}: ${item.reason} (${counts})`;
    })
    .join("; ");
}

async function scanAndClickTimeSlot(page, slots, config) {
  const starts = slots.map((slot) => ({
    raw: slot,
    start: normalizeSlotStart(slot)
  }));

  const startedAt = Date.now();
  const result = await page.evaluate(({ rejectedSelections, starts, courtText, seatSelectionStrategy }) => {
    const rectOf = (element) => {
      const rect = element.getBoundingClientRect();
      return {
        bottom: rect.bottom,
        centerX: rect.left + rect.width / 2,
        centerY: rect.top + rect.height / 2,
        height: rect.height,
        left: rect.left,
        top: rect.top,
        width: rect.width
      };
    };

    const countClasses = (seats) => seats.reduce((counts, seat) => {
      counts.total += 1;

      if (seat.classList.contains("unselected-seat")) {
        counts.unselected += 1;
      } else if (seat.classList.contains("selected-seat")) {
        counts.selected += 1;
      } else if (seat.classList.contains("bought-seat")) {
        counts.bought += 1;
      } else {
        counts.other += 1;
      }

      return counts;
    }, {
      bought: 0,
      other: 0,
      selected: 0,
      total: 0,
      unselected: 0
    });
    const rejectedKeys = new Set((rejectedSelections ?? [])
      .map((selection) => `${selection.slot}|${selection.courtText}`));
    const isRejectedSeat = (slotRaw, courtLabel, courtIndex) => {
      const fallbackCourt = `场地${courtIndex + 1}`;
      return rejectedKeys.has(`${slotRaw}|*`) ||
        rejectedKeys.has(`${slotRaw}|${courtLabel}`) ||
        rejectedKeys.has(`${slotRaw}|${fallbackCourt}`);
    };

    const timeRows = Array.from(document.querySelectorAll(".leftUl li"))
      .map((element) => ({
        element,
        rect: rectOf(element),
        text: element.textContent.trim()
      }));
    const courtLabels = Array.from(document.querySelectorAll(".topsiteStyle"))
      .map((element) => element.textContent.trim());
    const seats = Array.from(document.querySelectorAll(".inner-seat"))
      .map((element) => ({
        element,
        rect: rectOf(element)
      }));
    const results = [];

    for (const slot of starts) {
      const row = timeRows.find((item) => item.text === slot.start);

      if (!row) {
        results.push({
          counts: null,
          reason: `time row ${slot.start} not found`,
          slot: slot.raw
        });
        continue;
      }

      const rowSeats = seats
        .filter((seat) => Math.abs(seat.rect.centerY - row.rect.centerY) <= Math.max(8, row.rect.height / 2))
        .sort((a, b) => a.rect.centerX - b.rect.centerX);
      const counts = countClasses(rowSeats.map((seat) => seat.element));

      if (!rowSeats.length) {
        results.push({
          counts,
          reason: `no seat cells aligned with ${slot.start}`,
          slot: slot.raw
        });
        continue;
      }

      let candidateSeats = rowSeats;

      if (courtText) {
        const directIndex = courtLabels.findIndex((court) => court === courtText || court.includes(courtText) || courtText.includes(court));
        const numberMatch = /(\d+)/.exec(courtText);
        const numberIndex = numberMatch ? Number(numberMatch[1]) - 1 : -1;
        const courtIndex = directIndex >= 0 ? directIndex : numberIndex;

        if (courtIndex < 0 || courtIndex >= rowSeats.length) {
          results.push({
            counts,
            reason: `court ${courtText} not found`,
            slot: slot.raw
          });
          continue;
        }

        candidateSeats = [rowSeats[courtIndex]];
      }

      const availableSeats = candidateSeats.filter((seat) => {
        if (!seat.element.classList.contains("unselected-seat")) {
          return false;
        }

        const courtIndex = rowSeats.indexOf(seat);
        const courtLabel = courtLabels[courtIndex] || `场地${courtIndex + 1}`;
        return !isRejectedSeat(slot.raw, courtLabel, courtIndex);
      });
      const available = seatSelectionStrategy === "random" && availableSeats.length > 1
        ? availableSeats[Math.floor(Math.random() * availableSeats.length)]
        : availableSeats[0];

      if (available) {
        const courtIndex = rowSeats.indexOf(available);
        // Tag the chosen cell so the caller can click it with a real, trusted
        // pointer event instead of a synthetic DOM click.
        for (const element of document.querySelectorAll("[data-booking-target]")) {
          element.removeAttribute("data-booking-target");
        }
        available.element.setAttribute("data-booking-target", "seat");
        return {
          clicked: true,
          counts,
          court: courtLabels[courtIndex] || `场地${courtIndex + 1}`,
          results,
          slot: slot.raw,
          time: slot.start,
          trustedClickPending: true
        };
      }

      if (candidateSeats.some((seat) => seat.element.classList.contains("unselected-seat"))) {
        results.push({
          counts,
          reason: `selectable seats at ${slot.start} were skipped after server rejection`,
          slot: slot.raw
        });
        continue;
      }

      results.push({
        counts,
        reason: `no selectable seat at ${slot.start}`,
        slot: slot.raw
      });
    }

    return {
      clicked: false,
      results
    };
  }, {
    courtText: config.courtText,
    rejectedSelections: config.rejectedSelections ?? [],
    seatSelectionStrategy: config.seatSelectionStrategy ?? "random",
    starts
  });

  return {
    ...result,
    scanMs: Date.now() - startedAt
  };
}

async function waitForSeatGridReady(page, config, options = {}) {
  const silentLoad = options.silentLoad === true;
  const timeoutMs = Math.max(1000, Number(config.seatLoadingWaitMs ?? 12000));
  const startedAt = Date.now();
  const deadline = startedAt + timeoutMs;
  const clickedAt = Number(config.lastDateClickedAt ?? 0);
  let sawLoading = false;

  // Give Vue one tiny tick after clicking the date tab to start the seat fetch/loading mask.
  if (clickedAt && Date.now() - clickedAt < 40) {
    await page.waitForTimeout(40 - (Date.now() - clickedAt));
  }

  while (Date.now() < deadline) {
    const loading = await isSeatGridLoading(page);
    const seatRequestPending = isTargetSeatRequestPending(config);
    const seatResponseFresh = hasFreshTargetSeatResponse(config, clickedAt);

    if (loading || seatRequestPending) {
      sawLoading = true;
      await page.waitForTimeout(35);
      continue;
    }

    const readySeats = await hasSeatGrid(page);

    if (readySeats && (seatResponseFresh || !clickedAt || Date.now() - startedAt >= 150)) {
      if (sawLoading && !silentLoad) {
        log(`Target date seat grid finished loading after ${Date.now() - startedAt}ms.`);
      }
      return true;
    }

    await page.waitForTimeout(35);
  }

  log(`Seat grid loading wait reached ${timeoutMs}ms; proceeding to scan available cells.`);
  return false;
}

async function waitForSelectedSeat(page, timeoutMs = 450) {
  const deadline = Date.now() + Math.max(80, timeoutMs);
  while (Date.now() < deadline) {
    const hasSelected = await page.evaluate(() => Boolean(
      document.querySelector(".inner-seat.selected-seat, .selected-seat")
    )).catch(() => false);
    if (hasSelected) {
      return true;
    }
    await page.waitForTimeout(35);
  }
  return false;
}

async function clickTimeSlot(page, config) {
  const slots = configuredTimeSlots(config);
  const attempts = Math.max(1, Number(config.seatScanAttempts ?? 1));
  const delayMs = Math.max(0, Number(config.seatScanDelayMs ?? 0));
  const loadingGraceDeadline = Date.now() + Math.max(1000, Number(config.seatLoadingWaitMs ?? 12000));
  let latestResult = { results: [] };

  if (!slots.length) {
    return false;
  }

  await waitForSeatGridReady(page, config);

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    if (
      (await isSeatGridLoading(page) || isTargetSeatRequestPending(config)) &&
      Date.now() < loadingGraceDeadline
    ) {
      await page.waitForTimeout(80);
      attempt -= 1;
      continue;
    }

    const result = await scanAndClickTimeSlot(page, slots, config);
    latestResult = result;

    if (result.clicked) {
      const trusted = await clickTaggedElement(page, config);
      await clearClickTags(page);

      if (!trusted.clicked) {
        log("The tagged seat cell could not be clicked; continuing to the next scan.");
        if (attempt < attempts && delayMs) {
          await page.waitForTimeout(delayMs);
        }
        continue;
      }

      if (!trusted.trusted) {
        log(
          "Seat cell had to be clicked through the DOM fallback; the pointer " +
          "event was not trusted."
        );
      }

      if (!await waitForSelectedSeat(page, 450)) {
        log(
          `Clicked ${result.time} ${result.court}, but the cell did not enter selected state ` +
          "(likely just taken or re-rendered); continuing scan immediately."
        );
        if (attempt < attempts && delayMs) {
          await page.waitForTimeout(delayMs);
        }
        continue;
      }

      log(`Selected ${result.time} ${result.court} on scan ${attempt}/${attempts} (${result.scanMs}ms).`);
      config.lastSelectedSelection = {
        courtText: result.court,
        slot: result.slot
      };
      config.lastSeatSelectedAt = Date.now();
      await page.waitForTimeout(Number(config.afterSeatClickDelayMs ?? 80));
      return true;
    }

    if (attempt < attempts && delayMs) {
      await page.waitForTimeout(delayMs);
    }
  }

  const summary = summarizeScanFailures(latestResult);
  log(`No selectable seat after ${attempts} scans. ${summary}`);
  await screenshot(page, "time-slot-not-found");
  throw new Error(`Could not find any configured time slot after ${attempts} scans: ${summary}`);
}

async function visibleLoginText(page, config) {
  const loginTexts = [
    config.loginButtonText,
    "校内人员登录",
    "校外人员登录",
    "登录"
  ].filter(Boolean);

  for (const text of loginTexts) {
    const visible = await page
      .getByText(text, { exact: text === "登录" })
      .first()
      .isVisible()
      .catch(() => false);

    if (visible) {
      return text;
    }
  }

  return "";
}

async function assertLoggedIn(page, config, stage) {
  const loginText = await visibleLoginText(page, config);

  if (loginText) {
    await screenshot(page, `login-required-${stage}`);
    throw new Error(`Login is required (${loginText}). Click \`刷新登录态\` in the GUI before booking.`);
  }
}

async function waitForLoginText(page, config, timeoutMs) {
  const deadline = Date.now() + Math.max(0, Number(timeoutMs ?? 0));

  while (Date.now() < deadline) {
    const loginText = await visibleLoginText(page, config);

    if (loginText) {
      return loginText;
    }

    await page.waitForTimeout(100);
  }

  return visibleLoginText(page, config);
}

async function hasSportsToken(page) {
  if (!page.url().startsWith("https://sports.sjtu.edu.cn/")) {
    return false;
  }

  return page.evaluate(() => Boolean(sessionStorage.getItem("token"))).catch(() => false);
}

async function waitForSportsToken(page, timeoutMs) {
  const deadline = Date.now() + Math.max(0, Number(timeoutMs ?? 0));

  while (Date.now() < deadline) {
    if (await hasSportsToken(page)) {
      return true;
    }

    await page.waitForTimeout(100);
  }

  return hasSportsToken(page);
}

async function probeSportsSession(page) {
  if (!page.url().startsWith("https://sports.sjtu.edu.cn/")) {
    return {
      ok: false,
      reason: "not on sports origin"
    };
  }

  if (!await hasSportsToken(page)) {
    return {
      ok: false,
      reason: "missing sports session token"
    };
  }

  return page.evaluate(async () => {
    try {
      const response = await fetch("/appointment/disabled/getAppintmentAndSysUserbyUser", {
        method: "POST"
      });
      const data = await response.json();
      const message = String(data?.msg ?? "");

      if (Number(data?.code) === 401 || message.includes("登录超时") || message.includes("还未登录")) {
        return {
          ok: false,
          reason: `sports preflight returned code=${data?.code ?? ""} msg=${message.slice(0, 80)}`
        };
      }

      if (Number(data?.code) !== 0) {
        return {
          ok: false,
          reason: `sports preflight returned unexpected code=${data?.code ?? ""} msg=${message.slice(0, 80)}`
        };
      }

      return {
        ok: true,
        reason: `sports preflight passed with code=${data?.code ?? ""}`
      };
    } catch (error) {
      return {
        ok: false,
        reason: `sports preflight request failed: ${error?.message ?? error}`
      };
    }
  });
}

function sportsOrigin(config) {
  return new URL(config.baseUrl).origin;
}

function jaccountAuthorizeUrl(config) {
  const redirectUri = `${sportsOrigin(config)}/oauth2Login`;
  const url = new URL("https://jaccount.sjtu.edu.cn/oauth2/authorize");

  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", "mB5nKHqC00MusWAgnqSF");
  url.searchParams.set("redirect_uri", redirectUri);

  return url.toString();
}

async function refreshThroughJaccount(page, config, stage) {
  const timeoutMs = Number(config.autoLoginWaitMs ?? 15000);
  const deadline = Date.now() + timeoutMs;
  let filledLogin = false;

  log(`Opening SJTU SSO authorize flow at ${stage}.`);
  await page.goto(jaccountAuthorizeUrl(config), {
    timeout: config.timeouts.pageLoadMs,
    waitUntil: "domcontentloaded"
  });

  while (Date.now() < deadline) {
    await safeWaitForPage(page, config.timeouts.shortMs);

    if (await hasSportsToken(page)) {
      await saveBrowserState(page.context(), page);
      log("Login state refreshed through SJTU SSO.");
      return true;
    }

    if (await isCaptchaVisible(page)) {
      await screenshot(page, `captcha-required-${stage}`);
      throw new Error("Login requires captcha verification, so this booking task cannot continue unattended.");
    }

    if (!filledLogin && page.url().includes("jaccount.sjtu.edu.cn")) {
      const result = await autoFillLogin(page);
      filledLogin = result.filled;

      if (result.captchaVisible) {
        await screenshot(page, `captcha-required-${stage}`);
        throw new Error("Login requires captcha verification, so this booking task cannot continue unattended.");
      }
    }

    await page.waitForTimeout(200);
  }

  return false;
}

async function waitForAutoLogin(page, config, timeoutMs) {
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    await safeWaitForPage(page, config.timeouts.shortMs);

    if (page.url().includes("sports.sjtu.edu.cn") && !await visibleLoginText(page, config) && !await isCaptchaVisible(page) && await hasSportsToken(page)) {
      return true;
    }

    await page.waitForTimeout(500);
  }

  return false;
}

async function refreshLoginIfNeeded(page, config, stage, options = {}) {
  const loginText = await waitForLoginText(page, config, options.waitForPromptMs ?? 0);

  if (!loginText) {
    return;
  }

  if (config.autoRefreshLoginBeforeBooking === false) {
    await screenshot(page, `login-required-${stage}`);
    throw new Error(`Login is required (${loginText}), and autoRefreshLoginBeforeBooking is disabled.`);
  }

  log(`Login is required at ${stage}; trying to refresh login state with saved credentials.`);

  if (config.loginButtonText) {
    await maybeClickVisibleText(page, config.loginButtonText, {
      timeout: config.timeouts.shortMs,
      exact: true,
      label: "login button"
    });
    await safeWaitForPage(page, config.timeouts.pageLoadMs);
  }

  if (await hasSportsToken(page) && !await visibleLoginText(page, config)) {
    await saveBrowserState(page.context(), page);
    log("Login state refreshed through existing SSO session.");
    return true;
  }

  const result = await autoFillLogin(page);

  if (!result.filled) {
    await screenshot(page, `login-autofill-failed-${stage}`);
    throw new Error(`Login is required, but saved credentials could not be filled (${result.reason}).`);
  }

  if (result.captchaVisible) {
    await screenshot(page, `captcha-required-${stage}`);
    throw new Error("Login requires captcha verification, so this booking task cannot continue unattended. Refresh login state manually before the scheduled release time.");
  }

  if (!await waitForAutoLogin(page, config, Number(config.autoLoginWaitMs ?? 15000))) {
    await screenshot(page, `login-auto-timeout-${stage}`);
    throw new Error("Automatic login did not complete before timeout. Refresh login state manually before the scheduled release time.");
  }

  await saveBrowserState(page.context(), page);
  log("Login state refreshed and saved.");
  return true;
}

async function clickOptionalList(page, texts, config, label) {
  for (const text of texts ?? []) {
    if (!text) {
      continue;
    }

    await maybeClickVisibleText(page, text, {
      timeout: config.timeouts.shortMs,
      exact: false,
      label: `${label}: ${text}`
    });
  }
}

async function clickAnyVenue(page, config) {
  const result = await page.evaluate(() => {
    const visible = (element) => {
      const rect = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      return rect.width > 0 && rect.height > 0 && style.visibility !== "hidden" && style.display !== "none";
    };

    const cards = Array.from(document.querySelectorAll(".cardUl .el-card.iscard, .cardUl li"));

    for (const card of cards) {
      if (!visible(card)) {
        continue;
      }

      const title = card.querySelector("h3")?.textContent?.trim() || card.textContent.trim().split(/\s+/)[0] || "unknown venue";
      card.click();
      return { clicked: true, title };
    }

    return { clicked: false };
  });

  if (result.clicked) {
    log(`Clicked first available venue ${result.title}.`);
    await safeWaitForPage(page, config.timeouts.pageLoadMs);
    return true;
  }

  await screenshot(page, "venue-not-found");
  throw new Error("Could not find any visible venue card after filtering.");
}

async function queryVenueRow(page, config) {
  const result = await page.evaluate(async ({ campusName, venueName }) => {
    const body = new URLSearchParams();
    body.set("venueName", venueName);
    body.set("pageNum", "1");
    body.set("pageSize", "50");
    body.set("flag", "0");

    const response = await fetch("/manage/venue/list", {
      body,
      headers: {
        "Content-Type": "application/x-www-form-urlencoded"
      },
      method: "POST"
    });
    const data = await response.json();
    const rows = Array.isArray(data.rows) ? data.rows : [];
    const exact = rows.find((row) => row.venueName === venueName && (!campusName || row.campusName === campusName));
    const fuzzy = rows.find((row) => row.venueName?.includes(venueName) && (!campusName || row.campusName === campusName));

    return exact || fuzzy || null;
  }, {
    campusName: config.campusName,
    venueName: config.venueName
  });

  return result;
}

async function clickVenueByName(page, config, options = {}) {
  const venue = await queryVenueRow(page, config);

  if (!venue?.venueId) {
    await screenshot(page, "venue-not-found");
    throw new Error(`Could not find venue ${config.venueName} from the venue API.`);
  }

  const isType = encodeURIComponent(config.sportName || "全部");
  const detailsUrl = new URL(`#/apointmentDetails/1/${venue.venueId}/${isType}/0`, config.baseUrl).toString();
  config.resolvedVenueId = venue.venueId;
  log(`Opening venue details ${venue.venueName} (${venue.venueId}).`);
  await page.goto(detailsUrl, {
    timeout: config.timeouts.pageLoadMs,
    waitUntil: "domcontentloaded"
  });
  await page.waitForSelector(".inner-seat, .leftUl li", {
    timeout: options.timeoutMs ?? config.timeouts.actionMs
  }).catch(() => {});
  const hasVenueDetail = await page.evaluate(() => Boolean(
    document.querySelector(".inner-seat, .leftUl li")
  ));

  if (!hasVenueDetail) {
    await screenshot(page, "venue-detail-not-opened");
    throw new Error(`Clicked venue ${config.venueName}, but the venue detail page did not open.`);
  }

  return true;
}

async function preloadVenueBeforeRelease(page, config) {
  const timeoutMs = Math.max(500, Number(config.preReleaseVenueLoadMs ?? 3500));

  if (!venueIdFromDetailsUrl(page.url())) {
    if (config.venueName) {
      await clickVenueByName(page, config, {
        fast: true,
        timeoutMs
      });
    } else {
      await clickAnyVenue(page, config);
    }
    return;
  }

  log("Reloading the target venue with the fast pre-release path.");
  await page.reload({
    timeout: Math.max(timeoutMs, Number(config.releaseReloadTimeoutMs ?? 5000)),
    waitUntil: "commit"
  }).catch((error) => {
    log(`Fast pre-release reload did not fully finish: ${error.message}`);
  });
  await page.waitForSelector(".inner-seat, .leftUl li", {
    timeout: timeoutMs
  }).catch(() => {});

  if (!await hasSeatGrid(page)) {
    if (config.venueName) {
      await clickVenueByName(page, config, {
        fast: true,
        timeoutMs
      });
    } else {
      throw new Error("Target venue grid did not appear during fast pre-release preload.");
    }
  }
}

function venueIdFromDetailsUrl(url) {
  const match = String(url).match(/#\/apointmentDetails\/[^/]+\/([^/]+)/);
  return match?.[1] ? decodeURIComponent(match[1]) : "";
}

async function queryReleaseProbeMetadata(page, config) {
  const venueId = config.resolvedVenueId || venueIdFromDetailsUrl(page.url());

  if (!venueId) {
    throw new Error("Could not determine the venue ID for release API polling.");
  }

  const result = await page.evaluate(async ({ sportName, venueId }) => {
    const body = new URLSearchParams();
    body.set("id", venueId);
    const response = await fetch("/manage/venue/queryVenueById", {
      body,
      headers: {
        "Content-Type": "application/x-www-form-urlencoded"
      },
      method: "POST"
    });
    const contentType = response.headers.get("content-type") ?? "";
    const text = await response.text();
    let data = null;

    if (contentType.includes("json")) {
      try {
        data = JSON.parse(text);
      } catch {
        // The caller reports the malformed response with its URL and type.
      }
    }

    const motionTypes = Array.isArray(data?.data?.motionTypes)
      ? data.data.motionTypes
      : [];
    const exact = motionTypes.find((item) => item?.name === sportName);
    const fuzzy = motionTypes.find((item) => item?.name?.includes(sportName));
    const motion = exact || fuzzy || motionTypes[0] || null;

    return {
      contentType,
      data,
      motion: motion
        ? {
            fieldTypeId: motion.id,
            name: motion.name,
            nowDate: motion.nowDate
          }
        : null,
      redirected: response.redirected,
      status: response.status,
      url: response.url
    };
  }, {
    sportName: config.sportName,
    venueId
  });

  if (result.url.includes("/login") ||
      Number(result.data?.code) === 401 ||
      String(result.data?.msg ?? "").includes("登录超时") ||
      String(result.data?.msg ?? "").includes("还未登录")) {
    throw new Error("Release API metadata request requires a fresh sports login.");
  }

  if (Number(result.data?.code) !== 0 || !result.motion?.fieldTypeId) {
    throw new Error(
      `Could not resolve ${config.sportName} API metadata for venue ${venueId} ` +
      `(code=${result.data?.code ?? "unknown"}, type=${result.contentType || "unknown"}).`
    );
  }

  return {
    fieldTypeId: result.motion.fieldTypeId,
    fieldTypeName: result.motion.name,
    requestDate: targetDateIso(0, new Date(), { timeZone: bookingTimeZone(config) }),
    serverNow: result.motion.nowDate,
    venueId
  };
}

async function queryTargetDateRelease(requestContext, config, metadata, targetDate) {
  const origin = sportsOrigin(config);
  const url = new URL("/manage/fieldDetail/queryFieldReserveSituationIsFull", origin);
  url.searchParams.set("_", `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
  const requestTimeoutMs = Math.max(
    1500,
    Number(config.releaseApiRequestTimeoutMs ?? 6000)
  );
  const fetchResponse = await requestContext.post(url.toString(), {
    data: {
      date: metadata.requestDate,
      feildType: metadata.fieldTypeId,
      id: metadata.venueId
    },
    headers: {
      "Cache-Control": "no-cache",
      "Content-Type": "application/json;charset=UTF-8",
      Pragma: "no-cache"
    },
    timeout: requestTimeoutMs
  });
  const headers = fetchResponse.headers();
  const contentType = headers["content-type"] ?? "";
  const text = await fetchResponse.text();
  let data = null;

  if (contentType.includes("json")) {
    try {
      data = JSON.parse(text);
    } catch {
      // The analyzer below reports a non-usable response.
    }
  }
  const response = {
    contentType,
    data,
    redirected: fetchResponse.url() !== url.toString(),
    status: fetchResponse.status(),
    url: fetchResponse.url()
  };

  return analyzeDateProbeResponse(response, targetDate);
}

async function waitForTargetDateRelease(requestContext, config, metadata, control = {}) {
  const targetDate = targetDateIso(config.dateOffsetDays ?? 1, new Date(), {
    timeZone: bookingTimeZone(config)
  });
  const timeoutMs = Math.max(1000, Number(
    config.releaseApiPollTimeoutMs ?? config.dateAppearWaitMs ?? 180000
  ));
  const pollMs = Math.max(50, Number(config.releaseApiPollIntervalMs ?? 350));
  const startedAt = Date.now();
  const deadline = startedAt + timeoutMs;
  let attempts = 0;
  let lastStatusAt = 0;
  let lastReason = "no response yet";

  log(
    `Polling release API for ${targetDate} every ${pollMs}ms ` +
    `(venue=${metadata.venueId}, fieldType=${metadata.fieldTypeName}).`
  );

  while (Date.now() < deadline) {
    if (control.cancelled) {
      return null;
    }

    attempts += 1;
    const attemptStartedAt = Date.now();

    try {
      const result = await queryTargetDateRelease(
        requestContext,
        config,
        metadata,
        targetDate
      );
      lastReason = result.reason;

      if (result.expired) {
        throw new Error(`Sports login expired during release API polling: ${result.reason}.`);
      }

      if (result.targetAvailable) {
        log(
          `Release API exposed ${targetDate} after ${attempts} probes ` +
          `(${Date.now() - startedAt}ms, dateId=${result.target?.dateId ?? "unknown"}).`
        );
        return result;
      }

      if (Date.now() - lastStatusAt >= 5000) {
        const latestDate = result.dates?.at(-1) ?? "none";
        log(
          `Release API is waiting for ${targetDate}; latest visible date is ${latestDate} ` +
          `(probe ${attempts}).`
        );
        lastStatusAt = Date.now();
      }
    } catch (error) {
      lastReason = error.message;

      if (lastReason.includes("login expired")) {
        throw error;
      }

      if (Date.now() - lastStatusAt >= 5000) {
        log(`Release API probe ${attempts} failed transiently: ${lastReason}`);
        lastStatusAt = Date.now();
      }
    }

    const remainingDelay = pollMs - (Date.now() - attemptStartedAt);

    if (remainingDelay > 0) {
      await sleep(remainingDelay);
    }
  }

  throw new Error(
    `Release API did not expose ${targetDate} within ${timeoutMs}ms after ${attempts} probes. ` +
    `Last result: ${lastReason}.`
  );
}

async function synchronizeReleaseClock(config) {
  if (config.clockSyncEnabled === false) {
    return 0;
  }

  const result = await synchronizeClock({
    attempts: config.clockSyncAttempts,
    hosts: config.clockSyncHosts,
    timeoutMs: config.clockSyncTimeoutMs
  });

  if (!result.synchronized) {
    log("NTP clock synchronization did not return a sample; using the local clock.");
    return 0;
  }

  const fastest = [...result.samples]
    .sort((a, b) => a.roundTripMs - b.roundTripMs)[0];
  log(
    `NTP clock offset is ${result.offsetMs >= 0 ? "+" : ""}${result.offsetMs.toFixed(1)}ms ` +
    `(${result.samples.length} samples, fastest ${fastest.roundTripMs.toFixed(1)}ms via ${fastest.host}).`
  );
  return result.offsetMs;
}

async function hasVisibleAgreementDialog(page) {
  return page.evaluate(() => {
    const visible = (element) => {
      const rect = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      return rect.width > 0 &&
        rect.height > 0 &&
        style.visibility !== "hidden" &&
        style.display !== "none";
    };

    return Array.from(
      document.querySelectorAll(".el-dialog, .el-message-box, [role='dialog']")
    ).some((element) =>
      visible(element) &&
      element.textContent.includes("本人已认真阅读")
    );
  }).catch(() => false);
}

async function clickDialogConfirm(page, config, options = {}) {
  const reuseExistingDialog = options.reuseExistingDialog === true;
  const prerequisiteWaitMs = Math.max(
    100,
    Number(config.submitPrerequisiteWaitMs ?? 2500)
  );
  const prerequisiteDeadline = Date.now() + prerequisiteWaitMs;

  if (!reuseExistingDialog) {
    while (
      !config.submitPrerequisiteCompletedAt &&
      Date.now() < prerequisiteDeadline
    ) {
      await page.waitForTimeout(10);
    }

    if (!config.submitPrerequisiteCompletedAt) {
      throw new SubmitRetryableError(
        `The official booking prerequisite did not complete within ${prerequisiteWaitMs}ms; ` +
        "the same selected cell should retry from the official order button."
      );
    }
  }

  const hasAgreementDialog = reuseExistingDialog
    ? await hasVisibleAgreementDialog(page)
    : await page.waitForFunction(() => {
      const visible = (element) => {
        const rect = element.getBoundingClientRect();
        const style = getComputedStyle(element);
        return rect.width > 0 &&
          rect.height > 0 &&
          style.visibility !== "hidden" &&
          style.display !== "none";
      };

      return Array.from(
        document.querySelectorAll(".el-dialog, .el-message-box, [role='dialog']")
      ).some((element) =>
        visible(element) &&
        element.textContent.includes("本人已认真阅读")
      );
    }, {
      timeout: Math.max(100, prerequisiteDeadline - Date.now())
    }).then(() => true).catch(() => false);

  if (!hasAgreementDialog) {
    if (reuseExistingDialog) {
      log("The previous agreement dialog finished closing; using the order button again.");
      return "";
    }

    throw new SubmitRetryableError(
      `The booking agreement dialog did not become visible within ${prerequisiteWaitMs}ms; ` +
      "the same selected cell should retry from the official order button."
    );
  }

  // Tag the agreement checkbox and click it with real pointer input so the
  // event is trusted, like a person ticking the box.
  const agreementNeedsClick = await page.evaluate(() => {
    const visible = (element) => {
      const rect = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      return rect.width > 0 && rect.height > 0 && style.visibility !== "hidden" && style.display !== "none";
    };

    const dialog = Array.from(document.querySelectorAll(".el-dialog, .el-message-box, [role='dialog']"))
      .find(visible);

    if (!dialog || !dialog.textContent.includes("本人已认真阅读")) {
      return false;
    }

    const checkbox = dialog.querySelector(".el-checkbox");
    const input = dialog.querySelector("input[type='checkbox']");

    if (input?.checked) {
      return false;
    }

    const target = checkbox instanceof HTMLElement
      ? checkbox
      : (input instanceof HTMLElement ? input : null);

    if (!target) {
      return false;
    }

    for (const element of document.querySelectorAll("[data-booking-agreement]")) {
      element.removeAttribute("data-booking-agreement");
    }

    target.setAttribute("data-booking-agreement", "1");
    return true;
  });

  let agreementClicked = false;

  if (agreementNeedsClick) {
    try {
      const trusted = await clickTaggedElement(page, config, {
        marker: "data-booking-agreement"
      });
      agreementClicked = trusted.clicked;

      if (agreementClicked && !trusted.trusted) {
        log("Agreement checkbox needed the DOM click fallback; the event was not trusted.");
      }
    } finally {
      await clearClickTags(page, { marker: "data-booking-agreement" });
    }
  }

  if (agreementClicked) {
    config.agreementAcceptedAt = Date.now();
    log("Accepted dialog agreement checkbox.");
    await page.waitForFunction(() => {
      const dialog = Array.from(
        document.querySelectorAll(".el-dialog, .el-message-box, [role='dialog']")
      ).find((element) => {
        const rect = element.getBoundingClientRect();
        const style = getComputedStyle(element);
        return rect.width > 0 &&
          rect.height > 0 &&
          style.display !== "none" &&
          style.visibility !== "hidden";
      });
      const input = dialog?.querySelector("input[type='checkbox']");
      return Boolean(input?.checked);
    }, {
      timeout: Math.max(100, Number(config.agreementStateWaitMs ?? 500))
    }).catch(() => {});
    await page.waitForTimeout(Number(config.agreementClickDelayMs ?? 300));
  }

  const dialogConfirmTexts = [
    "提交订单",
    "确认下单",
    "确认预约",
    "确定",
    "确认"
  ];

  const matchedText = await page.evaluate((texts) => {
    const visible = (element) => {
      const rect = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      return rect.width > 0 &&
        rect.height > 0 &&
        style.display !== "none" &&
        style.visibility !== "hidden";
    };
    const dialog = Array.from(
      document.querySelectorAll(".el-dialog, .el-message-box, [role='dialog']")
    ).find((element) =>
      visible(element) &&
      element.textContent.includes("本人已认真阅读")
    );

    if (!dialog) {
      return "";
    }

    for (const element of document.querySelectorAll("[data-booking-confirm]")) {
      element.removeAttribute("data-booking-confirm");
    }

    for (const text of texts) {
      const label = Array.from(dialog.querySelectorAll("button, .el-button, [role='button'], span"))
        .find((element) =>
          visible(element) &&
          (element.textContent || "").includes(text)
        );
      const target = label?.closest("button, .el-button, [role='button']") ?? label;

      if (target instanceof HTMLElement) {
        target.setAttribute("data-booking-confirm", "1");
        return text;
      }
    }

    return "";
  }, dialogConfirmTexts).catch(() => "");

  let clickedText = "";

  if (matchedText) {
    try {
      const trusted = await clickTaggedElement(page, config, {
        marker: "data-booking-confirm"
      });

      if (trusted.clicked) {
        clickedText = matchedText;

        if (!trusted.trusted) {
          log("Dialog confirm needed the DOM click fallback; the event was not trusted.");
        }
      }
    } finally {
      await clearClickTags(page, { marker: "data-booking-confirm" });
    }
  }

  if (clickedText) {
    log(`Clicked dialog confirm ${clickedText}.`);
    return clickedText;
  }

  if (reuseExistingDialog) {
    log("The previous agreement dialog was no longer actionable; using the order button again.");
  }

  return "";
}

async function waitForSubmitState(page, config) {
  const timeout = Math.max(0, Number(config.submitStateWaitMs ?? 900));

  if (!timeout) {
    return;
  }

  await Promise.race([
    page.locator(".el-dialog:visible, .el-message-box:visible, [role='dialog']:visible")
      .first()
      .waitFor({ state: "visible", timeout })
      .catch(() => undefined),
    page.getByText("订单详情", { exact: false })
      .first()
      .waitFor({ state: "visible", timeout })
      .catch(() => undefined),
    page.getByText("立即支付", { exact: false })
      .first()
      .waitFor({ state: "visible", timeout })
      .catch(() => undefined),
    page.waitForTimeout(timeout)
  ]);
}

async function visibleSubmitRejections(page) {
  const text = await page.locator("body").innerText({
    timeout: 3000
  }).catch(() => "");
  return parseSubmitRejections(text);
}

async function readSubmitOutcome(page, ignoredRejections = [], attempt = null) {
  if (attempt?.result) {
    const classification = classifyConfirmOrderResponse(attempt.result);
    const states = {
      auth: "auth",
      captcha: "captcha",
      fatal: "fatal",
      "rate-limit": "rate-limit",
      "reject-selection": "rejected",
      "reject-time": "rejected",
      "retry-same": "retry-same",
      success: "success"
    };

    return {
      action: classification.action,
      reason: classification.reason,
      state: states[classification.action] ?? "fatal"
    };
  }

  const text = await page.locator("body").innerText({
    timeout: 3000
  }).catch(() => "");
  const rejection = firstNewSubmitRejection(text, ignoredRejections);

  if (rejection) {
    return {
      action: "reject-selection",
      reason: rejection,
      state: "rejected"
    };
  }

  if (/预订须知|提交订单|本人已认真阅读/.test(text) && await page.locator(".el-dialog:visible, .el-message-box:visible, [role='dialog']:visible").count().catch(() => 0)) {
    return {
      reason: "Booking agreement dialog is still open.",
      state: "pending"
    };
  }

  const orderPageVisible =
    /#\/Order|#\/paymentResult|#\/order/i.test(page.url()) ||
    /(?:订单编号|订单号).*(?:待支付|立即支付|支付订单|去支付)/s.test(text) ||
    /(?:支付成功|下单成功|预约成功)/.test(text);

  if (orderPageVisible) {
    return {
      action: "success",
      reason: "Order/payment state is visible.",
      state: "success"
    };
  }

  return {
    reason: attempt?.requestFailure
      ? `ConfirmOrder request failed in the browser: ${attempt.requestFailure}.`
      : "No order success or rejection text is visible yet.",
    state: "pending"
  };
}

function expectedPersonalOrder(config, attempt) {
  const timeZone = bookingTimeZone(config);
  return {
    attemptStartedAt: attempt?.startedAt,
    clockSkewMs: Number(config.orderReconcileClockSkewMs ?? 10000),
    courtText: attempt?.selection?.courtText,
    slot: attempt?.selection?.slot,
    sportName: config.sportName,
    targetDate: targetDateIso(config.dateOffsetDays ?? 1, new Date(), { timeZone }),
    timeZone,
    venueName: config.venueName
  };
}

async function queryMatchingPersonalOrder(page, config, attempt) {
  if (config.orderReconcileEnabled === false || !attempt?.selection) {
    return null;
  }

  const pageSize = Math.max(5, Number(config.orderReconcilePageSize ?? 20));
  const result = await page.evaluate(async ({ pageSize }) => {
    try {
      const response = await fetch(
        `/venue/personal/personalOrderlist?pageNo=1&pageSize=${pageSize}`,
        { cache: "no-store" }
      );
      const data = await response.json();
      return {
        data,
        status: response.status,
        url: response.url
      };
    } catch (error) {
      return {
        error: error?.message ?? String(error)
      };
    }
  }, { pageSize }).catch((error) => ({
    error: error.message
  }));

  if (result.error) {
    log(`Order reconciliation query failed: ${result.error}`);
    return null;
  }

  const message = String(result.data?.msg ?? "");

  if (
    Number(result.data?.code) === 401 ||
    message.includes("登录超时") ||
    message.includes("还未登录")
  ) {
    log(`Order reconciliation requires login: code=${result.data?.code ?? ""} msg=${message}`);
    return null;
  }

  const order = findMatchingPersonalOrder(
    result.data,
    expectedPersonalOrder(config, attempt)
  );

  if (!order) {
    return null;
  }

  await page.evaluate((orderId) => {
    if (orderId) {
      sessionStorage.setItem("newOrderDetailsId", orderId);
    }
  }, order.pOrderid).catch(() => {});

  return order;
}

async function waitForSubmitOutcome(page, config, ignoredRejections = [], attempt = null) {
  const timeoutMs = Math.max(500, Number(config.postSubmitConfirmMs ?? 25000));
  const graceMs = Math.max(0, Number(config.unknownSubmitGraceMs ?? 5000));
  const pollMs = Math.max(100, Number(config.submitOutcomePollMs ?? 200));
  const reconcilePollMs = Math.max(250, Number(config.orderReconcilePollMs ?? 1000));
  const reconcileStartMs = Math.max(0, Number(config.orderReconcileStartMs ?? 2000));
  let deadline = Date.now() + timeoutMs;
  let graceStarted = false;
  let nextReconcileAt = attempt?.startedAt
    ? attempt.startedAt + reconcileStartMs
    : Number.POSITIVE_INFINITY;
  let latest = {
    reason: "",
    state: "pending"
  };

  while (Date.now() < deadline) {
    latest = await readSubmitOutcome(page, ignoredRejections, attempt);

    if (latest.state !== "pending") {
      return latest;
    }

    if (Date.now() >= nextReconcileAt) {
      const order = await queryMatchingPersonalOrder(page, config, attempt);
      nextReconcileAt = Date.now() + reconcilePollMs;

      if (order) {
        return {
          action: "success",
          order,
          reason:
            `Personal order list confirmed order ${order.pOrderid} ` +
            `state=${order.orderstateid} created=${order.ordercreatement}.`,
          state: "success"
        };
      }
    }

    await page.waitForTimeout(pollMs);

    if (
      Date.now() >= deadline &&
      !graceStarted &&
      graceMs > 0 &&
      attempt?.request &&
      !attempt?.result
    ) {
      graceStarted = true;
      deadline = Date.now() + graceMs;
      log(
        `ConfirmOrder request ${attempt.id} is still awaiting a response; ` +
        `holding the selection for another ${graceMs}ms.`
      );
    }
  }

  return latest;
}

async function submitDirect(page, config) {
  const ignoredRejections = await visibleSubmitRejections(page);
  const tracker = config.confirmOrderTracker;
  const attempt = tracker.begin(config.lastSelectedSelection);

  const result = await triggerDirectConfirmOrder(page, config);

  if (!result.triggered) {
    tracker.abandon(attempt);
    log(`Direct ConfirmOrder was unavailable: ${result.reason}; falling back to dialog submission.`);
    return null;
  }

  const selected = result.spaces
    .map((space) => `${space.scheduleTime} ${space.field}`.trim())
    .filter(Boolean)
    .join(", ");
  log(`Triggered the official ConfirmOrder method directly${selected ? ` for ${selected}` : ""}.`);
  const outcome = await waitForSubmitOutcome(
    page,
    config,
    ignoredRejections,
    attempt
  );

  if (config.captureLiveScreenshots) {
    await screenshot(page, "after-direct-submit");
  }

  return handleSubmitOutcome(outcome, tracker, attempt);
}

async function submit(page, config) {
  const maxSteps = Number(config.maxSubmitSteps ?? 4);
  const captureLiveScreenshots = Boolean(config.captureLiveScreenshots);
  const submitStepDelayMs = Math.max(0, Number(config.submitStepDelayMs ?? 120));
  const ignoredRejections = await visibleSubmitRejections(page);
  const tracker = config.confirmOrderTracker;
  const attempt = tracker.begin(config.lastSelectedSelection);

  // A real person cannot go from "seat selected" to "order confirmed" in
  // milliseconds. Holding the submit back until a minimum human gap has
  // elapsed removes the single most obvious automation signal in the flow.
  const seatGapMs = submitGapMs(
    config,
    config.lastSeatSelectedAt ? Date.now() - config.lastSeatSelectedAt : 0
  );

  if (seatGapMs > 0) {
    log(`Holding the submit for ${seatGapMs}ms to keep the seat-to-order gap human.`);
    await page.waitForTimeout(seatGapMs);
  }

  const reusedAgreementDialog = await hasVisibleAgreementDialog(page);
  let officialFlowStarted = reusedAgreementDialog;
  let shouldReuseAgreementDialog = reusedAgreementDialog;

  if (reusedAgreementDialog) {
    log(
      "Reusing the open booking agreement after switching the selected cell; " +
      "the next action is submit order."
    );
  } else {
    config.agreementAcceptedAt = 0;
    config.submitPrerequisiteCompletedAt = 0;
  }

  if (ignoredRejections.length) {
    log(`Ignoring ${ignoredRejections.length} rejection message(s) left over from the previous attempt.`);
  }

  for (let step = 1; step <= maxSteps; step += 1) {
    log(`Submit step ${step}/${maxSteps}.`);

    let dialogClicked = "";

    if (officialFlowStarted) {
      try {
        dialogClicked = await clickDialogConfirm(page, config, {
          reuseExistingDialog: shouldReuseAgreementDialog
        });
        shouldReuseAgreementDialog = false;
      } catch (error) {
        tracker.abandon(attempt);
        throw error;
      }
    }

    if (dialogClicked) {
      const outcome = await waitForSubmitOutcome(
        page,
        config,
        ignoredRejections,
        attempt
      );
      if (config.dryRun || captureLiveScreenshots) {
        await screenshot(page, `after-submit-${step}`);
      }

      return handleSubmitOutcome(outcome, tracker, attempt);
    }

    let clickedConfirm = false;

    for (const text of config.confirmTexts ?? []) {
      if (await maybeClickVisibleText(page, text, {
        timeout: config.timeouts.shortMs,
        exact: false,
        label: `confirm ${text}`
      })) {
        clickedConfirm = true;
        officialFlowStarted = true;
        await waitForSubmitState(page, config);
        await page.waitForTimeout(submitStepDelayMs);
        const outcome = await readSubmitOutcome(
          page,
          ignoredRejections,
          attempt
        );
        if (config.dryRun || captureLiveScreenshots) {
          await screenshot(page, `after-submit-${step}`);
        }

        if (outcome.state !== "pending") {
          return handleSubmitOutcome(outcome, tracker, attempt);
        }

        break;
      }
    }

    if (!clickedConfirm) {
      await sleep(config.retryDelayMs);
    }
  }

  tracker.abandon(attempt);
  throw new SubmitUnknownError("No ConfirmOrder request was produced after all submit steps.");
}

function handleSubmitOutcome(outcome, tracker, attempt) {
  if (outcome.state === "success") {
    tracker.abandon(attempt);
    log(`Order submit confirmed: ${outcome.reason}`);
    return true;
  }

  if (outcome.state === "rejected") {
    tracker.abandon(attempt);
    throw new SubmitRejectedError(outcome.reason, outcome.action);
  }

  if (outcome.state === "rate-limit") {
    tracker.abandon(attempt);
    throw new SubmitRetryableError(outcome.reason, { rateLimited: true });
  }

  if (outcome.state === "retry-same") {
    tracker.abandon(attempt);
    throw new SubmitRetryableError(outcome.reason);
  }

  if (outcome.state === "captcha") {
    tracker.abandon(attempt);
    throw new SubmitCaptchaError(outcome.reason);
  }

  if (outcome.state === "auth") {
    tracker.abandon(attempt);
    throw new Error(outcome.reason);
  }

  if (outcome.state === "fatal") {
    tracker.abandon(attempt);
    throw new Error(outcome.reason);
  }

  tracker.abandon(attempt);
  throw new SubmitUnknownError(
    `No authoritative ConfirmOrder response was received: ${outcome.reason}`
  );
}

async function closeOpenAgreementDialog(page) {
  const hasDialog = await hasVisibleAgreementDialog(page);
  if (!hasDialog) {
    return false;
  }

  const backBtn = page
    .locator(".el-dialog:visible button, .el-dialog:visible .el-button")
    .filter({ hasText: "上一步" })
    .first();

  if (await backBtn.count().catch(() => 0)) {
    await backBtn.click({ timeout: 800 }).catch(() => {});
  } else {
    const closeBtn = page.locator(".el-dialog:visible .el-dialog__headerbtn").first();
    if (await closeBtn.count().catch(() => 0)) {
      await closeBtn.click({ timeout: 800 }).catch(() => {});
    }
  }

  await page.waitForFunction(() => {
    const visible = (el) => {
      const rect = el.getBoundingClientRect();
      const style = getComputedStyle(el);
      return rect.width > 0 && rect.height > 0 && style.display !== "none" && style.visibility !== "hidden";
    };
    return !Array.from(document.querySelectorAll(".el-dialog, .v-modal")).some(visible);
  }, { timeout: 600 }).catch(() => {});

  return true;
}

async function clearSelectedSeats(page, config) {
  await closeOpenAgreementDialog(page);
  const seatCount = await page.locator(".selected-seat").count().catch(() => 0);
  let cleared = 0;

  // Deselect through real pointer clicks so the page never sees a synthetic
  // event while a verification challenge could be listening.
  for (let step = 0; step < seatCount; step += 1) {
    // Always take the first remaining cell: each successful click removes that
    // node from .selected-seat, so a fixed index would drift onto stale nodes.
    const cell = page.locator(".selected-seat").first();

    if (!await cell.count().catch(() => 0)) {
      break;
    }

    try {
      await cell.click({
        timeout: Math.max(500, Number(config.trustedClickTimeoutMs ?? 2500))
      });
      cleared += 1;
    } catch {
      const fallbackCleared = await page.evaluate(() => {
        const el = document.querySelector(".selected-seat");
        if (el instanceof HTMLElement) {
          el.click();
          return true;
        }
        return false;
      }).catch(() => false);
      if (fallbackCleared) {
        cleared += 1;
      } else {
        break;
      }
    }
  }

  const removedMessages = await page.evaluate(() => {
    let removed = 0;

    for (const message of document.querySelectorAll(".el-message, .el-notification")) {
      const text = message.textContent || "";

      if (/人太多了|换个场地再试试|已被预定|已被预约|人数已满|名额已满|已约满|重新选择时段/.test(text)) {
        message.remove();
        removed += 1;
      }
    }

    return removed;
  }).catch(() => 0);

  const result = {
    cleared,
    removedMessages
  };

  if (cleared) {
    log(`Cleared ${cleared} selected seat(s) before trying the next grid cell.`);
  }

  if (result?.removedMessages) {
    log(`Cleared ${result.removedMessages} stale rejection message(s) before retry.`);
  }

  if (cleared || result?.removedMessages) {
    await page.waitForTimeout(Number(config.reselectAfterRejectionDelayMs ?? 40));
  }

  return cleared;
}

async function hasSeatGrid(page) {
  return page.evaluate(() => Boolean(
    document.querySelector(".inner-seat") &&
    document.querySelector(".leftUl li")
  )).catch(() => false);
}

async function reloadVenueForReselect(page, config) {
  if (config.fastReselectAfterRejection !== false && await hasSeatGrid(page)) {
    await clearSelectedSeats(page, config);
    return;
  }

  log("Refreshing venue page to reselect after server rejection.");
  await page.reload({
    timeout: config.timeouts.pageLoadMs,
    waitUntil: config.retryReloadWaitUntil ?? "domcontentloaded"
  }).catch(() => {});
  await page.waitForSelector(".inner-seat, .leftUl li", {
    timeout: Number(config.retryGridWaitMs ?? config.timeouts.actionMs)
  }).catch(() => {});
  await refreshLoginIfNeeded(page, config, "submit-retry-refresh");

  if (await recoverExpiredSportsSession("submit-retry-refresh")) {
    if (config.venueName) {
      await clickVenueByName(page, config);
    } else {
      await clickAnyVenue(page, config);
    }
  }

  await assertAuthNotExpired("submit-retry-refresh");
  await assertLoggedIn(page, config, "submit-retry-refresh");

  const retryDateWaitMs = Math.max(1000, Number(config.reselectDateWaitMs ?? 5000));

  if (!await waitForDate(page, config, { timeoutMs: retryDateWaitMs })) {
    await screenshot(page, "retry-date-not-found");
    throw new Error(config.lastDateFailure || "Could not reselect the target date after submit rejection.");
  }

  await page.waitForTimeout(Number(config.postDateClickDelayMs ?? 300));
}

async function reloadVenueAtRelease(page, config) {
  const waitUntil = config.releaseReloadWaitUntil ?? "commit";
  const timeout = Number(config.releaseReloadTimeoutMs ?? config.timeouts.pageLoadMs);
  const gridWaitMs = Number(config.releaseGridWaitMs ?? 1200);

  log(`Release time reached; refreshing venue details page (waitUntil=${waitUntil}).`);
  await page.reload({
    timeout,
    waitUntil
  }).catch((error) => {
    log(`Release refresh did not fully finish before continuing: ${error.message}`);
  });

  if (gridWaitMs > 0) {
    await page.waitForSelector(".inner-seat, .leftUl li", {
      timeout: gridWaitMs
    }).catch(() => {});
  }
}

async function refreshVenueAfterInitialNoSelectable(page, config, deadlineMs, cycle = 1) {
  const dateWaitMs = Math.max(1000, Number(config.initialNoSelectableDateWaitMs ?? 8000));
  let refreshAttempt = 0;

  while (Date.now() < deadlineMs) {
    refreshAttempt += 1;
    const remainingMs = Math.max(0, deadlineMs - Date.now());

    // On the first cycle, if the target date tab is already visible, re-click it once to re-trigger
    // queryFieldSituation without blowing away the entire SPA via page.reload().
    if (cycle === 1 && refreshAttempt === 1 && await clickDate(page, config, { logFailure: false })) {
      log(
        `Re-clicked visible target date to refresh seat availability without full reload ` +
        `(${remainingMs}ms left).`
      );
      await waitForSeatGridReady(page, config);
      return true;
    }

    log(
      `Refreshing after an initially empty target grid ` +
      `(${refreshAttempt}, ${remainingMs}ms left).`
    );

    await reloadVenueAtRelease(page, config);
    await refreshLoginIfNeeded(page, config, "initial-no-selectable-refresh");

    if (await recoverExpiredSportsSession("initial-no-selectable-refresh")) {
      if (config.venueName) {
        await clickVenueByName(page, config);
      } else {
        await clickAnyVenue(page, config);
      }
    }

    await assertAuthNotExpired("initial-no-selectable-refresh");
    await assertLoggedIn(page, config, "initial-no-selectable-refresh");

    const targetSelected = await waitForDateWithoutRefresh(
      page,
      config,
      Math.min(dateWaitMs, Math.max(0, deadlineMs - Date.now()))
    );

    if (targetSelected) {
      return true;
    }

    log(
      `Target date was not visible after refresh attempt ${refreshAttempt}; ` +
      "will refresh again while the initial retry window remains open."
    );
  }

  return false;
}

async function prepareSelectedSlot(page, config, attempt) {
  await clickTimeSlot(page, config);

  if (config.courtText) {
    await clickVisibleText(page, config.courtText, {
      timeout: config.timeouts.actionMs,
      exact: false,
      label: `court ${config.courtText}`
    });
  }

  await clickOptionalList(page, config.extraClickTexts, config, `extra click attempt ${attempt}`);

  if (config.dryRun || config.captureLiveScreenshots) {
    await screenshot(page, attempt === 1 ? "before-submit" : `before-submit-retry-${attempt}`);
  }
}

async function completeBooking(page, config) {
  const configuredAttemptLimit = Number(config.bookingSubmitAttempts ?? 0);
  const maxAttempts = configuredAttemptLimit > 0
    ? Math.max(1, configuredAttemptLimit)
    : Math.max(1, Number(config.bookingSubmitSafetyLimit ?? 100));
  const initialNoSelectableRetryMs = Math.max(
    0,
    Number(config.initialNoSelectableRetryMs ?? 15000)
  );
  const initialNoSelectableDeadline = Date.now() + initialNoSelectableRetryMs;
  let initialNoSelectableCycles = 0;
  config.rejectedSelections = [];
  log(
    `Booking will keep selecting untested cells until none remain ` +
    `(safety limit ${maxAttempts}).`
  );

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    if (attempt > 1) {
      const limitText = Number.isFinite(maxAttempts) ? `/${maxAttempts}` : "";
      log(`Trying the next untested venue cell (${attempt}${limitText}).`);
    }

    try {
      await prepareSelectedSlot(page, config, attempt);
    } catch (error) {
      const timeSlotNotFound = /Could not find any configured time slot/.test(error.message);

      if (
        config.rejectedSelections.length &&
        timeSlotNotFound
      ) {
        throw new Error(
          `All selectable cells were exhausted after ${config.rejectedSelections.length} ` +
          `authoritative server rejection(s). Last rejection: ${config.lastSubmitRejection}`
        );
      }

      if (
        timeSlotNotFound &&
        !config.rejectedSelections.length &&
        Date.now() < initialNoSelectableDeadline
      ) {
        const remainingMs = Math.max(0, initialNoSelectableDeadline - Date.now());
        log(
          `No selectable target cells are visible yet; refreshing and retrying ` +
          `during the initial ${initialNoSelectableRetryMs}ms release window ` +
          `(${remainingMs}ms left).`
        );
        initialNoSelectableCycles += 1;
        const targetDateReady = await refreshVenueAfterInitialNoSelectable(
          page,
          config,
          initialNoSelectableDeadline,
          initialNoSelectableCycles
        );

        if (!targetDateReady) {
          throw new Error(
            `Target date did not become selectable again during the ` +
            `${initialNoSelectableRetryMs}ms initial no-selectable retry window. ` +
            `Last scan: ${error.message}`
          );
        }

        attempt -= 1;
        continue;
      }

      throw error;
    }

    if (config.dryRun) {
      log("Dry run is enabled; stopping before submit.");
      return true;
    }

    let sameSelectionRetries = 0;
    let rateLimitRetries = 0;
    const maxSameSelectionRetries = Math.max(
      0,
      Number(config.sameSelectionSubmitRetries ?? 2)
    );
    const maxRateLimitRetries = Math.max(
      0,
      Number(config.maxRateLimitRetries ?? 3)
    );

    try {
      while (true) {
        try {
          try {
            return await submit(page, config);
          } catch (error) {
            if (
              !(error instanceof SubmitUnknownError) ||
              config.directConfirmOrder !== true
            ) {
              throw error;
            }

            log(
              "The official button/dialog flow did not produce a ConfirmOrder request; " +
              "trying the Vue fallback only after the official prerequisite was attempted."
            );
          }

          const directResult = await submitDirect(page, config);

          if (directResult !== null) {
            return directResult;
          }

          throw new SubmitUnknownError(
            "Neither the official UI flow nor the Vue fallback produced a submit request."
          );
        } catch (error) {
          if (
            error instanceof SubmitRetryableError &&
            error.rateLimited &&
            rateLimitRetries < maxRateLimitRetries
          ) {
            rateLimitRetries += 1;
            const baseDelayMs = Math.max(
              1500,
              Number(config.rateLimitRetryDelayMs ?? 2500)
            );
            const retryDelayMs = Math.round(baseDelayMs * (1 + (rateLimitRetries - 1) * 0.6));
            log(
              `ConfirmOrder was rate-limited; backing off ${retryDelayMs}ms before retry ` +
              `(${rateLimitRetries}/${maxRateLimitRetries}): ${error.reason}`
            );
            await page.waitForTimeout(retryDelayMs);
            continue;
          }

          if (
            error instanceof SubmitRetryableError &&
            !error.rateLimited &&
            sameSelectionRetries < maxSameSelectionRetries
          ) {
            sameSelectionRetries += 1;
            const retryDelayMs = /非法请求/.test(error.reason)
              ? Math.max(200, Number(config.illegalRequestRetryDelayMs ?? 600))
              : Math.max(200, Number(config.transientSubmitRetryDelayMs ?? 400));
            log(
              `ConfirmOrder did not conclusively reject the selected cell; retrying the same ` +
              `selection after ${retryDelayMs}ms (${sameSelectionRetries}/${maxSameSelectionRetries}): ` +
              `${error.reason}`
            );
            await page.waitForTimeout(retryDelayMs);
            continue;
          }

          if (error instanceof SubmitRetryableError) {
            const limit = error.rateLimited ? maxRateLimitRetries : maxSameSelectionRetries;
            throw new Error(
              `ConfirmOrder remained transient after ${limit} same-selection retries: ` +
              error.reason
            );
          }

          throw error;
        }
      }
    } catch (error) {
      if (!(error instanceof SubmitRejectedError)) {
        throw error;
      }

      config.lastSubmitRejection = error.reason;
      const remembered = rememberRejectedSelection(
        config,
        error.reason,
        error.action
      );
      if (!remembered) {
        throw new Error(
          `Booking did not reach a success state, but the selected venue cell could not be identified: ${error.reason}`
        );
      }

      log(
        `Booking did not reach an order success state: ${error.reason}; ` +
        `skipping ${config.lastSelectedSelection.slot} ${config.lastSelectedSelection.courtText} and continuing.`
      );

      if (attempt >= maxAttempts) {
        throw new Error(
          `Booking reached its ${maxAttempts}-attempt safety limit without reaching an order success state.`
        );
      }

      await reloadVenueForReselect(page, config);
    }
  }

  return false;
}

let handlingUnhandledRejection = false;
let unhandledRejectionCount = 0;

process.on("unhandledRejection", (reason) => {
  if (isBrokenPipeError(reason) || handlingUnhandledRejection || unhandledRejectionCount >= 20) {
    return;
  }

  handlingUnhandledRejection = true;
  unhandledRejectionCount += 1;

  try {
    const detail = reason instanceof Error ? reason.stack || reason.message : String(reason);
    log(`Unhandled promise rejection: ${detail}`);
  } finally {
    handlingUnhandledRejection = false;
  }
});

let handlingUncaughtException = false;
let uncaughtExceptionCount = 0;

process.on("uncaughtException", (error) => {
  if (isBrokenPipeError(error)) {
    return;
  }

  if (!handlingUncaughtException && uncaughtExceptionCount < 5) {
    handlingUncaughtException = true;
    uncaughtExceptionCount += 1;

    try {
      log(`Uncaught exception: ${error?.stack || error?.message || String(error)}`);
    } finally {
      handlingUncaughtException = false;
    }
  }

  // Do not overwrite an exit code that already describes a handled outcome
  // (2 = stopped for human verification). Late errors during browser teardown
  // would otherwise mask the real reason the run ended.
  if (!process.exitCode) {
    process.exitCode = 1;
  }
});

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    log(`Process received ${signal}; shutting down.`);
    process.exit(130);
  });
}

const config = await loadConfig();
config.diagnosticSubmit = hasFlag("--diagnostic-submit");
config.diagnosticRejectFirst = hasFlag("--diagnostic-reject-first");

if (hasFlag("--live")) {
  config.dryRun = false;
}

if (hasFlag("--dry-run")) {
  config.dryRun = true;
}

if (hasFlag("--headed")) {
  config.headless = false;
}

// A manual hand-off is pointless in a headless browser because there is
// nothing for a person to see or click. This covers both the verification
// stop and the post-order payment step.
if (
  Number(config.humanVerificationWaitMs ?? 0) > 0 ||
  Number(config.paymentHandoffWaitMs ?? 0) > 0
) {
  if (config.headless) {
    log(
      "A manual hand-off is configured, so the browser will run headed even " +
      "though config.headless is true."
    );
  }

  config.headless = false;
}

const isPickupMonitor = hasFlag("--pickup") || Boolean(config.pickupMonitor?.enabled);
const shouldWaitForRelease = !hasFlag("--now") && !isPickupMonitor;

const profileDir = resolveFromRoot(config.profileDir);
await ensureDir(profileDir);

const context = await chromium.launchPersistentContext(profileDir, {
  args: ["--disable-dev-shm-usage"],
  headless: Boolean(config.headless),
  locale: "zh-CN",
  viewport: { width: 1440, height: 950 }
});

if (config.blockSportsImages !== false) {
  await context.route("https://sports.sjtu.edu.cn/**/*", (route) => {
    if (route.request().resourceType() === "image") {
      void route.abort().catch(() => {});
      return;
    }

    void route.continue().catch(() => {});
  });
}

if (config.diagnosticSubmit) {
  let diagnosticSubmitCount = 0;
  const challengeCode = Number(config.diagnosticChallengeCode ?? 0);

  await context.route("**/venue/personal/ConfirmOrder", async (route) => {
    diagnosticSubmitCount += 1;
    log("Diagnostic submit mode intercepted ConfirmOrder before it reached the server.");

    if (challengeCode > 0) {
      log(
        `Diagnostic challenge mode returned code=${challengeCode} without contacting the ` +
        "server, to verify the human-verification stop path."
      );
      await route.fulfill({
        body: JSON.stringify({
          code: challengeCode,
          data: null,
          msg: "请完成安全验证"
        }),
        contentType: "application/json",
        status: 200
      }).catch(() => {});
      return;
    }

    const rejectFirst = config.diagnosticRejectFirst && diagnosticSubmitCount === 1;
    const selection = config.lastSelectedSelection ?? {};
    await route.fulfill({
      body: JSON.stringify({
        code: rejectFirst ? 500 : 0,
        data: rejectFirst ? null : "diagnostic-order",
        msg: rejectFirst
          ? `${selection.courtText ?? "场地"} ${selection.slot ?? ""} 已被预定，请重新选择时段。`
          : "操作成功"
      }),
      contentType: "application/json",
      status: 200
    }).catch(() => {});
  });
}
await restoreBrowserState(context);

const dialogHandledPages = new WeakSet();
const instrumentedPages = new WeakSet();

function attachDialogHandler(targetPage) {
  if (dialogHandledPages.has(targetPage)) {
    return;
  }

  dialogHandledPages.add(targetPage);
  targetPage.on("dialog", async (dialog) => {
    log(`Dialog: ${dialog.message()}`);
    if (!config.dryRun && config.acceptDialogs) {
      await dialog.accept().catch(() => {});
    } else {
      await dialog.dismiss().catch(() => {});
    }
  });
}

context.on("page", attachDialogHandler);

let page = context.pages()[0] ?? await context.newPage();
let pageCrashed = false;
let authExpired = false;
let authExpiredEvents = [];
config.confirmOrderTracker = new ConfirmOrderTracker();

function attachPageListeners(targetPage) {
  if (instrumentedPages.has(targetPage)) {
    return;
  }

  instrumentedPages.add(targetPage);
  attachDialogHandler(targetPage);

  targetPage.on("crash", () => {
    pageCrashed = true;
    resetVenueNetworkState();
    log("Browser tab renderer crashed; will recreate tab on next recovery checkpoint.");
  });

  targetPage.on("request", (request) => {
    trackVenueRequestStart(request);

    if (!request.url().includes("/venue/personal/ConfirmOrder")) {
      return;
    }

    const headers = request.headers();
    const body = request.postData() ?? "";
    const attempt = config.confirmOrderTracker.attachRequest(request);
    const now = Date.now();
    const timing = [
      config.lastSeatSelectedAt
        ? `seatAge=${now - config.lastSeatSelectedAt}ms`
        : "",
      config.submitPrerequisiteCompletedAt
        ? `prerequisiteAge=${now - config.submitPrerequisiteCompletedAt}ms`
        : "prerequisite=missing",
      config.agreementAcceptedAt
        ? `agreementAge=${now - config.agreementAcceptedAt}ms`
        : "agreement=direct"
    ].filter(Boolean).join(" ");
    log(
      `ConfirmOrder API request${attempt ? ` #${attempt.id}` : ""}: ` +
      `method=${request.method()} bodyLength=${body.length} ` +
      `sid=${headers.sid ? `${headers.sid.length} chars` : "missing"} ` +
      `tim=${headers.tim ? `${headers.tim.length} chars` : "missing"} ` +
      `tid=${headers.tid ? `${headers.tid.length} chars` : "missing"} ` +
      `contentType=${headers["content-type"] ?? "missing"} ${timing}`
    );
  });

  targetPage.on("requestfailed", (request) => {
    trackVenueRequestFinish(request, false);

    if (!request.url().includes("/venue/personal/ConfirmOrder")) {
      return;
    }

    const failure = request.failure()?.errorText ?? "unknown network failure";
    const attempt = config.confirmOrderTracker.markRequestFailed(request, failure);
    log(
      `ConfirmOrder API request${attempt ? ` #${attempt.id}` : " (unmatched)"} ` +
      `failed in the browser: ${failure}`
    );
  });

  targetPage.on("response", async (response) => {
    trackVenueRequestFinish(response.request(), response.ok());
    const url = response.url();

    if (!url.startsWith("https://sports.sjtu.edu.cn/")) {
      return;
    }

    const contentType = response.headers()["content-type"] ?? "";

    if (!contentType.includes("json")) {
      return;
    }

    try {
      const data = await response.json();

      if (url.includes("/venue/moreSetting/getOne")) {
        config.submitPrerequisiteCompletedAt = Date.now();
        log(
          `Official booking prerequisite completed: ` +
          `status=${response.status()} code=${data?.code ?? "unknown"}.`
        );
      }

      if (url.includes("/venue/personal/ConfirmOrder")) {
        const result = {
          code: data?.code,
          data: data?.data,
          msg: String(data?.msg ?? ""),
          receivedAt: Date.now()
        };
        const attempt = config.confirmOrderTracker.resolveResponse(
          response.request(),
          result
        );
        log(
          `ConfirmOrder API response${attempt ? ` #${attempt.id}` : " (unmatched)"}: ` +
          `code=${data?.code ?? "unknown"} ` +
          `msg=${String(data?.msg ?? "").slice(0, 160)} ` +
          `data=${data?.data ?? ""}`
        );
      }

      if (
        Number(data?.code) === 401 ||
        String(data?.msg ?? "").includes("登录超时") ||
        String(data?.msg ?? "").includes("还未登录")
      ) {
        authExpired = true;
        const detail = `${url} code=${data?.code ?? ""} msg=${String(data?.msg ?? "").slice(0, 80)}`;
        authExpiredEvents.push(detail);
        log(`Detected expired sports session: ${detail}`);
      }
    } catch {
      // Response bodies are best-effort diagnostics here.
    }
  });
}

attachPageListeners(page);

async function ensureLivePage(stage) {
  if (!pageCrashed && !page.isClosed()) {
    return false;
  }

  log(`Recreating browser tab after renderer crash at ${stage}.`);
  const previousPage = page;
  pageCrashed = false;
  resetVenueNetworkState();
  page = await context.newPage();
  attachPageListeners(page);
  await previousPage.close().catch(() => {});
  return true;
}

function summarizeAuthExpiredEvents() {
  return authExpiredEvents.slice(-3).join("; ") || "sports API returned an expired-login response";
}

function resetAuthExpired() {
  authExpired = false;
  authExpiredEvents = [];
}

async function clearSportsSession(targetPage) {
  await targetPage.evaluate(() => {
    sessionStorage.clear();
    localStorage.removeItem("ruleTarget");
  }).catch(() => {});

  const cookies = await targetPage.context().cookies().catch(() => []);
  const keptCookies = cookies.filter((cookie) => !cookie.domain.replace(/^\./, "").endsWith("sports.sjtu.edu.cn"));

  await targetPage.context().clearCookies().catch(() => {});

  if (keptCookies.length) {
    await targetPage.context().addCookies(keptCookies).catch(() => {});
  }
}

async function assertAuthNotExpired(stage) {
  if (!authExpired) {
    return;
  }

  await screenshot(page, `login-expired-${stage}`);
  throw new Error(`Login state expired (${summarizeAuthExpiredEvents()}). Click \`登录态\` in the GUI, finish SJTU login again, then retry.`);
}

async function refreshThroughJaccountWithRecovery(stage) {
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    await ensureLivePage(`${stage}-attempt-${attempt}`);

    try {
      return await refreshThroughJaccount(page, config, stage);
    } catch (error) {
      if (!/Page crashed|Target crashed|Target page, context or browser has been closed/i.test(error.message) || attempt >= 2) {
        throw error;
      }

      pageCrashed = true;
      log(`SSO navigation hit renderer crash (${error.message}); recreating tab and retrying.`);
    }
  }

  return false;
}

async function refreshSportsSession(stage, reason, options = {}) {
  if (config.autoRefreshLoginBeforeBooking === false) {
    throw new Error(`Login state expired (${reason}), and autoRefreshLoginBeforeBooking is disabled.`);
  }

  await ensureLivePage(stage);

  if (options.screenshot !== false) {
    await screenshot(page, `login-expired-${stage}`).catch(() => {});
  }

  log(`Sports session expired at ${stage}: ${reason}. Clearing stale sports session and refreshing login.`);
  resetAuthExpired();
  await clearSportsSession(page);

  let refreshed = false;

  if (config.preferDirectSsoRefresh !== false) {
    refreshed = await refreshThroughJaccountWithRecovery(`${stage}-sso`);
  }

  if (!refreshed) {
    await ensureLivePage(`${stage}-fallback`);
    await page.goto(config.baseUrl, {
      timeout: config.timeouts.pageLoadMs,
      waitUntil: "domcontentloaded"
    });
    await safeWaitForPage(page, config.timeouts.pageLoadMs);
    const refreshedByPrompt = await refreshLoginIfNeeded(page, config, `${stage}-expired`, {
      waitForPromptMs: Number(config.loginPromptWaitMs ?? 5000)
    });

    const tokenWaitMs = refreshedByPrompt
      ? Number(config.autoLoginWaitMs ?? 15000)
      : Number(config.postSessionClearTokenWaitMs ?? 1000);

    if (!await waitForSportsToken(page, tokenWaitMs)) {
      log("No sports token appeared after the normal login refresh; trying the SJTU SSO authorize flow.");
      if (!await refreshThroughJaccountWithRecovery(`${stage}-sso-fallback`)) {
        await screenshot(page, `login-refresh-no-token-${stage}`).catch(() => {});
        throw new Error("Login refresh did not produce a valid sports session token.");
      }
    }
  }

  await assertLoggedIn(page, config, `${stage}-expired`);
  await saveBrowserState(page.context(), page);
  log("Sports session refreshed after API expiry.");
  return true;
}

async function recoverExpiredSportsSession(stage) {
  if (!authExpired) {
    return false;
  }

  return refreshSportsSession(stage, summarizeAuthExpiredEvents());
}

async function ensureSportsSessionReady(stage) {
  await ensureLivePage(`preflight-${stage}`);
  log(`Checking sports login state before ${stage}.`);
  const probe = await probeSportsSession(page);

  if (!authExpired && probe.ok) {
    log(`Sports login preflight passed before ${stage}: ${probe.reason}.`);
    return true;
  }

  const reason = authExpired
    ? summarizeAuthExpiredEvents()
    : probe.reason;

  await refreshSportsSession(`preflight-${stage}`, reason, {
    screenshot: Boolean(authExpired)
  });

  resetAuthExpired();
  const verification = await probeSportsSession(page);

  if (authExpired || !verification.ok) {
    await screenshot(page, `login-preflight-failed-${stage}`).catch(() => {});
    throw new Error(`Sports login preflight failed before ${stage}: ${authExpired ? summarizeAuthExpiredEvents() : verification.reason}`);
  }

  log(`Sports login preflight passed after refresh before ${stage}: ${verification.reason}.`);
  return true;
}

try {
  log(`Opening ${config.baseUrl}`);
  await page.goto(config.baseUrl, { waitUntil: "domcontentloaded", timeout: config.timeouts.pageLoadMs });
  await safeWaitForPage(page, config.timeouts.pageLoadMs);

  await refreshLoginIfNeeded(page, config, "home");
  await assertLoggedIn(page, config, "home");
  await ensureSportsSessionReady("venue preload");

  if (config.dryRun || config.captureLiveScreenshots) {
    await screenshot(page, "start");
  }

  if (config.venueName) {
    log(`Resolving ${config.sportName || "venue"} in ${config.campusName || "all campuses"} directly through the venue API.`);
    await clickVenueByName(page, config);
    if (await recoverExpiredSportsSession("venue")) {
      await clickVenueByName(page, config);
    }
    await assertAuthNotExpired("venue");
    await assertLoggedIn(page, config, "venue");
  } else {
    if (!await maybeClickVisibleText(page, config.sportName, {
      timeout: config.timeouts.shortMs,
      exact: true,
      label: `sport ${config.sportName}`
    })) {
      await fillSearchBox(page, config.sportName, config.timeouts.actionMs);
      await safeWaitForPage(page, config.timeouts.actionMs);
      await clickVisibleText(page, config.sportName, {
        timeout: config.timeouts.actionMs,
        exact: true,
        label: `sport ${config.sportName}`
      });
    }

    await safeWaitForPage(page, config.timeouts.pageLoadMs);

    if (config.campusName) {
      await maybeClickVisibleText(page, config.campusName, {
        timeout: config.timeouts.shortMs,
        exact: true,
        label: `campus ${config.campusName}`
      });
      await safeWaitForPage(page, config.timeouts.actionMs);
    }

    await clickAnyVenue(page, config);
    if (await recoverExpiredSportsSession("venue-any")) {
      await clickAnyVenue(page, config);
    }
    await assertAuthNotExpired("venue-any");
    await assertLoggedIn(page, config, "venue-any");
  }

  let waitedForReleaseMode = false;
  let dateAlreadySelected = false;
  let releaseProbeUsed = false;
  let syncedClockOffsetMs = 0;

  if (shouldWaitForRelease && config.preloadBeforeRelease !== false) {
    log("Venue page is preloaded; waiting on the venue details page before release.");
    if (config.dryRun || config.captureLiveScreenshots) {
      await screenshot(page, "preloaded-before-release");
    }
    const clockOffsetMs = await synchronizeReleaseClock(config);
    syncedClockOffsetMs = clockOffsetMs;
    const preReleaseAuthCheckMs = Math.max(
      Number(config.releaseProbeLeadMs ?? 100) + 1000,
      Number(config.preReleaseAuthCheckMs ?? 15000)
    );
    const timeZone = bookingTimeZone(config);

    await waitUntilClock(config.releaseTime, {
      advanceLabel: "final auth check lead",
      advanceMs: preReleaseAuthCheckMs,
      clockOffsetMs,
      onWaitTick: async () => {
        if (await ensureLivePage("pre-release-wait")) {
          await page.goto(config.baseUrl, {
            timeout: config.timeouts.pageLoadMs,
            waitUntil: "domcontentloaded"
          }).catch(() => {});
        }
      },
      timeZone
    });
    log(`Running final login verification ${preReleaseAuthCheckMs}ms before release.`);
    await ensureSportsSessionReady("final pre-release verification");

    await preloadVenueBeforeRelease(page, config);

    await assertAuthNotExpired("final-pre-release-venue");
    await assertLoggedIn(page, config, "final-pre-release-venue");
    log("Final login verification passed; target venue is freshly preloaded.");

    let releaseProbeMetadata = null;
    let releaseObserver = null;

    if (config.releaseApiPollEnabled !== false) {
      try {
        releaseProbeMetadata = await queryReleaseProbeMetadata(page, config);
        log(
          `Release API probe is ready for ${releaseProbeMetadata.fieldTypeName}; ` +
          `venue server time reported ${releaseProbeMetadata.serverNow ?? "unknown"}.`
        );
      } catch (error) {
        log(`Release API probe setup failed; falling back to page refresh mode: ${error.message}`);
      }
    }

    try {
      releaseObserver = await createReleaseObserver(page, config);
    } catch (error) {
      log(`Independent observer browser could not be prepared: ${error.message}`);
    }

    const releaseProbeLeadMs = releaseProbeMetadata
      ? Math.max(0, Number(config.releaseProbeLeadMs ?? 100))
      : 0;
    const waited = await waitUntilClock(config.releaseTime, {
      advanceLabel: "release API probe lead",
      advanceMs: releaseProbeLeadMs,
      clockOffsetMs,
      timeZone
    });
    waitedForReleaseMode = true;

    if (releaseProbeMetadata || releaseObserver) {
      releaseProbeUsed = true;
      const probeControl = {
        cancelled: false
      };
      const probePromises = [];

      if (releaseProbeMetadata) {
        probePromises.push(
          waitForTargetDateRelease(
            context.request,
            config,
            releaseProbeMetadata,
            probeControl
          ).then((result) => ({
            result,
            source: "api"
          }))
        );
      }

      if (releaseObserver) {
        probePromises.push(
          probeReleaseWithObserver(
            releaseObserver.page,
            config,
            clockOffsetMs,
            probeControl
          )
        );
      }

      let winner;

      try {
        winner = await Promise.any(probePromises);
      } catch (error) {
        const reasons = (error.errors ?? [error])
          .map((item) => item?.message ?? String(item))
          .join("; ");
        throw new Error(`All release probes failed: ${reasons}`);
      } finally {
        probeControl.cancelled = true;
        await releaseObserver?.browser.close().catch(() => {});
      }

      log(`Release signal won through ${winner.source}; the main booking browser is taking over.`);
      const reloadAttempts = Math.max(1, Number(config.releaseHydrationReloadAttempts ?? 3));
      const hydrationWaitMs = Math.max(1000, Number(config.releaseHydrationWaitMs ?? 12000));

      for (let attempt = 1; attempt <= reloadAttempts; attempt += 1) {
        log(`Hydrating the main venue page after release (${attempt}/${reloadAttempts}).`);
        await reloadVenueAtRelease(page, config);
        await refreshLoginIfNeeded(page, config, `release-probe-refresh-${attempt}`);

        if (await recoverExpiredSportsSession(`release-probe-refresh-${attempt}`)) {
          if (config.venueName) {
            await clickVenueByName(page, config);
          } else {
            await clickAnyVenue(page, config);
          }
        }

        await assertAuthNotExpired(`release-probe-refresh-${attempt}`);
        await assertLoggedIn(page, config, `release-probe-refresh-${attempt}`);
        dateAlreadySelected = await waitForDateWithoutRefresh(page, config, hydrationWaitMs);

        if (!dateAlreadySelected && venueNetworkState.inFlightVenueRequests > 0) {
          log("Venue calendar request is still in flight; extending hydration wait by 4000ms before reloading.");
          dateAlreadySelected = await waitForDateWithoutRefresh(page, config, 4000);
        }

        if (dateAlreadySelected) {
          break;
        }
      }

      if (!dateAlreadySelected) {
        await screenshot(page, "release-probe-date-hydration-slow").catch(() => {});
        log(
          `Release probe exposed ${targetDateIso(config.dateOffsetDays ?? 1, new Date(), { timeZone })}, ` +
          `but the main venue page did not render that date after ${reloadAttempts} reload(s); ` +
          "falling back to extended date wait loop."
        );
      }
    } else if (waited) {
      const pollBeforeRefreshMs = Math.max(0, Number(config.releasePollBeforeRefreshMs ?? 600));

      if (pollBeforeRefreshMs > 0) {
        log(`Release time reached; polling current page for target date before refreshing (${pollBeforeRefreshMs}ms).`);
        dateAlreadySelected = await waitForDateWithoutRefresh(page, config, pollBeforeRefreshMs);

        if (dateAlreadySelected) {
          log("Target date appeared on the current page without release refresh.");
        }
      }
    }

    if (!releaseProbeUsed && waited && !dateAlreadySelected && config.refreshAtRelease !== false) {
      await reloadVenueAtRelease(page, config);
      await refreshLoginIfNeeded(page, config, "release-refresh");
      if (await recoverExpiredSportsSession("release-refresh")) {
        if (config.venueName) {
          await clickVenueByName(page, config);
        } else {
          await clickAnyVenue(page, config);
        }
      }
      await assertAuthNotExpired("release-refresh");
      await assertLoggedIn(page, config, "release-refresh");
    }
  } else if (shouldWaitForRelease) {
    const clockOffsetMs = await synchronizeReleaseClock(config);
    syncedClockOffsetMs = clockOffsetMs;
    await waitUntilClock(config.releaseTime, {
      clockOffsetMs,
      timeZone: bookingTimeZone(config)
    });
    waitedForReleaseMode = true;
  }

  async function bounceOtherDateTab(excludedCandidates) {
    return page.evaluate((excluded) => {
      const normalized = (excluded ?? []).map((item) => String(item ?? "").trim()).filter(Boolean);
      const visible = (el) => {
        const rect = el.getBoundingClientRect();
        const style = getComputedStyle(el);
        return rect.width > 0 && rect.height > 0 && style.display !== "none" && style.visibility !== "hidden";
      };
      const tabs = Array.from(document.querySelectorAll(".el-tabs__item, [role='tab']"))
        .filter((el) => el instanceof HTMLElement && visible(el));
      const other = tabs.find((el) => {
        const text = (el.textContent || "").replace(/\s+/g, " ").trim();
        return text.includes("月") &&
          text.includes("日") &&
          !normalized.some((cand) => text === cand || text.startsWith(cand));
      });
      if (!other) {
        return false;
      }
      other.click();
      return true;
    }, excludedCandidates).catch(() => false);
  }

  async function reopenTargetVenue(stage) {
    await ensureSportsSessionReady(stage);
    if (config.venueName) {
      await clickVenueByName(page, config);
      if (await recoverExpiredSportsSession(`${stage}-named`)) {
        await clickVenueByName(page, config);
      }
    } else {
      await clickAnyVenue(page, config);
      if (await recoverExpiredSportsSession(`${stage}-any`)) {
        await clickAnyVenue(page, config);
      }
    }
    await assertAuthNotExpired(stage);
    await assertLoggedIn(page, config, stage);
  }

  function notifyWindowsOrderCreated() {
    if (process.platform !== "win32" || process.env.BOOKING_NO_NOTIFY === "1") {
      return;
    }

    const venueLabel = config.venueName || config.campusName || "SJTU 场馆";
    const slotLabel = config.lastSelectedSelection?.slot || config.timeSlotText || "";
    const title = "SJTU 场馆抢单成功！";
    const body = `${venueLabel} · ${config.sportName || ""} ${slotLabel} 已锁定订单，请在 15 分钟内前往官网付款！`
      .replace(/\s+/g, " ")
      .trim();
    const psQuote = (val) => `'${String(val).replaceAll("'", "''")}'`;
    const psScript = `
      try {
        [System.Media.SystemSounds]::Exclamation.Play()
        Add-Type -AssemblyName System.Windows.Forms
        $n = New-Object System.Windows.Forms.NotifyIcon
        $n.Icon = [System.Drawing.SystemIcons]::Information
        $n.BalloonTipIcon = 'Info'
        $n.BalloonTipTitle = ${psQuote(title)}
        $n.BalloonTipText = ${psQuote(body)}
        $n.Visible = $true
        $n.ShowBalloonTip(15000)
        Start-Sleep -Seconds 3
        $n.Dispose()
      } catch {}
    `;

    try {
      const child = spawn("powershell.exe", [
        "-NoProfile",
        "-ExecutionPolicy",
        "Bypass",
        "-Command",
        psScript
      ], {
        detached: true,
        stdio: "ignore",
        windowsHide: true
      });
      child.unref();
    } catch {
      // Non-critical desktop notification.
    }
  }

  async function runPickupMonitor(overrideOptions = {}) {
    const baseSlots = Array.isArray(overrideOptions.slots) && overrideOptions.slots.length
      ? overrideOptions.slots
      : configuredTimeSlots(config);
    if (!baseSlots.length) {
      throw new Error("Pickup monitor requires at least one time slot in timeSlotTexts.");
    }

    const pickupCfg = {
      ...(config.pickupMonitor ?? {}),
      ...overrideOptions
    };
    const deadlineMs = Number(pickupCfg.deadlineMs ?? 0);
    const ignoreQuietWindow = Boolean(pickupCfg.ignoreQuietWindow);
    const targetDates = resolvePickupTargetDates(pickupCfg, Date.now());
    const stepDelayMs = Math.max(1500, Number(pickupCfg.stepDelayMs ?? 4500));
    const jitterMs = Math.max(0, Number(pickupCfg.jitterMs ?? 1500));
    const heartbeatEveryMs = Math.max(30000, Number(pickupCfg.heartbeatEveryMs ?? 5 * 60 * 1000));
    const fullReloadEveryMs = Math.max(60000, Number(pickupCfg.fullReloadEveryMs ?? 10 * 60 * 1000));
    const maxCycles = Math.max(0, Number(pickupCfg.maxCycles ?? 0));
    const excludedSlotKeys = new Set();
    const lastSummaries = new Map();
    let cycle = 0;
    let lastHeartbeatAt = Date.now();
    let lastReloadAt = Date.now();
    let loggedQuietPause = false;

    log(
      `Pickup monitor started for ${config.venueName || config.campusName} · ${config.sportName}: ` +
      `dates=${targetDates.join(", ")} | priority slots=${baseSlots.join(" -> ")}`
    );

    while (true) {
      const nowMs = Date.now();

      if (deadlineMs > 0 && nowMs >= deadlineMs) {
        log("Post-release pickup fallback window reached its deadline; stopping monitor.");
        return { booked: false, timedOut: true };
      }

      const activeTargets = targetDates
        .map((isoDate) => ({
          isoDate,
          slots: activeSlotsForDate(isoDate, baseSlots, nowMs, excludedSlotKeys)
        }))
        .filter((item) => item.slots.length > 0);

      if (!activeTargets.length) {
        log("All monitored date/slot windows have passed or are already booked; stopping pickup monitor.");
        return { booked: false };
      }

      if (!ignoreQuietWindow && isInsideScheduledReleaseQuietWindow(nowMs)) {
        if (!loggedQuietPause) {
          log("Pausing pickup monitor during 11:57-12:01:30 Asia/Shanghai scheduled release window.");
          loggedQuietPause = true;
        }
        await sleep(15000);
        lastReloadAt = 0;
        continue;
      }
      loggedQuietPause = false;

      if (await ensureLivePage("pickup-loop") || Date.now() - lastReloadAt >= fullReloadEveryMs) {
        await reopenTargetVenue("pickup-periodic-refresh");
        lastReloadAt = Date.now();
      }

      cycle += 1;

      for (const target of activeTargets) {
        if (await recoverExpiredSportsSession("pickup-date-check")) {
          await reopenTargetVenue("pickup-auth-recover");
          lastReloadAt = Date.now();
        }

        config.dateText = target.isoDate;
        config.timeSlotTexts = target.slots;
        config.timeSlotText = target.slots[0];

        let clickStartedAt = Date.now();
        let clicked = await clickDate(page, config, {
          logFailure: cycle === 1,
          silentClick: cycle > 1
        });

        if (!clicked) {
          await reopenTargetVenue("pickup-date-missing");
          lastReloadAt = Date.now();
          clickStartedAt = Date.now();
          clicked = await clickDate(page, config, {
            logFailure: true,
            silentClick: false
          });
        }

        if (!clicked) {
          await sleep(nextPickupSleepMs(stepDelayMs, jitterMs));
          continue;
        }

        // Ensure clicking the date triggered a fresh queryFieldSituation XHR (especially when only 1 date remains active)
        const waitFreshDeadline = Date.now() + 450;
        while (
          Date.now() < waitFreshDeadline &&
          !isTargetSeatRequestPending(config) &&
          !hasFreshTargetSeatResponse(config, clickStartedAt)
        ) {
          await page.waitForTimeout(50);
        }

        if (!isTargetSeatRequestPending(config) && !hasFreshTargetSeatResponse(config, clickStartedAt)) {
          const bounced = await bounceOtherDateTab(dateCandidatesForText(target.isoDate));
          if (bounced) {
            await page.waitForTimeout(90);
            clickStartedAt = Date.now();
            await clickDate(page, config, { logFailure: false, silentClick: true });
          } else {
            await reloadVenueAtRelease(page, config);
            lastReloadAt = Date.now();
            clickStartedAt = Date.now();
            await waitForDateWithoutRefresh(page, config, 5000);
          }
        }

        await waitForSeatGridReady(page, config, { silentLoad: cycle > 1 });
        await page.waitForTimeout(Number(config.postDateClickDelayMs ?? 50));

        const scan = await scanAndClickTimeSlot(page, target.slots, {
          ...config,
          rejectedSelections: []
        });

        if (scan.clicked) {
          const trusted = await clickTaggedElement(page, config);
          await clearClickTags(page);

          if (trusted.clicked && await waitForSelectedSeat(page, 450)) {
            log(
              `[PICKUP HIT] Selected ${scan.time} ${scan.court} on ${target.isoDate} (${scan.slot}) ` +
              `during cycle #${cycle}! Proceeding to submit...`
            );
            config.lastSelectedSelection = {
              courtText: scan.court,
              slot: scan.slot
            };
            config.lastSeatSelectedAt = Date.now();
            await page.waitForTimeout(Number(config.afterSeatClickDelayMs ?? 200));

            if (config.dryRun) {
              log("Dry run is enabled; stopping pickup monitor before submit.");
              return { booked: false, dryRunHit: true };
            }

            try {
              const submitted = config.directConfirmOrder
                ? await submitDirect(page, config)
                : await submit(page, config);
              if (submitted) {
                log(`[PICKUP SUCCESS] Order confirmed for ${target.isoDate} ${scan.slot} (${scan.court})!`);
                return { booked: true };
              }
            } catch (submitError) {
              if (submitError instanceof SubmitCaptchaError) {
                throw submitError;
              }

              const errText = String(submitError?.reason || submitError?.message || submitError);
              if (/您已有个人预约订单|请勿冲突预定|每日最多|每天最多|次数已达上限|超过.*上限/.test(errText)) {
                excludedSlotKeys.add(`${target.isoDate}|${scan.slot}`);
                log(
                  `Personal quota/conflict rule reached for ${target.isoDate} ${scan.slot} (${errText}); ` +
                  "excluding this slot and continuing pickup monitor."
                );
              } else {
                log(
                  `Spot on ${target.isoDate} ${scan.slot} could not be locked (${errText}); ` +
                  "reopening venue and continuing pickup monitor."
                );
              }
            }

            await reopenTargetVenue("pickup-post-attempt");
            lastReloadAt = Date.now();
            continue;
          }
        } else {
          const summary = summarizeScanFailures(scan);
          lastSummaries.set(target.isoDate, summary);
          if (cycle === 1) {
            log(`[Pickup initial check] ${target.isoDate}: ${summary}`);
          }
        }

        await sleep(nextPickupSleepMs(stepDelayMs, jitterMs));
      }

      log(
        `[Pickup cycle #${cycle}] Checked ${activeTargets.map((t) => t.isoDate).join(", ")} — no open slot yet.`
      );

      if (Date.now() - lastHeartbeatAt >= heartbeatEveryMs) {
        lastHeartbeatAt = Date.now();
        const statusParts = activeTargets.map(
          (t) => `${t.isoDate}=[${lastSummaries.get(t.isoDate) ?? "checked"}]`
        );
        log(`[Pickup heartbeat #${cycle}] Still monitoring (${statusParts.join(" | ")})`);
      }

      if (maxCycles > 0 && cycle >= maxCycles) {
        log(`Pickup monitor reached maxCycles=${maxCycles}; stopping.`);
        return { booked: false };
      }
    }
  }

  const initialConfiguredSlots = [...configuredTimeSlots(config)];
  const initialTargetDateIso = targetBookingDateIso(config);
  let bookingCreated = false;

  if (isPickupMonitor) {
    const pickupResult = await runPickupMonitor();
    bookingCreated = Boolean(pickupResult?.booked);
  } else {
    const dateAppearWaitMs = waitedForReleaseMode
      ? Number(config.dateAppearWaitMs ?? 180000)
      : Number(config.nowDateAppearWaitMs ?? 10000);
    const pickupDelayMs = Math.max(0, Number(config.postReleasePickupDelayMs ?? 15 * 60 * 1000));
    const pickupWindowMs = shouldWaitForRelease && !config.dryRun
      ? Math.max(0, Number(config.postReleasePickupWindowMs ?? 5 * 60 * 1000))
      : 0;

    try {
      if (!dateAlreadySelected && !await waitForDate(page, config, { timeoutMs: dateAppearWaitMs })) {
        await screenshot(page, "date-not-found").catch(() => {});
        throw new Error(config.lastDateFailure || "Could not select the target date. Set dateText manually or check dateOffsetDays.");
      }
      await page.waitForTimeout(Number(config.postDateClickDelayMs ?? 0));
      if (!await completeBooking(page, config)) {
        await screenshot(page, "submit-not-found").catch(() => {});
        throw new Error("Could not find any confirm button. Update confirmTexts in config.json.");
      }
      bookingCreated = !config.dryRun;
    } catch (initialError) {
      if (initialError instanceof SubmitCaptchaError || pickupWindowMs <= 0) {
        throw initialError;
      }

      const delayMinutes = Math.round(pickupDelayMs / 60000);
      const windowMinutes = Math.max(1, Math.round(pickupWindowMs / 60000));
      const releaseServerMs = targetClockEpochMs(
        config.releaseTime || "12:00:00",
        Date.now() + syncedClockOffsetMs,
        { timeZone: bookingTimeZone(config) }
      );
      const pickupStartLocalMs = releaseServerMs - syncedClockOffsetMs + pickupDelayMs;
      const prewarmWakeLocalMs = pickupStartLocalMs - 10000;
      const pickupEndLocalMs = Math.max(
        pickupStartLocalMs + pickupWindowMs,
        Date.now() + Math.min(pickupWindowMs, 60000)
      );

      if (Date.now() < prewarmWakeLocalMs) {
        const sleepSecs = Math.round((prewarmWakeLocalMs - Date.now()) / 1000);
        log(
          `Initial release rush did not secure an order (${initialError.message}); ` +
          `sleeping quietly for ${sleepSecs}s until +${delayMinutes}m unpaid-drop window ` +
          `(+${delayMinutes}m to +${delayMinutes + windowMinutes}m) for ${initialTargetDateIso}.`
        );
        while (Date.now() < prewarmWakeLocalMs) {
          await sleep(Math.min(15000, Math.max(200, prewarmWakeLocalMs - Date.now())));
        }
      }

      log(
        `Entering ${windowMinutes}m post-release unpaid-drop pickup mode ` +
        `(+${delayMinutes}m to +${delayMinutes + windowMinutes}m) for ${initialTargetDateIso}!`
      );
      config.rejectedSelections = [];
      config.timeSlotTexts = [...initialConfiguredSlots];
      config.timeSlotText = initialConfiguredSlots[0] ?? config.timeSlotText;
      await reopenTargetVenue("post-release-pickup-entry");

      if (Date.now() < pickupStartLocalMs) {
        await sleep(Math.max(50, pickupStartLocalMs - Date.now()));
      }

      const fallbackResult = await runPickupMonitor({
        dates: [initialTargetDateIso],
        deadlineMs: pickupEndLocalMs,
        ignoreQuietWindow: true,
        jitterMs: 700,
        slots: initialConfiguredSlots,
        stepDelayMs: 2500
      });

      if (!fallbackResult?.booked) {
        throw new Error(
          `No order was secured during initial release or the +${delayMinutes}m..+${delayMinutes + windowMinutes}m unpaid-drop pickup window.`
        );
      }

      bookingCreated = true;
    }
  }

  if (bookingCreated && !config.dryRun) {
    notifyWindowsOrderCreated();
    // The order now exists but is unpaid. Closing the browser here would make
    // config's payment step impossible, so hand the window over on purpose.
    await screenshot(page, "order-created-waiting-for-payment").catch(() => {});
    log("Order was created; waiting for the payment step to be completed by hand.");

    const paymentWaitMs = Math.max(0, Number(config.paymentHandoffWaitMs ?? 0));

    if (paymentWaitMs > 0) {
      log(
        `Leaving the browser open for ${Math.round(paymentWaitMs / 1000)}s so the order ` +
        "can be paid in this window. The window closes when the time is up."
      );

      try {
        await page.bringToFront();
      } catch {
        // Headed mode is forced when a hand-off is configured.
      }

      const handoffOutcome = await waitForManualHandoffWindow(page, paymentWaitMs);
      log(
        handoffOutcome === "closed"
          ? "Payment hand-off window was closed by the user."
          : "Payment hand-off window closed."
      );
    } else {
      log(
        "Set paymentHandoffWaitMs in config.json to keep the order window open for manual payment."
      );
    }
  }
} catch (error) {
  if (error instanceof SubmitCaptchaError) {
    await screenshot(page, "human-verification-required").catch(() => {});
    log("The site requested human verification, so the automated flow stopped here.");
    log(
      "This is a hard stop on purpose: retrying a challenge automatically is what " +
      "raises the session risk score and makes the next run worse."
    );

    const handoffMs = Math.max(0, Number(config.humanVerificationWaitMs ?? 0));

    if (handoffMs > 0) {
      log(
        `Leaving the browser open for ${Math.round(handoffMs / 1000)}s so a person can ` +
        "complete the verification and the payment step by hand."
      );

      try {
        await page.bringToFront();
      } catch {
        // A headless context cannot be focused; the message below covers that.
      }

      const handoffOutcome = await waitForManualHandoffWindow(page, handoffMs);
      log(
        handoffOutcome === "closed"
          ? "Human-verification hand-off window was closed by the user; shutting down."
          : "Human-verification hand-off window closed; shutting down."
      );
    } else {
      log(
        "Set humanVerificationWaitMs in config.json to keep the browser window open " +
        "for a manual solve instead of closing it immediately."
      );
    }

    // Stop here deliberately. Rethrowing would surface as a noisy unhandled
    // rejection even though this outcome is expected and fully handled.
    process.exitCode = 2;
  } else {
    log(`Failed: ${error.message}`);
    await screenshot(page, "failed").catch((screenshotError) => {
      log(`Failure screenshot unavailable: ${screenshotError.message}`);
    });
    process.exitCode = 1;
  }
} finally {
  await context.close().catch(() => {});
}

async function waitForManualHandoffWindow(targetPage, timeoutMs) {
  if (!timeoutMs || timeoutMs <= 0 || targetPage.isClosed()) {
    return "closed";
  }

  return new Promise((resolve) => {
    let settled = false;
    const finish = (reason) => {
      if (settled) {
        return;
      }

      settled = true;
      clearTimeout(timer);
      targetPage.off("close", onClose);
      resolve(reason);
    };
    const onClose = () => finish("closed");
    const timer = setTimeout(() => finish("timeout"), timeoutMs);

    targetPage.once("close", onClose);
  });
}
