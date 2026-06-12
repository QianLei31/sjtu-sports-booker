// ==UserScript==
// @name         jAccount Dummy Captcha Filler (local test only)
// @namespace    local.sjtu-booking-helper
// @version      0.1.0
// @description  Local-only dummy captcha filler with the same key variables as the jAccount captcha helper.
// @match        http://127.0.0.1/*
// @match        http://localhost/*
// @match        file:///*
// @run-at       document-end
// ==/UserScript==

(function () {
  "use strict";

  const captcha_input_selector = "#input-login-captcha";
  const captcha_image_selector = "#captcha-img";
  const captcha_solver_url = "dummy://local-random-captcha";
  const allowed_hosts = new Set(["127.0.0.1", "localhost", ""]);

  function isAllowedLocalPage() {
    return allowed_hosts.has(location.hostname) && window.__SJTU_DUMMY_CAPTCHA__ === true;
  }

  function randomCaptcha(length = 4) {
    const alphabet = "23456789abcdefghjkmnpqrstuvwxyzABCDEFGHJKMNPQRSTUVWXYZ";
    let value = "";

    for (let index = 0; index < length; index += 1) {
      value += alphabet[Math.floor(Math.random() * alphabet.length)];
    }

    return value;
  }

  function setInputValue(input, value) {
    input.value = value;
    input.setAttribute("value", value);
    input.setAttribute("spellcheck", "false");
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  }

  function recognize() {
    const input = document.querySelector(captcha_input_selector);

    if (!input) {
      return "";
    }

    const captcha_text = randomCaptcha();
    setInputValue(input, captcha_text);
    return captcha_text;
  }

  function do_recognize() {
    const input = document.querySelector(captcha_input_selector);
    const image = document.querySelector(captcha_image_selector);

    if (!input) {
      return "";
    }

    input.placeholder = "dummy captcha";

    if (image) {
      image.dataset.dummyCaptchaSolverUrl = captcha_solver_url;
    }

    return recognize();
  }

  window.SJTUDummyCaptcha = {
    captcha_image_selector,
    captcha_input_selector,
    captcha_solver_url,
    do_recognize,
    randomCaptcha,
    recognize
  };

  if (!isAllowedLocalPage()) {
    return;
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", do_recognize, { once: true });
  } else {
    do_recognize();
  }
})();
