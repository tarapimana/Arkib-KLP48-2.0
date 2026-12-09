import { readFile } from "node:fs/promises";

const STATE_PATH = ".cache/klp48-live-state.json";
const CONFIG_PATH = "data/klp48-live-members.json";
const TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const CHAT_ID = process.env.TELEGRAM_CHAT_ID;
const DRY_RUN = process.env.DRY_RUN === "true";
const TZ = "Asia/Kuala_Lumpur";
const UTC_OFFSET = "+08:00";

function dateKey(value) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit"
  }).formatToParts(new Date(value));
  const get = (type) => parts.find((part) => part.type === type).value;
  return get("year") + "-" + get("month") + "-" + get("day");
}

function previousDayKey() {
  const today = dateKey(new Date());
  const [year, month, day] = today.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day - 1)).toISOString().slice(0, 10);
}

function nextDayKey(key) {
  const [year, month, day] = key.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day + 1)).toISOString().slice(0, 10);
}

function formatTime(value) {
  return new Intl.DateTimeFormat("en-MY", {
    timeZone: TZ, hour: "numeric", minute: "2-digit", hour12: true
  }).format(new Date(value));
}

function formatDuration(milliseconds) {
  const minutes = Math.max(0, Math.round(milliseconds / 60000));
  const hours = Math.floor(minutes / 60);
  const remainder = minutes % 60;
  if (hours && remainder) return hours + "h " + remainder + "m";
  if (hours) return hours + "h";
  return remainder + "m";
}

async function send(message) {
  if (DRY_RUN) {
    console.log("[dry-run] " + message);
    return;
  }
  if (!TOKEN || !CHAT_ID) throw new Error("Missing TELEGRAM_BOT_TOKEN or TELEGRAM_CHAT_ID.");
  const response = await fetch(
    "https://api.telegram.org/bot" + TOKEN + "/sendMessage",
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        chat_id: CHAT_ID, text: message, disable_web_page_preview: true
      }),
      signal: AbortSignal.timeout(15000)
    }
  );
  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data.ok) {
    throw new Error("Telegram delivery failed: " + (data.description ?? response.status));
  }
}

