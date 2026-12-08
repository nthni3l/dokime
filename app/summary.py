"""Summaries: a short "where this stands" for each ticket and a "what's going on" for all of them.

With an AI provider set in Settings (Anthropic or OpenRouter) the text is written by the model;
without one Dokimē writes a plain summary from the timeline, so the vault always gets something.
"""
from __future__ import annotations

import json
import logging
from datetime import datetime
from zoneinfo import ZoneInfo

import httpx

from . import db

log = logging.getLogger("docket.summary")

DEFAULT_MODELS = {"anthropic": "claude-haiku-5-5", "openrouter": "anthropic/claude-haiku-5.5"}

SYSTEM = (
    "You keep a personal ticket log tidy. Write in plain British English, second person is fine, no hype, "
    "no headings unless asked. Never invent facts that are not in the timeline."
)


def tz() -> ZoneInfo:
    return ZoneInfo(db.settings().get("timezone") or "Europe/London")


def when(ts: float | None) -> str:
    return datetime.fromtimestamp(ts, tz()).strftime("%d %b %Y %H:%M") if ts else ""


def friendly(ts: float | None) -> str:
    """'Wed 9 Dec, 09:00', the same style the app shows for reminder times."""
    if not ts:
        return ""
    d = datetime.fromtimestamp(ts, tz())
    return f"{d:%a} {d.day} {d:%b}, {d:%H:%M}"


def short(ts: float | None) -> str:
    """'8 Dec', the same day-month style the app uses."""
    if not ts:
        return ""
    d = datetime.fromtimestamp(ts, tz())
    return f"{d.day} {d:%b}"


def short_date(iso: str) -> str:
    try:
        d = datetime.strptime(iso, "%Y-%m-%d")
    except (TypeError, ValueError):
        return iso or ""
    return f"{d.day} {d:%b}"


def timeline_text(t: dict, limit: int = 80) -> str:
    users = {u["id"]: u["name"] or u["username"] for u in db.q("select id,name,username from users")}
    lines = [f"Ticket {db.ref(t['id'])}: {t['title']}",
             f"Status: {t['status']}, priority: {t['priority']}, category: {t['category'] or '-'}, due: {t['due'] or '-'}",
             f"Opened {when(t['created'])}", "", "Description:", t["description"] or "(none)", "", "Timeline:"]
    evs = db.q("select * from events where ticket_id=? order by ts desc limit ?", (t["id"], limit))
    for e in reversed(evs):
        who = users.get(e["user_id"], "system")
        body = (e["body"] or "").strip().replace("\n", " ")
        lines.append(f"- {when(e['ts'])} {who} [{e['kind']}] {body[:600]}")
    return "\n".join(lines)


def plain_summary(t: dict) -> str:
    evs = db.q("select * from events where ticket_id=? order by ts desc", (t["id"],))
    notes = [e for e in evs if e["kind"] in ("note", "comment") and e["body"].strip()]
    files = db.one("select count(*) n from attachments where ticket_id=?", (t["id"],))["n"]
    head = f"{t['status'].replace('_', ' ').capitalize()}, {t['priority']} priority"
    if t["due"]:
        head += f", due {short_date(t['due'])}"
    parts = [head + "."]
    if notes:
        last = notes[0]["body"].strip().splitlines()[0]
        parts.append(f"Latest note ({short(notes[0]['ts'])}): {last[:280]}")
    elif t["description"]:
        parts.append(t["description"].strip().splitlines()[0][:280])
    else:
        parts.append("No notes yet.")
    if files:
        parts.append(f"{files} file{'s' if files != 1 else ''} attached.")
    return " ".join(parts)


