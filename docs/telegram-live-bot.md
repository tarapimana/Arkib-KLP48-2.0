# KLP48 LIVE Telegram Monitor

This monitor runs from GitHub Actions every five minutes. It reads the active-member handles in data/klp48-live-members.json, checks each enabled TikTok and Instagram profile through the open-source yt-dlp extractor, and sends a Telegram message when a profile changes from offline/unknown to positively detected LIVE.

## 1. Create a Telegram bot

1. Open [@BotFather](https://t.me/BotFather) in Telegram.
2. Use /newbot and follow its instructions.
3. Copy the bot token. Do not commit it or paste it into source files.
4. Create a Telegram group or channel for KLP48 LIVE alerts and add the bot. For a channel, grant the bot permission to post messages.
5. Obtain the destination chat ID. For a private group, a Telegram bot that displays chat IDs can help; for a channel, use its channel ID.

## 2. Add GitHub Actions secrets

In the repository, open Settings → Secrets and variables → Actions → New repository secret and add:

- TELEGRAM_BOT_TOKEN — token from BotFather.
- TELEGRAM_CHAT_ID — group/channel destination ID.

Never put either value in the repository, workflow YAML, screenshots, or public issues.

## 3. Review member handles

The initial list is copied from the member directory embedded in index.html and includes members whose archive category is active. Check that each TikTok and Instagram handle is still correct. Set enabled to false for any account you do not want checked.

## 4. Test it

1. Open Actions → KLP48 LIVE Telegram Monitor.
2. Choose Run workflow.
3. First run with Send a Telegram connection test enabled to verify delivery.
4. The normal scheduled workflow runs every five minutes after the workflow is on the default branch.

## Important limitations

- GitHub's schedule is best-effort; a five-minute cron does not guarantee an exact five-minute alert.
- TikTok and Instagram do not provide a universal, unrestricted public LIVE-start API for every member account. This project uses public-page extraction via yt-dlp; platform changes, login walls, rate limits, regional restrictions, or extractor breakage can produce an unknown result. Unknown results are not treated as offline and do not trigger alerts.
- Detection is therefore best-effort, not guaranteed. A successful Telegram test proves message delivery only; it does not prove platform detection.
- This first version sends alerts to one configured Telegram group/channel. It does not yet implement individual subscriber management commands such as /start and /stop.
- The monitor sends a notification only when a profile is positively detected LIVE and was not already marked LIVE. State is persisted using GitHub Actions cache to reduce duplicate notifications.
