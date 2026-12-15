/**
 * Human-pacing helpers.
 *
 * The sports site issues a point-and-click human-verification challenge from
 * ConfirmOrder when its risk score for the session is high. The two strongest
 * non-content signals a script leaks are:
 *
 *   1. Timing that is too *uniform* and too *tight* — every step takes the same
 *      few milliseconds, and the interval from "seat selected" to "order
 *      confirmed" is far below what a human can physically do.
 *   2. Input events that are not trusted — element.click() from page.evaluate
 *      produces isTrusted=false, which any listener can detect.
 *
 * This module only addresses (1) by pacing the flow at human speed. It does not
 * solve, predict, or bypass any challenge.
 */

/**
 * Stable jitter derived from a seed so the same run stays reproducible in tests
 * while different runs (and different call sites) differ in real use.
 */
function seededFraction(seed) {
  const text = String(seed ?? "");
  let hash = 2166136261;

  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }

  // Map to [0, 1) using the lower 24 bits.
  return (hash >>> 8) / 0x1000000;
}

export function humanJitterMs(baseMs, options = {}) {
  const base = Math.max(0, Number(baseMs ?? 0));

  if (!base) {
    return 0;
  }

  const spread = Math.max(0, Number(options.spread ?? 0.35));
  const seed = options.seed ?? Math.random();
  const fraction = seededFraction(seed);

  // spread=0.35 turns base into [base*0.65, base*1.35).
  const factor = 1 - spread / 2 + fraction * spread;
  return Math.round(base * factor);
}

/**
 * A pause meant to imitate reading/aiming between two interface steps.
 * `seed` keeps a given call site stable across retries of the same step.
 */
export function humanPauseMs(config = {}, key = "", options = {}) {
  const pacing = config.humanPacing ?? {};
  const base = Number(options.baseMs ?? pacing.stepDelayMs ?? 0);

  if (!base || pacing.enabled === false) {
    return 0;
  }

  return humanJitterMs(base, {
    seed: `${key}:${options.attempt ?? 1}`,
    spread: Number(options.spread ?? pacing.jitterSpread ?? 0.35)
  });
}

export function humanPacingEnabled(config = {}) {
  return config?.humanPacing?.enabled !== false;
}

/**
 * Guard against submit bursts. A human cannot select a seat and confirm an
 * order within a second, and repeated sub-second submits are exactly what the
 * risk engine scores as automation.
 */
export function submitGapMs(config = {}, elapsedSinceSeatMs = 0) {
  const pacing = config.humanPacing ?? {};

  if (pacing.enabled === false) {
    return 0;
  }

  const minimumGap = Math.max(0, Number(pacing.minSeatToSubmitMs ?? 0));

  if (!minimumGap) {
    return 0;
  }

  return Math.max(0, minimumGap - Math.max(0, Number(elapsedSinceSeatMs ?? 0)));
}

export async function pace(page, config, key, options = {}) {
  const waitMs = humanPauseMs(config, key, options);

  if (waitMs > 0) {
    await page.waitForTimeout(waitMs);
  }

  return waitMs;
}
