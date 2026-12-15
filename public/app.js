const sports = [
  "羽毛球",
  "羽毛球（主馆）",
  "乒乓球",
  "网球",
  "篮球",
  "排球",
  "游泳",
  "健身房",
  "足球",
  "桌游室",
  "台球"
];

const campuses = [
  "闵行校区",
  "徐汇校区",
  "张江校区",
  "黄浦校区",
  "浦东校区",
  "北校区"
];

const venueCatalog = {
  "羽毛球": {
    "闵行校区": ["霍英东体育中心", "气膜体育中心"],
    "徐汇校区": ["徐汇校区体育馆"],
    "张江校区": ["张江校区体育运动中心"],
    "黄浦校区": ["黄浦校区体育馆"],
    "浦东校区": ["浦东校区体育馆"]
  },
  "羽毛球（主馆）": {
    "闵行校区": ["霍英东体育中心"]
  },
  "乒乓球": {
    "闵行校区": ["南区体育馆"],
    "徐汇校区": ["徐汇校区体育馆"],
    "张江校区": ["张江校区体育运动中心"],
    "浦东校区": ["浦东校区体育馆"]
  },
  "篮球": {
    "闵行校区": ["南区体育馆", "气膜体育中心", "霍英东体育中心"],
    "徐汇校区": ["徐汇校区体育馆"],
    "黄浦校区": ["黄浦校区体育馆"]
  },
  "排球": {
    "闵行校区": ["南区体育馆"]
  },
  "网球": {
    "闵行校区": ["霍英东体育中心"]
  },
  "健身房": {
    "闵行校区": ["学生中心", "霍英东体育中心", "南洋北苑健身房"],
    "北校区": ["北校区学生活动中心"]
  },
  "足球": {
    "闵行校区": ["胡法光体育场"]
  },
  "游泳": {
    "闵行校区": ["霍英东体育中心"],
    "徐汇校区": ["徐汇校区体育馆"]
  }
};

const fallbackVenues = [
  "学生中心",
  "气膜体育中心",
  "南区体育馆",
  "霍英东体育中心",
  "徐汇校区体育馆",
  "张江校区体育运动中心",
  "浦东校区体育馆",
  "黄浦校区体育馆",
  "北校区学生活动中心",
  "胡法光体育场",
  "子衿街学生活动中心",
  "南洋北苑健身房"
];

// Full 15 official SJTU hourly slots (07:00 - 22:00)
const allVenueSlots = [
  "07:00-08:00",
  "08:00-09:00",
  "09:00-10:00",
  "10:00-11:00",
  "11:00-12:00",
  "12:00-13:00",
  "13:00-14:00",
  "14:00-15:00",
  "15:00-16:00",
  "16:00-17:00",
  "17:00-18:00",
  "18:00-19:00",
  "19:00-20:00",
  "20:00-21:00",
  "21:00-22:00"
];

const defaultSlots = [
  "18:00-19:00",
  "17:00-18:00"
];

const STEP_COLORS = {
  "dry-run-finish": "#0284c7",
  "enter-venue": "#3b82f6",
  "grid-load": "#8b5cf6",
  "prepare-submit": "#f59e0b",
  "select-seat": "#06b6d4",
  "server-confirm": "#10b981"
};

const ANY_VENUE_LABEL = "不限场馆（任意可用）";
const defaultTaskLeadSeconds = 2 * 60;
const SHANGHAI_UTC_OFFSET_MS = 8 * 60 * 60 * 1000;

const beijingClock = document.querySelector("#beijingClock");
const toastBadge = document.querySelector("#toastBadge");
const scheduleCountBadge = document.querySelector("#scheduleCountBadge");
const loginBtn = document.querySelector("#loginBtn");

// Direct Order Zone DOM
const directForm = document.querySelector("#directForm");
const directDateBadge = document.querySelector("#directDateBadge");
const directQuickDates = document.querySelector("#directQuickDates");
const directDateInput = document.querySelector("#directDateInput");
const directDateOffsetInput = document.querySelector("#directDateOffsetInput");
const clearDirectDateBtn = document.querySelector("#clearDirectDateBtn");
const directSlotList = document.querySelector("#directSlotList");
const dryRunBtn = document.querySelector("#dryRunBtn");
const pickupBtn = document.querySelector("#pickupBtn");
const liveBtn = document.querySelector("#liveBtn");
const liveBtnText = document.querySelector("#liveBtnText");
const stopRunBtn = document.querySelector("#stopRunBtn");

// Recurring Schedule Zone DOM
const scheduleForm = document.querySelector("#scheduleForm");
const scheduleSlotList = document.querySelector("#scheduleSlotList");
const scheduleTargetPreview = document.querySelector("#scheduleTargetPreview");
const scheduleBtn = document.querySelector("#scheduleBtn");
const twoMinuteTaskBtn = document.querySelector("#twoMinuteTaskBtn");

// Right Panel DOM
const runSelector = document.querySelector("#runSelector");
const resultBanner = document.querySelector("#resultBanner");
const resultIcon = document.querySelector("#resultIcon");
const resultHeadline = document.querySelector("#resultHeadline");
const resultTime = document.querySelector("#resultTime");
const resultDetail = document.querySelector("#resultDetail");
const payLinkBtn = document.querySelector("#payLinkBtn");
const resultFacts = document.querySelector("#resultFacts");
const factVenue = document.querySelector("#factVenue");
const factDate = document.querySelector("#factDate");
const factSelection = document.querySelector("#factSelection");
const factOrder = document.querySelector("#factOrder");
const timingSection = document.querySelector("#timingSection");
const timingCaption = document.querySelector("#timingCaption");
const timingTotal = document.querySelector("#timingTotal");
const timingRange = document.querySelector("#timingRange");
const timingBar = document.querySelector("#timingBar");
const timingSteps = document.querySelector("#timingSteps");
const scheduleFeedback = document.querySelector("#scheduleFeedback");
const taskList = document.querySelector("#taskList");
const logBox = document.querySelector("#logBox");
const logDetails = document.querySelector("#logDetails");

