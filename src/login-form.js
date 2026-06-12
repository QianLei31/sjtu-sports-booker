import { log, maybeClickVisibleText } from "./common.js";
import { credentialFilePath, loadCredentials } from "./credentials.js";

export async function fillFirstVisible(page, selectors, value, label) {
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

export async function isCaptchaVisible(page) {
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

export async function clickLoginSubmit(page) {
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

export async function autoFillLogin(page) {
  const credentials = await loadCredentials();

  if (!credentials) {
    log(`No local credentials found. Create ${credentialFilePath} or set SJTU_USERNAME/SJTU_PASSWORD, then rerun login.`);
    return {
      captchaVisible: false,
      filled: false,
      reason: "missing-credentials",
      submitted: false
    };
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
    return {
      captchaVisible: await isCaptchaVisible(page),
      filled: false,
      reason: "fields-not-found",
      submitted: false
    };
  }

  log(`Credentials loaded from ${credentials.source}.`);

  if (await isCaptchaVisible(page)) {
    log("Captcha is visible. Username and password are filled; manual verification is required.");
    return {
      captchaVisible: true,
      filled: true,
      reason: "captcha-required",
      submitted: false
    };
  }

  const submitted = await clickLoginSubmit(page).catch(() => false);
  return {
    captchaVisible: false,
    filled: true,
    reason: submitted ? "submitted" : "submit-not-found",
    submitted
  };
}
