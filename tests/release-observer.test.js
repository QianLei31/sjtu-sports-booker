import assert from "node:assert/strict";
import http from "node:http";
import test from "node:test";
import { chromium } from "playwright";
import {
  createReleaseObserver,
  probeReleaseWithObserver
} from "../src/release-observer.js";

test("observer browser refreshes independently without touching the main page", async () => {
  let pageLoads = 0;
  const server = http.createServer((request, response) => {
    pageLoads += 1;
    const targetDate = pageLoads >= 4
      ? "<button role='tab'>06月19日</button>"
      : "<button role='tab'>06月18日</button>";
    response.writeHead(200, {
      "Content-Type": "text/html; charset=utf-8"
    });
    response.end(`
      <!doctype html>
      <html>
        <body>
          <script>window.loadId = ${pageLoads};</script>
          <ul class="leftUl"><li>21:00</li></ul>
          <div class="inner-seat unselected-seat"></div>
          ${targetDate}
        </body>
      </html>
    `);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const url = `http://127.0.0.1:${address.port}/venue`;
  const mainBrowser = await chromium.launch({ headless: true });
  const mainContext = await mainBrowser.newContext();
  const mainPage = await mainContext.newPage();
  await mainPage.goto(url);
  await mainPage.evaluate(() => sessionStorage.setItem("token", "test-token"));
  const observer = await createReleaseObserver(mainPage, {
    blockSportsImages: true,
    dateText: "06月19日",
    headless: true,
    preReleaseVenueLoadMs: 1000,
    releaseExactPageProbeEnabled: true,
    releaseGridWaitMs: 500,
    releaseObserverPageWaitMs: 100,
    releaseObserverReloadIntervalMs: 0,
    releaseObserverTimeoutMs: 5000,
    releaseReloadTimeoutMs: 1000,
    releaseReloadWaitUntil: "domcontentloaded",
    releaseTime: "00:00:00"
  });

  try {
    const result = await probeReleaseWithObserver(
      observer.page,
      {
        dateText: "06月19日",
        releaseGridWaitMs: 500,
        releaseObserverPageWaitMs: 100,
        releaseObserverReloadIntervalMs: 0,
        releaseObserverTimeoutMs: 5000,
        releaseReloadTimeoutMs: 1000,
        releaseReloadWaitUntil: "domcontentloaded",
        releaseTime: "00:00:00"
      },
      0,
      {}
    );

    assert.equal(result.source, "observer");
    assert.equal(result.attempts, 2);
    assert.equal(await mainPage.evaluate(() => window.loadId), 1);
  } finally {
    await observer.browser.close();
    await mainBrowser.close();
    await new Promise((resolve) => server.close(resolve));
  }
});