// Settings Modal DOM
const settingsDialog = document.querySelector("#settingsDialog");
const settingsForm = document.querySelector("#settingsForm");

let pollTimer = null;
let toastTimer = null;
let activeRunMode = "";
let authLoggedIn = true;
let currentTasks = [];
let directSlotOrder = [];
let selectedDirectOffsets = [7];
let scheduleSlotOrder = [];
let scheduleInitializedFromTask = false;
let recentRuns = [];
let latestLiveRun = null;
let selectedRunKey = "live";
let directVenueReqId = 0;
let scheduleVenueReqId = 0;

function showToast(message) {
  toastBadge.textContent = message;
  toastBadge.classList.add("visible");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toastBadge.classList.remove("visible");
  }, 2600);
}

function showScheduleFeedback(text, kind = "info") {
  if (!text) {
    scheduleFeedback.classList.add("hidden");
    scheduleFeedback.textContent = "";
    return;
  }

  scheduleFeedback.className = `schedule-feedback ${kind}`;
  scheduleFeedback.textContent = text;
}

function showError(error, scope = "direct") {
  const message = error?.message || "请求出错";
  if (scope === "schedule") {
    showScheduleFeedback(`操作失败：${message}`, "failed");
    return;
  }

  renderOutcome({
    detail: message,
    headline: "下单操作失败",
    status: "failed",
    timing: { steps: [] }
  }, `[GUI] ${message}`);
}

function shanghaiNow() {
  return new Date(Date.now() + SHANGHAI_UTC_OFFSET_MS);
}

function formatCnMonthDay(dateObj) {
  return `${dateObj.getUTCMonth() + 1}月${dateObj.getUTCDate()}日`;
}

function parseIsoDateUtc(text) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(text ?? "").trim());
  if (!match) {
    return null;
  }

  return new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
}

function parseTimeToSeconds(value) {
  const parts = String(value ?? "").split(":").map((part) => Number(part));

  if (parts.length < 2 || parts.some((part) => Number.isNaN(part))) {
    return null;
  }

  const [hours, minutes, seconds = 0] = parts;
  return hours * 3600 + minutes * 60 + seconds;
}

function secondsToTime(totalSeconds) {
  const day = 24 * 3600;
  const normalized = ((totalSeconds % day) + day) % day;
  const hours = Math.floor(normalized / 3600);
  const minutes = Math.floor((normalized % 3600) / 60);
  const seconds = normalized % 60;

  return [hours, minutes, seconds]
    .map((part) => String(part).padStart(2, "0"))
    .join(":");
}

function deriveTaskStartTime(releaseTime) {
  const seconds = parseTimeToSeconds(releaseTime);
  return seconds === null ? "11:58:00" : secondsToTime(seconds - defaultTaskLeadSeconds);
}

function timeFromNow(offsetSeconds) {
  const now = shanghaiNow();
  return secondsToTime(
    now.getUTCHours() * 3600 +
      now.getUTCMinutes() * 60 +
      now.getUTCSeconds() +
      offsetSeconds
  );
}

function formatIsoDateUtc(dateObj) {
  const pad = (v) => String(v).padStart(2, "0");
  return `${dateObj.getUTCFullYear()}-${pad(dateObj.getUTCMonth() + 1)}-${pad(dateObj.getUTCDate())}`;
}

function resolveSelectedDirectDates(now = shanghaiNow()) {
  const customDateStr = String(directDateInput.value ?? "").trim();
  const customDate = parseIsoDateUtc(customDateStr);

  if (customDate) {
    return [{
      custom: true,
      dateObj: customDate,
      iso: customDateStr,
      label: formatCnMonthDay(customDate),
      offset: null
    }];
  }

  const offsets = selectedDirectOffsets.length
    ? [...selectedDirectOffsets].sort((a, b) => a - b)
    : [Math.max(0, Number(directDateOffsetInput.value || 0))];

  return offsets.map((offset) => {
    const d = new Date(Date.UTC(
      now.getUTCFullYear(),
      now.getUTCMonth(),
      now.getUTCDate() + offset
    ));
    return {
      custom: false,
      dateObj: d,
      iso: formatIsoDateUtc(d),
      label: formatCnMonthDay(d),
      offset
    };
  });
}

