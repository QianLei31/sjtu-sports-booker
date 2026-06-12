import fs from "node:fs/promises";

import { resolveFromRoot } from "./common.js";

export const credentialFilePath = resolveFromRoot(".auth", "sjtu-login.json");

export async function loadCredentials() {
  const envUsername = process.env.SJTU_USERNAME || process.env.SJTU_LOGIN_USERNAME;
  const envPassword = process.env.SJTU_PASSWORD || process.env.SJTU_LOGIN_PASSWORD;

  if (envUsername && envPassword) {
    return {
      password: envPassword,
      source: "environment",
      username: envUsername
    };
  }

  try {
    const raw = await fs.readFile(credentialFilePath, "utf8");
    const data = JSON.parse(raw);
    const username = data.username || data.account || data.loginName || "";
    const password = data.password || "";

    if (!username || !password) {
      return null;
    }

    return {
      password,
      source: credentialFilePath,
      username
    };
  } catch {
    return null;
  }
}
