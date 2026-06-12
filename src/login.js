import { chromium } from "playwright";
import {
  ensureDir,
  loadConfig,
  log,
  maybeClickVisibleText,
  resolveFromRoot,
  safeWaitForPage,
  screenshot
} from "./common.js";
import { credentialFilePath, loadCredentials } from "./credentials.js";
import { autoFillLogin as autoFillLoginForm } from "./login-form.js";
import { restoreBrowserState, saveBrowserState } from "./storage.js";

function argValue(name, fallback) {
  const index = process.argv.indexOf(name);
  if (index === -1 || index === process.argv.length - 1) {
    return fallback;
  }

  return process.argv[index + 1];
}

async function isVisibleText(page, text, exact = true) {
  return page
    .getByText(text, { exact })
    .first()
    .isVisible()
    .catch(() => false);
}

async function isAppLoaded(page, config) {
  const appTexts = [
    config.sportName,
    "智慧场馆",
    "个人预约",
    "场馆列表",
    "预约公告"
  ].filter(Boolean);

  for (const text of appTexts) {
    if (await isVisibleText(page, text, false)) {
      return true;
    }
  }

  return false;
}

async function isLoggedIn(page, config) {
  const url = page.url();

  if (!url.includes("sports.sjtu.edu.cn")) {
    return false;
  }

  if (!await isAppLoaded(page, config)) {
    return false;
  }

  const loginTexts = [
    config.loginButtonText,
    "校内人员登录",
    "校外人员登录"
  ].filter(Boolean);

  for (const text of loginTexts) {
    if (await isVisibleText(page, text, true)) {
      return false;
    }
  }

  return page.evaluate(async () => {
    if (!sessionStorage.getItem("token")) {
      return false;
    }

    try {
      const response = await fetch(
        "/appointment/disabled/getAppintmentAndSysUserbyUser",
        {
          method: "POST"
        }
      );
      const data = await response.json();
      const message = String(data?.msg ?? "");
      return Number(data?.code) === 0 &&
        !message.includes("登录超时") &&
        !message.includes("还未登录");
    } catch {
      return false;
    }
  }).catch(() => false);
}

async function waitForLogin(page, config, timeoutMs) {
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    await safeWaitForPage(page, config.timeouts.shortMs);

    if (await isLoggedIn(page, config)) {
      return true;
    }

    await page.waitForTimeout(2000);
  }

  return false;
}

async function fillFirstVisible(page, selectors, value, label) {
  for (const selector of selectors) {
    const locator = page.locator(selector).first();

    if (!await locator.isVisible().catch(() => false)) {
      continue;
    }

    await locator.fill(value, {
      timeout: 3000
    });
    log(`Filled ${label}.`);
    return true;
  }

  return false;
}

async function isCaptchaVisible(page) {
  const selectors = [
    "#input-login-captcha",
    "#captcha-img",
    "input[name='captcha']",
    "input[id*='captcha' i]",
    "img[id*='captcha' i]"
  ];

  for (const selector of selectors) {
    if (await page.locator(selector).first().isVisible().catch(() => false)) {
      return true;
    }
  }

  return false;
}

async function clickLoginSubmit(page) {
  const selectors = [
    "#submit-button",
    "button[type='submit']",
    "input[type='submit']"
  ];

  for (const selector of selectors) {
    const locator = page.locator(selector).first();

    if (await locator.isVisible().catch(() => false)) {
      await locator.click({ timeout: 3000 });
      log("Clicked login submit.");
      return true;
    }
  }

  return maybeClickVisibleText(page, "登录", {
    exact: true,
    label: "login submit",
    timeout: 3000
  });
}

async function autoFillLogin(page) {
  const credentials = await loadCredentials();

  if (!credentials) {
    log(`No local credentials found. Create ${credentialFilePath} or set SJTU_USERNAME/SJTU_PASSWORD, then rerun login.`);
    return false;
  }

  const userFilled = await fillFirstVisible(page, [
    "#user",
    "#username",
    "#input-login-user",
    "input[name='user']",
    "input[name='username']",
    "input[name='loginName']",
    "input[autocomplete='username']",
    "input[type='text']:not([id*='captcha' i]):not([name*='captcha' i])"
  ], credentials.username, "username");
  const passwordFilled = await fillFirstVisible(page, [
    "#pass",
    "#password",
    "#input-login-pass",
    "input[name='pass']",
    "input[name='password']",
    "input[autocomplete='current-password']",
    "input[type='password']"
  ], credentials.password, "password");

  if (!userFilled || !passwordFilled) {
    log("Could not find both username and password fields on the current page.");
    return false;
  }

  log(`Credentials loaded from ${credentials.source}.`);

  if (await isCaptchaVisible(page)) {
    log("Captcha is visible. Username and password are filled; please finish captcha and submit in the browser window.");
    return true;
  }

  await clickLoginSubmit(page).catch(() => false);
  return true;
}

const config = await loadConfig();
const profileDir = resolveFromRoot(config.profileDir);
const timeoutMinutes = Number(argValue("--timeout-minutes", "10"));
const autoLogin = process.argv.includes("--auto");

await ensureDir(profileDir);

const context = await chromium.launchPersistentContext(profileDir, {
  headless: false,
  locale: "zh-CN",
  viewport: { width: 1440, height: 950 }
});

const page = context.pages()[0] ?? await context.newPage();
await restoreBrowserState(context);

try {
  log(`Opening ${config.baseUrl}`);
  await page.goto(config.baseUrl, { waitUntil: "domcontentloaded", timeout: config.timeouts.pageLoadMs });
  await safeWaitForPage(page, config.timeouts.pageLoadMs);

  if (await isLoggedIn(page, config)) {
    await screenshot(page, "login-state");
    await saveBrowserState(context, page);
    log("Already logged in. Login profile is saved.");
    process.exit(0);
  }

  if (config.loginButtonText) {
    await maybeClickVisibleText(page, config.loginButtonText, {
      timeout: config.timeouts.shortMs,
      exact: true,
      label: "login button"
    });
  }

  await safeWaitForPage(page, config.timeouts.pageLoadMs);

  if (autoLogin) {
    await autoFillLoginForm(page);
  }

  log(`Please finish login in the browser window. Waiting up to ${timeoutMinutes} minutes.`);

  if (!await waitForLogin(page, config, timeoutMinutes * 60 * 1000)) {
    await screenshot(page, "login-timeout");
    throw new Error("Login was not detected before timeout. Run npm run login again when you are ready.");
  }

  await screenshot(page, "login-state");
  await saveBrowserState(context, page);
  log("Login profile is saved.");
} finally {
  await context.close();
}