function updateClockAndPreviews() {
  const now = shanghaiNow();
  const pad = (v) => String(v).padStart(2, "0");
  const dateStr = `${now.getUTCFullYear()}-${pad(now.getUTCMonth() + 1)}-${pad(now.getUTCDate())}`;
  const timeStr = `${pad(now.getUTCHours())}:${pad(now.getUTCMinutes())}:${pad(now.getUTCSeconds())}`;
  beijingClock.textContent = `北京时间 ${dateStr} ${timeStr}`;

  // 1. Direct Order Zone (supports multi-date selection for pickup polling)
  const customDateStr = String(directDateInput.value ?? "").trim();
  const resolvedDates = resolveSelectedDirectDates(now);
  const firstDate = resolvedDates[0];

  if (!customDateStr && firstDate?.offset !== null && firstDate?.offset !== undefined) {
    directDateOffsetInput.value = String(firstDate.offset);
  }

  clearDirectDateBtn.classList.toggle("hidden", !customDateStr);

  for (const btn of directQuickDates.querySelectorAll(".quick-date-btn")) {
    const offset = Number(btn.dataset.offset);
    btn.classList.toggle("active", !customDateStr && selectedDirectOffsets.includes(offset));
  }

  if (resolvedDates.length > 1) {
    directDateBadge.textContent = `已选${resolvedDates.length}天：${resolvedDates.map((d) => d.label).join("、")}`;
    pickupBtn.textContent = `候补轮询（${resolvedDates.length}天）`;
  } else if (firstDate?.custom) {
    directDateBadge.textContent = `下单日：${firstDate.label}（指定）`;
    pickupBtn.textContent = "候补轮询";
  } else {
    const off = firstDate?.offset ?? 0;
    const tag = off === 0 ? "今天" : (off === 1 ? "明天" : `+${off}天`);
    directDateBadge.textContent = `下单日：${firstDate.label}（${tag}）`;
    pickupBtn.textContent = "候补轮询";
  }

  const directPrimarySlot = (directSlotOrder[0] || "未选时段").split("-")[0];
  liveBtnText.textContent = `立即下单（${firstDate.label} · ${directPrimarySlot}）`;

  // 2. Recurring Schedule Zone
  const schedOffsetRaw = scheduleForm.elements.dateOffsetDays?.value;
  const schedOffset = Math.max(0, Number(schedOffsetRaw === "" || schedOffsetRaw === undefined ? 7 : schedOffsetRaw));
  const releaseTime = scheduleForm.elements.releaseTime?.value || "12:00:00";
  const releaseSecs = parseTimeToSeconds(releaseTime) ?? (12 * 3600);
  const nowSecs = now.getUTCHours() * 3600 + now.getUTCMinutes() * 60 + now.getUTCSeconds();
  const isTomorrow = nowSecs >= releaseSecs;
  const nextDropTarget = new Date(Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate() + (isTomorrow ? 1 : 0) + schedOffset
  ));
  scheduleTargetPreview.textContent =
    `下次放场：${isTomorrow ? "明天" : "今天"} ${releaseTime.slice(0, 5)} → 订 ${formatCnMonthDay(nextDropTarget)}`;

  const rangeHint = document.querySelector("#scheduleFallbackRangeHint");
  if (rangeHint) {
    const winMins = Math.max(1, getFormNumber(scheduleForm, "postReleaseFallbackMins", 5));
    const startClock = secondsToTime(releaseSecs + 15 * 60).slice(0, 5);
    const endClock = secondsToTime(releaseSecs + (15 + winMins) * 60).slice(0, 5);
    rangeHint.textContent = `分钟（${startClock}–${endClock}）`;
  }
}

function formatDuration(ms) {
  if (!Number.isFinite(ms) || ms < 0) {
    return "-";
  }

  if (ms < 1000) {
    return `${Math.round(ms)} ms`;
  }

  return `${(ms / 1000).toFixed(2)} 秒`;
}

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll("\"", "&quot;");
}

function taskStateMeta(state) {
  const map = {
    Disabled: { cls: "disabled", text: "已停用" },
    Queued: { cls: "running", text: "排队中" },
    Ready: { cls: "ready", text: "已启用" },
    Running: { cls: "running", text: "运行中" }
  };
  return map[state] ?? { cls: "disabled", text: state || "未知" };
}

function taskTimeText(value, fallback = "尚未运行") {
  const text = String(value ?? "");
  const year = Number(text.slice(0, 4));
  return !text || year < 2000 ? fallback : text;
}

function taskResultText(value) {
  if (value === 0) {
    return "上次执行成功";
  }

  if (value === 2) {
    return "上次遇安全验证暂停";
  }

  if (value === 267011 || value === null || value === undefined || value === "") {
    return "尚未执行";
  }

  return "上次未成功";
}

function fillSelect(select, values, current) {
  select.innerHTML = values
    .map((value) => `<option value="${escapeHtml(value)}">${escapeHtml(value)}</option>`)
    .join("");
  select.value = current && values.includes(current) ? current : values[0];
}

function fillVenueSelect(select, values, current) {
  const unique = [...new Set(values.filter(Boolean))];
  const optionsHtml = [
    ...unique.map((v) => `<option value="${escapeHtml(v)}">${escapeHtml(v)}</option>`),
    `<option value="">${escapeHtml(ANY_VENUE_LABEL)}</option>`
  ].join("");
  select.innerHTML = optionsHtml;

  if (current === "") {
    select.value = "";
  } else if (current && unique.includes(current)) {
    select.value = current;
  } else {
    select.value = unique[0] ?? "";
  }
}

function venueOptionsFor(sportName, campusName, current = "") {
  const fromCatalog = venueCatalog[sportName]?.[campusName] ?? [];
  const values = fromCatalog.length ? fromCatalog : fallbackVenues;
  return [...new Set([...values, current].filter(Boolean))];
}

function setFormInput(targetForm, name, value) {
  const input = targetForm.elements[name];

  if (!input) {
    return;
  }

  if (input.type === "checkbox") {
    input.checked = Boolean(value);
  } else {
    input.value = value ?? "";
  }
}

function getFormNumber(targetForm, name, fallback = 0) {
  const value = targetForm.elements[name]?.value;
  return value === "" || value === undefined ? fallback : Number(value);
}

function renderSlotGrid(container, selectedOrder, checkboxName) {
  const deduped = [...new Set((selectedOrder ?? []).filter(Boolean))];
  const allSlots = [...new Set([...allVenueSlots, ...deduped])];

  container.innerHTML = allSlots
    .map((slot) => {
      const rank = deduped.indexOf(slot);
      const selected = rank >= 0;
      const badgeHtml = rank === 0
        ? "<span class=\"slot-badge primary\">首选</span>"
        : (rank > 0 ? `<span class="slot-badge backup">备${rank + 1}</span>` : "");
      return `
        <label class="slot-chip ${selected ? "selected" : ""}">
          <input type="checkbox" name="${checkboxName}" value="${escapeHtml(slot)}" ${selected ? "checked" : ""}>
          <span>${escapeHtml(slot)}</span>
          ${badgeHtml}
        </label>
      `;
    })
    .join("");

  return deduped;
}

