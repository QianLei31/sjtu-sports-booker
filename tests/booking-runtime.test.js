import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "playwright";
import {
  analyzeDateProbeResponse,
  clickVisibleDateCandidate,
  firstNewSubmitRejection,
  isSeatGridLoading,
  parseSubmitRejections,
  rejectedSelectionForOutcome,
  targetDateIso
} from "../src/booking-runtime.js";
import { clickVisibleText, dateCandidatesForText, targetClockEpochMs } from "../src/common.js";

test("clickVisibleDateCandidate selects the target tab without waiting", async () => {
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();

  try {
    await page.setContent(`
      <div class="date-strip">
        <div role="tab">06月12日 (周五)</div>
        <div role="tab" onclick="window.clickedDate = this.textContent">06月13日 (周六)</div>
      </div>
    `);

    const startedAt = Date.now();
    const result = await clickVisibleDateCandidate(page, [
      "06月13日",
      "6月13日",
      "2026-06-13"
    ]);

    assert.equal(result.clicked, true);
    assert.equal(await page.evaluate(() => window.clickedDate), "06月13日 (周六)");
    assert.ok(Date.now() - startedAt < 500);
  } finally {
    await browser.close();
  }
});

test("clickVisibleDateCandidate returns immediately when the date is absent", async () => {
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();

  try {
    await page.setContent("<div role='tab'>06月12日 (周五)</div>");
    const startedAt = Date.now();
    const result = await clickVisibleDateCandidate(page, ["06月13日"]);

    assert.equal(result.clicked, false);
    assert.ok(Date.now() - startedAt < 500);
  } finally {
    await browser.close();
  }
});

test("submit rejection parsing ignores stale messages and finds a new court", () => {
  const stale = "场地2 2026-06-14 19:00-20:00 已被预定，请重新选择时段";
  const fresh = "场地8 2026-06-14 19:00-20:00 已被预定，请重新选择时段";
  const text = `${stale} ${fresh}`;

  assert.deepEqual(parseSubmitRejections(text), [stale, fresh]);
  assert.equal(firstNewSubmitRejection(text, [stale]), fresh);
});

test("submit rejection parsing detects the busy-server venue retry message", () => {
  const message = "很抱歉，人太多了，换个场地再试试~~";

  assert.deepEqual(parseSubmitRejections(message), [message]);
  assert.equal(firstNewSubmitRejection(message), message);
});

test("time-level rejection skips every court in the selected slot", () => {
  assert.deepEqual(rejectedSelectionForOutcome(
    "该时间段已有个人预约订单，请勿冲突预定",
    {
      courtText: "场地7",
      slot: "21:00-22:00"
    },
    "reject-time"
  ), {
    courtText: "*",
    slot: "21:00-22:00"
  });
  assert.deepEqual(rejectedSelectionForOutcome(
    "场地7 2026-06-19 21:00-22:00 已被预定，请重新选择时段。",
    {
      courtText: "场地2",
      slot: "21:00-22:00"
    }
  ), {
    courtText: "场地7",
    slot: "21:00-22:00"
  });
});

test("date probe analyzer distinguishes release state from login expiry", () => {
  const waiting = analyzeDateProbeResponse({
    contentType: "application/json",
    data: {
      code: 0,
      data: [
        { date: "2026-06-17", dateId: "old" }
      ]
    },
    redirected: false,
    url: "https://sports.sjtu.edu.cn/manage/fieldDetail/queryFieldReserveSituationIsFull"
  }, "2026-06-18");
  const released = analyzeDateProbeResponse({
    contentType: "application/json",
    data: {
      code: "0",
      data: [
        { date: "2026-06-18", dateId: "new" }
      ]
    },
    redirected: false,
    url: "https://sports.sjtu.edu.cn/manage/fieldDetail/queryFieldReserveSituationIsFull"
  }, "2026-06-18");
  const expired = analyzeDateProbeResponse({
    contentType: "text/html",
    data: null,
    redirected: true,
    url: "https://sports.sjtu.edu.cn/login"
  }, "2026-06-18");

  assert.equal(waiting.targetAvailable, false);
  assert.equal(waiting.expired, false);
  assert.equal(released.targetAvailable, true);
  assert.equal(released.target.dateId, "new");
  assert.equal(expired.expired, true);
});

test("targetDateIso uses local calendar days", () => {
  assert.equal(targetDateIso(7, new Date(2026, 5, 11, 23, 59, 59)), "2026-06-18");
});

test("targetDateIso and targetClockEpochMs honor Asia/Shanghai regardless of OS timezone", () => {
  // 2026-12-08 11:58:00 Asia/Shanghai == 2026-12-08T03:58:00Z (2026-12-07 22:58 EST)
  const shanghaiNoonEve = new Date("2026-12-08T03:58:00Z");
  assert.equal(
    targetDateIso(7, shanghaiNoonEve, { timeZone: "Asia/Shanghai" }),
    "2026-12-15"
  );
  assert.equal(
    targetClockEpochMs("12:00:00", shanghaiNoonEve.getTime(), { timeZone: "Asia/Shanghai" }),
    Date.parse("2026-12-08T04:00:00Z")
  );
});

test("dateCandidatesForText expands ISO dates into SJTU Chinese date labels", () => {
  assert.deepEqual(
    dateCandidatesForText("2026-12-09"),
    ["12月09日", "12月9日", "2026-12-09", "12-09", "12/9"]
  );
  assert.deepEqual(dateCandidatesForText("12月14日"), ["12月14日"]);
  assert.deepEqual(dateCandidatesForText(""), []);
});

test("isSeatGridLoading detects visible Element UI loading overlays", async () => {
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();

  try {
    await page.setContent(`
      <div class="grid">
        <div class="el-loading-mask" style="width:200px;height:100px;">
          <div class="el-loading-spinner">拼命加载中</div>
        </div>
      </div>
    `);
    assert.equal(await isSeatGridLoading(page), true);

    await page.evaluate(() => {
      document.querySelector(".el-loading-mask").classList.add(
        "el-loading-fade-leave-active",
        "el-loading-fade-leave-to"
      );
    });
    assert.equal(await isSeatGridLoading(page), false);

    await page.evaluate(() => {
      const mask = document.querySelector(".el-loading-mask");
      mask.classList.remove("el-loading-fade-leave-active", "el-loading-fade-leave-to");
      mask.style.display = "none";
    });
    assert.equal(await isSeatGridLoading(page), false);
  } finally {
    await browser.close();
  }
});

test("clickVisibleText skips off-viewport carousel items and clicks below-the-fold buttons", async () => {
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 800, height: 600 } });

  try {
    await page.setContent(`
      <p style="position:fixed;left:1500px;top:50px;" onclick="window.clicked='offscreen'">健身房</p>
      <span style="position:fixed;left:100px;top:50px;" onclick="window.clicked='visible'">健身房</span>
      <div style="height:1200px;"></div>
      <button onclick="window.orderClicked=true">立即下单</button>
    `);
    await clickVisibleText(page, "健身房", { exact: true, timeout: 1500 });
    assert.equal(await page.evaluate(() => window.clicked), "visible");

    await clickVisibleText(page, "立即下单", { exact: false, timeout: 1500 });
    assert.equal(await page.evaluate(() => window.orderClicked), true);
  } finally {
    await browser.close();
  }
});
