import assert from "node:assert/strict";
import test from "node:test";
import {
  activeSlotsForDate,
  isInsideScheduledReleaseQuietWindow,
  nextPickupSleepMs,
  resolvePickupTargetDates
} from "../src/pickup-runtime.js";

test("resolvePickupTargetDates pins today and tomorrow in Asia/Shanghai", () => {
  // 2026-12-08 14:40:00 Asia/Shanghai == 2026-12-08T06:40:00Z
  const nowMs = Date.parse("2026-12-08T06:40:00Z");
  assert.deepEqual(
    resolvePickupTargetDates({ dateOffsets: [0, 1] }, nowMs),
    ["2026-12-08", "2026-12-09"]
  );
});

test("activeSlotsForDate prunes passed slots today while keeping tomorrow and respecting exclusions", () => {
  const slots = ["18:00-19:00", "17:00-18:00"];
  const afternoonMs = Date.parse("2026-12-08T06:40:00Z"); // 14:40 Shanghai
  assert.deepEqual(activeSlotsForDate("2026-12-08", slots, afternoonMs), ["18:00-19:00", "17:00-18:00"]);

  // At 17:50 Shanghai (09:50Z), 17:00-18:00 has passed its 35m cutoff, 18:00-19:00 remains active
  const earlyEveningMs = Date.parse("2026-12-08T09:50:00Z");
  assert.deepEqual(activeSlotsForDate("2026-12-08", slots, earlyEveningMs), ["18:00-19:00"]);
  assert.deepEqual(activeSlotsForDate("2026-12-09", slots, earlyEveningMs), ["18:00-19:00", "17:00-18:00"]);

  // Excluded slot (already booked) is skipped
  const excluded = new Set(["2026-12-09|18:00-19:00"]);
  assert.deepEqual(activeSlotsForDate("2026-12-09", slots, earlyEveningMs, excluded), ["17:00-18:00"]);
});

test("isInsideScheduledReleaseQuietWindow yields around 12:00 Shanghai release", () => {
  assert.equal(isInsideScheduledReleaseQuietWindow(Date.parse("2026-12-08T03:58:00Z")), true); // 11:58 Shanghai
  assert.equal(isInsideScheduledReleaseQuietWindow(Date.parse("2026-12-08T06:40:00Z")), false); // 14:40 Shanghai
});

test("nextPickupSleepMs stays within polite bounds", () => {
  assert.equal(nextPickupSleepMs(4500, 1500, () => 0), 4500);
  assert.equal(nextPickupSleepMs(4500, 1500, () => 0.5), 5250);
});
