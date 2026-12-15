import assert from "node:assert/strict";
import test from "node:test";
import { createCappedLogWriter, isBrokenPipeError } from "../src/common.js";

test("isBrokenPipeError detects broken stdout pipe errors only", () => {
  assert.equal(isBrokenPipeError({ code: "EPIPE" }), true);
  assert.equal(isBrokenPipeError({ code: "ERR_STREAM_DESTROYED" }), true);
  assert.equal(isBrokenPipeError(new Error("normal failure")), false);
  assert.equal(isBrokenPipeError(null), false);
});

test("createCappedLogWriter stops writing and closes once maxBytes is exceeded", () => {
  const chunks = [];
  let closed = 0;
  const writer = createCappedLogWriter(
    (chunk) => chunks.push(chunk),
    {
      maxBytes: 300,
      onClose: () => {
        closed += 1;
      }
    }
  );

  assert.equal(writer.write("a".repeat(120)), true);
  assert.equal(writer.write("b".repeat(120)), true);
  assert.equal(writer.truncated, false);

  // Next line pushes total past 300 bytes -> capped with a single notice.
  assert.equal(writer.write("c".repeat(120)), false);
  assert.equal(writer.truncated, true);
  assert.equal(closed, 1);

  // Subsequent writes are ignored without repeating the notice or closing again.
  assert.equal(writer.write("d".repeat(10)), false);
  assert.equal(writer.write("e".repeat(10)), false);
  assert.equal(closed, 1);
  assert.equal(chunks.length, 3);
  assert.match(chunks[2], /safety limit; further file logging suppressed/);
});
