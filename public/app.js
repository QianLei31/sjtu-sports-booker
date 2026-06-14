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
    "闵行校区": ["霍英东体育中心", "学生中心健身房", "南洋北苑健身房"],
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
  "学生中心健身房",
  "南洋北苑健身房"
];

const defaultSlots = [
  "21:00-22:00",
  "20:00-21:00",
  "19:00-20:00"
];

const defaultTaskLeadSeconds = 5 * 60;

const form = document.querySelector("#configForm");
const logBox = document.querySelector("#logBox");
const statusDot = document.querySelector("#statusDot");
const statusText = document.querySelector("#statusText");
const taskList = document.querySelector("#taskList");
let pollTimer = null;
let currentTasks = [];
let venueRequestId = 0;

function setStatus(message, className = "") {
  statusDot.className = className;
  statusText.textContent = message;
}

function showError(error) {
  setStatus(error.message, "failed");
  logBox.textContent = `[GUI] ${error.message}`;
}

function taskStateText(state) {
  const states = {
    Disabled: "已禁用",
    Queued: "排队中",
    Ready: "就绪",
    Running: "运行中",
    Unknown: "未知"
  };
  return states[state] ?? state ?? "未知";
}

function taskTimeText(value, fallback = "未运行") {
  const text = String(value ?? "");
  const year = Number(text.slice(0, 4));
  return !text || year < 2000 ? fallback : text;
}

function taskResultText(value) {
  if (value === 0) {
    return "成功";
  }

  if (value === 267011) {
    return "未运行";
  }

  return value ?? "";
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
  return seconds === null ? "11:55:00" : secondsToTime(seconds - defaultTaskLeadSeconds);
}

function timeFromNow(offsetSeconds) {
  const now = new Date();
  return secondsToTime(
    now.getHours() * 3600 +
      now.getMinutes() * 60 +
      now.getSeconds() +
      offsetSeconds
  );
}

function fillSelect(select, values, current) {
  select.innerHTML = values
    .map((value) => `<option value="${escapeHtml(value)}">${escapeHtml(value)}</option>`)
    .join("");
  select.value = current && values.includes(current) ? current : values[0];
}

function venueOptionsFor(sportName, campusName, current = "") {
  const fromCatalog = venueCatalog[sportName]?.[campusName] ?? [];
  const values = fromCatalog.length ? fromCatalog : fallbackVenues;
  const merged = [...new Set([...values, current].filter(Boolean))];
  return merged;
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll("\"", "&quot;");
}

function setInput(name, value) {
  const input = form.elements[name];

  if (!input) {
    return;
  }

  if (input.type === "checkbox") {
    input.checked = Boolean(value);
  } else {
    input.value = value ?? "";
  }
}

function getNumber(name) {
  const value = form.elements[name]?.value;
  return value === "" ? 0 : Number(value);
}

function renderSlots(selectedSlots = defaultSlots) {
  const container = document.querySelector("#slotList");
  const knownSlots = [
    "17:00-18:00",
    "18:00-19:00",
    "19:00-20:00",
    "20:00-21:00",
    "21:00-22:00"
  ];

  container.innerHTML = knownSlots
    .map((slot) => `
      <label>
        <input type="checkbox" name="slot" value="${slot}" ${selectedSlots.includes(slot) ? "checked" : ""}>
        <span>${slot}</span>
      </label>
    `)
    .join("");
}

function renderTasks(tasks) {
  currentTasks = tasks;

  if (!tasks.length) {
    taskList.innerHTML = "<div class=\"task-empty\">当前没有预约任务。</div>";
    return;
  }

  taskList.innerHTML = tasks
    .map((task, index) => {
      const nextRun = task.nextRunTime || "未设置";
      const lastRun = taskTimeText(task.lastRunTime);
      const command = task.actions || "无执行命令";
      const configPath = task.configPath ? `<div class="task-command">${escapeHtml(task.configPath)}</div>` : "";
      const backgroundMode = task.runWhenLoggedOff
        ? "支持未登录后台运行"
        : "需保持 Windows 用户登录";

      return `
        <article class="task-item">
          <div class="task-main">
            <div>
              <div class="task-name">${escapeHtml(task.displayName || task.taskName)}</div>
              <div class="task-meta">任务：${escapeHtml(task.taskName)}</div>
              <div class="task-meta">状态：${escapeHtml(taskStateText(task.state))} · 下次：${escapeHtml(nextRun)}</div>
              <div class="task-meta">上次：${escapeHtml(lastRun)} · 结果：${escapeHtml(taskResultText(task.lastTaskResult))}</div>
              <div class="task-meta">运行条件：${escapeHtml(backgroundMode)}</div>
            </div>
            <div class="task-buttons">
              <button class="task-toggle" data-task-index="${index}" type="button">${task.state === "Disabled" ? "启用" : "禁用"}</button>
              <button class="task-delete" data-task-index="${index}" type="button">删除</button>
            </div>
          </div>
          <div class="task-command">${escapeHtml(command)}</div>
          ${configPath}
        </article>
      `;
    })
    .join("");
}

