import { chromium } from "playwright";
import { loadConfig, log, screenshot, sleep, resolveFromRoot, clickVisibleText } from "./src/common.js";
import { restoreBrowserState } from "./src/storage.js";

const config = await loadConfig();
const browser = await chromium.launch({ headless: true });
const context = await browser.newContext();
await restoreBrowserState(context);
const page = await context.newPage();

log("Opening homepage...");
await page.goto(config.baseUrl, { waitUntil: "domcontentloaded", timeout: 20000 });
await sleep(2000);
await screenshot(page, "debug-01-homepage");

log("Clicking sport: " + config.sportName);
await clickVisibleText(page, config.sportName, { timeout: 5000, exact: false, label: "sport" });
await sleep(500);

log("Clicking campus: " + config.campusName);
await clickVisibleText(page, config.campusName, { timeout: 5000, exact: false, label: "campus" });
await sleep(1000);
await screenshot(page, "debug-02-venue-list");

// Capture all text elements containing the venue name
const matches = await page.getByText(config.venueName, { exact: false }).all();
log(`Found ${matches.length} elements containing "${config.venueName}":`);
for (let i = 0; i < matches.length; i++) {
  const el = matches[i];
  const tag = await el.evaluate(e => e.tagName + " | class=" + e.className.substring(0,60) + " | text=" + e.textContent.trim().substring(0, 80));
  const box = await el.boundingBox();
  log(`  [${i}] ${tag}  box: ${box ? JSON.stringify({x:Math.round(box.x),y:Math.round(box.y),w:Math.round(box.width),h:Math.round(box.height)}) : 'null'}`);
}

// Try clicking the venue
log("Clicking venue: " + config.venueName);
try {
  await clickVisibleText(page, config.venueName, { timeout: 5000, exact: false, label: "venue" });
} catch (e) {
  log("Click failed: " + e.message);
}
await sleep(3000);
await screenshot(page, "debug-03-after-venue-click");

// Check current URL and page content
const url = page.url();
log("Current URL: " + url);

// Look for date-related elements
const dateInfo = await page.evaluate(() => {
  const results = [];
  // Look for date pickers, calendar elements, etc.
  const selectors = ['.date', '.calendar', '.day', '[class*="date"]', '[class*="day"]', '[class*="time"]', 
                     '.leftUl', '.leftUl li', '.topsiteStyle', '.inner-seat', '.unselected-seat',
                     'table', '.el-', '[class*="picker"]'];
  for (const sel of selectors) {
    try {
      const els = document.querySelectorAll(sel);
      if (els.length > 0) {
        results.push(sel + " -> " + els.length + " elements");
        if (els.length <= 5) {
          els.forEach(el => results.push("  " + el.tagName + ": " + el.textContent.trim().substring(0, 100)));
        }
      }
    } catch(e) {}
  }
  // Also check all links
  const links = document.querySelectorAll('a');
  const navLinks = [];
  links.forEach(a => {
    const text = a.textContent.trim();
    if (text.length > 0 && text.length < 50) navLinks.push(text);
  });
  if (navLinks.length > 0) results.push("Links: " + navLinks.join(' | '));
  
  // Get body text summary
  results.push("Body text (500): " + document.body.innerText.substring(0, 500));
  return results;
});
log("Page analysis:");
dateInfo.forEach(d => log("  " + d));

await browser.close();
log("Done.");