async function refreshVenueSelect(targetForm, selectId, current, scope) {
  const sportName = targetForm.elements.sportName.value;
  const campusName = targetForm.elements.campusName.value;
  const select = document.querySelector(selectId);
  const reqId = scope === "direct" ? (directVenueReqId += 1) : (scheduleVenueReqId += 1);

  fillVenueSelect(select, venueOptionsFor(sportName, campusName, current), current);
  updateClockAndPreviews();

  try {
    const result = await api(`/api/venues?sportName=${encodeURIComponent(sportName)}&campusName=${encodeURIComponent(campusName)}`);
    const latestId = scope === "direct" ? directVenueReqId : scheduleVenueReqId;

    if (reqId !== latestId) {
      return;
    }

    const officialVenues = Array.isArray(result.venueNames)
      ? result.venueNames.filter(Boolean)
      : [];

    if (officialVenues.length) {
      fillVenueSelect(select, [...new Set([...officialVenues, current].filter(Boolean))], current);
      updateClockAndPreviews();
    }
  } catch (error) {
    console.warn("Failed to load official venues; using local fallback.", error);
  }
}

function applyDirectConfig(config) {
  fillSelect(document.querySelector("#directSportName"), sports, config.sportName ?? "乒乓球");
  fillSelect(document.querySelector("#directCampusName"), campuses, config.campusName ?? "闵行校区");
  void refreshVenueSelect(
    directForm,
    "#directVenueName",
    config.venueName !== undefined ? config.venueName : "南区体育馆",
    "direct"
  );

  const initialOffset = Number(config.dateOffsetDays ?? 7);
  selectedDirectOffsets = [initialOffset];
  setFormInput(directForm, "dateOffsetDays", initialOffset);
  setFormInput(directForm, "dateText", parseIsoDateUtc(config.dateText) ? config.dateText : "");

  // Settings Modal values
  setFormInput(settingsForm, "courtText", config.courtText ?? "");
  setFormInput(settingsForm, "seatScanDelayMs", config.seatScanDelayMs ?? 60);
  setFormInput(settingsForm, "seatScanAttempts", config.seatScanAttempts ?? 25);
  setFormInput(settingsForm, "postDateClickDelayMs", config.postDateClickDelayMs ?? 50);
  setFormInput(settingsForm, "afterSeatClickDelayMs", config.afterSeatClickDelayMs ?? 200);
  setFormInput(settingsForm, "humanVerificationWaitSec", Math.round(Number(config.humanVerificationWaitMs ?? 0) / 1000));
  setFormInput(settingsForm, "paymentHandoffWaitSec", Math.round(Number(config.paymentHandoffWaitMs ?? 0) / 1000));
  setFormInput(settingsForm, "headless", config.headless !== false);

  directSlotOrder = renderSlotGrid(
    directSlotList,
    config.timeSlotTexts?.length ? config.timeSlotTexts : defaultSlots,
    "directSlot"
  );
  updateClockAndPreviews();
}

function applyScheduleConfig(config) {
  fillSelect(document.querySelector("#scheduleSportName"), sports, config.sportName ?? "健身房");
  fillSelect(document.querySelector("#scheduleCampusName"), campuses, config.campusName ?? "闵行校区");
  void refreshVenueSelect(
    scheduleForm,
    "#scheduleVenueName",
    config.venueName !== undefined ? config.venueName : "学生中心",
    "schedule"
  );

  const releaseTime = config.releaseTime || "12:00:00";
  setFormInput(scheduleForm, "releaseTime", releaseTime);
  setFormInput(scheduleForm, "taskStartTime", config.taskStartTime || deriveTaskStartTime(releaseTime));
  setFormInput(scheduleForm, "dateOffsetDays", config.dateOffsetDays ?? 7);

  const windowMs = Number(config.postReleasePickupWindowMs ?? 300000);
  setFormInput(scheduleForm, "postReleaseFallbackEnabled", windowMs > 0);
  setFormInput(
    scheduleForm,
    "postReleaseFallbackMins",
    windowMs > 0 ? Math.max(1, Math.round(windowMs / 60000)) : 5
  );

  scheduleSlotOrder = renderSlotGrid(
    scheduleSlotList,
    config.timeSlotTexts?.length ? config.timeSlotTexts : defaultSlots,
    "scheduleSlot"
  );
  updateClockAndPreviews();
}

function collectDirectAndEngineConfig() {
  return {
    afterSeatClickDelayMs: getFormNumber(settingsForm, "afterSeatClickDelayMs", 200),
    campusName: directForm.elements.campusName.value,
    courtText: settingsForm.elements.courtText.value.trim(),
    dateOffsetDays: getFormNumber(directForm, "dateOffsetDays", 7),
    dateText: directDateInput.value.trim(),
    headless: settingsForm.elements.headless.checked,
    humanVerificationWaitMs: Math.max(0, getFormNumber(settingsForm, "humanVerificationWaitSec", 0)) * 1000,
    paymentHandoffWaitMs: Math.max(0, getFormNumber(settingsForm, "paymentHandoffWaitSec", 0)) * 1000,
    postDateClickDelayMs: getFormNumber(settingsForm, "postDateClickDelayMs", 50),
    seatScanAttempts: getFormNumber(settingsForm, "seatScanAttempts", 25),
    seatScanDelayMs: getFormNumber(settingsForm, "seatScanDelayMs", 60),
    sportName: directForm.elements.sportName.value,
    timeSlotText: directSlotOrder[0] ?? "",
    timeSlotTexts: [...directSlotOrder],
    venueName: directForm.elements.venueName.value
  };
}

function collectScheduleConfig() {
  const releaseTime = scheduleForm.elements.releaseTime.value || "12:00:00";
  const taskStartTime = scheduleForm.elements.taskStartTime.value || deriveTaskStartTime(releaseTime);
  const fallbackEnabled = Boolean(scheduleForm.elements.postReleaseFallbackEnabled?.checked);
  const fallbackMins = Math.max(1, getFormNumber(scheduleForm, "postReleaseFallbackMins", 5));
  return {
    campusName: scheduleForm.elements.campusName.value,
    dateOffsetDays: getFormNumber(scheduleForm, "dateOffsetDays", 7),
    dateText: "",
    dryRun: false,
    headless: true,
    postReleasePickupDelayMs: 15 * 60 * 1000,
    postReleasePickupWindowMs: fallbackEnabled ? fallbackMins * 60 * 1000 : 0,
    preloadBeforeRelease: true,
    refreshAtRelease: true,
    releaseTime,
    sportName: scheduleForm.elements.sportName.value,
    taskStartTime,
    timeSlotText: scheduleSlotOrder[0] ?? "",
    timeSlotTexts: [...scheduleSlotOrder],
    venueName: scheduleForm.elements.venueName.value
  };
}

