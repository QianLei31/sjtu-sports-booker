export class ConfirmOrderTracker {
  constructor() {
    this.activeAttempt = null;
    this.attemptSequence = 0;
    this.requestAttempts = new WeakMap();
  }

  begin(selection = null) {
    if (this.activeAttempt && !this.activeAttempt.settled) {
      throw new Error(
        `ConfirmOrder attempt ${this.activeAttempt.id} is still pending.`
      );
    }

    let resolveResponse;
    const responsePromise = new Promise((resolve) => {
      resolveResponse = resolve;
    });
    const attempt = {
      id: ++this.attemptSequence,
      request: null,
      responsePromise,
      resolveResponse,
      selection,
      settled: false,
      startedAt: Date.now()
    };
    this.activeAttempt = attempt;
    return attempt;
  }

  attachRequest(request) {
    const attempt = this.activeAttempt;

    if (!attempt || attempt.settled || attempt.request) {
      return null;
    }

    attempt.request = request;
    this.requestAttempts.set(request, attempt);
    return attempt;
  }

  resolveResponse(request, result) {
    const attempt = this.requestAttempts.get(request);

    if (!attempt || attempt.settled) {
      return null;
    }

    attempt.result = result;
    attempt.settled = true;
    attempt.resolveResponse(result);

    if (this.activeAttempt === attempt) {
      this.activeAttempt = null;
    }

    return attempt;
  }

  markRequestFailed(request, failure) {
    const attempt = this.requestAttempts.get(request);

    if (!attempt || attempt.settled) {
      return null;
    }

    attempt.requestFailure = String(failure ?? "request failed");
    attempt.requestFailedAt = Date.now();
    return attempt;
  }

  abandon(attempt) {
    if (!attempt || attempt.settled) {
      return;
    }

    attempt.settled = true;
    attempt.resolveResponse(null);

    if (this.activeAttempt === attempt) {
      this.activeAttempt = null;
    }
  }
}

export function classifyConfirmOrderResponse(result) {
  const code = result?.code;
  const numericCode = Number(code);
  const message = String(result?.msg ?? "");

  if (numericCode === 0) {
    return {
      action: "success",
      reason: `ConfirmOrder API returned code=0${result?.data ? ` order=${result.data}` : ""}.`
    };
  }

  // 1002 is the legacy slider captcha; 1003 is the point-and-click Chinese
  // character challenge. Both are human verification gates: retrying them is
  // what escalates the site's risk score, so they must never be retried
  // automatically.
  if (numericCode === 1002 || numericCode === 1003) {
    return {
      action: "captcha",
      reason: `ConfirmOrder API requires human verification: ` +
        `${message || `code=${numericCode}`}.`
    };
  }

  if (/人机验证|人机检测|安全验证|请依次点击|请完成验证/.test(message)) {
    return {
      action: "captcha",
      reason: `ConfirmOrder API requires human verification: ` +
        `code=${code ?? "unknown"} msg=${message}.`
    };
  }

  if (
    numericCode === 401 ||
    message.includes("登录超时") ||
    message.includes("还未登录")
  ) {
    return {
      action: "auth",
      reason: `ConfirmOrder API requires login: code=${code ?? "unknown"} msg=${message || "unknown"}.`
    };
  }

  if (/操作过于频繁|休息一会儿|请求过于频繁/.test(message)) {
    return {
      action: "rate-limit",
      reason: `ConfirmOrder API rate-limited the request: code=${code ?? "unknown"} msg=${message}.`
    };
  }

  if (/非法请求/.test(message)) {
    return {
      action: "retry-same",
      reason: `ConfirmOrder API returned code=${code ?? "unknown"} msg=${message}.`
    };
  }

  if (/已有个人预约订单|冲突预定/.test(message)) {
    return {
      action: "reject-time",
      reason: `ConfirmOrder API returned code=${code ?? "unknown"} msg=${message}.`
    };
  }

  if (/场地\d+.*已被预定|已被预约|场地预定人数已满|预定人数已满|人数已满|名额已满|已约满|余位不足|换个场地再试试|人太多/.test(message)) {
    return {
      action: "reject-selection",
      reason: `ConfirmOrder API returned code=${code ?? "unknown"} msg=${message}.`
    };
  }

  if (numericCode >= 500 || !Number.isFinite(numericCode)) {
    return {
      action: "retry-same",
      reason: `ConfirmOrder API returned a transient result: code=${code ?? "unknown"} msg=${message || "unknown"}.`
    };
  }

  return {
    action: "fatal",
    reason: `ConfirmOrder API returned code=${code ?? "unknown"} msg=${message || "unknown"}.`
  };
}