function applyConfig(config) {
  fillSelect(document.querySelector("#sportName"), sports, config.sportName ?? "羽毛球");
  fillSelect(document.querySelector("#campusName"), campuses, config.campusName ?? "闵行校区");
  renderVenueSelect(config.venueName ?? "");
  setInput("releaseTime", config.releaseTime ?? "12:00:00");
  setInput("taskStartTime", config.taskStartTime ?? deriveTaskStartTime(config.releaseTime ?? "12:00:00"));
  setInput("dateOffsetDays", config.dateOffsetDays ?? 7);
  setInput("dateText", config.dateText ?? "");
  setInput("courtText", config.courtText ?? "");
  setInput("seatScanDelayMs", config.seatScanDelayMs ?? 60);
  setInput("seatScanAttempts", config.seatScanAttempts ?? 25);
  setInput("postDateClickDelayMs", config.postDateClickDelayMs ?? 50);
  setInput("afterSeatClickDelayMs", config.afterSeatClickDelayMs ?? 80);
  setInput("preloadBeforeRelease", config.preloadBeforeRelease !== false);
  setInput("refreshAtRelease", config.refreshAtRelease !== false);
  setInput("headless", config.headless !== false);
  setInput("dryRun", config.dryRun !== false);

  renderSlots(config.timeSlotTexts?.length ? config.timeSlotTexts : defaultSlots);
  const mode = config.venueName ? "specific" : "any";
  form.elements.venueMode.value = mode;
  syncVenueMode();
}

async function renderVenueSelect(current = form.elements.venueName?.value ?? "") {
  const sportName = form.elements.sportName.value || "羽毛球";
  const campusName = form.elements.campusName.value || "闵行校区";
  const requestId = ++venueRequestId;
  const select = document.querySelector("#venueName");

  fillSelect(select, venueOptionsFor(sportName, campusName, current), current);

  try {
    const result = await api(`/api/venues?sportName=${encodeURIComponent(sportName)}&campusName=${encodeURIComponent(campusName)}`);

    if (requestId !== venueRequestId) {
      return;
    }

    const officialVenues = Array.isArray(result.venueNames)
      ? result.venueNames.filter(Boolean)
      : [];

    if (officialVenues.length) {
      fillSelect(select, [...new Set([...officialVenues, current].filter(Boolean))], current);
    }
  } catch (error) {
    console.warn("Failed to load official venues; using local fallback.", error);
  }
}

function collectConfig() {
  const venueMode = form.elements.venueMode.value;
  const slots = Array.from(form.querySelectorAll("input[name='slot']:checked"))
    .map((input) => input.value);

  return {
    afterSeatClickDelayMs: getNumber("afterSeatClickDelayMs"),
    campusName: form.elements.campusName.value,
    courtText: form.elements.courtText.value.trim(),
    dateOffsetDays: getNumber("dateOffsetDays"),
    dateText: form.elements.dateText.value.trim(),
    dryRun: form.elements.dryRun.checked,
    headless: form.elements.headless.checked,
    postDateClickDelayMs: getNumber("postDateClickDelayMs"),
    preloadBeforeRelease: form.elements.preloadBeforeRelease.checked,
    refreshAtRelease: form.elements.refreshAtRelease.checked,
    releaseTime: form.elements.releaseTime.value,
    seatScanAttempts: getNumber("seatScanAttempts"),
    seatScanDelayMs: getNumber("seatScanDelayMs"),
    sportName: form.elements.sportName.value,
    taskStartTime: form.elements.taskStartTime.value || deriveTaskStartTime(form.elements.releaseTime.value),
    timeSlotText: slots[0] ?? "",
    timeSlotTexts: slots,
    venueName: venueMode === "specific" ? form.elements.venueName.value : ""
  };
}

