import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { writeBrowserStateFile } from "../src/storage.js";

test("concurrent browser-state writes always leave valid complete JSON", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "sjtu-booking-state-"));
  const filePath = path.join(directory, "state.json");

  try {
    await Promise.all(
      Array.from({ length: 12 }, (_, index) =>
        writeBrowserStateFile(filePath, {
          cookies: [
            {
              name: "session",
              value: String(index)
            }
          ],
          savedAt: new Date(Date.now() + index).toISOString()
        })
      )
    );
    const state = JSON.parse(await fs.readFile(filePath, "utf8"));

    assert.equal(Array.isArray(state.cookies), true);
    assert.equal(state.cookies.length, 1);
    assert.match(state.cookies[0].value, /^\d+$/);
  } finally {
    await fs.rm(directory, {
      force: true,
      recursive: true
    });
  }
});
