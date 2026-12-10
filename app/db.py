"""SQLite storage for Dokimē: users, sessions, tickets, the timeline, files, reminders and settings."""
from __future__ import annotations

import copy
import json
import os
import sqlite3
import threading
import time
from pathlib import Path

DATA_DIR = Path(os.environ.get("DOCKET_DATA", "/var/lib/docket"))
DB_PATH = DATA_DIR / "docket.db"
FILES_DIR = DATA_DIR / "files"

_lock = threading.RLock()
_conn: sqlite3.Connection | None = None

SCHEMA = """
create table if not exists kv (k text primary key, v text not null);
create table if not exists users (
    id integer primary key, sub text unique not null, username text not null, name text not null default '',
    email text not null default '', role text not null, created real not null, last_seen real);
create table if not exists sessions (
    token text primary key, user_id integer not null, expires real not null);
create table if not exists tickets (
    id integer primary key, title text not null, description text not null default '',
    status text not null default 'open', priority text not null default 'normal', category text not null default '',
    due text, created_by integer not null, created real not null, updated real not null, closed real,
    summary text not null default '', summary_at real, summary_by text not null default '',
    vault_path text, vault_at real);
create table if not exists events (
    id integer primary key, ticket_id integer not null, ts real not null, user_id integer,
    kind text not null, body text not null default '', meta text not null default '{}', internal integer not null default 0);
create index if not exists events_ticket on events(ticket_id, ts);
create table if not exists blobs (
    sha256 text primary key, size integer not null, mime text not null, created real not null);
create table if not exists attachments (
    id integer primary key, ticket_id integer not null, kind text not null, name text not null,
    sha256 text, root text, path text, url text, size integer, mime text not null default '',
    added_by integer, ts real not null);
create index if not exists attachments_ticket on attachments(ticket_id);
create table if not exists reminders (
    id integer primary key, ticket_id integer not null, at real not null, repeat text not null default 'none',
    channels text not null default '["discord"]', message text not null default '', active integer not null default 1,
    last_sent real, last_error text, created_by integer, created real not null);
create index if not exists reminders_due on reminders(active, at);
"""

STATUSES = ["open", "in_progress", "waiting", "done"]
PRIORITIES = ["low", "normal", "high", "urgent"]

DEFAULT_SETTINGS: dict = {
    "timezone": "Europe/London",
    "discord": {"webhook_url": "", "mention": ""},
    "email": {"host": "", "port": 587, "security": "starttls", "username": "", "password": "", "from": "", "to": ""},
    "ai": {"provider": "none", "api_key": "", "model": "", "min_minutes": 10},
    "vault": {"mode": "none", "dir": "", "webdav_url": "", "username": "", "password": "", "folder": "Tickets"},
    # Places Dokimē may link files from instead of keeping a copy. kind "dir" (a mounted folder) or "webdav".
    "roots": [],
    "public_url": "",
}
SECRET_PATHS = [("discord", "webhook_url"), ("email", "password"), ("ai", "api_key"), ("vault", "password")]


def conn() -> sqlite3.Connection:
    global _conn
    with _lock:
        if _conn is None:
            DATA_DIR.mkdir(parents=True, exist_ok=True)
            FILES_DIR.mkdir(parents=True, exist_ok=True)
            _conn = sqlite3.connect(DB_PATH, check_same_thread=False, isolation_level=None)
            _conn.row_factory = sqlite3.Row
            _conn.execute("pragma journal_mode=wal")
            _conn.execute("pragma foreign_keys=on")
            _conn.executescript(SCHEMA)
            _migrate(_conn)
        return _conn


# Columns added after the first release. Each is added once, to databases that lack it.
MIGRATIONS = [
    ("users", "password_hash", "text"),                       # local accounts only
    ("users", "must_change", "integer not null default 0"),   # ask for a new password at the next sign-in
    ("users", "disabled", "integer not null default 0"),      # can't sign in; history is kept
]


def _migrate(c: sqlite3.Connection) -> None:
    for table, col, decl in MIGRATIONS:
        have = {r[1] for r in c.execute(f"pragma table_info({table})")}
        if col not in have:
            c.execute(f"alter table {table} add column {col} {decl}")


def q(sql: str, args: tuple | list = ()) -> list[dict]:
    with _lock:
        return [dict(r) for r in conn().execute(sql, args).fetchall()]


def one(sql: str, args: tuple | list = ()) -> dict | None:
    rows = q(sql, args)
    return rows[0] if rows else None


def x(sql: str, args: tuple | list = ()) -> int:
    with _lock:
        cur = conn().execute(sql, args)
        return cur.lastrowid or cur.rowcount


def kv_get(k: str, default=None):
    row = one("select v from kv where k=?", (k,))
    return json.loads(row["v"]) if row else default


def kv_set(k: str, v) -> None:
    x("insert into kv(k,v) values(?,?) on conflict(k) do update set v=excluded.v", (k, json.dumps(v)))


def _merge(base: dict, over: dict) -> dict:
    out = copy.deepcopy(base)
    for k, v in (over or {}).items():
        if isinstance(v, dict) and isinstance(out.get(k), dict):
            out[k] = _merge(out[k], v)
        else:
            out[k] = v
    return out


def settings() -> dict:
    return _merge(DEFAULT_SETTINGS, kv_get("settings", {}))


def save_settings(new: dict) -> dict:
    cur = settings()
    # A masked or empty secret in the form means "keep what is stored".
    for a, b in SECRET_PATHS:
        val = (new.get(a) or {}).get(b)
        if val is None or val == "" or (isinstance(val, str) and val.startswith("••")):
            new.setdefault(a, {})[b] = cur[a][b]
    if "roots" in new:
        old = {r.get("name"): r for r in cur["roots"]}
        for r in new["roots"]:
            pw = r.get("password") or ""
            if pw.startswith("••"):
                r["password"] = old.get(r.get("name"), {}).get("password", "")
    merged = _merge(cur, new)
    kv_set("settings", merged)
    return merged


def masked_settings() -> dict:
    s = settings()
    for a, b in SECRET_PATHS:
        if s[a][b]:
            s[a][b] = "••••••••"
    for r in s["roots"]:
        if r.get("password"):
            r["password"] = "••••••••"
    return s


def ref(ticket_id: int) -> str:
    return f"DK-{ticket_id:04d}"


def now() -> float:
    return time.time()
