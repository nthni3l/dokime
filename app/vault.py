"""Obsidian: one note per ticket plus a hub note, written to a local folder or over WebDAV (Nextcloud).

A ticket is "dirty" when it changed after its note was last written. The loop refreshes the summary
and rewrites the note, then rewrites the hub note if anything moved. Writing over WebDAV means
Nextcloud indexes the file itself, so no `occ files:scan` is needed.
"""
from __future__ import annotations

import asyncio
import json
import logging
import re
import urllib.parse
from pathlib import Path

import httpx

from . import db, summary

log = logging.getLogger("docket.vault")
STATE = {"last_run": None, "last_error": None, "written": 0}


def _safe(name: str) -> str:
    name = re.sub(r'[\\/:*?"<>|#^\[\]]', " ", name)
    return re.sub(r"\s+", " ", name).strip()[:80] or "Untitled"


def note_name(t: dict) -> str:
    return f"{db.ref(t['id'])} {_safe(t['title'])}.md"


class Target:
    def __init__(self, cfg: dict):
        self.cfg = cfg
        self.folder = (cfg.get("folder") or "Tickets").strip("/")

    def write(self, rel: str, text: str) -> None: ...
    def delete(self, rel: str) -> None: ...


class DirTarget(Target):
    def _p(self, rel: str) -> Path:
        return Path(self.cfg["dir"]) / self.folder / rel

    def write(self, rel, text):
        p = self._p(rel)
        p.parent.mkdir(parents=True, exist_ok=True)
        tmp = p.with_suffix(".tmp")
        tmp.write_text(text, encoding="utf-8")
        tmp.replace(p)

    def delete(self, rel):
        try:
            self._p(rel).unlink()
        except FileNotFoundError:
            pass


class DavTarget(Target):
    def __init__(self, cfg):
        super().__init__(cfg)
        self.client = httpx.Client(auth=(cfg["username"], cfg["password"]), timeout=30)
        self._made: set[str] = set()

    def _url(self, rel: str) -> str:
        path = f"{self.folder}/{rel}" if self.folder else rel
        return self.cfg["webdav_url"].rstrip("/") + "/" + urllib.parse.quote(path)

    def _mkdirs(self, rel: str) -> None:
        parts = (f"{self.folder}/{rel}" if self.folder else rel).split("/")[:-1]
        cur = ""
        for part in parts:
            cur = f"{cur}/{part}" if cur else part
            if cur in self._made:
                continue
            r = self.client.request("MKCOL", self.cfg["webdav_url"].rstrip("/") + "/" + urllib.parse.quote(cur) + "/")
            if r.status_code not in (201, 405):  # 405 = already there
                raise RuntimeError(f"MKCOL {cur} -> {r.status_code}")
            self._made.add(cur)

    def write(self, rel, text):
        self._mkdirs(rel)
        r = self.client.put(self._url(rel), content=text.encode("utf-8"),
                            headers={"Content-Type": "text/markdown; charset=utf-8"})
        if r.status_code >= 300:
            raise RuntimeError(f"PUT {rel} -> {r.status_code}")

    def delete(self, rel):
        r = self.client.delete(self._url(rel))
        if r.status_code >= 300 and r.status_code != 404:
            raise RuntimeError(f"DELETE {rel} -> {r.status_code}")


def target() -> Target | None:
    cfg = db.settings()["vault"]
    if cfg["mode"] == "dir" and cfg["dir"]:
        return DirTarget(cfg)
    if cfg["mode"] == "webdav" and cfg["webdav_url"] and cfg["username"]:
        return DavTarget(cfg)
    return None


def _date(ts: float | None) -> str:
    return summary.when(ts)[:11].strip() if ts else ""


def _iso(ts: float | None) -> str:
    from datetime import datetime
    return datetime.fromtimestamp(ts, summary.tz()).strftime("%Y-%m-%d") if ts else ""


KIND_LABEL = {
    "created": "Opened", "note": "Note", "comment": "Comment", "status": "Status", "priority": "Priority",
    "file": "File", "link": "Linked file", "reminder": "Reminder set", "reminder_sent": "Reminder sent",
    "edit": "Edited", "reopened": "Reopened",
}


