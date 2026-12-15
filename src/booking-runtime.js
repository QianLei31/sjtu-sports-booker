export async function clickVisibleDateCandidate(page, candidates) {
  return page.evaluate((targetCandidates) => {
    const normalizedCandidates = targetCandidates
      .map((value) => String(value ?? "").replace(/\s+/g, " ").trim())
      .filter(Boolean);
    const visible = (element) => {
      const rect = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      return rect.width > 0 &&
        rect.height > 0 &&
        style.display !== "none" &&
        style.visibility !== "hidden";
    };
    const scoreElement = (element, text, candidate) => {
      let score = 0;

      if (text === candidate) {
        score += 1000;
      } else if (text.startsWith(candidate)) {
        score += 700;
      } else {
        score += 400;
      }

      if (element.matches("[role='tab'], .el-tabs__item")) {
        score += 500;
      }

      score -= Math.min(text.length, 100);
      score += Math.min(element.parentElement ? 20 : 0, 20);
      return score;
    };
    let best = null;

    for (const element of document.querySelectorAll("body *")) {
      if (!(element instanceof HTMLElement) || !visible(element)) {
        continue;
      }

      const text = (element.textContent || "").replace(/\s+/g, " ").trim();

      if (!text || text.length > 40) {
        continue;
      }

      for (const candidate of normalizedCandidates) {
        if (text !== candidate && !text.startsWith(candidate)) {
          continue;
        }

        const score = scoreElement(element, text, candidate);

        if (!best || score > best.score) {
          best = {
            candidate,
            element,
            score,
            text
          };
        }
      }
    }

    if (!best) {
      return {
        clicked: false
      };
    }

    best.element.click();
    return {
      candidate: best.candidate,
      clicked: true,
      text: best.text
    };
  }, candidates);
}

export function parseSubmitRejections(text) {
  const normalized = String(text ?? "").replace(/\s+/g, " ").trim();
  const explicitPattern = /场地\d+\s+20\d{2}-\d{2}-\d{2}\s+\d{2}:00-\d{2}:00\s+已被预定(?:，|,)?请重新选择时段(?:。)?/g;
  const explicit = [...normalized.matchAll(explicitPattern)]
    .map((match) => match[0].trim());
  const overloadPattern = /很抱歉[，,]?\s*人太多了[，,]?\s*换个场地再试试[~～]*/g;
  const overload = [...normalized.matchAll(overloadPattern)]
    .map((match) => match[0].trim());

  if (explicit.length || overload.length) {
    return [...new Set([...explicit, ...overload])];
  }

  if (/已被预定|已被预约|场地预定人数已满|预定人数已满|人数已满|名额已满|已约满|重新选择时段|请重新选择/.test(normalized)) {
    return ["Selected slot was rejected by the server as already booked."];
  }

  return [];
}

export function firstNewSubmitRejection(text, ignoredRejections = []) {
  const ignored = new Set(ignoredRejections);
  return parseSubmitRejections(text).find((reason) => !ignored.has(reason)) ?? "";
}

export function rejectedSelectionForOutcome(
  reason,
  fallbackSelection,
  action = "reject-selection"
) {
  if (action === "reject-time" && fallbackSelection?.slot) {
    return {
      courtText: "*",
      slot: fallbackSelection.slot
    };
  }

  const text = String(reason ?? "");
  const conflictMatch = text.match(
    /该时间段\s*20\d{2}-\d{2}-\d{2}\s+(\d{2}:00-\d{2}:00).*已有个人预约订单/
  );

  if (conflictMatch) {
    return {
      courtText: "*",
      slot: conflictMatch[1]
    };
  }

  const courtMatch = text.match(
    /场地(\d+)\s+20\d{2}-\d{2}-\d{2}\s+(\d{2}:00-\d{2}:00)/
  );

  if (courtMatch) {
    return {
      courtText: `场地${courtMatch[1]}`,
      slot: courtMatch[2]
    };
  }

  return fallbackSelection ?? null;
}

const SHANGHAI_UTC_OFFSET_MS = 8 * 60 * 60 * 1000;

export function targetDateIso(offsetDays, now = new Date(), options = {}) {
  const baseMs = now instanceof Date ? now.getTime() : Number(now);

  if (options?.timeZone === "Asia/Shanghai") {
    const shifted = new Date(baseMs + SHANGHAI_UTC_OFFSET_MS);
    shifted.setUTCDate(shifted.getUTCDate() + Number(offsetDays));
    const yyyy = shifted.getUTCFullYear();
    const mm = String(shifted.getUTCMonth() + 1).padStart(2, "0");
    const dd = String(shifted.getUTCDate()).padStart(2, "0");
    return `${yyyy}-${mm}-${dd}`;
  }

  const date = new Date(baseMs);
  date.setDate(date.getDate() + Number(offsetDays));
  const yyyy = date.getFullYear();
  const mm = String(date.getMonth() + 1).padStart(2, "0");
  const dd = String(date.getDate()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd}`;
}

export async function isSeatGridLoading(page) {
  return page.evaluate(() => {
    const isVisible = (element) => {
      if (!(element instanceof HTMLElement)) {
        return false;
      }

      if (
        element.classList.contains("el-loading-fade-leave-active") ||
        element.classList.contains("el-loading-fade-leave-to")
      ) {
        return false;
      }

      const rect = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      return rect.width > 0 &&
        rect.height > 0 &&
        style.display !== "none" &&
        style.visibility !== "hidden" &&
        Number.parseFloat(style.opacity || "1") > 0;
    };

    const masks = document.querySelectorAll(".el-loading-mask");

    for (const element of masks) {
      if (isVisible(element)) {
        return true;
      }
    }

    return false;
  }).catch(() => false);
}

export function analyzeDateProbeResponse(response, targetDate) {
  const message = String(response?.data?.msg ?? "");
  const expired = String(response?.url ?? "").includes("/login") ||
    Number(response?.data?.code) === 401 ||
    message.includes("登录超时") ||
    message.includes("还未登录");

  if (expired) {
    return {
      expired: true,
      reason: `date probe requires login (${response?.url ?? "unknown URL"})`,
      targetAvailable: false
    };
  }

  if (!String(response?.contentType ?? "").includes("json")) {
    return {
      expired: false,
      reason: `date probe returned ${response?.contentType || "a non-JSON response"}`,
      targetAvailable: false
    };
  }

  if (Number(response?.data?.code) !== 0 || !Array.isArray(response?.data?.data)) {
    return {
      expired: false,
      reason: `date probe returned code=${response?.data?.code ?? "unknown"} msg=${message || "unknown"}`,
      targetAvailable: false
    };
  }

  const dates = response.data.data;
  const target = dates.find((item) => item?.date === targetDate) ?? null;
  return {
    dates: dates.map((item) => item?.date).filter(Boolean),
    expired: false,
    reason: target ? "target date is available" : "target date is not released yet",
    target,
    targetAvailable: Boolean(target)
  };
}
