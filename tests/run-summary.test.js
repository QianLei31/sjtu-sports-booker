import assert from "node:assert/strict";
import test from "node:test";
import { parseRunLog } from "../src/run-summary.js";

test("parseRunLog extracts order success and venue-to-order timing breakdown", () => {
  const sample = [
    "[2026-12-07 17:45:30.092 Asia/Shanghai] Resolving 乒乓球 in 闵行校区 directly through the venue API.",
    "[2026-12-07 17:45:30.476 Asia/Shanghai] Opening venue details 南区体育馆 (3f009fce).",
    "[2026-12-07 17:45:31.401 Asia/Shanghai] Clicked date 12月14日 (周日).",
    "[2026-12-07 17:45:32.100 Asia/Shanghai] Target date seat grid finished loading after 577ms.",
    "[2026-12-07 17:45:32.140 Asia/Shanghai] Selected 19:00 场地15 on scan 1/25 (3ms).",
    "[2026-12-07 17:45:32.250 Asia/Shanghai] Holding the submit for 1200ms to keep the seat-to-order gap human.",
    "[2026-12-07 17:45:33.746 Asia/Shanghai] ConfirmOrder API request #1: method=POST",
    "[2026-12-07 17:45:33.924 Asia/Shanghai] ConfirmOrder API response #1: code=0 msg=操作成功 data=1115806385964322816",
    "[2026-12-07 17:45:34.102 Asia/Shanghai] Order submit confirmed: ConfirmOrder API returned code=0 order=1115806385964322816."
  ].join("\n");

  const summary = parseRunLog(sample, { exitCode: 0, mode: "live", running: false });
  assert.equal(summary.status, "order_success");
  assert.equal(summary.headline, "下单成功");
  assert.equal(summary.orderId, "1115806385964322816");
  assert.equal(summary.venueName, "南区体育馆");
  assert.equal(summary.sportName, "乒乓球");
  assert.equal(summary.dateLabel, "12月14日 (周日)");
  assert.equal(summary.selection, "19:00 场地15");
  assert.equal(summary.timing.venueToOrderMs, 3448);
  assert.equal(summary.timing.steps.length, 5);
  assert.equal(summary.timing.steps[0].durationMs, 925);
  assert.equal(summary.timing.steps[4].durationMs, 178);
});

test("parseRunLog uses post-release signal as booking start instead of pre-release wait", () => {
  const sample = [
    "[2026-12-08 11:58:05.000 Asia/Shanghai] Opening venue details 学生中心 (d784).",
    "[2026-12-08 11:58:06.000 Asia/Shanghai] Waiting until 12:00:00 (114s).",
    "[2026-12-08 12:00:01.200 Asia/Shanghai] Release signal won through api; the main booking browser is taking over.",
    "[2026-12-08 12:00:01.900 Asia/Shanghai] Clicked date 12月15日 (周一).",
    "[2026-12-08 12:00:02.200 Asia/Shanghai] Target date seat grid finished loading after 300ms.",
    "[2026-12-08 12:00:02.250 Asia/Shanghai] Selected 18:00 场地1 on scan 1/25 (4ms).",
    "[2026-12-08 12:00:03.750 Asia/Shanghai] ConfirmOrder API request #1: method=POST",
    "[2026-12-08 12:00:03.950 Asia/Shanghai] ConfirmOrder API response #1: code=0 msg=操作成功 data=999888"
  ].join("\n");

  const summary = parseRunLog(sample, { exitCode: 0, mode: "live", running: false });
  assert.equal(summary.status, "order_success");
  assert.equal(summary.timing.startLabel, "放场触发刷新");
  assert.equal(summary.timing.venueToOrderMs, 2750);
});

test("parseRunLog distinguishes dry-run pass and captcha pause", () => {
  const dryRun = parseRunLog(
    [
      "[2026-12-07 17:51:23.044 Asia/Shanghai] Opening venue details 南区体育馆 (3f00).",
      "[2026-12-07 17:51:23.792 Asia/Shanghai] Clicked date 12月14日 (周日).",
      "[2026-12-07 17:51:25.135 Asia/Shanghai] Selected 19:00 场地13 on scan 1/25 (4ms).",
      "[2026-12-07 17:51:25.464 Asia/Shanghai] Dry run is enabled; stopping before submit."
    ].join("\n"),
    { exitCode: 0, mode: "dry-run", running: false }
  );
  assert.equal(dryRun.status, "dry_run_success");
  assert.equal(dryRun.headline, "演练通过（未下单）");
  assert.equal(dryRun.timing.venueToOrderMs, 2420);

  const captcha = parseRunLog(
    "[2026-12-07 16:39:12.632 Asia/Shanghai] ConfirmOrder API response #1: code=1003 msg= data=",
    { exitCode: 2, mode: "live", running: false }
  );
  assert.equal(captcha.status, "captcha");
  assert.equal(captcha.headline, "需要人工安全验证");
});

test("parseRunLog tracks live pickup polling, user stop, and pickup hit lock-in speed", () => {
  const pollingLog = [
    "[2026-12-08 14:43:24.808 Asia/Shanghai] Pickup monitor started for 学生中心 · 健身房: dates=2026-12-08, 2026-12-09 | priority slots=18:00-19:00 -> 17:00-18:00",
    "[2026-12-08 14:43:25.218 Asia/Shanghai] [Pickup initial check] 2026-12-08: no selectable seat",
    "[2026-12-08 14:45:10.000 Asia/Shanghai] [Pickup cycle #12] Checked 2026-12-08, 2026-12-09 — no open slot yet."
  ].join("\n");

  const runningSummary = parseRunLog(pollingLog, { mode: "pickup", running: true });
  assert.equal(runningSummary.status, "running");
  assert.equal(runningSummary.headline, "正在候补轮询 · 第 12 轮");

  const stoppedSummary = parseRunLog(`${pollingLog}\n[GUI] 已按你的操作停止当前任务。`, {
    exitCode: 1,
    mode: "pickup",
    running: false,
    stoppedByUser: true
  });
  assert.equal(stoppedSummary.status, "stopped");
  assert.equal(stoppedSummary.headline, "候补轮询已停止");

  const hitLog = [
    pollingLog,
    "[2026-12-08 14:51:38.906 Asia/Shanghai] [PICKUP HIT] Selected 17:00 场地1 on 2026-12-08 (17:00-18:00) during cycle #46! Proceeding to submit...",
    "[2026-12-08 14:51:39.894 Asia/Shanghai] ConfirmOrder API request #1: method=POST",
    "[2026-12-08 14:51:40.043 Asia/Shanghai] ConfirmOrder API response #1: code=0 msg=操作成功 data=1116124991965106176"
  ].join("\n");

  const hitSummary = parseRunLog(hitLog, { exitCode: 0, mode: "pickup", running: false });
  assert.equal(hitSummary.status, "order_success");
  assert.equal(hitSummary.headline, "候补捡漏成功");
  assert.equal(hitSummary.dateLabel, "2026-12-08");
  assert.equal(hitSummary.selection, "17:00 场地1");
  assert.equal(hitSummary.timing.startLabel, "发现退单空位");
  assert.equal(hitSummary.timing.venueToOrderMs, 1137);
});
