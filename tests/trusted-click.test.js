import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "playwright";
import {
  clickTaggedElement,
  clearClickTags
} from "../src/trusted-click.js";

async function withPage(fn) {
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();

  try {
    return await fn(page);
  } finally {
    await browser.close();
  }
}

test("clickTaggedElement produces a trusted click on the tagged node", async () => {
  await withPage(async (page) => {
    await page.setContent(`
      <div id="a" class="inner-seat">场地1</div>
      <div id="b" class="inner-seat">场地2</div>
      <script>
        window.trusted = [];
        for (const node of document.querySelectorAll(".inner-seat")) {
          node.addEventListener("click", (event) => {
            window.trusted.push({
              id: event.currentTarget.id,
              isTrusted: event.isTrusted
            });
          });
        }
      </script>
    `);

    // Tag only the second cell, exactly like the seat scanner does.
    await page.evaluate(() => {
      document.querySelector("#b").setAttribute("data-booking-target", "seat");
    });

    const result = await clickTaggedElement(page, {});

    assert.equal(result.clicked, true);
    assert.equal(result.trusted, true);
    assert.deepEqual(await page.evaluate(() => window.trusted), [
      { id: "b", isTrusted: true }
    ]);
  });
});

test("clickTaggedElement reports failure when nothing is tagged", async () => {
  await withPage(async (page) => {
    await page.setContent("<div class='inner-seat'>场地1</div>");

    const result = await clickTaggedElement(page, {});

    assert.equal(result.clicked, false);
    assert.equal(result.trusted, false);
  });
});

test("clickTaggedElement falls back to a DOM click when the pointer is blocked", async () => {
  await withPage(async (page) => {
    await page.setContent(`
      <div style="position:relative">
        <div id="target" data-booking-target="seat">场地3</div>
        <div style="position:absolute;inset:0;background:rgba(0,0,0,0.01)"></div>
      </div>
      <script>
        window.domClicks = 0;
        document.querySelector("#target").addEventListener("click", () => {
          window.domClicks += 1;
        });
      </script>
    `);

    const result = await clickTaggedElement(page, { trustedClickTimeoutMs: 300 });

    // The overlay blocks the real pointer, so the DOM fallback runs instead.
    assert.equal(result.clicked, true);
    assert.equal(result.trusted, false);
    assert.equal(await page.evaluate(() => window.domClicks), 1);
  });
});

test("clearClickTags removes every marker", async () => {
  await withPage(async (page) => {
    await page.setContent(`
      <div data-booking-target="seat">a</div>
      <div data-booking-target="seat">b</div>
    `);

    await clearClickTags(page);

    assert.equal(
      await page.evaluate(() => document.querySelectorAll("[data-booking-target]").length),
      0
    );
  });
});