function syncVenueMode() {
  const field = document.querySelector("#venueField");
  const isAny = form.elements.venueMode.value === "any";
  field.style.display = isAny ? "none" : "grid";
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

async function saveConfig() {
  const config = collectConfig();
  const result = await api("/api/config", {
    body: JSON.stringify({ config }),
    method: "POST"
  });
  applyConfig(result.config);
  setStatus("配置已保存");
}

async function loadTasks() {
  taskList.textContent = "加载中...";
  const result = await api("/api/tasks");
  renderTasks(result.tasks ?? []);
}

async function deleteTask(index) {
  const task = currentTasks[index];

  if (!task) {
    return;
  }

  setStatus(`正在删除任务 ${task.taskName}`, "running");
  const result = await api("/api/tasks/delete", {
    body: JSON.stringify({
      configPath: task.configPath,
      taskName: task.taskName,
      taskPath: task.taskPath
    }),
    method: "POST"
  });
  renderTasks(result.tasks ?? []);
  setStatus("任务已删除");
}

async function deleteAllTasks() {
  setStatus("正在删除全部任务", "running");
  const result = await api("/api/tasks/delete-all", {
    body: JSON.stringify({}),
    method: "POST"
  });
  renderTasks(result.tasks ?? []);
  setStatus("全部任务已删除");
}

async function toggleTask(index) {
  const task = currentTasks[index];

  if (!task) {
    return;
  }

  const enabled = task.state === "Disabled";
  setStatus(`正在${enabled ? "启用" : "禁用"}任务 ${task.taskName}`, "running");
  const result = await api("/api/tasks/state", {
    body: JSON.stringify({
      enabled,
      taskName: task.taskName,
      taskPath: task.taskPath
    }),
    method: "POST"
  });
  renderTasks(result.tasks ?? []);
  setStatus(`任务已${enabled ? "启用" : "禁用"}`);
}

async function startRun(mode) {
  const labels = {
    "dry-run": "正在启动 Dry-run 测试",
    live: "正在启动正式下单",
    login: "正在刷新登录态并自动填账号",
    schedule: "正在注册每日任务",
    unschedule: "正在取消每日任务"
  };

  setStatus("正在保存配置", "running");
  await saveConfig();
  setStatus(labels[mode] ?? "正在启动任务", "running");
  await api("/api/run", {
    body: JSON.stringify({
      at: form.elements.taskStartTime.value,
      mode
    }),
    method: "POST"
  });
  await pollRun();

  if (!pollTimer) {
    pollTimer = setInterval(() => {
      void pollRun().catch(showError);
    }, 1000);
  }
}

function runSafely(action) {
  void action().catch(showError);
}

async function pollRun() {
  const state = await api("/api/run");
  logBox.textContent = state.output || "";
  logBox.scrollTop = logBox.scrollHeight;
  statusDot.className = state.running ? "running" : state.exitCode && state.exitCode !== 0 ? "failed" : "";
  statusText.textContent = state.running
    ? "运行中"
    : state.exitCode === null
      ? "未运行"
      : `已结束，退出码 ${state.exitCode}`;

  if (!state.running && pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
    await loadTasks().catch(() => {});
  }
}

async function init() {
  const result = await api("/api/config");
  applyConfig(result.config);
  await loadTasks();
  await pollRun();
}

form.addEventListener("change", (event) => {
  if (event.target.name === "venueMode") {
    syncVenueMode();
  }

  if (event.target.name === "sportName" || event.target.name === "campusName") {
    renderVenueSelect("");
  }

  if (event.target.name === "releaseTime") {
    setInput("taskStartTime", deriveTaskStartTime(event.target.value));
  }
});

document.querySelector("#saveBtn").addEventListener("click", () => runSafely(saveConfig));
document.querySelector("#loginBtn").addEventListener("click", () => runSafely(() => startRun("login")));
document.querySelector("#dryRunBtn").addEventListener("click", () => runSafely(() => startRun("dry-run")));
document.querySelector("#scheduleBtn").addEventListener("click", () => runSafely(() => startRun("schedule")));
document.querySelector("#unscheduleBtn").addEventListener("click", () => runSafely(deleteAllTasks));
document.querySelector("#liveBtn").addEventListener("click", () => runSafely(() => startRun("live")));
document.querySelector("#refreshTasksBtn").addEventListener("click", () => runSafely(loadTasks));
document.querySelector("#twoMinuteTaskBtn").addEventListener("click", () => {
  setInput("taskStartTime", timeFromNow(120));
});
taskList.addEventListener("click", (event) => {
  const button = event.target.closest(".task-delete");

  if (!button) {
    const toggleButton = event.target.closest(".task-toggle");

    if (!toggleButton) {
      return;
    }

    runSafely(() => toggleTask(Number(toggleButton.dataset.taskIndex)));
    return;
  }

  runSafely(() => deleteTask(Number(button.dataset.taskIndex)));
});

init().catch((error) => {
  showError(error);
});
