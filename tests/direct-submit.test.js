import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "playwright";
import { triggerDirectConfirmOrder } from "../src/direct-submit.js";

test("direct submission waits for stable selected data and calls the official Vue method", async () => {
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();

  try {
    await page.setContent("<main id='booking'></main>");
    await page.evaluate(() => {
      const component = {
        agreeTerms() {
          window.confirmTriggered = (window.confirmTriggered || 0) + 1;
        },
        buyLists: [
          {
            scheduleTime: "21:00-22:00",
            subSitename: "场地7"
          }
        ],
        ischecked: false,
        $children: [],
        $nextTick(callback) {
          queueMicrotask(callback);
        }
      };
      document.querySelector("#booking").__vue__ = component;
      window.bookingComponent = component;
    });

    const result = await triggerDirectConfirmOrder(page, {
      directSubmitStateWaitMs: 300,
      lastSelectedSelection: {
        courtText: "场地7",
        slot: "21:00-22:00"
      }
    });

    assert.equal(result.triggered, true);
    assert.deepEqual(result.spaces, [
      {
        field: "场地7",
        scheduleTime: "21:00-22:00"
      }
    ]);
    assert.equal(await page.evaluate(() => window.confirmTriggered), 1);
    assert.equal(await page.evaluate(() => window.bookingComponent.ischecked), true);
  } finally {
    await browser.close();
  }
});