function formatPrioritySlots(slots) {
  if (!Array.isArray(slots) || !slots.length) {
    return "未设置";
  }

  return slots
    .map((slot, index) => (index === 0 ? `${slot}（首选）` : `${slot}（备${index + 1}）`))
    .join(" → ");
}

function renderTasks(tasks) {
  currentTasks = tasks;
  const activeCount = tasks.filter((item) => item.state !== "Disabled").length;
  scheduleCountBadge.textContent = String(activeCount);

  if (!scheduleInitializedFromTask && tasks.length) {
    const firstWithConfig = tasks.find((item) => item.taskConfig);
    if (firstWithConfig?.taskConfig) {
      applyScheduleConfig(firstWithConfig.taskConfig);
      scheduleInitializedFromTask = true;
    }
  }

  if (!tasks.length) {
    taskList.innerHTML = "<div class=\"task-empty\">暂无长期预定任务。在左下「长期预定区」设置后点击「添加长期预定」即可。</div>";
    return;
  }

  taskList.innerHTML = tasks
    .map((task, index) => {
      const stateMeta = taskStateMeta(task.state);
      const cfg = task.taskConfig;
      const titleText = cfg
        ? `${cfg.sportName} · ${cfg.venueName || `${cfg.campusName}任意场馆`}`
        : (task.displayName || task.taskName);
      const slotSummary = cfg ? formatPrioritySlots(cfg.timeSlotTexts) : "查看下方任务详情";
      const winMins = cfg ? Math.round(Number(cfg.postReleasePickupWindowMs ?? 300000) / 60000) : 0;
      const delayMins = cfg ? Math.round(Number(cfg.postReleasePickupDelayMs ?? 900000) / 60000) : 15;
      const fallbackTag = winMins > 0 ? ` · +${delayMins}m回流盯${winMins}m` : "";
      const planSummary = cfg
        ? `每日 ${String(cfg.taskStartTime || "11:58").slice(0, 5)} 启动 · ${String(cfg.releaseTime || "12:00").slice(0, 5)} 放场 · +${cfg.dateOffsetDays ?? 7}天${fallbackTag}`
        : "每日定时运行";
      const nextRun = task.nextRunTime || "未设置";
      const lastRun = taskTimeText(task.lastRunTime);
      const resultText = taskResultText(task.lastTaskResult);

      return `
        <article class="task-item">
          <div class="task-top">
            <div class="task-title">
              <span>${escapeHtml(titleText)}</span>
              <span class="state-pill ${stateMeta.cls}">${stateMeta.text}</span>
            </div>
            <div class="task-actions">
              ${cfg ? `<button class="btn subtle xs task-load" data-task-index="${index}" type="button">载入左侧</button>` : ""}
              <button class="btn subtle xs task-toggle" data-task-index="${index}" type="button">${task.state === "Disabled" ? "启用" : "停用"}</button>
              <button class="btn text-danger xs task-delete" data-task-index="${index}" type="button">删除</button>
            </div>
          </div>
          <div class="task-spec-grid">
            <div class="task-spec">
              <span class="task-spec-label">预定时段（优先级）</span>
              <span class="task-spec-value">${escapeHtml(slotSummary)}</span>
            </div>
            <div class="task-spec">
              <span class="task-spec-label">每日预定计划</span>
              <span class="task-spec-value">${escapeHtml(planSummary)}</span>
            </div>
            <div class="task-spec">
              <span class="task-spec-label">下次触发</span>
              <span class="task-spec-value">${escapeHtml(nextRun)}</span>
            </div>
            <div class="task-spec">
              <span class="task-spec-label">上次记录</span>
              <span class="task-spec-value">${escapeHtml(lastRun)}（${escapeHtml(resultText)}）</span>
            </div>
          </div>
          <details class="task-details">
            <summary>查看系统计划任务详情</summary>
            <div class="task-cmd">任务名：${escapeHtml(task.taskName)}\n${escapeHtml(task.configPath || "")}\n${escapeHtml(task.actions || "")}</div>
          </details>
        </article>
      `;
    })
    .join("");
}

function renderRunSelector() {
  const options = [];
  const hasLiveOutput = Boolean(latestLiveRun?.output || latestLiveRun?.running);

  if (hasLiveOutput) {
    const liveLabel = latestLiveRun.running
      ? "当前执行中..."
      : `本次执行 · ${latestLiveRun.summary?.headline || "已完成"}`;
    options.push({ key: "live", label: liveLabel });
  }

  for (const run of recentRuns) {
    const s = run.summary;
    const when = s.startedAt ? s.startedAt.slice(5, 16) : run.fileName.slice(5, 16);
    const place = s.venueName || s.sportName || "场馆下单";
    options.push({
      key: `history:${run.fileName}`,
      label: `${when} · ${place} · ${s.headline}`
    });
  }

  if (!options.length) {
    runSelector.innerHTML = "<option value=\"live\">暂无运行记录</option>";
    runSelector.disabled = true;
    return;
  }

  runSelector.disabled = false;
  runSelector.innerHTML = options
    .map((item) => `<option value="${escapeHtml(item.key)}">${escapeHtml(item.label)}</option>`)
    .join("");

  if (!options.some((item) => item.key === selectedRunKey)) {
    selectedRunKey = options[0].key;
  }

  runSelector.value = selectedRunKey;
}

function iconForStatus(status) {
  const icons = {
    captcha: "!",
    dry_run_success: "✓",
    failed: "✕",
    idle: "•",
    login_success: "✓",
    order_success: "✓",
    running: "…",
    schedule_success: "✓",
    stopped: "■"
  };
  return icons[status] ?? "•";
}

