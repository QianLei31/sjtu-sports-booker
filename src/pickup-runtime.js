import { shanghaiDateParts } from "./common.js";
import { targetDateIso } from "./booking-runtime.js";

export function shanghaiIsoDate(nowMs = Date.now()) {
  const parts = shanghaiDateParts(nowMs);
  const mm = String(parts.month).padStart(2, "0");
  const dd = String(parts.day).padStart(2, "0");
  return `${parts.year}-${mm}-${dd}`;
}

export function resolvePickupTargetDates(pickupConfig = {}, nowMs = Date.now()) {
  if (Array.isArray(pickupConfig.dates) && pickupConfig.dates.length) {
    return [...new Set(pickupConfig.dates.map((d) => String(d ?? "").trim()).filter(Boolean))];
  }

  const offsets = Array.isArray(pickupConfig.dateOffsets) && pickupConfig.dateOffsets.length
    ? pickupConfig.dateOffsets
    : [0, 1];

  return [...new Set(
    offsets.map((offset) =>
      targetDateIso(Number(offset), new Date(nowMs), { timeZone: "Asia/Shanghai" })
    )
  )];
}

function slotCutoffMinutes(slotText, graceAfterStartMinutes = 35) {
  const raw = String(slotText ?? "").trim();
  const match = /^(\d{1,2}):(\d{2})(?:\s*-\s*(\d{1,2}):(\d{2}))?/.exec(raw);

  if (!match) {
    return 24 * 60;
  }

  const startMinutes = Number(match[1]) * 60 + Number(match[2]);
  return startMinutes + graceAfterStartMinutes;
}

export function activeSlotsForDate(isoDate, slots, nowMs = Date.now(), excludedSlotKeys = new Set()) {
  const target = String(isoDate ?? "").trim();
  const todayIso = shanghaiIsoDate(nowMs);

  if (!target || target < todayIso) {
    return [];
  }

  const parts = shanghaiDateParts(nowMs);
  const nowMinutes = parts.hours * 60 + parts.minutes;

  return (slots ?? []).filter((slot) => {
    if (!slot || excludedSlotKeys.has(`${target}|${slot}`)) {
      return false;
    }

    if (target === todayIso && nowMinutes > slotCutoffMinutes(slot)) {
      return false;
    }

    return true;
  });
}

export function isInsideScheduledReleaseQuietWindow(nowMs = Date.now()) {
  const parts = shanghaiDateParts(nowMs);
  const secondsOfDay = parts.hours * 3600 + parts.minutes * 60 + parts.seconds;
  // Quiet window: 11:57:00 (43020s) through 12:01:30 (43290s) Asia/Shanghai
  return secondsOfDay >= (11 * 3600 + 57 * 60) && secondsOfDay <= (12 * 3600 + 1 * 60 + 30);
}

export function nextPickupSleepMs(baseMs = 4500, jitterMs = 1500, randomFn = Math.random) {
  const safeBase = Math.max(1000, Number(baseMs ?? 4500));
  const safeJitter = Math.max(0, Number(jitterMs ?? 1500));
  return Math.round(safeBase + randomFn() * safeJitter);
}
