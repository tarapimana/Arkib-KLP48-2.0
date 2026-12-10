#!/usr/bin/env python3
"""Import every Instagram reel of @klp48official into the video archive.

The site keeps its data inline (const VIDEOS = [...] in each HTML page), so this
script fetches the reel list with yt-dlp, stores the covers under
assets/instagram/, and rewrites the embedded array on every page.

Usage:
  python3 scripts/instagram-import.py --cookies cookies.txt
  python3 scripts/instagram-import.py --from-json reels.json --skip-covers
"""

from __future__ import annotations

import argparse
import datetime as dt
import io
import json
import os
import re
import subprocess
import sys
import time
import urllib.parse
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PAGES = [
    "videos.html",
    "index.html",
    "live.html",
    "sorter.html",
    "oshi-sorter.html",
    "games.html",
]
IG_USERNAME = "klp48official"
PROFILE_URL = "https://www.instagram.com/klp48official/"
IG_APP_ID = "936619743392459"
IG_API = "https://www.instagram.com/api/v1"
COVER_DIR = os.path.join(ROOT, "assets", "instagram")
UA = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
)
ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"
IG_EPOCH_MS = 1314220021721
SHORTCODE_RE = re.compile(r"^[A-Za-z0-9_-]{5,}$")


def shortcode_date(code: str) -> str | None:
    """Instagram shortcodes embed the creation time in the media id."""
    if not SHORTCODE_RE.match(code):
        return None
    n = 0
    for ch in code:
        n = n * 64 + ALPHABET.index(ch)
    ts = (n >> 23) + IG_EPOCH_MS
    try:
        return dt.datetime.fromtimestamp(ts / 1000, dt.timezone.utc).strftime("%Y-%m-%d")
    except (OverflowError, OSError, ValueError):
        return None


def clean_title(value: str) -> str:
    title = " ".join((value or "").split()).strip()
    return title or "KLP48 reel"


def entry_date(entry: dict) -> str | None:
    code = entry.get("id") or ""
    date = shortcode_date(code)
    if date:
        return date
    ts = entry.get("timestamp") or entry.get("release_timestamp")
    if isinstance(ts, (int, float)) and ts > 0:
        return dt.datetime.fromtimestamp(ts, dt.timezone.utc).strftime("%Y-%m-%d")
    upload = entry.get("upload_date")
    if isinstance(upload, str) and re.match(r"^\d{8}$", upload):
        return f"{upload[:4]}-{upload[4:6]}-{upload[6:]}"
    return None


def entry_kind(entry: dict) -> str:
    url = entry.get("url") or entry.get("webpage_url") or ""
    match = re.search(r"instagram\.com/(reel|p|tv)/", url)
    return match.group(1) if match else "reel"


def entry_cover(entry: dict) -> str | None:
    thumbs = entry.get("thumbnails") or []
    for thumb in reversed(thumbs):
        url = (thumb or {}).get("url")
        if url:
            return url
    return entry.get("thumbnail")


def oembed_cover(code: str) -> str | None:
    if not SHORTCODE_RE.match(code):
        return None
    url = f"https://www.instagram.com/api/v1/oembed/?url=https://www.instagram.com/reel/{code}/"
    request = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "application/json"})
    try:
        with urllib.request.urlopen(request, timeout=25) as response:
            payload = json.loads(response.read().decode("utf-8", "replace"))
    except Exception as exc:  # noqa: BLE001 - a missing cover must not stop the import
        print(f"  cover lookup failed for {code}: {exc}")
        return None
    return payload.get("thumbnail_url")


def cookies_from_header(raw: str) -> str:
    """Turn a raw Cookie header, a bare sessionid, or an exported cookies.txt into a temp file."""
    import tempfile

    raw = (raw or "").strip()
    if raw.lower().startswith("cookie:"):
        raw = raw[7:].strip()
    if not raw:
        raise SystemExit("the cookie value is empty")

    # A bare sessionid value pasted on its own.
    if "=" not in raw and "\t" not in raw:
        raw = f"sessionid={raw}"

    # Already in Netscape cookies.txt format (tabs, seven columns).
    lines = [line for line in raw.splitlines() if line.strip()]
    data_lines = [line for line in lines if not line.startswith("#") or line.startswith("#HttpOnly_")]
    if any("\t" in line for line in data_lines):
        rows = [line.split("\t") for line in data_lines]
        if not any(len(row) >= 7 and row[5] == "sessionid" for row in rows):
            raise SystemExit("the cookies file did not contain a sessionid")
        handle = tempfile.NamedTemporaryFile("w", prefix="ig-cookies-", suffix=".txt", delete=False)
        with handle:
            handle.write(raw.rstrip("\n") + "\n")
        return handle.name

    pairs = []
    for part in raw.split(";"):
        part = part.strip()
        if not part or "=" not in part:
            continue
        name, value = part.split("=", 1)
        name, value = name.strip(), value.strip()
        if not re.fullmatch(r"[A-Za-z0-9_.\-]+", name) or "\n" in value:
            continue
        pairs.append((name, value))
    if not any(name == "sessionid" for name, _ in pairs):
        raise SystemExit("the cookie value did not contain a sessionid")
    handle = tempfile.NamedTemporaryFile("w", prefix="ig-cookies-", suffix=".txt", delete=False)
    with handle:
        handle.write("# Netscape HTTP Cookie File\n")
        for name, value in pairs:
            handle.write(f".instagram.com\tTRUE\t/\tTRUE\t1893456000\t{name}\t{value}\n")
    return handle.name


