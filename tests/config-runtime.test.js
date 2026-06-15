import assert from "node:assert/strict";
import test from "node:test";
import {
  createTaskConfigDocument,
  mergeConfigLayers,
  resolveConfiguredDocument
} from "../src/config-runtime.js";

test("mergeConfigLayers preserves nested timeout defaults", () => {
  assert.deepEqual(
    mergeConfigLayers(
      {
        timeouts: {
          actionMs: 8000,
          pageLoadMs: 20000
        }
      },
      {
        timeouts: {
          actionMs: 1000
        }
      }
    ).timeouts,
    {
      actionMs: 1000,
      pageLoadMs: 20000
    }
  );
});

test("legacy task configs keep booking choices but receive current runtime fixes", () => {
  const resolved = resolveConfiguredDocument(
    {
      agreementClickDelayMs: 300,
      directConfirmOrder: true,
      retryDialogCloseWaitMs: 400,
      sportName: "羽毛球"
    },
    {
      agreementClickDelayMs: 300,
      directConfirmOrder: false,
      releaseObserverReloadIntervalMs: 80,
      retryDialogCloseWaitMs: 1200,
      submitPrerequisiteWaitMs: 2500,
      sportName: "乒乓球"
    },
    {
      agreementClickDelayMs: 1000,
      profileDir: ".auth/task-profiles/legacy",
      sportName: "羽毛球",
      taskName: "legacy task",
      venueName: "气膜体育中心"
    }
  );

  assert.equal(resolved.sportName, "羽毛球");
  assert.equal(resolved.venueName, "气膜体育中心");
  assert.equal(resolved.agreementClickDelayMs, 300);
  assert.equal(resolved.directConfirmOrder, false);
  assert.equal(resolved.releaseObserverReloadIntervalMs, 80);
  assert.equal(resolved.retryDialogCloseWaitMs, 1200);
  assert.equal(resolved.submitPrerequisiteWaitMs, 2500);
});

test("versioned task documents contain only per-task booking choices", () => {
  const document = createTaskConfigDocument({
    agreementClickDelayMs: 900,
    campusName: "闵行校区",
    sportName: "羽毛球",
    timeSlotTexts: ["21:00-22:00"]
  }, {
    profileDir: ".auth/task-profiles/new",
    taskName: "new task"
  });

  assert.equal(document.taskConfigVersion, 2);
  assert.equal(document.overrides.sportName, "羽毛球");
  assert.equal(document.overrides.profileDir, ".auth/task-profiles/new");
  assert.equal(Object.hasOwn(document.overrides, "agreementClickDelayMs"), false);
});
