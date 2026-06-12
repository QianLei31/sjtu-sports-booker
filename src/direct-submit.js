export async function triggerDirectConfirmOrder(page, config) {
  const stateWaitMs = Math.max(40, Number(config.directSubmitStateWaitMs ?? 500));
  const deadline = Date.now() + stateWaitMs;
  let stableSignature = "";
  let latest = {
    reason: "booking Vue component was not found",
    triggered: false
  };

  while (Date.now() <= deadline) {
    latest = await page.evaluate(async ({ expectedSelection, stableSignature }) => {
      const roots = [];
      const seen = new Set();

      for (const element of document.querySelectorAll("*")) {
        if (element.__vue__ && !seen.has(element.__vue__)) {
          roots.push(element.__vue__);
          seen.add(element.__vue__);
        }
      }

      const queue = [...roots];
      let booking = null;

      while (queue.length) {
        const component = queue.shift();

        if (
          typeof component?.agreeTerms === "function" &&
          Array.isArray(component?.buyLists) &&
          component.buyLists.length
        ) {
          booking = component;
          break;
        }

        for (const child of component?.$children ?? []) {
          if (!seen.has(child)) {
            seen.add(child);
            queue.push(child);
          }
        }
      }

      if (!booking) {
        return {
          reason: "booking Vue component or selected buyLists is not ready",
          triggered: false
        };
      }

      booking.ischecked = true;

      if (typeof booking.$nextTick === "function") {
        await new Promise((resolve) => booking.$nextTick(resolve));
      }

      const spaces = booking.buyLists.map((item) => ({
        field: item.subSitename ?? item.fieldName ?? "",
        scheduleTime: item.scheduleTime ?? ""
      }));
      const expectedSlot = String(expectedSelection?.slot ?? "");
      const expectedCourt = String(expectedSelection?.courtText ?? "");
      const slotMatches = !expectedSlot || spaces.some((space) =>
        String(space.scheduleTime).includes(expectedSlot) ||
        expectedSlot.startsWith(String(space.scheduleTime))
      );
      const courtMatches = !expectedCourt || spaces.some((space) =>
        String(space.field) === expectedCourt ||
        String(space.field).includes(expectedCourt) ||
        expectedCourt.includes(String(space.field))
      );
      const signature = JSON.stringify(spaces);

      if (!slotMatches || !courtMatches) {
        return {
          reason: `selected buyLists does not match ${expectedSlot} ${expectedCourt}`.trim(),
          signature,
          triggered: false
        };
      }

      if (signature !== stableSignature) {
        return {
          reason: "selected buyLists is waiting for one stable Vue tick",
          signature,
          triggered: false
        };
      }

      await Promise.resolve(booking.agreeTerms());

      return {
        signature,
        spaces,
        triggered: true
      };
    }, {
      expectedSelection: config.lastSelectedSelection,
      stableSignature
    }).catch((error) => ({
      reason: error.message,
      triggered: false
    }));

    if (latest.triggered) {
      return latest;
    }

    stableSignature = latest.signature || stableSignature;

    if (Date.now() < deadline) {
      await page.waitForTimeout(20);
    }
  }

  return latest;
}
