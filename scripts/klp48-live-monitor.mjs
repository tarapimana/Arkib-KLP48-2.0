import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import path from "node:path";

const execFileAsync = promisify(execFile);
const CONFIG_PATH = "data/klp48-live-members.json";
const STATE_PATH = ".cache/klp48-live-state.json";
const TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const CHAT_ID = process.env.TELEGRAM_CHAT_ID;
const DRY_RUN = process.env.DRY_RUN === "true";
const TEST_TELEGRAM = process.env.TEST_TELEGRAM === "true";
const CONCURRENCY = 2;
const INSTAGRAM_CHECK_INTERVAL_MS = 30 * 60 * 1000;

async function telegram(message) {
  if (DRY_RUN) {
    console.log("[dry-run] Telegram message: " + message);
    return;
  }
  const response = await fetch("https://api.telegram.org/bot" + TOKEN + "/sendMessage", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ chat_id: CHAT_ID, text: message, disable_web_page_preview: true }),
    signal: AbortSignal.timeout(15000)
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data.ok) {
    throw new Error("Telegram delivery failed (HTTP " + response.status + "): " + (data.description ?? "unknown error"));
  }
}

function liveUrl(platform, handle) {
  return platform === "tiktok"
    ? "https://www.tiktok.com/@" + encodeURIComponent(handle) + "/live"
    : "https://www.instagram.com/" + encodeURIComponent(handle) + "/live/";
}

async function inspectAccount(member, platform, account) {
  const url = liveUrl(platform, account.handle);

  // Instagram public LIVE extraction is best-effort. Login walls, rate limits,
  // and challenge pages are reported as unknown rather than offline.
  try {
    const { stdout } = await execFileAsync("yt-dlp", [
      "--ignore-config", "--no-warnings", "--no-progress", "--no-download", "--dump-single-json",
      "--socket-timeout", "25", "--extractor-retries", "2", "--retries", "1", url
    ], { timeout: 40000, maxBuffer: 8 * 1024 * 1024 });

    const lines = stdout.trim().split(/\r?\n/).filter(Boolean);
    if (!lines.length) {
      return { member, platform, url, status: "unknown", detail: "Extractor returned no JSON output." };
    }
    const info = JSON.parse(lines.at(-1));
    const status = info.is_live === true || info.live_status === "is_live"
      ? "live"
      : info.is_live === false || ["not_live", "was_live", "post_live", "is_upcoming"].includes(info.live_status)
        ? "offline"
        : "unknown";
    return { member, platform, url, status };
  } catch (error) {
    const diagnostic = String(error?.stderr || error?.message || "Unknown extractor error")
      .replace(/\u001b\[[0-9;]*m/g, "")
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean)
      .slice(-3)
      .join(" | ")
      .slice(0, 420);

    // Instagram may redirect public profile requests to its login page.
    // Keep this as unknown (never offline), but label the reason clearly.
    if (platform === "instagram" && /instagram\.com\/accounts\/login|login_required|login required|please log in|log in to continue|unsupported url: https:\/\/www\.instagram\.com\/accounts\/login/i.test(diagnostic)) {
      const detail = "LOGIN REQUIRED — Instagram redirected the public profile request to its login page.";
      console.log("[login-required] " + member.name + " / Instagram: public status unavailable without login.");
      return { member, platform, url, status: "unknown", detail };
    }

    // TikTok may show the same "not live" text when a CAPTCHA page blocks
    // extraction. Never classify a CAPTCHA/challenge response as offline.
    if (/captcha|challenge page|verify you are human/i.test(diagnostic)) {
      console.log("[unknown] " + member.name + " / " + platform + ": access challenge: " + diagnostic);
      return { member, platform, url, status: "unknown", detail: diagnostic };
    }

    // yt-dlp exits non-zero for an explicit offline TikTok LIVE page.
    if (/channel is not currently live|the channel is not live|not currently live/i.test(diagnostic)) {
      return { member, platform, url, status: "offline" };
    }

    console.log("[unknown] " + member.name + " / " + platform + ": " + diagnostic);
    return { member, platform, url, status: "unknown", detail: diagnostic };
  }
}

async function mapLimit(items, limit, mapper) {
  const output = new Array(items.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const index = cursor++;
      output[index] = await mapper(items[index]);
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  });
  await Promise.all(workers);
  return output;
}

