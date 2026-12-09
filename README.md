# Arkib KLP48 — After Hours

A single-file fan archive for KLP48: discography, schedule, members, news,
birthdays and videos. Dark/light themes, English/Bahasa Melayu, and an in-page
YouTube player.

**Live:** https://tarapimana.github.io/arkibklp48/
**Repo:** https://github.com/tarapimana/arkibklp48

## Files

| File | Purpose |
| --- | --- |
| `index.html` | The entire site (self-contained: markup, CSS, JS, artwork) |
| `arkib-klp48-player.zip` | Offline bundle with launch scripts for macOS/Windows/Linux |

## Deploying

GitHub Pages serves `main` / root. Any push that changes `index.html` rebuilds
the site in about a minute.

```bash
git add index.html
git commit -m "Update site"
git push origin main
```

## Note on the player

YouTube blocks embeds opened from `file://`, so the album player only works over
http(s) — which means the live Pages URL, or the local server scripts inside the
zip.