async function main() {
  if (!DRY_RUN && (!TOKEN || !CHAT_ID)) {
    throw new Error("Missing TELEGRAM_BOT_TOKEN or TELEGRAM_CHAT_ID.");
  }

  const target = previousDayKey();
  const dayStart = Date.parse(target + "T00:00:00" + UTC_OFFSET);
  const dayEnd = Date.parse(nextDayKey(target) + "T00:00:00" + UTC_OFFSET);
  const now = Date.now();

  const [stateText, configText] = await Promise.all([
    readFile(STATE_PATH, "utf8"),
    readFile(CONFIG_PATH, "utf8")
  ]);
  const state = JSON.parse(stateText);
  const config = JSON.parse(configText);

  const members = config.members.flatMap((member) =>
    ["tiktok", "instagram"]
      .filter((platform) => member.platforms?.[platform]?.enabled && member.platforms[platform].handle)
      .map((platform) => ({
        id: member.id + ":" + platform,
        name: member.name,
        platform,
        url: platform === "tiktok"
          ? "https://www.tiktok.com/@" + encodeURIComponent(member.platforms[platform].handle)
          : "https://www.instagram.com/" + encodeURIComponent(member.platforms[platform].handle) + "/"
      }))
  );

  const memberById = new Map(members.map((member) => [member.id, member]));
  const sessions = Array.isArray(state._sessions) ? state._sessions : [];
  const active = state._active && typeof state._active === "object"
    ? Object.values(state._active)
    : [];

  const overlapping = [...sessions, ...active.map((session) => ({ ...session, endedAt: null }))]
    .map((session) => {
      const start = Date.parse(session.startedAt);
      const end = session.endedAt ? Date.parse(session.endedAt) : now;
      if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
      const clippedStart = Math.max(start, dayStart);
      const clippedEnd = Math.min(end, dayEnd, now);
      if (clippedEnd <= clippedStart) return null;
      return {
        ...session,
        start: clippedStart,
        end: clippedEnd,
        durationMs: clippedEnd - clippedStart
      };
    })
    .filter(Boolean)
    .sort((a, b) => a.start - b.start);

  const byMember = new Map();
  for (const session of overlapping) {
    const member = memberById.get(session.memberId) ?? {
      id: session.memberId,
      name: session.memberName ?? "Unknown member",
      url: session.url ?? ""
    };
    const record = byMember.get(member.id) ?? { member, sessions: [], durationMs: 0 };
    record.sessions.push(session);
    record.durationMs += session.durationMs;
    byMember.set(member.id, record);
  }

  const wentLive = members.filter((member) => byMember.has(member.id));
  const noRecordedLive = members.filter((member) => !byMember.has(member.id));
  const loginRequiredProfiles = noRecordedLive.filter((member) =>
    /LOGIN REQUIRED/i.test(state._checks?.[member.id]?.detail ?? "")
  );
  const unknownProfiles = noRecordedLive.filter((member) =>
    state._checks?.[member.id]?.status === "unknown" && !loginRequiredProfiles.includes(member)
  );
  const confirmedOffline = noRecordedLive.filter((member) => state._checks?.[member.id]?.status === "offline");
  const notChecked = noRecordedLive.filter((member) => !state._checks?.[member.id]);
  const totalDurationMs = overlapping.reduce((sum, session) => sum + session.durationMs, 0);

  const lines = [
    "Arkib KLP48 — Daily LIVE Summary",
    target + " (Malaysia Time)",
    "",
    "DAILY STATISTICS",
    "• Enabled platform profiles: " + members.length + " (TikTok + Instagram)",
    "• Profiles with recorded LIVE: " + wentLive.length,
    "• Profiles with no recorded LIVE: " + noRecordedLive.length,
    "• Confirmed offline at last check: " + confirmedOffline.length,
    "• Instagram login required / status unknown: " + loginRequiredProfiles.length,
    "• Other monitoring status unknown: " + unknownProfiles.length,
    "• No check recorded: " + notChecked.length,
    "• Total LIVE sessions: " + overlapping.length,
    "• Combined LIVE duration: " + formatDuration(totalDurationMs),
    "",
    "MEMBERS WHO WENT LIVE"
  ];

  if (wentLive.length) {
    for (const member of wentLive) {
      const record = byMember.get(member.id);
      lines.push(
        "",
        member.name + " (" + member.platform + ") — " + record.sessions.length + " session(s), " + formatDuration(record.durationMs),
        member.url
      );
      for (const session of record.sessions) {
        const start = formatTime(session.start);
        const end = formatTime(session.end);
        lines.push("  • " + start + " – " + end + " (" + formatDuration(session.durationMs) + ")");
      }
    }
  } else {
    lines.push("No LIVE sessions were recorded.");
  }

  lines.push("", "NO LIVE SESSION RECORDED");
  if (confirmedOffline.length) {
    lines.push("CONFIRMED OFFLINE AT LAST CHECK");
    for (const member of confirmedOffline) lines.push("• " + member.name + " — " + member.platform + " — " + member.url);
  }
  if (loginRequiredProfiles.length) {
    lines.push("", "INSTAGRAM LOGIN REQUIRED — STATUS UNKNOWN (NOT OFFLINE)");
    for (const member of loginRequiredProfiles) {
      lines.push("• " + member.name + " — Instagram public page redirected to login — " + member.url);
    }
  }
  if (unknownProfiles.length) {
    lines.push("", "STATUS UNKNOWN — NOT CONFIRMED OFFLINE");
    for (const member of unknownProfiles) {
      const detail = state._checks?.[member.id]?.detail;
      lines.push("• " + member.name + " — " + member.platform + (detail ? " — " + String(detail).slice(0, 120) : "") + " — " + member.url);
    }
  }
  if (notChecked.length) {
    lines.push("", "NO CHECK RECORDED");
    for (const member of notChecked) lines.push("• " + member.name + " — " + member.platform + " — " + member.url);
  }
  if (!noRecordedLive.length) lines.push("All enabled profiles had at least one recorded LIVE session.");

  lines.push(
    "",
    "Note: Times and durations are estimates from periodic checks, not exact platform analytics. Instagram public-page checks may return unknown because of login walls, rate limits, or access challenges. Instagram is checked at most once every 30 minutes to reduce rate limiting. Unknown means the platform could not be checked and must not be interpreted as offline."
  );

  const message = lines.join("\n");
  for (let i = 0; i < message.length; i += 3900) {
    await send(message.slice(i, i + 3900));
  }

  console.log(
    "Daily summary sent for " + target +
    ". Members LIVE: " + wentLive.length +
    "; sessions: " + overlapping.length +
    "; estimated duration: " + formatDuration(totalDurationMs) + "."
  );
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
