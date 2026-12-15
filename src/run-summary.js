const SHANGHAI_UTC_OFFSET_MS = 8 * 60 * 60 * 1000;

const TIMESTAMP_PATTERN =
  /^\[(\d{4})[-/](\d{1,2})[-/](\d{1,2})\s+(\d{1,2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?(?:\s+Asia\/Shanghai)?\]\s*(.*)$/;

export function parseLogLine(line) {
  const match = TIMESTAMP_PATTERN.exec(String(line ?? "").trim());

  if (!match) {
    return null;
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  const ms = Number(String(match[7] ?? "0").padEnd(3, "0"));
  const epochMs = Date.UTC(year, month - 1, day, hour, minute, second, ms) - SHANGHAI_UTC_OFFSET_MS;
  const pad2 = (value) => String(value).padStart(2, "0");
  const pad3 = (value) => String(value).padStart(3, "0");

  return {
    clock: `${pad2(hour)}:${pad2(minute)}:${pad2(second)}.${pad3(ms)}`,
    date: `${year}-${pad2(month)}-${pad2(day)}`,
    epochMs,
    text: match[8] ?? ""
  };
}

function friendlyFailureMessage(rawError) {
  const text = String(rawError ?? "").trim();

  if (!text) {
    return "执行失败，请展开详细日志查看原因";
  }

  if (/Could not find any configured time slot|Target date did not become selectable/i.test(text)) {
    return "目标时段暂无可选场地（可能已约满或未开放）";
  }

  if (/操作过于频繁|rate-limit/i.test(text)) {
    return "触发官网频控，请稍后再试";
  }

  if (/Target date is not visible|Could not select the target date/i.test(text)) {
    return "未找到目标日期，请检查放场时间或预约天数";
  }

  if (/Login|登录|captcha|验证码/i.test(text)) {
    return "登录态失效或需要人工验证，请先刷新登录态";
  }

  if (/All selectable cells were exhausted/i.test(text)) {
    return "目标时段所有场地均已被抢完";
  }

  if (/Page crashed|Target crashed/i.test(text)) {
    return "浏览器页面异常崩溃，请重试";
  }

  return text.length > 90 ? `${text.slice(0, 90)}...` : text;
}

function buildSteps(anchors) {
  const rawSteps = [];
  const pushStep = (key, label, startMs, endMs, note = "") => {
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs < startMs) {
      return;
    }

    rawSteps.push({
      durationMs: Math.round(endMs - startMs),
      key,
      label,
      note
    });
  };

  const startMs = anchors.bookingStartMs;

  if (!Number.isFinite(startMs)) {
    return [];
  }

  if (Number.isFinite(anchors.dateClickedMs)) {
    pushStep(
      "enter-venue",
      anchors.usedPostReleaseStart ? "放场后刷新 → 点选日期" : "进入场馆 → 点选日期",
      startMs,
      anchors.dateClickedMs
    );

    if (Number.isFinite(anchors.gridReadyMs) && anchors.gridReadyMs >= anchors.dateClickedMs) {
      pushStep("grid-load", "加载目标日期余位", anchors.dateClickedMs, anchors.gridReadyMs);
      if (Number.isFinite(anchors.seatSelectedMs) && anchors.seatSelectedMs >= anchors.gridReadyMs) {
        pushStep("select-seat", "扫描并选中场地", anchors.gridReadyMs, anchors.seatSelectedMs);
      }
    } else if (Number.isFinite(anchors.seatSelectedMs) && anchors.seatSelectedMs >= anchors.dateClickedMs) {
      pushStep("select-seat", "加载余位并选中场地", anchors.dateClickedMs, anchors.seatSelectedMs);
    }
  } else if (Number.isFinite(anchors.seatSelectedMs) && anchors.seatSelectedMs > startMs) {
    pushStep("select-seat", "进入场馆 → 选中场地", startMs, anchors.seatSelectedMs);
  }

  const afterSeatMs = anchors.seatSelectedMs;

  if (Number.isFinite(afterSeatMs)) {
    const confirmStartMs = anchors.confirmRequestedMs ?? anchors.dialogSubmitClickedMs;
    const endMs = anchors.orderConfirmedMs ?? anchors.captchaAtMs ?? anchors.dryRunFinishedMs;

    if (Number.isFinite(confirmStartMs) && confirmStartMs >= afterSeatMs) {
      pushStep(
        "prepare-submit",
        "选座 → 勾选须知并提交",
        afterSeatMs,
        confirmStartMs,
        anchors.pacingHoldMs ? `含拟人节奏等待 ${(anchors.pacingHoldMs / 1000).toFixed(2)}s` : ""
      );

      if (Number.isFinite(endMs) && endMs >= confirmStartMs) {
        pushStep(
          "server-confirm",
          anchors.orderConfirmedMs
            ? "提交订单 → 官网确认成功"
            : (anchors.captchaAtMs ? "提交订单 → 触发安全验证" : "提交完成"),
          confirmStartMs,
          endMs
        );
      }
    } else if (Number.isFinite(anchors.dryRunFinishedMs) && anchors.dryRunFinishedMs >= afterSeatMs) {
      pushStep("dry-run-finish", "演练校验完成", afterSeatMs, anchors.dryRunFinishedMs);
    }
  }

  const total = rawSteps.reduce((sum, step) => sum + step.durationMs, 0);
  return rawSteps.map((step) => ({
    ...step,
    percent: total > 0 ? Math.max(2, Math.round((step.durationMs / total) * 100)) : 0
  }));
}

export function parseRunLog(output, options = {}) {
  const mode = String(options.mode ?? "");
  const running = Boolean(options.running);
  const stoppedByUser = Boolean(options.stoppedByUser);
  const exitCode = options.exitCode ?? null;
  const lines = String(output ?? "").split(/\r?\n/);

  let venueName = "";
  let sportName = "";
  let dateLabel = "";
  let selectedSlot = "";
  let selectedCourt = "";
  let orderId = "";
  let failedMessage = "";
  let isPickup = mode === "pickup";
  let isPostReleaseFallback = false;
  let pickupDatesText = "";
  let pickupSlotsText = "";
  let pickupCycles = 0;
  let pickupHitCycle = 0;
  let sawPickupExhausted = false;
  let sawUserStopped = stoppedByUser;
  let sawDryRunDone = false;
  let sawCaptcha = false;
  let sawOrderConfirmed = false;
  let sawLoginSaved = false;
  let sawTaskRegistered = false;
  let sawTaskRemoved = false;
  let currentStage = running ? "正在启动浏览器..." : "";

  const anchors = {
    bookingStartClock: "",
    bookingStartLabel: "进入场馆页",
    bookingStartMs: Number.NaN,
    captchaAtMs: Number.NaN,
    confirmRequestedMs: Number.NaN,
    dateClickedMs: Number.NaN,
    dialogSubmitClickedMs: Number.NaN,
    dryRunFinishedMs: Number.NaN,
    firstEventMs: Number.NaN,
    gridReadyMs: Number.NaN,
    lastEventMs: Number.NaN,
    orderConfirmedClock: "",
    orderConfirmedMs: Number.NaN,
    pacingHoldMs: 0,
    seatSelectedMs: Number.NaN,
    startedAtText: "",
    usedPostReleaseStart: false
  };

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();

    if (!trimmed) {
      continue;
    }

    if (/Registered task\s+'/i.test(trimmed)) {
      sawTaskRegistered = true;
    }

    if (/Removed task|Unregistered/i.test(trimmed)) {
      sawTaskRemoved = true;
    }

    const parsed = parseLogLine(trimmed);
    const text = parsed ? parsed.text : trimmed;
    const epochMs = parsed ? parsed.epochMs : Number.NaN;

    if (parsed) {
      if (!Number.isFinite(anchors.firstEventMs)) {
        anchors.firstEventMs = epochMs;
        anchors.startedAtText = `${parsed.date} ${parsed.clock.slice(0, 8)}`;
      }
      anchors.lastEventMs = epochMs;
    }

    if (/Opening https:\/\/sports\.sjtu\.edu\.cn/i.test(text)) {
      currentStage = "正在打开场馆预约系统...";
    } else if (/Opening SJTU SSO authorize flow|Checking sports login state/i.test(text)) {
      currentStage = "正在校验 / 刷新登录态...";
    } else if (/Login profile is saved|Already logged in|Sports session refreshed/i.test(text)) {
      sawLoginSaved = true;
    } else if (/Waiting until\s+(\d{2}:\d{2}:\d{2})/i.test(text)) {
      const m = /Waiting until\s+(\d{2}:\d{2}:\d{2})/i.exec(text);
      currentStage = `已预载场馆页，等待 ${m?.[1] ?? "12:00:00"} 放场...`;
    } else if (/Polling release API/i.test(text)) {
      currentStage = "正在检测放场日期...";
    }

    const resolveMatch = /^Resolving\s+(.+?)\s+in\s+.+?\s+directly through the venue API/i.exec(text);
    if (resolveMatch) {
      sportName = resolveMatch[1].trim();
    }

    const sportClickMatch = /^Clicked sport\s+(.+?)\.?$/i.exec(text);
    if (sportClickMatch && !sportName) {
      sportName = sportClickMatch[1].trim();
    }

    const venueMatch = /^Opening venue details\s+(.+?)\s+\(/i.exec(text);
    if (venueMatch) {
      venueName = venueMatch[1].trim();
      currentStage = `已进入 ${venueName}，正在加载日期...`;
      if (!anchors.usedPostReleaseStart && Number.isFinite(epochMs)) {
        anchors.bookingStartMs = epochMs;
        anchors.bookingStartClock = parsed.clock;
        anchors.bookingStartLabel = "进入场馆页";
      }
    }

    if (/^Release signal won through|^Hydrating the main venue page after release \(1\//i.test(text)) {
      if (Number.isFinite(epochMs) && !anchors.usedPostReleaseStart) {
        anchors.usedPostReleaseStart = true;
        anchors.bookingStartMs = epochMs;
        anchors.bookingStartClock = parsed.clock;
        anchors.bookingStartLabel = "放场触发刷新";
        anchors.dateClickedMs = Number.NaN;
        anchors.gridReadyMs = Number.NaN;
        anchors.seatSelectedMs = Number.NaN;
      }
      currentStage = "已放场，正在刷新目标日期...";
    }

    if (/^\[GUI\]\s*已按你的操作停止当前任务/.test(trimmed)) {
      sawUserStopped = true;
    }

    if (/sleeping quietly for \d+s until \+\d+m unpaid-drop window/i.test(text)) {
      isPickup = true;
      isPostReleaseFallback = true;
      currentStage = "首发满员，正在安静等待 +15m 未付回流窗口开启...";
    } else if (/entering\s+\d+m\s+post-release unpaid-drop pickup mode/i.test(text)) {
      isPickup = true;
      isPostReleaseFallback = true;
      currentStage = "已进入 +15m 未付回流高频补抢窗口...";
    }

    const pickupStartMatch = /^Pickup monitor started for\s+(.+?)\s+·\s+(.+?):\s+dates=(.+?)\s+\|\s+priority slots=(.+)$/i.exec(text);
    if (pickupStartMatch) {
      isPickup = true;
      venueName = pickupStartMatch[1].trim();
      sportName = pickupStartMatch[2].trim();
      pickupDatesText = pickupStartMatch[3].trim();
      pickupSlotsText = pickupStartMatch[4].trim();
      dateLabel = pickupDatesText;
      currentStage = `正在候补盯盘：${pickupDatesText}（${pickupSlotsText}）...`;
    }

    const pickupCycleMatch = /^\[Pickup (?:cycle|heartbeat) #(\d+)\]/i.exec(text);
    if (pickupCycleMatch) {
      isPickup = true;
      pickupCycles = Math.max(pickupCycles, Number(pickupCycleMatch[1]));
      currentStage = `已完成第 ${pickupCycles} 轮空位巡检（${pickupDatesText || "目标日期"} · ${pickupSlotsText || "目标时段"}），暂无退单，持续监测中...`;
    } else if (/^\[Pickup initial check\]/i.test(text)) {
      isPickup = true;
      pickupCycles = Math.max(pickupCycles, 1);
      currentStage = `首轮余位扫描完成（${pickupDatesText || "目标日期"} 暂满员），每 ~5 秒无刷新轮询中...`;
    }

    if (/^All monitored date\/slot windows have passed or are already booked/i.test(text)) {
      isPickup = true;
      sawPickupExhausted = true;
    }

    const pickupHitMatch = /^\[PICKUP HIT\] Selected\s+(\d{2}:\d{2})\s+(.+?)\s+on\s+([^\s]+)\s+\((.+?)\)\s+during cycle #(\d+)/i.exec(text);
    if (pickupHitMatch) {
      isPickup = true;
      selectedSlot = pickupHitMatch[1];
      selectedCourt = pickupHitMatch[2].trim();
      dateLabel = pickupHitMatch[3].trim();
      pickupHitCycle = Number(pickupHitMatch[5]);
      pickupCycles = Math.max(pickupCycles, pickupHitCycle);
      if (Number.isFinite(epochMs)) {
        anchors.usedPostReleaseStart = true;
        anchors.bookingStartMs = epochMs;
        anchors.bookingStartClock = parsed.clock;
        anchors.bookingStartLabel = "发现退单空位";
        anchors.dateClickedMs = Number.NaN;
        anchors.gridReadyMs = Number.NaN;
        anchors.seatSelectedMs = epochMs;
      }
      currentStage = `第 ${pickupHitCycle} 轮发现空位（${dateLabel} ${selectedSlot} ${selectedCourt}），正在闪电锁单...`;
    }

    const dateMatch = /^Clicked date\s+(.+?)\.?$/i.exec(text);
    if (dateMatch) {
      if (!isPickup || !pickupHitCycle) {
        dateLabel = dateMatch[1].trim();
      }
      if (!Number.isFinite(anchors.dateClickedMs) && Number.isFinite(epochMs)) {
        anchors.dateClickedMs = epochMs;
      }
      if (!isPickup) {
        currentStage = `已选日期 ${dateLabel}，正在加载余位...`;
      }
    }

    const gridReadyMatch = /^Target date seat grid finished loading after\s+(\d+)ms/i.exec(text);
    if (gridReadyMatch && !Number.isFinite(anchors.gridReadyMs) && Number.isFinite(epochMs)) {
      anchors.gridReadyMs = epochMs;
      currentStage = "余位加载完成，正在选座...";
    }

    const seatMatch = /^Selected\s+(\d{2}:\d{2})\s+(.+?)\s+on scan/i.exec(text);
    if (seatMatch) {
      selectedSlot = seatMatch[1];
      selectedCourt = seatMatch[2].trim();
      if (Number.isFinite(epochMs)) {
        anchors.seatSelectedMs = epochMs;
      }
      currentStage = `已选中 ${selectedSlot} ${selectedCourt}，准备提交...`;
    }

    const holdMatch = /^Holding the submit for\s+(\d+)ms/i.exec(text);
    if (holdMatch) {
      anchors.pacingHoldMs = Number(holdMatch[1]);
    }

    if (/^ConfirmOrder API request #/i.test(text)) {
      if (!Number.isFinite(anchors.confirmRequestedMs) && Number.isFinite(epochMs)) {
        anchors.confirmRequestedMs = epochMs;
      }
      currentStage = "已提交订单，等待官网确认...";
    }

    if (/^Clicked dialog confirm/i.test(text)) {
      if (!Number.isFinite(anchors.dialogSubmitClickedMs) && Number.isFinite(epochMs)) {
        anchors.dialogSubmitClickedMs = epochMs;
      }
    }

    const apiOrderMatch = /^ConfirmOrder API response #.*code=0.*data=([^\s]+)/i.exec(text);
    if (apiOrderMatch) {
      sawOrderConfirmed = true;
      orderId = apiOrderMatch[1].trim();
      if (Number.isFinite(epochMs)) {
        anchors.orderConfirmedMs = epochMs;
        anchors.orderConfirmedClock = parsed.clock;
      }
      currentStage = "下单成功";
    }

    const confirmedMatch = /^Order submit confirmed:.*(?:order=([A-Za-z0-9_-]+))?/i.exec(text);
    if (confirmedMatch) {
      sawOrderConfirmed = true;
      if (confirmedMatch[1]) {
        orderId = confirmedMatch[1];
      }
      if (!Number.isFinite(anchors.orderConfirmedMs) && Number.isFinite(epochMs)) {
        anchors.orderConfirmedMs = epochMs;
        anchors.orderConfirmedClock = parsed.clock;
      }
      currentStage = "下单成功";
    }

    if (/Personal order list confirmed order\s+([A-Za-z0-9_-]+)/i.test(text)) {
      const m = /Personal order list confirmed order\s+([A-Za-z0-9_-]+)/i.exec(text);
      sawOrderConfirmed = true;
      if (m?.[1]) {
        orderId = m[1];
      }
      if (!Number.isFinite(anchors.orderConfirmedMs) && Number.isFinite(epochMs)) {
        anchors.orderConfirmedMs = epochMs;
        anchors.orderConfirmedClock = parsed.clock;
      }
    }

    if (/^Dry run is enabled; stopping before submit/i.test(text)) {
      sawDryRunDone = true;
      if (Number.isFinite(epochMs)) {
        anchors.dryRunFinishedMs = epochMs;
        anchors.orderConfirmedClock = parsed.clock;
      }
    }

    if (/The site requested human verification|requires human verification|code=100[23]/i.test(text)) {
      sawCaptcha = true;
      if (!Number.isFinite(anchors.captchaAtMs) && Number.isFinite(epochMs)) {
        anchors.captchaAtMs = epochMs;
        anchors.orderConfirmedClock = parsed.clock;
      }
    }

    const failMatch = /^Failed:\s*(.+)$/i.exec(text);
    if (failMatch) {
      failedMessage = failMatch[1].trim();
    }
  }

  let status = "idle";
  let headline = "等待执行";
  let detail = "选择目标场馆与时段后，可先演练测试，或直接下单 / 注册每日定时任务。";

  if (running) {
    status = "running";
    headline = isPickup
      ? (pickupCycles > 0 ? `正在候补轮询 · 第 ${pickupCycles} 轮` : "正在启动候补轮询")
      : "正在运行中";
    detail = currentStage || "正在执行任务，请稍候...";
  } else if (sawOrderConfirmed) {
    status = "order_success";
    headline = isPostReleaseFallback
      ? "放场回流补抢成功"
      : (isPickup ? "候补捡漏成功" : "下单成功");
    const cyclePrefix = isPickup && pickupHitCycle ? `第 ${pickupHitCycle} 轮巡检抓到退单空位，` : "";
    detail = orderId
      ? `${cyclePrefix}官网已确认生成订单（订单号 ${orderId}），请在 15 分钟内前往「我的订单」完成付款。`
      : `${cyclePrefix}官网已确认生成订单，请前往「我的订单」查看并付款。`;
  } else if (sawUserStopped) {
    status = "stopped";
    headline = isPickup ? "候补轮询已停止" : "已手动停止";
    detail = isPickup && pickupCycles > 0
      ? `已按你的操作停止候补监测（本次共完成 ${pickupCycles} 轮空位巡检）。`
      : "已停止当前运行任务。";
  } else if (sawPickupExhausted) {
    status = "stopped";
    headline = "候补时段已结束";
    detail = "监测的日期与时段窗口已过或你已持有对应订单，候补轮询自动结束。";
  } else if (sawDryRunDone) {
    status = "dry_run_success";
    headline = "演练通过（未下单）";
    detail = selectedSlot && selectedCourt
      ? `已成功选定 ${dateLabel} ${selectedSlot} ${selectedCourt}，因处于演练模式未提交订单。`
      : "已完成全流程演练校验，未提交真实订单。";
  } else if (sawCaptcha || exitCode === 2) {
    status = "captcha";
    headline = "需要人工安全验证";
    detail = "官网弹出人机安全验证，脚本已按规则暂停等待，避免触发风控。";
  } else if (mode === "login" && exitCode === 0) {
    status = "login_success";
    headline = "登录态已刷新";
    detail = "SJTU 场馆登录会话已验证并保存到本地。";
  } else if (mode === "schedule" && exitCode === 0) {
    status = "schedule_success";
    headline = "每日任务已注册";
    detail = "已按北京时间换算并注册 Windows 计划任务。";
  } else if (mode === "unschedule" && exitCode === 0) {
    status = "schedule_success";
    headline = "任务已清理";
    detail = sawTaskRemoved ? "相关定时任务已移除。" : "任务操作已完成。";
  } else if (failedMessage || (exitCode !== null && exitCode !== 0)) {
    status = "failed";
    headline = "预约未成功";
    detail = friendlyFailureMessage(failedMessage);
  } else if (sawLoginSaved && exitCode === 0) {
    status = "login_success";
    headline = "登录态已就绪";
    detail = "账号会话校验通过。";
  } else if (sawTaskRegistered && exitCode === 0) {
    status = "schedule_success";
    headline = "每日任务已注册";
    detail = "定时任务配置已更新。";
  }

  const endAnchorMs = Number.isFinite(anchors.orderConfirmedMs)
    ? anchors.orderConfirmedMs
    : (Number.isFinite(anchors.dryRunFinishedMs)
        ? anchors.dryRunFinishedMs
        : anchors.captchaAtMs);
  const venueToOrderMs = (
    Number.isFinite(anchors.bookingStartMs) &&
    Number.isFinite(endAnchorMs) &&
    endAnchorMs >= anchors.bookingStartMs
  )
    ? Math.round(endAnchorMs - anchors.bookingStartMs)
    : null;
  const totalRunMs = (
    Number.isFinite(anchors.firstEventMs) &&
    Number.isFinite(anchors.lastEventMs) &&
    anchors.lastEventMs >= anchors.firstEventMs
  )
    ? Math.round(anchors.lastEventMs - anchors.firstEventMs)
    : null;

  const endLabel = Number.isFinite(anchors.orderConfirmedMs)
    ? "下单确认"
    : (Number.isFinite(anchors.dryRunFinishedMs)
        ? "演练选座完成"
        : (Number.isFinite(anchors.captchaAtMs) ? "触发安全验证" : ""));

  return {
    dateLabel,
    detail,
    headline,
    orderId,
    paymentUrl: sawOrderConfirmed ? "https://sports.sjtu.edu.cn/pc/#/order" : "",
    selection: [selectedSlot, selectedCourt].filter(Boolean).join(" "),
    sportName,
    startedAt: anchors.startedAtText,
    status,
    timing: {
      endClock: anchors.orderConfirmedClock,
      endLabel,
      startClock: anchors.bookingStartClock,
      startLabel: anchors.bookingStartLabel,
      steps: buildSteps(anchors),
      totalRunMs,
      venueToOrderMs
    },
    venueName
  };
}