def ask(prompt: str, max_tokens: int = 500) -> str:
    ai = db.settings()["ai"]
    provider, key = ai["provider"], ai["api_key"]
    if provider == "none" or not key:
        raise RuntimeError("no AI provider")
    model = ai["model"] or DEFAULT_MODELS.get(provider, "")
    if provider == "anthropic":
        r = httpx.post("https://api.anthropic.com/v1/messages", timeout=60, headers={
            "x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json"},
            json={"model": model, "max_tokens": max_tokens, "system": SYSTEM,
                  "messages": [{"role": "user", "content": prompt}]})
        r.raise_for_status()
        return "".join(b.get("text", "") for b in r.json()["content"] if b.get("type") == "text").strip()
    r = httpx.post("https://openrouter.ai/api/v1/chat/completions", timeout=60, headers={
        "Authorization": f"Bearer {key}", "X-Title": "Dokime"},
        json={"model": model, "max_tokens": max_tokens,
              "messages": [{"role": "system", "content": SYSTEM}, {"role": "user", "content": prompt}]})
    r.raise_for_status()
    return (r.json()["choices"][0]["message"]["content"] or "").strip()


def summarise(ticket_id: int, force: bool = False) -> dict:
    """Refresh one ticket's summary. AI is used at most once per `min_minutes` unless forced."""
    t = db.one("select * from tickets where id=?", (ticket_id,))
    if not t:
        return {}
    ai = db.settings()["ai"]
    text, by = "", "plain"
    use_ai = ai["provider"] != "none" and bool(ai["api_key"])
    recent = t["summary_at"] and db.now() - t["summary_at"] < 60 * float(ai.get("min_minutes") or 10)
    if use_ai and recent and t["summary_by"] == "ai" and not force:
        return t  # the vault sync comes back for it once the wait is over
    if use_ai:
        try:
            text = ask(
                "Summarise this ticket in at most 90 words as two short paragraphs: first what has happened, "
                "then where it stands and the next step (say if the next step is unclear).\n\n" + timeline_text(t))
            by = "ai"
        except Exception as e:  # noqa: BLE001
            log.warning("AI summary failed for %s: %s", ticket_id, e)
    if not text:
        text = plain_summary(t)
    db.x("update tickets set summary=?, summary_at=?, summary_by=? where id=?", (text, db.now(), by, ticket_id))
    return db.one("select * from tickets where id=?", (ticket_id,))


def overview() -> tuple[str, str]:
    """A short "what's going on" across all open tickets for the vault's hub note."""
    open_t = db.q("select * from tickets where status!='done' order by updated desc limit 40")
    if not open_t:
        return "Nothing open. Everything is done.", "plain"
    lines = [f"- {db.ref(t['id'])} [{t['status']}, {t['priority']}{', due ' + t['due'] if t['due'] else ''}] "
             f"{t['title']}: {(t['summary'] or '').replace(chr(10), ' ')[:300]}" for t in open_t]
    try:
        return ask("Here are my open tickets with their summaries. In at most 120 words, tell me what's going on: "
                   "what needs attention first (urgent, overdue, waiting on someone) and what's moving. "
                   "Refer to tickets by their DK number.\n\n" + "\n".join(lines), 400), "ai"
    except Exception:  # noqa: BLE001
        by_status: dict[str, int] = {}
        for t in open_t:
            by_status[t["status"]] = by_status.get(t["status"], 0) + 1
        urgent = [t for t in open_t if t["priority"] in ("urgent", "high")]
        today = datetime.now(tz()).strftime("%Y-%m-%d")
        overdue = [t for t in open_t if t["due"] and t["due"] < today]
        txt = ", ".join(f"{n} {s.replace('_', ' ')}" for s, n in by_status.items()) + "."
        if overdue:
            txt += " Overdue: " + "; ".join(f"{db.ref(t['id'])} {t['title']} (due {t['due']})" for t in overdue[:6]) + "."
            urgent = [t for t in urgent if t not in overdue]
        if urgent:
            txt += " Needs attention: " + "; ".join(f"{db.ref(t['id'])} {t['title']}" for t in urgent[:6]) + "."
        return txt, "plain"


def events_json(meta: str) -> dict:
    try:
        return json.loads(meta or "{}")
    except ValueError:
        return {}
