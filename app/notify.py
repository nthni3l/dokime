"""Reminders: Discord webhook and email, plus the loop that sends them when they fall due."""
from __future__ import annotations

import asyncio
import logging
import smtplib
import ssl
from datetime import datetime, timedelta
from email.message import EmailMessage
from zoneinfo import ZoneInfo

import httpx

from . import db

log = logging.getLogger("docket.notify")
PINK = 0xE3A3AD  # the logo's rose


class NotifyError(Exception):
    pass


def ticket_url(t: dict) -> str:
    base = (db.settings().get("public_url") or "").rstrip("/")
    return f"{base}/t/{t['id']}" if base else ""


def send_discord(title: str, body: str, url: str = "", fields: list[tuple[str, str]] | None = None) -> None:
    s = db.settings()["discord"]
    if not s["webhook_url"]:
        raise NotifyError("No Discord webhook is set up in Settings.")
    embed = {"title": title[:256], "description": body[:3500], "color": PINK,
             "fields": [{"name": k, "value": v[:1000], "inline": True} for k, v in (fields or []) if v]}
    if url:
        embed["url"] = url
    payload = {"username": "Dokimē", "embeds": [embed], "allowed_mentions": {"parse": ["users", "roles"]}}
    if s.get("mention"):
        payload["content"] = s["mention"]
    r = httpx.post(s["webhook_url"], json=payload, timeout=15)
    if r.status_code >= 300:
        raise NotifyError(f"Discord answered {r.status_code}: {r.text[:200]}")


def send_email(subject: str, body: str, to: str | None = None) -> None:
    s = db.settings()["email"]
    to = to or s["to"]
    if not (s["host"] and s["from"] and to):
        raise NotifyError("Email needs a server, a From address and a To address in Settings.")
    msg = EmailMessage()
    msg["Subject"], msg["From"], msg["To"] = subject, s["from"], to
    msg.set_content(body)
    ctx = ssl.create_default_context()
    port = int(s["port"] or 587)
    if s["security"] == "ssl":
        server = smtplib.SMTP_SSL(s["host"], port, context=ctx, timeout=20)
    else:
        server = smtplib.SMTP(s["host"], port, timeout=20)
        if s["security"] == "starttls":
            server.starttls(context=ctx)
    try:
        if s["username"]:
            server.login(s["username"], s["password"])
        server.send_message(msg)
    finally:
        server.quit()


def fire(rem: dict, t: dict) -> list[str]:
    """Send one reminder on each of its channels. Returns the errors (empty when all went)."""
    import json
    title = f"⏰ {db.ref(t['id'])} · {t['title']}"
    msg = rem["message"] or "Reminder for this ticket."
    url = ticket_url(t)
    errors = []
    for ch in json.loads(rem["channels"] or "[]"):
        try:
            if ch == "discord":
                send_discord(title, msg, url, [("Status", t["status"].replace("_", " ")), ("Priority", t["priority"])])
            elif ch == "email":
                send_email(f"Reminder: {db.ref(t['id'])} {t['title']}",
                           f"{msg}\n\nStatus: {t['status'].replace('_', ' ')}\nPriority: {t['priority']}\n{url}".strip())
        except Exception as e:  # noqa: BLE001
            errors.append(f"{ch}: {e}")
    return errors


def next_at(at: float, repeat: str) -> float | None:
    if repeat == "none":
        return None
    tz = ZoneInfo(db.settings().get("timezone") or "Europe/London")
    d = datetime.fromtimestamp(at, tz)
    step = {"daily": timedelta(days=1), "weekdays": timedelta(days=1), "weekly": timedelta(weeks=1)}.get(repeat)
    if repeat == "monthly":
        m = d.month % 12 + 1
        y = d.year + (d.month == 12)
        day = min(d.day, 28)
        return d.replace(year=y, month=m, day=day).timestamp()
    if not step:
        return None
    n = d + step
    while repeat == "weekdays" and n.weekday() >= 5:
        n += timedelta(days=1)
    # Keep the wall-clock time across DST changes.
    return n.replace(tzinfo=None).replace(tzinfo=tz).timestamp()


def run_due() -> int:
    sent = 0
    for rem in db.q("select * from reminders where active=1 and at<=? order by at limit 50", (db.now(),)):
        t = db.one("select * from tickets where id=?", (rem["ticket_id"],))
        if not t:
            db.x("update reminders set active=0 where id=?", (rem["id"],))
            continue
        errors = fire(rem, t)
        nxt = next_at(rem["at"], rem["repeat"])
        # A repeating reminder that was missed for a while skips ahead rather than firing a burst.
        while nxt is not None and nxt <= db.now():
            nxt = next_at(nxt, rem["repeat"])
        db.x("update reminders set last_sent=?, last_error=?, at=coalesce(?,at), active=? where id=?",
             (db.now(), "; ".join(errors) or None, nxt, 1 if nxt else 0, rem["id"]))
        db.x("insert into events(ticket_id,ts,kind,body,meta,internal) values(?,?,?,?,?,1)",
             (t["id"], db.now(), "reminder_sent", rem["message"] or "",
              __import__("json").dumps({"reminder_id": rem["id"], "errors": errors})))
        sent += 1
    return sent


async def loop() -> None:
    while True:
        try:
            await asyncio.to_thread(run_due)
        except Exception:  # noqa: BLE001
            log.exception("reminder loop")
        await asyncio.sleep(30)
