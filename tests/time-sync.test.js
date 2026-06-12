import assert from "node:assert/strict";
import test from "node:test";
import {
  calculateNtpSample,
  readNtpTimestamp
} from "../src/time-sync.js";

test("calculateNtpSample compensates for asymmetric client timestamps", () => {
  const sample = calculateNtpSample(
    1000,
    1060,
    1065,
    1105
  );

  assert.equal(sample.offsetMs, 10);
  assert.equal(sample.roundTripMs, 100);
});

test("readNtpTimestamp converts NTP epoch values to Unix milliseconds", () => {
  const packet = Buffer.alloc(48);
  packet.writeUInt32BE(2208988801, 40);
  packet.writeUInt32BE(0x80000000, 44);

  assert.equal(readNtpTimestamp(packet, 40), 1500);
});
