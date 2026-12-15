/**
 * Real (trusted) pointer clicks.
 *
 * Clicking through page.evaluate -> element.click() produces an event with
 * isTrusted=false and no pointer trail. Those clicks are trivially detectable
 * and are a strong automation signal on the sports site. Playwright's
 * locator.click() dispatches genuine input events through the browser, so we
 * let the scanning code tag the exact element it chose and then click that
 * element with the real mouse.
 */

export const CLICK_MARKER_ATTR = "data-booking-target";

export function visibilitySource() {
  return `function (element) {
    if (!(element instanceof HTMLElement)) {
      return false;
    }

    const rect = element.getBoundingClientRect();
    const style = getComputedStyle(element);

    return rect.width > 0 &&
      rect.height > 0 &&
      style.display !== "none" &&
      style.visibility !== "hidden" &&
      Number.parseFloat(style.opacity || "1") > 0;
  }`;
}

/**
 * Click the element tagged with CLICK_MARKER_ATTR using real pointer input.
 * Falls back to a DOM click only when the trusted click cannot land, so the
 * booking still works if the element is covered by a transient overlay.
 */
export async function clickTaggedElement(page, config = {}, options = {}) {
  const marker = options.marker ?? CLICK_MARKER_ATTR;
  const locator = page.locator(`[${marker}]`).first();
  const count = await locator.count().catch(() => 0);

  if (!count) {
    return { clicked: false, trusted: false };
  }

  try {
    await locator.click({
      timeout: Math.max(500, Number(config.trustedClickTimeoutMs ?? 2500))
    });
    return { clicked: true, trusted: true };
  } catch {
    const fallback = await page.evaluate((attr) => {
      const target = document.querySelector(`[${attr}]`);

      if (!(target instanceof HTMLElement)) {
        return false;
      }

      target.click();
      return true;
    }, marker).catch(() => false);

    return { clicked: Boolean(fallback), trusted: false };
  }
}

export async function clearClickTags(page, options = {}) {
  const marker = options.marker ?? CLICK_MARKER_ATTR;

  await page.evaluate((attr) => {
    for (const element of document.querySelectorAll(`[${attr}]`)) {
      element.removeAttribute(attr);
    }
  }, marker).catch(() => {});
}
