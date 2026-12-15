import assert from "node:assert/strict";
import test from "node:test";
import {
  findMatchingPersonalOrder,
  orderRecords,
  parseLocalOrderTime
} from "../src/order-reconciliation.js";

const expected = {
  attemptStartedAt: new Date(2026, 5, 13, 12, 0, 6).getTime(),
  clockSkewMs: 10000,
  courtText: "场地2",
  slot: "21:00-22:00",
  sportName: "羽毛球",
  targetDate: "2026-06-20",
  venueName: "气膜体育中心"
};

test("finds the exact newly-created personal order", () => {
  const order = findMatchingPersonalOrder({
    code: 0,
    data: {
      records: [
        {
          ordercreatement: "2026-06-13 11:00:00",
          orderstateid: "2",
          pOrderid: "old",
          scDate: "2026-06-20",
          spaceInfo: "羽毛球 场地2 (21:00-22:00)",
          venname: "羽毛球",
          venuename: "气膜体育中心"
        },
        {
          ordercreatement: "2026-06-13 12:00:15",
          cancelOrder: false,
          orderstateid: "2",
          pOrderid: "1051576812293066752",
          scDate: "2026-06-20",
          spaceInfo: "羽毛球 场地2 (21:00-22:00)",
          venname: "羽毛球",
          venuename: "气膜体育中心"
        }
      ]
    }
  }, expected);

  assert.equal(order?.pOrderid, "1051576812293066752");
});

test("ignores canceled orders and mismatched courts, slots, or dates", () => {
  const records = [
    ["canceled", "2", true, "2026-06-20", "场地2 (21:00-22:00)"],
    ["expired", "8", false, "2026-06-20", "场地2 (21:00-22:00)"],
    ["court", "2", false, "2026-06-20", "场地3 (21:00-22:00)"],
    ["slot", "2", false, "2026-06-20", "场地2 (20:00-21:00)"],
    ["date", "2", false, "2026-06-19", "场地2 (21:00-22:00)"]
  ].map(([pOrderid, orderstateid, cancelOrder, scDate, spaceInfo]) => ({
    cancelOrder,
    ordercreatement: "2026-06-13 12:00:15",
    orderstateid,
    pOrderid,
    scDate,
    spaceInfo,
    venname: "羽毛球",
    venuename: "气膜体育中心"
  }));

  assert.equal(findMatchingPersonalOrder({ data: { records } }, expected), null);
});

test("supports known response shapes and local order timestamps", () => {
  assert.equal(orderRecords({ records: [{ id: 1 }] }).length, 1);
  assert.equal(
    parseLocalOrderTime("2026-06-13 12:00:15"),
    new Date(2026, 5, 13, 12, 0, 15).getTime()
  );
  assert.equal(
    parseLocalOrderTime("2026-12-08 12:00:05", { timeZone: "Asia/Shanghai" }),
    Date.parse("2026-12-08T04:00:05Z")
  );
});