function applyAuthStatus(authStatus) {
  authLoggedIn = Boolean(authStatus?.loggedIn);
  if (authLoggedIn) {
    loginBtn.textContent = "账号已登录 · 刷新";
    loginBtn.className = "btn ghost sm";
  } else {
    loginBtn.textContent = "登录交大账号";
    loginBtn.className = "btn primary sm";
  }
}

function renderOutcome(summary, rawOutput) {
  const defaultIdle = authLoggedIn
    ? {
        detail: "在左侧「直接下单区」选好场馆、日期与时段后，点击「立即下单」或「候补轮询」即可。",
        headline: "等待下单",
        status: "idle",
        timing: { steps: [] }
      }
    : {
        detail: "首次使用请先点击右上角「登录交大账号」，在弹出的浏览器窗口中用你自己的 jAccount 扫码或输入账号密码登录，登录成功后会自动保存并关闭窗口。",
        headline: "请先登录交大账号",
        status: "running",
        timing: { steps: [] }
      };
  const s = summary ?? defaultIdle;

  resultBanner.className = `result-banner status-${s.status || "idle"}`;
  resultIcon.textContent = iconForStatus(s.status);
  resultHeadline.textContent = s.headline || "等待下单";
  resultTime.textContent = s.startedAt ? `${s.startedAt} 北京时间` : "";
  resultDetail.textContent = s.detail || "";

  const isLiveRunning = selectedRunKey === "live" && Boolean(latestLiveRun?.running);
  stopRunBtn.classList.toggle("hidden", !isLiveRunning);
  if (isLiveRunning) {
    stopRunBtn.textContent = latestLiveRun?.mode === "pickup" ? "停止候补" : "停止运行";
  }

  const showPay = !isLiveRunning && s.status === "order_success" && s.paymentUrl;
  payLinkBtn.classList.toggle("hidden", !showPay);
  if (showPay) {
    payLinkBtn.href = s.paymentUrl;
  }

  const hasFacts = Boolean(s.venueName || s.dateLabel || s.selection || s.orderId);
  resultFacts.classList.toggle("hidden", !hasFacts);

  if (hasFacts) {
    const venueParts = [s.venueName, s.sportName].filter(Boolean);
    factVenue.textContent = venueParts.length ? venueParts.join(" · ") : "-";
    factDate.textContent = s.dateLabel || "-";
    factSelection.textContent = s.selection || "-";
    factOrder.textContent = s.orderId || (s.status === "dry_run_success" ? "演练测试（未生成订单）" : "-");
  }

  const timing = s.timing ?? {};
  const hasTiming = Number.isFinite(timing.venueToOrderMs) || (timing.steps?.length > 0);
  timingSection.classList.toggle("hidden", !hasTiming);

  if (hasTiming) {
    const startLabel = timing.startLabel || "进场馆页";
    const endLabel = timing.endLabel || "下单完成";
    timingCaption.textContent = `从${startLabel}到${endLabel}总耗时`;
    timingTotal.textContent = Number.isFinite(timing.venueToOrderMs)
      ? formatDuration(timing.venueToOrderMs)
      : formatDuration(timing.totalRunMs);
    timingRange.textContent = timing.startClock && timing.endClock
      ? `${timing.startClock} → ${timing.endClock}`
      : "";

    const steps = timing.steps ?? [];
    timingBar.innerHTML = steps
      .map((step) => {
        const color = STEP_COLORS[step.key] ?? "#64748b";
        return `<div class="timing-seg" style="width:${step.percent}%;background:${color}" title="${escapeHtml(step.label)}: ${formatDuration(step.durationMs)}"></div>`;
      })
      .join("");

    timingSteps.innerHTML = steps
      .map((step) => {
        const color = STEP_COLORS[step.key] ?? "#64748b";
        const note = step.note ? `<span class="timing-note">(${escapeHtml(step.note)})</span>` : "";
        return `
          <div class="timing-row">
            <span class="timing-dot" style="background:${color}"></span>
            <span class="timing-name">${escapeHtml(step.label)}${note}</span>
            <span class="timing-val">${formatDuration(step.durationMs)} · ${step.percent}%</span>
          </div>
        `;
      })
      .join("");
  }

  logBox.textContent = rawOutput || "暂无日志";
  if (s.status === "failed") {
    logDetails.open = true;
  }
}

function showSelectedRun() {
  if (selectedRunKey === "live" && (latestLiveRun?.output || latestLiveRun?.running)) {
    renderOutcome(latestLiveRun.summary, latestLiveRun.output);
    return;
  }

  if (selectedRunKey.startsWith("history:")) {
    const fileName = selectedRunKey.slice("history:".length);
    const match = recentRuns.find((item) => item.fileName === fileName);
    if (match) {
      renderOutcome(match.summary, match.output);
      return;
    }
  }

  if (recentRuns.length) {
    renderOutcome(recentRuns[0].summary, recentRuns[0].output);
    return;
  }

  renderOutcome(null, "");
}

async function api(path, options = {}) {
  const response = await fetch(path, {
    headers: {
      "Content-Type": "application/json"
    },
    ...options
  });
  const body = await response.json();

  if (!response.ok) {
    throw new Error(body.error ?? "请求失败");
  }

  return body;
}

async function saveDirectConfig(silent = false) {
  const config = collectDirectAndEngineConfig();
  const result = await api("/api/config", {
    body: JSON.stringify({ config }),
    method: "POST"
  });
  applyDirectConfig(result.config);
  if (!silent) {
    showToast("✓ 设置已保存");
  }
}

async function loadTasks() {
  const result = await api("/api/tasks");
  renderTasks(result.tasks ?? []);
}

async function loadRecentRuns() {
  const result = await api("/api/recent-runs");
  recentRuns = Array.isArray(result.runs) ? result.runs : [];
  renderRunSelector();
  showSelectedRun();
}