def render(t: dict) -> str:
    base = (db.settings().get("public_url") or "").rstrip("/")
    users = {u["id"]: u["name"] or u["username"] for u in db.q("select id,name,username from users")}
    tags = ["ticket", f"ticket/{t['status']}"] + ([f"ticket/{_safe(t['category']).lower().replace(' ', '-')}"] if t["category"] else [])
    fm = [
        "---", "type: ticket", f"ref: {db.ref(t['id'])}", f"status: {t['status']}", f"priority: {t['priority']}",
        f"category: {json.dumps(t['category'] or '')}", f"created: {_iso(t['created'])}", f"updated: {_iso(t['updated'])}",
    ]
    if t["due"]:
        fm.append(f"due: {t['due']}")
    if t["closed"]:
        fm.append(f"closed: {_iso(t['closed'])}")
    if base:
        fm.append(f"docket: {base}/t/{t['id']}")
    fm += ["tags:"] + [f"  - {x}" for x in tags] + ["---", ""]
    out = fm + [f"# {t['title']}", ""]
    out += [f"> [!summary] Where it stands{' (AI)' if t['summary_by'] == 'ai' else ''}",
            *[f"> {line}" if line else ">" for line in (t["summary"] or "No summary yet.").splitlines()], ""]
    if base:
        out += [f"[Open in Dokimē]({base}/t/{t['id']})", ""]
    if t["description"]:
        out += ["## Description", "", t["description"].strip(), ""]

    att = db.q("select * from attachments where ticket_id=? order by ts", (t["id"],))
    if att:
        out += ["## Files", ""]
        for a in att:
            where = f"`{a['root']}:/{a['path']}`" if a["kind"] == "path" else (a["url"] or "uploaded")
            link = f"[{a['name']}]({base}/api/attachments/{a['id']}/raw)" if base and a["kind"] != "url" else a["name"]
            if a["kind"] == "url":
                link = f"[{a['name']}]({a['url']})"
            out.append(f"- {link} · {where if a['kind'] == 'path' else ('link' if a['kind'] == 'url' else 'uploaded')}")
        out.append("")

    rems = db.q("select * from reminders where ticket_id=? and active=1 order by at", (t["id"],))
    if rems:
        out += ["## Reminders", ""]
        for r in rems:
            rep = {"none": "once", "weekdays": "weekdays"}.get(r["repeat"], r["repeat"])
            out.append(f"- {summary.when(r['at'])} ({rep}) {r['message']}".rstrip())
        out.append("")

    out += ["## Timeline", ""]
    for e in db.q("select * from events where ticket_id=? order by ts", (t["id"],)):
        label = KIND_LABEL.get(e["kind"], e["kind"])
        who = users.get(e["user_id"], "Dokimē")
        body = (e["body"] or "").strip()
        head = f"- **{summary.when(e['ts'])}** · {label} · {who}"
        if e["kind"] in ("note", "comment") and body:
            out.append(head)
            out += [f"  {line}" for line in body.splitlines()]
        else:
            out.append(head + (f": {body}" if body else ""))
    out.append("")
    return "\n".join(out)


def render_hub(text: str, by: str) -> str:
    rows = db.q("select * from tickets order by case status when 'done' then 1 else 0 end, "
                "case priority when 'urgent' then 0 when 'high' then 1 when 'normal' then 2 else 3 end, updated desc")
    out = ["---", "type: hub", "---", "", "# Tickets", "",
           f"> [!info] What's going on{' (AI)' if by == 'ai' else ''}", *[f"> {l}" if l else ">" for l in text.splitlines()],
           "", f"Updated {summary.when(db.now())} by Dokimē. Each ticket has its own note in this folder.", ""]
    for status, label in (("open", "Open"), ("in_progress", "In progress"), ("waiting", "Waiting"), ("done", "Done (latest 25)")):
        group = [t for t in rows if t["status"] == status]
        if status == "done":
            group = sorted(group, key=lambda t: t["closed"] or 0, reverse=True)[:25]
        if not group:
            continue
        out += [f"## {label}", ""]
        for t in group:
            extra = f" · due {t['due']}" if t["due"] else ""
            out.append(f"- [[{note_name(t)[:-3]}]] · {t['priority']}{extra}")
        out.append("")
    return "\n".join(out)


def sync_once(force_all: bool = False) -> int:
    tgt = target()
    if not tgt:
        return 0
    dirty = db.q("select id from tickets" + ("" if force_all else " where vault_at is null or updated > vault_at"))
    for row in dirty:
        t = summary.summarise(row["id"])
        if not force_all and t["vault_path"] and (t["summary_at"] or 0) < t["updated"]:
            continue  # the AI summary is waiting out its rate limit; write the note once it's fresh
        name = note_name(t)
        if t["vault_path"] and t["vault_path"] != name:
            tgt.delete(t["vault_path"])
        tgt.write(name, render(t))
        db.x("update tickets set vault_path=?, vault_at=? where id=?", (name, db.now(), t["id"]))
    deleted = db.kv_get("vault_deleted", [])
    for name in deleted:
        tgt.delete(name)
    if deleted:
        db.kv_set("vault_deleted", [])
    if dirty or deleted or force_all or not db.kv_get("hub_written"):
        text, by = summary.overview()
        tgt.write("Tickets Hub.md", render_hub(text, by))
        db.kv_set("hub_written", db.now())
    STATE["written"] += len(dirty)
    return len(dirty)


async def loop() -> None:
    while True:
        try:
            await asyncio.to_thread(sync_once)
            STATE["last_error"] = None
        except Exception as e:  # noqa: BLE001
            STATE["last_error"] = str(e)
            log.exception("vault sync")
        STATE["last_run"] = db.now()
        await asyncio.sleep(60)
