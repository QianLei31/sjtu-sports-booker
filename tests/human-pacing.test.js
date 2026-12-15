import assert from "node:assert/strict";
import test from "node:test";
import {
  humanJitterMs,
  humanPacingEnabled,
  humanPauseMs,
  submitGapMs
} from "../src/human-pacing.js";

test("humanJitterMs stays within the configured spread", () => {
  for (let seed = 0; seed < 200; seed += 1) {
    const value = humanJitterMs(1000, { seed, spread: 0.4 });

    assert.ok(value >= 800 && value < 1200, `seed ${seed} produced ${value}`);
  }
});

test("humanJitterMs is deterministic for the same seed and varies across seeds", () => {
  assert.equal(
    humanJitterMs(1000, { seed: "seat-1:1", spread: 0.4 }),
    humanJitterMs(1000, { seed: "seat-1:1", spread: 0.4 })
  );

  const samples = new Set(
    Array.from({ length: 12 }, (_, index) => humanJitterMs(1000, { seed: index, spread: 0.4 }))
  );

  assert.ok(samples.size > 1, "jitter must not be a constant");
});

test("zero base means no delay at all", () => {
  assert.equal(humanJitterMs(0, { seed: 1 }), 0);
  assert.equal(humanPauseMs({ humanPacing: { stepDelayMs: 0 } }, "seat"), 0);
});

test("humanPauseMs respects the enabled switch", () => {
  const config = {
    humanPacing: {
      enabled: false,
      stepDelayMs: 500
    }
  };

  assert.equal(humanPacingEnabled(config), false);
  assert.equal(humanPauseMs(config, "submit"), 0);
  assert.equal(humanPacingEnabled({}), true);
});

test("submitGapMs only covers the remaining human gap", () => {
  const config = {
    humanPacing: {
      minSeatToSubmitMs: 1400
    }
  };

  // Seat was just selected: the full human gap is still owed.
  assert.equal(submitGapMs(config, 0), 1400);

  // Half the human gap already elapsed naturally.
  assert.equal(submitGapMs(config, 700), 700);

  // A slow run already exceeded the gap, so nothing is added.
  assert.equal(submitGapMs(config, 5000), 0);
});

test("pacing can be disabled completely so the gap disappears", () => {
  const config = {
    humanPacing: {
      enabled: false,
      minSeatToSubmitMs: 1400
    }
  };

  assert.equal(submitGapMs(config, 0), 0);
});