async function deleteTask(index) {
  const task = currentTasks[index];
  if (!task) {
    return;
  }

  const result = await api("/api/tasks/delete", {
    body: JSON.stringify({
      configPath: task.configPath,
      taskName: task.taskName,
      taskPath: task.taskPath
    }),
    method: "POST"
  });
  renderTasks(result.tasks ?? []);
  showScheduleFeedback("已删除该长期预定任务。", "success");
  showToast("已删除长期预定");
}

async function deleteAllTasks() {
  const result = await api("/api/tasks/delete-all", {
    body: JSON.stringify({}),
    method: "POST"
  });
  renderTasks(result.tasks ?? []);
  showScheduleFeedback("已清空全部长期预定任务。", "success");
  showToast("已清空全部长期预定");
}

async function toggleTask(index) {
  const task = currentTasks[index];
  if (!task) {
    return;
  }

  const enabled = task.state === "Disabled";
  const result = await api("/api/tasks/state", {
    body: JSON.stringify({
      enabled,
      taskName: task.taskName,
      taskPath: task.taskPath
    }),
    method: "POST"
  });
  renderTasks(result.tasks ?? []);
  showScheduleFeedback(enabled ? "已启用该长期预定任务。" : "已停用该长期预定任务。", "success");
  showToast(enabled ? "✓ 长期预定已启用" : "长期预定已停用");
}

function setRunningButtons(running) {
  dryRunBtn.disabled = running;
  pickupBtn.disabled = running;
  liveBtn.disabled = running;
  scheduleBtn.disabled = running;
}

async function startDirectRun(mode) {
  if (!directSlotOrder.length) {
    throw new Error("请在「直接下单区」至少点选一个下单时段。");
  }

  await saveDirectConfig(true);
  activeRunMode = mode;
  selectedRunKey = "live";
  setRunningButtons(true);
  const body = mode === "pickup"
    ? { mode: "pickup", pickupDates: resolveSelectedDirectDates().map((d) => d.iso) }
    : { mode };
  await api("/api/run", {
    body: JSON.stringify(body),
    method: "POST"
  });
  await pollRun();
  ensurePolling();
}

async function stopActiveRun() {
  stopRunBtn.disabled = true;
  try {
    await api("/api/run/stop", {
      body: JSON.stringify({}),
      method: "POST"
    });
    await pollRun();
    showToast("已停止当前任务");
  } finally {
    stopRunBtn.disabled = false;
  }
}

async function startScheduleRegister() {
  if (!scheduleSlotOrder.length) {
    throw new Error("请在「长期预定区」至少点选一个预定时段。");
  }

  const taskConfig = collectScheduleConfig();
  activeRunMode = "schedule";
  setRunningButtons(true);
  showScheduleFeedback(`正在添加长期预定（每日 ${taskConfig.taskStartTime.slice(0, 5)} 启动，蹲 ${taskConfig.releaseTime.slice(0, 5)} 放场）...`, "info");

  await api("/api/run", {
    body: JSON.stringify({
      at: taskConfig.taskStartTime,
      mode: "schedule",
      taskConfig
    }),
    method: "POST"
  });
  await pollRun();
  ensurePolling();
}

async function startLoginRefresh() {
  activeRunMode = "login";
  selectedRunKey = "live";
  setRunningButtons(true);
  showToast("正在刷新登录态...");
  await api("/api/run", {
    body: JSON.stringify({ mode: "login" }),
    method: "POST"
  });
  await pollRun();
  ensurePolling();
}

function ensurePolling() {
  if (!pollTimer) {
    pollTimer = setInterval(() => {
      void pollRun().catch((err) => showError(err, activeRunMode === "schedule" ? "schedule" : "direct"));
    }, 600);
  }
}

function runSafely(action, scope = "direct") {
  void action().catch((error) => {
    setRunningButtons(false);
    showError(error, scope);
  });
}

async function pollRun() {
  const state = await api("/api/run");
  latestLiveRun = state;
  setRunningButtons(Boolean(state.running));
  renderRunSelector();

  if (state.mode === "schedule" || activeRunMode === "schedule") {
    if (state.running) {
      showScheduleFeedback("正在向系统注册长期预定计划任务...", "info");
    } else if (state.summary) {
      const ok = state.exitCode === 0;
      showScheduleFeedback(
        ok ? "✓ 长期预定已添加并启用！" : `添加失败：${state.summary.detail || "请重试"}`,
        ok ? "success" : "failed"
      );
      if (ok) {
        showToast("✓ 长期预定已添加");
      }
    }
  }

  if (state.mode !== "schedule") {
    if (state.running) {
      selectedRunKey = "live";
      runSelector.value = "live";
      renderOutcome(state.summary, state.output);
    } else {
      showSelectedRun();
    }
  }

  if (!state.running && pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
    activeRunMode = "";
    const [cfgRes] = await Promise.all([
      api("/api/config").catch(() => null),
      loadTasks().catch(() => {}),
      loadRecentRuns().catch(() => {})
    ]);
    if (cfgRes?.authStatus) {
      applyAuthStatus(cfgRes.authStatus);
      showSelectedRun();
    }
  }
}

async function init() {
  applyScheduleConfig({
    campusName: "闵行校区",
    dateOffsetDays: 7,
    releaseTime: "12:00:00",
    sportName: "健身房",
    taskStartTime: "11:58:00",
    timeSlotTexts: ["18:00-19:00", "17:00-18:00"],
    venueName: "学生中心"
  });

  updateClockAndPreviews();
  setInterval(updateClockAndPreviews, 1000);

  const [configResult] = await Promise.all([
    api("/api/config"),
    loadTasks(),
    loadRecentRuns()
  ]);
  applyAuthStatus(configResult.authStatus);
  applyDirectConfig(configResult.config);
  showSelectedRun();
  await pollRun();
}

