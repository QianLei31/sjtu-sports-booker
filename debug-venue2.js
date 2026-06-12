import { chromium } from "playwright";
import { loadConfig, log, screenshot, sleep, clickVisibleText } from "./src/common.js";
import { restoreBrowserState } from "./src/storage.js";

const config = await loadConfig();
const browser = await chromium.launch({ headless: true });
const context = await browser.newContext();
await restoreBrowserState(context);
const page = await context.newPage();

await page.goto(config.baseUrl, { waitUntil: "domcontentloaded", timeout: 20000 });
await sleep(2000);

await clickVisibleText(page, config.sportName, { timeout: 5000, exact: false, label: "sport" });
await sleep(500);
await clickVisibleText(page, config.campusName, { timeout: 5000, exact: false, label: "campus" });
await sleep(1000);

// Dump the full HTML structure of the venue card
const cardHTML = await page.evaluate(() => {
  // Find all elements containing the venue name
  const h3 = document.querySelector('h3');
  if (!h3) return "No h3 found";
  
  // Walk up to find the card container
  let el = h3;
  let depth = 0;
  let cardInfo = [];
  while (el && depth < 10) {
    const tag = el.tagName;
    const cls = el.className;
    const id = el.id;
    const listeners = el.getAttribute('onclick');
    const role = el.getAttribute('role');
    cardInfo.push(`${"  ".repeat(depth)}${tag} class="${cls}" id="${id}" role="${role}" onclick="${listeners}"`);
    el = el.parentElement;
    depth++;
  }
  
  // Also check for Vue event bindings, links, buttons
  const venueCards = document.querySelectorAll('.venue-card, .card, [class*="venue"], [class*="card"], [class*="item"]');
  let cardDetails = [];
  venueCards.forEach(card => {
    cardDetails.push(`Card: ${card.tagName} class="${card.className.substring(0,80)}" children=${card.children.length}`);
    // Check for click handlers, links, buttons inside
    const clickables = card.querySelectorAll('a, button, [role="button"], [onclick]');
    clickables.forEach(c => {
      cardDetails.push(`  -> ${c.tagName} href="${c.getAttribute('href')}" onclick="${c.getAttribute('onclick')}" text="${c.textContent.trim().substring(0,40)}"`);
    });
  });
  
  return "H3 ancestry:\n" + cardInfo.join('\n') + "\n\nVenue-like cards:\n" + cardDetails.join('\n');
});

log("Card structure:\n" + cardHTML);

// Also dump all clickable elements in the page
const clickables = await page.evaluate(() => {
  const results = [];
  // Find elements around the 南区体育馆 text
  const h3s = document.querySelectorAll('h3');
  for (const h3 of h3s) {
    if (h3.textContent.includes('南区体育馆')) {
      // Get the full card HTML
      let parent = h3.parentElement;
      while (parent && parent.children.length < 3) parent = parent.parentElement;
      if (parent) {
        results.push("Card outer HTML (first 800):\n" + parent.outerHTML.substring(0, 800));
      }
    }
  }
  return results;
});
clickables.forEach(c => log("\n" + c));

await browser.close();
log("Done.");
