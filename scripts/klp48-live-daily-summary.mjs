import { readFile } from "node:fs/promises";
const STATE_PATH = ".cache/klp48-live-state.json";
const TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const CHAT_ID = process.env.TELEGRAM_CHAT_ID;
const DRY_RUN = process.env.DRY_RUN === "true";
const TZ = "Asia/Kuala_Lumpur";
function dateKey(value) {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date(value));
  const get = (type) => parts.find((part) => part.type === type).value;
  return get("year") + "-" + get("month") + "-" + get("day");
}
function previousDayKey() {
  const today = dateKey(new Date());
  const [year, month, day] = today.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day - 1)).toISOString().slice(0, 10);
}
function formatTime(value) {
  return new Intl.DateTimeFormat("en-MY", { timeZone: TZ, hour: "2-digit", minute: "2-digit", hour12: true }).format(new Date(value));
}
async function send(message) {
  if (DRY_RUN) { console.log("[dry-run] " + message); return; }
  if (!TOKEN || !CHAT_ID) throw new Error("Missing TELEGRAM_BOT_TOKEN or TELEGRAM_CHAT_ID.");
  const response = await fetch("https://api.telegram.org/bot" + TOKEN + "/sendMessage", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ chat_id: CHAT_ID, text: message, disable_web_page_preview: true }), signal: AbortSignal.timeout(15000) });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data.ok) throw new Error("Telegram delivery failed: " + (data.description ?? response.status));
}
async function main() {
  const target = previousDayKey();
  let state = {};
  try { state = JSON.parse(await readFile(STATE_PATH, "utf8")); } catch { throw new Error("LIVE state cache was not found. Run the LIVE monitor first."); }
  const sessions = Array.isArray(state._sessions) ? state._sessions : [];
  const active = state._active && typeof state._active === "object" ? Object.values(state._active) : [];
  const daySessions = [...sessions, ...active.map((session) => ({ ...session, endedAt: null }))].filter((session) => {
    const start = dateKey(session.startedAt);
    const end = session.endedAt ? dateKey(session.endedAt) : dateKey(new Date());
    return start <= target && end >= target;
  }).sort((a, b) => new Date(a.startedAt) - new Date(b.startedAt));
  const lines = daySessions.map((session) => {
    const start = formatTime(session.startedAt);
    const end = session.endedAt ? formatTime(session.endedAt) : "Still LIVE at report time";
    return "• " + session.memberName + " — TikTok\n  " + start + " – " + end + "\n  " + session.url;
  });
  const message = "Arkib KLP48 — Daily LIVE Summary\n" + target + " (Malaysia time)\n\n" + (lines.length ? lines.join("\n\n") : "No LIVE sessions were recorded for this day.") + "\n\nSessions are based on five-minute checks; exact start/end times may differ by up to one check interval.";
  for (let i = 0; i < message.length; i += 3900) await send(message.slice(i, i + 3900));
  console.log("Daily summary sent for " + target + ". Sessions: " + daySessions.length);
}
main().catch((error) => { console.error(error); process.exitCode = 1; });