def fetch_playlist(cookies: str, url: str) -> dict:
    command = [
        sys.executable,
        "-m",
        "yt_dlp",
        "--flat-playlist",
        "--sleep-requests",
        "1",
        "--no-warnings",
        "--cookies",
        cookies,
        "-J",
        url,
    ]
    print("running:", " ".join(command[:3]), "...")
    result = subprocess.run(command, capture_output=True, text=True)
    if result.returncode != 0:
        sys.stderr.write(result.stderr[-4000:])
        raise SystemExit("yt-dlp failed - is the session cookie still valid?")
    return json.loads(result.stdout)


def cookies_to_header(path: str) -> str:
    """Read a Netscape cookie file back into a Cookie request header."""
    pairs = []
    with open(path, encoding="utf-8") as handle:
        for line in handle:
            line = line.strip()
            if not line or (line.startswith("#") and not line.startswith("#HttpOnly_")):
                continue
            if line.startswith("#HttpOnly_"):
                line = line[len("#HttpOnly_") :]
            row = line.split("\t")
            if len(row) >= 7 and row[5] and row[6]:
                pairs.append((row[5], row[6]))
    return "; ".join(f"{name}={value}" for name, value in pairs)


def api_get(url: str, cookie_header: str) -> dict | None:
    """Call one of Instagram's private JSON endpoints as the logged-in browser would."""
    csrf = ""
    for part in cookie_header.split(";"):
        name, _, value = part.strip().partition("=")
        if name == "csrftoken":
            csrf = value
    headers = {
        "User-Agent": UA,
        "Accept": "*/*",
        "Accept-Language": "en-US,en;q=0.9",
        "X-IG-App-ID": IG_APP_ID,
        "X-IG-WWW-Claim": "0",
        "X-ASBD-ID": "129477",
        "X-Requested-With": "XMLHttpRequest",
        "Referer": f"https://www.instagram.com/{IG_USERNAME}/",
        "Cookie": cookie_header,
    }
    if csrf:
        headers["X-CSRFToken"] = csrf
    request = urllib.request.Request(url, headers=headers)
    try:
        with urllib.request.urlopen(request, timeout=30) as response:
            return json.loads(response.read().decode("utf-8", "replace"))
    except Exception as exc:  # noqa: BLE001 - caller decides whether to fall back
        print(f"  Instagram API request failed: {url} -> {exc}")
        return None


def fetch_via_api(cookie_header: str) -> dict | None:
    """Enumerate every reel (product_type=clips) through the logged-in web API."""
    profile = api_get(f"{IG_API}/users/web_profile_info/?username={IG_USERNAME}", cookie_header)
    user = ((profile or {}).get("data") or {}).get("user") or {}
    uid = user.get("id")
    if not uid:
        print("  could not resolve the profile id - is the session cookie still valid?")
        return None

    entries: list[dict] = []
    seen: set[str] = set()
    max_id: str | None = None
    while True:
        url = f"{IG_API}/feed/user/{uid}/?count=12"
        if max_id:
            url += "&max_id=" + urllib.parse.quote(max_id, safe="")
        payload = api_get(url, cookie_header)
        if not payload:
            break
        for item in payload.get("items") or []:
            if item.get("product_type") != "clips":
                continue
            code = (item.get("code") or "").strip()
            if not code or code in seen:
                continue
            candidates = (item.get("image_versions2") or {}).get("candidates") or []
            thumb = candidates[0].get("url") if candidates else None
            caption = ((item.get("caption") or {}).get("text")) or ""
            entries.append(
                {
                    "id": code,
                    "title": caption,
                    "url": f"https://www.instagram.com/reel/{code}/",
                    "thumbnails": [{"url": thumb}] if thumb else [],
                }
            )
            seen.add(code)
        print(f"  fetched {len(entries)} reels so far")
        max_id = payload.get("next_max_id")
        if not payload.get("more_available") or not max_id:
            break
        time.sleep(2)

    if not entries:
        print("  the API returned no reels")
        return None
    return {"entries": entries}


def load_covers_from_disk(code: str) -> bool:
    return os.path.exists(os.path.join(COVER_DIR, f"{code}.jpg"))