async function main() {
  await mkdir(path.dirname(STATE_PATH), { recursive: true });
  let previous = {};
  try { previous = JSON.parse(await readFile(STATE_PATH, "utf8")); } catch {}

  if (!TOKEN || !CHAT_ID) {
    console.log("Telegram is not configured yet. Add TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID in GitHub Actions secrets.");
    await writeFile(STATE_PATH, JSON.stringify(previous, null, 2) + "\n");
    return;
  }

  if (TEST_TELEGRAM) {
    await telegram("Arkib KLP48 LIVE Monitor: Telegram connection test successful.");
    console.log("Telegram test message sent.");
  }

  const config = JSON.parse(await readFile(CONFIG_PATH, "utf8"));

  const tasks = [];
  const previousChecks = previous._checks && typeof previous._checks === "object" ? previous._checks : {};
  const now = Date.now();
  for (const member of config.members) {
    for (const platform of ["tiktok", "instagram"]) {
      const account = member.platforms?.[platform];
      if (account?.enabled && account.handle) {
        tasks.push({ member, platform, account });
      }
    }
  }

  const tiktokCount = tasks.filter((task) => task.platform === "tiktok").length;
  const instagramCount = tasks.filter((task) => task.platform === "instagram").length;
  console.log("Checking " + tasks.length + " enabled platform profiles (TikTok: " + tiktokCount + "; Instagram: " + instagramCount + ")...");
  if (tasks.length === 0) {
    throw new Error("No enabled TikTok or Instagram profiles found in " + CONFIG_PATH);
  }
  console.log("Public-page checks are best-effort. Instagram login walls, rate limits, and access challenges remain unknown.");
  const results = await mapLimit(tasks, CONCURRENCY, async ({ member, platform, account }) => {
    const key = member.id + ":" + platform;
    const last = previousChecks[key];
    if (platform === "instagram" && last?.checkedAt && now - Date.parse(last.checkedAt) < INSTAGRAM_CHECK_INTERVAL_MS) {
      return { member, platform, url: liveUrl(platform, account.handle), status: last.status ?? "unknown", detail: last.detail, skipped: true };
    }
    return inspectAccount(member, platform, account);
  });

  const next = { ...previous };
  next._sessions = Array.isArray(previous._sessions) ? previous._sessions : [];
  next._active = previous._active && typeof previous._active === "object" ? { ...previous._active } : {};
  const alerts = [];
  next._checks = { ...previousChecks };
  for (const result of results) {
    if (!result.skipped) {
      next._checks[result.member.id + ":" + result.platform] = {
        status: result.status,
        checkedAt: new Date().toISOString(),
        ...(result.detail ? { detail: result.detail } : {})
      };
    }
    if (result.status === "unknown") continue;
    const key = result.member.id + ":" + result.platform;
    const wasLive = previous[key] === true;
    const isLive = result.status === "live";
    next[key] = isLive;
    if (isLive && !wasLive) {
      alerts.push(result);
      next._active[key] = {
        memberId: result.member.id + ":" + result.platform,
        memberName: result.member.name,
        platform: result.platform,
        url: result.url,
        startedAt: new Date().toISOString()
      };
    } else if (!isLive && wasLive && next._active[key]) {
      next._sessions.push({ ...next._active[key], endedAt: new Date().toISOString() });
      delete next._active[key];
    }
  }

  for (const alert of alerts) {
    const platformName = alert.platform === "tiktok" ? "TikTok" : "Instagram";
    const message = "LIVE: " + alert.member.name + " is LIVE on " + platformName + "!\n\n" + alert.url + "\n\nArkib KLP48 LIVE Monitor";
    await telegram(message);
    console.log("[alert] " + alert.member.name + " is LIVE on " + platformName);
  }

  // Keep a bounded history so the cache remains small over time.
  next._sessions = next._sessions.slice(-2000);
  next._checks = Object.fromEntries(Object.entries(next._checks).slice(-100));
  await writeFile(STATE_PATH, JSON.stringify(next, null, 2) + "\n");
  const liveCount = results.filter((item) => item.status === "live").length;
  const offlineCount = results.filter((item) => item.status === "offline").length;
  const unknownCount = results.filter((item) => item.status === "unknown").length;
  const liveByPlatform = ["tiktok", "instagram"].map((platform) => platform + ": " + results.filter((item) => item.platform === platform && item.status === "live").length).join("; ");
  console.log("Finished. TikTok + Instagram — Live: " + liveCount + " (" + liveByPlatform + "); offline: " + offlineCount + "; unknown: " + unknownCount + "; new alerts: " + alerts.length + ".");
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
