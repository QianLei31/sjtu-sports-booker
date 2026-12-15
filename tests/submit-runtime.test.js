import assert from "node:assert/strict";
import test from "node:test";
import {
  classifyConfirmOrderResponse,
  ConfirmOrderTracker
} from "../src/submit-runtime.js";

test("ConfirmOrderTracker binds a response to the exact request object", async () => {
  const tracker = new ConfirmOrderTracker();
  const request = {};
  const attempt = tracker.begin({
    courtText: "场地7",
    slot: "21:00-22:00"
  });

  assert.equal(tracker.attachRequest(request), attempt);
  assert.equal(
    tracker.resolveResponse(request, {
      code: 500,
      msg: "场地7 2026-06-19 21:00-22:00 已被预定，请重新选择时段。"
    }),
    attempt
  );
  assert.equal((await attempt.responsePromise).code, 500);
});

test("late responses from an abandoned attempt cannot settle a new attempt", () => {
  const tracker = new ConfirmOrderTracker();
  const oldRequest = {};
  const oldAttempt = tracker.begin();
  tracker.attachRequest(oldRequest);
  tracker.abandon(oldAttempt);

  const newAttempt = tracker.begin();
  assert.equal(tracker.resolveResponse(oldRequest, { code: 0 }), null);
  assert.equal(tracker.activeAttempt, newAttempt);
});

test("request failures remain reconcilable instead of settling the attempt", () => {
  const tracker = new ConfirmOrderTracker();
  const request = {};
  const attempt = tracker.begin();
  tracker.attachRequest(request);

  assert.equal(tracker.markRequestFailed(request, "net::ERR_ABORTED"), attempt);
  assert.equal(attempt.requestFailure, "net::ERR_ABORTED");
  assert.equal(attempt.settled, false);
  assert.equal(tracker.activeAttempt, attempt);
});

test("ConfirmOrder response classification separates retry and rejection scopes", () => {
  assert.equal(classifyConfirmOrderResponse({
    code: 500,
    msg: "非法请求"
  }).action, "retry-same");
  assert.equal(classifyConfirmOrderResponse({
    code: 500,
    msg: "您的操作过于频繁，请在休息一会儿后，再次尝试。"
  }).action, "rate-limit");
  assert.equal(classifyConfirmOrderResponse({
    code: 500,
    msg: "场地7 2026-06-19 21:00-22:00 已被预定，请重新选择时段。"
  }).action, "reject-selection");
  assert.equal(classifyConfirmOrderResponse({
    code: 301,
    msg: "该时间段已有个人预约订单，请勿冲突预定"
  }).action, "reject-time");
  assert.equal(classifyConfirmOrderResponse({
    code: 0,
    data: "order-id",
    msg: "操作成功"
  }).action, "success");
  assert.equal(classifyConfirmOrderResponse({
    code: "0",
    data: "order-id",
    msg: "操作成功"
  }).action, "success");
});

test("both human-verification codes are treated as captcha, never retried", () => {
  for (const code of [1002, 1003, "1002", "1003"]) {
    const classification = classifyConfirmOrderResponse({
      code,
      msg: "请完成安全验证"
    });

    assert.equal(classification.action, "captcha", `code=${code} must be captcha`);
  }

  // A challenge announced only in the message body must also stop the run.
  assert.equal(classifyConfirmOrderResponse({
    code: 500,
    msg: "请完成安全验证，请依次点击：天、地"
  }).action, "captcha");

  // 1003 must not fall through to the generic transient server retry.
  assert.notEqual(classifyConfirmOrderResponse({
    code: 1003,
    msg: ""
  }).action, "retry-same");
});

test("gym capacity full code=888 switches to backup slot instead of transient retry", () => {
  const classified = classifyConfirmOrderResponse({
    code: 888,
    msg: "场地预定人数已满"
  });
  assert.equal(classified.action, "reject-selection");
});