def save_cover(code: str, url: str | None, refresh: bool) -> bool:
    path = os.path.join(COVER_DIR, f"{code}.jpg")
    if not refresh and os.path.exists(path):
        return True
    if not url:
        return False
    request = urllib.request.Request(url, headers={"User-Agent": UA, "Referer": "https://www.instagram.com/"})
    try:
        with urllib.request.urlopen(request, timeout=40) as response:
            raw = response.read()
    except Exception as exc:  # noqa: BLE001
        print(f"  cover download failed for {code}: {exc}")
        return False
    try:
        from PIL import Image
    except ImportError:
        with open(path, "wb") as handle:
            handle.write(raw)
        return True
    try:
        image = Image.open(io.BytesIO(raw)).convert("RGB")
    except Exception as exc:  # noqa: BLE001
        print(f"  cover decode failed for {code}: {exc}")
        return False
    width, height = image.size
    if width > 400:
        image = image.resize((400, round(height * 400 / width)), Image.LANCZOS)
    image.save(path, "JPEG", quality=80, optimize=True)
    return True


def merge_into_pages(entries: list[dict]) -> dict[str, int]:
    totals = {}
    for page in PAGES:
        path = os.path.join(ROOT, page)
        with open(path, encoding="utf-8") as handle:
            html = handle.read()
        match = re.search(r"const VIDEOS = (\[.*?\]);", html, re.S)
        if not match:
            raise SystemExit(f"{page}: could not find the embedded VIDEOS array")
        videos = [item for item in json.loads(match.group(1)) if item.get("platform") != "instagram"]
        videos.extend(entries)
        videos.sort(key=lambda item: item.get("date", ""), reverse=True)
        payload = json.dumps(videos, ensure_ascii=False, separators=(",", ":"))
        html = html[: match.start()] + f"const VIDEOS = {payload};" + html[match.end() :]
        html = re.sub(
            r'(id="vCountIg">)\d+',
            lambda m: f"{m.group(1)}{len(entries)}",
            html,
            count=1,
        )
        with open(path, "w", encoding="utf-8") as handle:
            handle.write(html)
        totals[page] = len(videos)
    return totals


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--cookies", help="Netscape cookie file exported from a logged-in browser")
    parser.add_argument("--cookie-header", help="raw Cookie header taken from a logged-in request")
    parser.add_argument("--from-json", help="reuse a previous yt-dlp -J dump instead of fetching")
    parser.add_argument("--url", default=PROFILE_URL)
    parser.add_argument("--skip-covers", action="store_true", help="do not download covers")
    parser.add_argument("--refresh-covers", action="store_true", help="re-download covers that already exist")
    args = parser.parse_args()

    temporary_cookie = None
    if args.from_json:
        with open(args.from_json, encoding="utf-8") as handle:
            playlist = json.load(handle)
    elif args.cookies or args.cookie_header:
        cookies = args.cookies
        if not cookies:
            cookies = temporary_cookie = cookies_from_header(args.cookie_header)
        try:
            header = cookies_to_header(cookies)
            print("trying the Instagram web API ...")
            playlist = fetch_via_api(header)
            if playlist:
                print(f"API returned {len(playlist['entries'])} reels")
            else:
                print("falling back to yt-dlp ...")
                playlist = fetch_playlist(cookies, args.url)
        finally:
            if temporary_cookie:
                os.unlink(temporary_cookie)
    else:
        parser.error("one of --cookies, --cookie-header or --from-json is required")

    raw_entries = playlist.get("entries") or []
    print(f"playlist returned {len(raw_entries)} entries")
    os.makedirs(COVER_DIR, exist_ok=True)

    entries: list[dict] = []
    seen: set[str] = set()
    for raw in raw_entries:
        if not isinstance(raw, dict):
            continue
        code = (raw.get("id") or "").strip()
        if not SHORTCODE_RE.match(code) or code in seen:
            continue
        date = entry_date(raw)
        if not date:
            print(f"  skipping {code}: no date")
            continue
        kind = entry_kind(raw)
        title = clean_title(raw.get("title") or raw.get("description") or raw.get("fulltitle"))
        thumb = f"assets/instagram/{code}.jpg"
        if args.skip_covers:
            if not load_covers_from_disk(code):
                print(f"  skipping {code}: cover missing on disk")
                continue
        else:
            cover = entry_cover(raw) or oembed_cover(code)
            if not save_cover(code, cover, args.refresh_covers):
                if not load_covers_from_disk(code):
                    if not cover:
                        print(f"  skipping {code}: no cover available")
                        continue
                    thumb = cover
                    print(f"  {code}: keeping remote cover for now")
        seen.add(code)
        entries.append(
            {
                "title": title,
                "id": code,
                "kind": kind,
                "url": f"https://www.instagram.com/{kind}/{code}/",
                "platform": "instagram",
                "date": date,
                "thumb": thumb,
            }
        )

    if not entries:
        print("nothing to import")
        return 1

    entries.sort(key=lambda item: item["date"], reverse=True)
    totals = merge_into_pages(entries)
    print(f"imported {len(entries)} reels ({entries[0]['date']} -> {entries[-1]['date']})")
    for page, total in totals.items():
        print(f"  {page}: {total} videos")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