// Direct Order Zone Events (quick-date buttons toggle multi-day selection; keep at least 1 selected)
directQuickDates.addEventListener("click", (event) => {
  const button = event.target.closest(".quick-date-btn");
  if (!button) {
    return;
  }

  const offset = Number(button.dataset.offset);
  directDateInput.value = "";

  if (selectedDirectOffsets.includes(offset)) {
    if (selectedDirectOffsets.length > 1) {
      selectedDirectOffsets = selectedDirectOffsets.filter((item) => item !== offset);
    }
  } else {
    selectedDirectOffsets = [...selectedDirectOffsets, offset].sort((a, b) => a - b);
  }

  directDateOffsetInput.value = String(selectedDirectOffsets[0]);
  updateClockAndPreviews();
});

directDateInput.addEventListener("input", updateClockAndPreviews);
directDateInput.addEventListener("change", updateClockAndPreviews);

clearDirectDateBtn.addEventListener("click", () => {
  directDateInput.value = "";
  updateClockAndPreviews();
});

directForm.addEventListener("change", (event) => {
  if (event.target.name === "directSlot") {
    const value = event.target.value;
    if (event.target.checked) {
      if (!directSlotOrder.includes(value)) {
        directSlotOrder.push(value);
      }
    } else {
      directSlotOrder = directSlotOrder.filter((slot) => slot !== value);
    }
    directSlotOrder = renderSlotGrid(directSlotList, directSlotOrder, "directSlot");
    updateClockAndPreviews();
    return;
  }

  if (event.target.name === "sportName" || event.target.name === "campusName") {
    void refreshVenueSelect(directForm, "#directVenueName", undefined, "direct");
  }

  updateClockAndPreviews();
});

// Recurring Schedule Zone Events
scheduleForm.addEventListener("change", (event) => {
  if (event.target.name === "scheduleSlot") {
    const value = event.target.value;
    if (event.target.checked) {
      if (!scheduleSlotOrder.includes(value)) {
        scheduleSlotOrder.push(value);
      }
    } else {
      scheduleSlotOrder = scheduleSlotOrder.filter((slot) => slot !== value);
    }
    scheduleSlotOrder = renderSlotGrid(scheduleSlotList, scheduleSlotOrder, "scheduleSlot");
    updateClockAndPreviews();
    return;
  }

  if (event.target.name === "sportName" || event.target.name === "campusName") {
    void refreshVenueSelect(scheduleForm, "#scheduleVenueName", undefined, "schedule");
  }

  if (event.target.name === "releaseTime") {
    setFormInput(scheduleForm, "taskStartTime", deriveTaskStartTime(event.target.value));
  }

  updateClockAndPreviews();
});

scheduleForm.elements.dateOffsetDays?.addEventListener("input", updateClockAndPreviews);
scheduleForm.elements.releaseTime?.addEventListener("input", updateClockAndPreviews);
scheduleForm.elements.postReleaseFallbackMins?.addEventListener("input", updateClockAndPreviews);

// Action Buttons & Modal
runSelector.addEventListener("change", () => {
  selectedRunKey = runSelector.value;
  showSelectedRun();
});

document.querySelector("#copyLogBtn").addEventListener("click", (event) => {
  event.preventDefault();
  event.stopPropagation();
  const text = logBox.textContent || "";
  if (navigator.clipboard?.writeText) {
    void navigator.clipboard.writeText(text).then(() => showToast("✓ 日志已复制"));
  }
});

document.querySelector("#openSettingsBtn").addEventListener("click", () => {
  settingsDialog.showModal();
});
document.querySelector("#closeSettingsBtn").addEventListener("click", () => {
  settingsDialog.close();
});
document.querySelector("#saveSettingsBtn").addEventListener("click", () => {
  runSafely(async () => {
    await saveDirectConfig(false);
    settingsDialog.close();
  });
});

document.querySelector("#logoutAccountBtn").addEventListener("click", () => {
  runSafely(async () => {
    const res = await api("/api/auth/logout", {
      body: JSON.stringify({}),
      method: "POST"
    });
    applyAuthStatus(res.authStatus);
    settingsDialog.close();
    selectedRunKey = "live";
    latestLiveRun = null;
    recentRuns = [];
    renderRunSelector();
    renderOutcome(null, "");
    showToast("已退出当前账号，请点击右上角重新登录");
  });
});

loginBtn.addEventListener("click", () => runSafely(startLoginRefresh));
dryRunBtn.addEventListener("click", () => runSafely(() => startDirectRun("dry-run"), "direct"));
pickupBtn.addEventListener("click", () => runSafely(() => startDirectRun("pickup"), "direct"));
liveBtn.addEventListener("click", () => runSafely(() => startDirectRun("live"), "direct"));
stopRunBtn.addEventListener("click", () => runSafely(stopActiveRun, "direct"));
scheduleBtn.addEventListener("click", () => runSafely(startScheduleRegister, "schedule"));
document.querySelector("#refreshTasksBtn").addEventListener("click", () => runSafely(async () => {
  await loadTasks();
  showToast("✓ 列表已刷新");
}, "schedule"));
document.querySelector("#unscheduleBtn").addEventListener("click", () => runSafely(deleteAllTasks, "schedule"));
twoMinuteTaskBtn.addEventListener("click", () => {
  setFormInput(scheduleForm, "taskStartTime", timeFromNow(120));
  showToast("已设为2分钟后（北京时间）");
});

taskList.addEventListener("click", (event) => {
  const loadButton = event.target.closest(".task-load");
  if (loadButton) {
    const task = currentTasks[Number(loadButton.dataset.taskIndex)];
    if (task?.taskConfig) {
      applyScheduleConfig(task.taskConfig);
      showToast("✓ 已载入到左下长期预定区");
    }
    return;
  }

  const deleteButton = event.target.closest(".task-delete");
  if (deleteButton) {
    runSafely(() => deleteTask(Number(deleteButton.dataset.taskIndex)), "schedule");
    return;
  }

  const toggleButton = event.target.closest(".task-toggle");
  if (toggleButton) {
    runSafely(() => toggleTask(Number(toggleButton.dataset.taskIndex)), "schedule");
  }
});

init().catch((error) => {
  showError(error);
});
