"""Dokimē: a personal ticket log with Authentik or built-in sign-in, files, reminders and Obsidian summaries."""
from __future__ import annotations

import asyncio
import base64
import hashlib
import json
import logging
import mimetypes
import os
import secrets
import time
import urllib.parse
from contextlib import asynccontextmanager
from pathlib import Path

import httpx
from fastapi import Depends, FastAPI, File, HTTPException, Request, UploadFile
from fastapi.responses import FileResponse, JSONResponse, RedirectResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles

from . import accounts, db, files, notify, summary, vault

VERSION = "0.2.0"
WEB = Path(__file__).parent / "web"
COOKIE = "docket_session"
SESSION_DAYS = 30

ISSUER = os.environ.get("DOCKET_OIDC_ISSUER", "").rstrip("/") + ("/" if os.environ.get("DOCKET_OIDC_ISSUER") else "")
CLIENT_ID = os.environ.get("DOCKET_OIDC_CLIENT_ID", "")
CLIENT_SECRET = os.environ.get("DOCKET_OIDC_CLIENT_SECRET", "")
PUBLIC_URL = os.environ.get("DOCKET_PUBLIC_URL", "").rstrip("/")
TECH_GROUPS = {g.strip() for g in os.environ.get("DOCKET_TECH_GROUPS", "Dokime Technicians").split(",") if g.strip()}
CUSTOMER_GROUPS = {g.strip() for g in os.environ.get("DOCKET_CUSTOMER_GROUPS", "Dokime Customers").split(",") if g.strip()}
DEV_LOGIN = os.environ.get("DOCKET_DEV_LOGIN") == "1"
# Built-in accounts: "auto" (on when Authentik isn't set up, or once a local account exists), "on" or "off".
LOCAL_LOGIN = os.environ.get("DOCKET_LOCAL_LOGIN", "auto").strip().lower()
ADMIN_USER = accounts.clean_username(os.environ.get("DOCKET_ADMIN_USER", "admin")) or "admin"
ADMIN_PASSWORD = os.environ.get("DOCKET_ADMIN_PASSWORD", "")

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
log = logging.getLogger("docket")


@asynccontextmanager
async def lifespan(app: FastAPI):
    db.conn()
    if PUBLIC_URL and not db.settings().get("public_url"):
        db.save_settings({"public_url": PUBLIC_URL})
    ensure_admin()
    tasks = [asyncio.create_task(notify.loop()), asyncio.create_task(vault.loop())]
    yield
    for t in tasks:
        t.cancel()


app = FastAPI(title="Dokimē", version=VERSION, lifespan=lifespan, docs_url=None, redoc_url=None)
app.mount("/static", StaticFiles(directory=WEB / "static"), name="static")


@app.middleware("http")
async def headers(request: Request, call_next):
    resp = await call_next(request)
    path = request.url.path
    if path.startswith("/static/"):
        resp.headers["Cache-Control"] = "public, max-age=31536000, immutable" if path.startswith("/static/fonts/") else "no-cache"
    resp.headers.setdefault("X-Content-Type-Options", "nosniff")
    resp.headers.setdefault("Referrer-Policy", "same-origin")
    resp.headers.setdefault("X-Frame-Options", "DENY")
    return resp


# ---- sessions -----------------------------------------------------------------------

def _hash(tok: str) -> str:
    return hashlib.sha256(tok.encode()).hexdigest()


def current_user(request: Request) -> dict | None:
    tok = request.cookies.get(COOKIE)
    if not tok:
        return None
    row = db.one("select u.*, s.expires from sessions s join users u on u.id=s.user_id where s.token=?", (_hash(tok),))
    if not row or row["expires"] < time.time() or row["disabled"]:
        return None
    return row


def _secure(request: Request) -> bool:
    return PUBLIC_URL.startswith("https://") or request.url.scheme == "https"


def new_session(resp, request: Request, user_id: int) -> None:
    tok = secrets.token_urlsafe(32)
    db.x("insert into sessions(token,user_id,expires) values(?,?,?)", (_hash(tok), user_id, time.time() + SESSION_DAYS * 86400))
    db.x("delete from sessions where expires < ?", (time.time(),))
    db.x("update users set last_seen=? where id=?", (time.time(), user_id))
    resp.set_cookie(COOKIE, tok, max_age=SESSION_DAYS * 86400, httponly=True, samesite="lax", secure=_secure(request))


def require_user(request: Request) -> dict:
    user = current_user(request)
    if not user:
        raise HTTPException(401, "Sign in first")
    if request.method not in ("GET", "HEAD") and request.headers.get("x-docket") != "1":
        raise HTTPException(403, "Missing request header")
    if user["must_change"] and request.url.path not in ("/api/me", "/api/me/password"):
        raise HTTPException(403, "Choose a new password first.")
    return user


def require_tech(user=Depends(require_user)) -> dict:
    if user["role"] != "technician":
        raise HTTPException(403, "Only technicians can do that")
    return user


def is_tech(user: dict) -> bool:
    return user["role"] == "technician"


# ---- built-in accounts -------------------------------------------------------------------

def sso_enabled() -> bool:
    return bool(ISSUER and CLIENT_ID)


def local_wanted() -> bool:
    """Built-in sign-in is meant to be on from the start: switched on, or no Authentik to use instead."""
    return LOCAL_LOGIN in ("1", "on", "true", "yes") or (LOCAL_LOGIN == "auto" and not sso_enabled())


def local_enabled() -> bool:
    if LOCAL_LOGIN in ("0", "off", "false", "no"):
        return False
    return local_wanted() or bool(db.one("select 1 from users where sub like 'local:%' and disabled=0"))


def kind_of(user: dict) -> str:
    sub = user["sub"]
    return "local" if sub.startswith("local:") else "dev" if sub.startswith("dev-") else "sso"


def ensure_admin() -> None:
    """With built-in sign-in and nobody to run the place yet, make the default admin account.
    Its password is DOCKET_ADMIN_PASSWORD, or "admin" with a new one asked for at the first sign-in."""
    if not local_wanted() or db.one("select 1 from users where role='technician' and sub not like 'dev-%'"):
        return
    pw = ADMIN_PASSWORD or "admin"
    db.x("insert into users(sub,username,name,email,role,created,password_hash,must_change) values(?,?,?,?,?,?,?,?)",
         ("local:" + ADMIN_USER, ADMIN_USER, "Administrator", "", "technician", time.time(),
          accounts.hash_password(pw), 0 if ADMIN_PASSWORD else 1))
    log.warning("Created the default account '%s'%s.", ADMIN_USER,
                "" if ADMIN_PASSWORD else " with password 'admin': sign in and choose a new password")


def _client_ip(request: Request) -> str:
    fwd = request.headers.get("x-forwarded-for", "").split(",")[0].strip() or request.headers.get("x-real-ip", "")
    return fwd or (request.client.host if request.client else "")


# ---- Authentik (OIDC) -------------------------------------------------------------------

_discovery: dict = {}
_pending: dict[str, dict] = {}


async def discovery() -> dict:
    if not _discovery:
        async with httpx.AsyncClient(timeout=15) as c:
            r = await c.get(ISSUER + ".well-known/openid-configuration")
            r.raise_for_status()
            _discovery.update(r.json())
    return _discovery


def _redirect_uri(request: Request) -> str:
    base = PUBLIC_URL or str(request.base_url).rstrip("/")
    return base + "/auth/callback"


def _login_error(msg: str) -> RedirectResponse:
    return RedirectResponse("/login?error=" + urllib.parse.quote(msg), status_code=303)


@app.get("/auth/login", include_in_schema=False)
async def auth_login(request: Request, next: str = "/"):
    if not (ISSUER and CLIENT_ID):
        return _login_error("Single sign-on isn't set up on this server yet.")
    try:
        d = await discovery()
    except Exception:  # noqa: BLE001
        return _login_error("Can't reach Authentik right now. Try again in a minute.")
    state, nonce, verifier = secrets.token_urlsafe(24), secrets.token_urlsafe(24), secrets.token_urlsafe(48)
    challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).rstrip(b"=").decode()
    now = time.time()
    for k in [k for k, v in _pending.items() if v["ts"] < now - 600]:
        _pending.pop(k, None)
    _pending[state] = {"verifier": verifier, "nonce": nonce, "ts": now, "next": next if next.startswith("/") and not next.startswith("//") else "/"}
    q = urllib.parse.urlencode({
        "response_type": "code", "client_id": CLIENT_ID, "redirect_uri": _redirect_uri(request),
        "scope": "openid profile email", "state": state, "nonce": nonce,
        "code_challenge": challenge, "code_challenge_method": "S256"})
    return RedirectResponse(d["authorization_endpoint"] + "?" + q, status_code=302)


def _role(groups: list[str]) -> str | None:
    g = set(groups or [])
    if g & TECH_GROUPS:
        return "technician"
    if g & CUSTOMER_GROUPS:
        return "customer"
    return None


def upsert_user(sub: str, username: str, name: str, email: str, role: str) -> int:
    row = db.one("select id from users where sub=?", (sub,))
    if row:
        db.x("update users set username=?, name=?, email=?, role=? where id=?", (username, name, email, role, row["id"]))
        return row["id"]
    return db.x("insert into users(sub,username,name,email,role,created) values(?,?,?,?,?,?)",
                (sub, username, name, email, role, time.time()))


@app.get("/auth/callback", include_in_schema=False)
async def auth_callback(request: Request, code: str = "", state: str = "", error: str = ""):
    if error:
        return _login_error("Authentik didn't sign you in: " + error.replace("_", " ") + ".")
    p = _pending.pop(state, None)
    if not p or not code:
        return _login_error("That sign-in link expired. Start again.")
    try:
        d = await discovery()
        async with httpx.AsyncClient(timeout=20) as c:
            tok = await c.post(d["token_endpoint"], data={
                "grant_type": "authorization_code", "code": code, "redirect_uri": _redirect_uri(request),
                "client_id": CLIENT_ID, "client_secret": CLIENT_SECRET, "code_verifier": p["verifier"]})
            tok.raise_for_status()
            info = await c.get(d["userinfo_endpoint"], headers={"Authorization": "Bearer " + tok.json()["access_token"]})
            info.raise_for_status()
            u = info.json()
    except Exception as e:  # noqa: BLE001
        log.warning("OIDC callback failed: %s", e)
        return _login_error("Sign-in failed while talking to Authentik. Try again.")
    role = _role(u.get("groups", []))
    if not role:
        return _login_error("Your account isn't in a Dokimē group yet. Ask for access in Authentik.")
    uid = upsert_user(u["sub"], u.get("preferred_username") or u.get("nickname") or u["sub"],
                      u.get("name", ""), u.get("email", ""), role)
    if db.one("select disabled from users where id=?", (uid,))["disabled"]:
        return _login_error("Your Dokimē access is switched off. Ask a technician.")
    resp = RedirectResponse(p["next"], status_code=303)
    new_session(resp, request, uid)
    return resp


@app.post("/auth/dev", include_in_schema=False)
async def auth_dev(request: Request):
    """Local testing only: DOCKET_DEV_LOGIN=1 and a request from this machine."""
    host = request.client.host if request.client else ""
    if not DEV_LOGIN or host not in ("127.0.0.1", "::1"):
        raise HTTPException(404)
    body = await request.json()
    role = "customer" if body.get("role") == "customer" else "technician"
    uid = upsert_user(f"dev-{role}", f"dev.{role}", f"Dev {role.title()}", "", role)
    resp = JSONResponse({"ok": True})
    new_session(resp, request, uid)
    return resp


@app.post("/auth/local", include_in_schema=False)
async def auth_local(request: Request):
    """Sign in with a built-in Dokimē account."""
    if not local_enabled():
        raise HTTPException(404)
    body = await request.json()
    name, pw = accounts.clean_username(body.get("username", "")), body.get("password") or ""
    keys = ("u:" + name, "ip:" + _client_ip(request))
    wait = accounts.blocked(*keys)
    if wait:
        raise HTTPException(429, f"Too many wrong passwords. Try again in {max(1, wait // 60)} minutes.")
    u = db.one("select * from users where sub=?", ("local:" + name,)) if name else None
    if not u or not u["password_hash"]:
        accounts.burn_time(pw)
        accounts.failed(*keys)
        raise HTTPException(401, "That username and password don't match.")
    if not accounts.check_password(pw, u["password_hash"]):
        accounts.failed(*keys)
        raise HTTPException(401, "That username and password don't match.")
    if u["disabled"]:
        raise HTTPException(403, "This account is switched off. Ask a technician.")
    accounts.succeeded(*keys)
    resp = JSONResponse({"ok": True, "must_change": bool(u["must_change"])})
    new_session(resp, request, u["id"])
    return resp


@app.post("/api/logout")
def api_logout(request: Request):
    tok = request.cookies.get(COOKIE)
    if tok:
        db.x("delete from sessions where token=?", (_hash(tok),))
    resp = JSONResponse({"ok": True, "end_session": _discovery.get("end_session_endpoint", "")})
    resp.delete_cookie(COOKIE)
    return resp


# ---- pages --------------------------------------------------------------------------

def _page(name: str) -> FileResponse:
    return FileResponse(WEB / name, headers={"Cache-Control": "no-cache"})


@app.get("/login", include_in_schema=False)
def page_login(request: Request):
    user = current_user(request)
    if user and not user["must_change"]:
        return RedirectResponse("/")
    return _page("login.html")


@app.get("/", include_in_schema=False)
@app.get("/new", include_in_schema=False)
@app.get("/reminders", include_in_schema=False)
@app.get("/settings", include_in_schema=False)
@app.get("/t/{tid}", include_in_schema=False)
def page_app(request: Request, tid: int | None = None):
    user = current_user(request)
    if not user:
        return RedirectResponse("/login?next=" + urllib.parse.quote(request.url.path))
    if user["must_change"]:
        return RedirectResponse("/login?change=1")
    return _page("app.html")


@app.get("/manifest.webmanifest", include_in_schema=False)
def manifest():
    return FileResponse(WEB / "static" / "manifest.webmanifest", media_type="application/manifest+json")


@app.get("/health")
def health():
    return {"ok": True, "version": VERSION}


@app.get("/api/auth-info")
def auth_info():
    return {"sso": sso_enabled(), "local": local_enabled(), "dev": DEV_LOGIN}


@app.get("/api/me")
def api_me(user=Depends(require_user)):
    return {**{k: user[k] for k in ("id", "username", "name", "email", "role")},
            "kind": kind_of(user), "must_change": bool(user["must_change"])}


@app.post("/api/me/password")
async def api_my_password(request: Request, user=Depends(require_user)):
    if kind_of(user) != "local":
        raise HTTPException(422, "Your password is managed in Authentik.")
    body = await request.json()
    cur, new = body.get("current") or "", body.get("new") or ""
    if not accounts.check_password(cur, user["password_hash"]):
        raise HTTPException(422, "Your current password isn't right.")
    if new == cur:
        raise HTTPException(422, "Choose a password different from the current one.")
    problem = accounts.password_problem(new)
    if problem:
        raise HTTPException(422, problem)
    db.x("update users set password_hash=?, must_change=0 where id=?", (accounts.hash_password(new), user["id"]))
    tok = request.cookies.get(COOKIE) or ""
    db.x("delete from sessions where user_id=? and token!=?", (user["id"], _hash(tok)))  # sign out everywhere else
    return {"ok": True}


# ---- people (technicians manage them) -------------------------------------------------

def _person(u: dict) -> dict:
    return {**{k: u[k] for k in ("id", "username", "name", "email", "role", "created", "last_seen")},
            "kind": kind_of(u), "disabled": bool(u["disabled"]), "must_change": bool(u["must_change"])}


def _other_techs(uid: int) -> int:
    return db.one("select count(*) n from users where role='technician' and disabled=0 and id!=? and sub not like 'dev-%'", (uid,))["n"]


@app.get("/api/users")
def api_users(user=Depends(require_tech)):
    rows = db.q("select * from users order by disabled, case role when 'technician' then 0 else 1 end, lower(coalesce(nullif(name,''), username))")
    return {"users": [_person(u) for u in rows if DEV_LOGIN or kind_of(u) != "dev"],
            "local": local_enabled(), "sso": sso_enabled(), "min_length": accounts.MIN_LENGTH}


@app.post("/api/users")
async def api_add_user(request: Request, user=Depends(require_tech)):
    if LOCAL_LOGIN in ("0", "off", "false", "no"):
        raise HTTPException(422, "Built-in accounts are switched off on this server (DOCKET_LOCAL_LOGIN=off).")
    body = await request.json()
    name = accounts.clean_username(body.get("username", ""))
    if not accounts.USERNAME.match(name):
        raise HTTPException(422, "Usernames are 2 to 40 characters: letters, numbers, dots, dashes and underscores.")
    if db.one("select 1 from users where sub=?", ("local:" + name,)):
        raise HTTPException(409, f"There's already an account called {name}.")
    role = body.get("role")
    if role not in ("technician", "customer"):
        raise HTTPException(422, "Pick technician or customer.")
    pw = body.get("password") or ""
    generated = not pw
    if generated:
        pw = accounts.temp_password()
    problem = accounts.password_problem(pw)
    if problem:
        raise HTTPException(422, problem)
    uid = db.x("insert into users(sub,username,name,email,role,created,password_hash,must_change) values(?,?,?,?,?,?,?,?)",
               ("local:" + name, name, (body.get("name") or "").strip()[:80], (body.get("email") or "").strip()[:120],
                role, time.time(), accounts.hash_password(pw), 1 if body.get("must_change", True) else 0))
    return {"user": _person(db.one("select * from users where id=?", (uid,))), "password": pw if generated else None}


@app.patch("/api/users/{uid}")
async def api_edit_user(uid: int, request: Request, user=Depends(require_tech)):
    u = db.one("select * from users where id=?", (uid,))
    if not u:
        raise HTTPException(404, "No such person")
    body = await request.json()
    local = kind_of(u) == "local"
    out, reply = {}, {}
    if "name" in body or "email" in body:
        if not local:
            raise HTTPException(422, "Names and emails for Authentik accounts come from Authentik.")
        if "name" in body:
            out["name"] = (body.get("name") or "").strip()[:80]
        if "email" in body:
            out["email"] = (body.get("email") or "").strip()[:120]
    if "role" in body and body["role"] != u["role"]:
        if not local:
            raise HTTPException(422, "Roles for Authentik accounts come from their Authentik groups.")
        if body["role"] not in ("technician", "customer"):
            raise HTTPException(422, "Pick technician or customer.")
        if u["role"] == "technician" and not _other_techs(uid):
            raise HTTPException(422, "Dokimē needs at least one technician, so this one has to stay.")
        out["role"] = body["role"]
    if "disabled" in body and bool(body["disabled"]) != bool(u["disabled"]):
        if uid == user["id"]:
            raise HTTPException(422, "You can't switch off your own account.")
        if body["disabled"] and u["role"] == "technician" and not _other_techs(uid):
            raise HTTPException(422, "Dokimē needs at least one technician, so this one has to stay.")
        out["disabled"] = 1 if body["disabled"] else 0
    if body.get("reset_password"):
        if not local:
            raise HTTPException(422, "Passwords for Authentik accounts are reset in Authentik.")
        pw = body.get("password") or accounts.temp_password()
        problem = accounts.password_problem(pw)
        if problem:
            raise HTTPException(422, problem)
        out["password_hash"], out["must_change"] = accounts.hash_password(pw), 1
        reply["password"] = pw if not body.get("password") else None
    if out:
        db.x(f"update users set {', '.join(k + '=?' for k in out)} where id=?", list(out.values()) + [uid])
    if out.get("disabled") or "password_hash" in out:
        db.x("delete from sessions where user_id=?", (uid,))  # sign them out everywhere
    return {"user": _person(db.one("select * from users where id=?", (uid,))), **reply}


@app.get("/api/pulse")
def api_pulse(user=Depends(require_user)):
    """Small app-wide state for the chrome: which reminder channels work, failed reminders, customers."""
    if not is_tech(user):
        return {"channels": {}, "failed_reminders": 0, "customers": 0}
    s = db.settings()
    return {
        "channels": {"discord": bool(s["discord"]["webhook_url"]),
                     "email": bool(s["email"]["host"] and s["email"]["to"])},
        "failed_reminders": db.one("select count(*) n from reminders where last_error is not null")["n"],
        # The local dev login's customer doesn't count: only real customers bring back customer-only controls.
        "customers": db.one("select count(*) n from users where role='customer' and sub not like 'dev-%'")["n"],
    }


# ---- tickets ---------------------------------------------------------------------------

def _ticket(tid: int, user: dict) -> dict:
    t = db.one("select * from tickets where id=?", (tid,))
    if not t or (not is_tech(user) and t["created_by"] != user["id"]):
        raise HTTPException(404, "No such ticket")
    return t


def _touch(tid: int) -> None:
    db.x("update tickets set updated=? where id=?", (db.now(), tid))


def _event(tid: int, user_id: int | None, kind: str, body: str = "", meta: dict | None = None, internal: bool = False) -> int:
    eid = db.x("insert into events(ticket_id,ts,user_id,kind,body,meta,internal) values(?,?,?,?,?,?,?)",
               (tid, db.now(), user_id, kind, body, json.dumps(meta or {}), int(internal)))
    _touch(tid)
    return eid


def _clean_ticket(body: dict, partial: bool) -> dict:
    out = {}
    if "title" in body or not partial:
        title = (body.get("title") or "").strip()
        if not title:
            raise HTTPException(422, "Give the ticket a title.")
        out["title"] = title[:200]
    if "description" in body:
        out["description"] = (body.get("description") or "")[:20000]
    if "status" in body:
        if body["status"] not in db.STATUSES:
            raise HTTPException(422, "Unknown status.")
        out["status"] = body["status"]
    if "priority" in body:
        if body["priority"] not in db.PRIORITIES:
            raise HTTPException(422, "Unknown priority.")
        out["priority"] = body["priority"]
    if "category" in body:
        out["category"] = (body.get("category") or "").strip()[:60]
    if "due" in body:
        due = (body.get("due") or "").strip()
        if due and not (len(due) == 10 and due[4] == "-" and due[7] == "-"):
            raise HTTPException(422, "Due date must look like 2026-12-31.")
        out["due"] = due or None
    return out


def _list_row(t: dict) -> dict:
    t = dict(t)
    t["ref"] = db.ref(t["id"])
    return t


@app.get("/api/tickets")
def api_tickets(status: str = "active", q: str = "", priority: str = "", category: str = "", user=Depends(require_user)):
    where, args = [], []
    if status == "active":
        where.append("t.status != 'done'")
    elif status in db.STATUSES:
        where.append("t.status = ?")
        args.append(status)
    if priority in db.PRIORITIES:
        where.append("t.priority = ?")
        args.append(priority)
    if category:
        where.append("t.category = ?")
        args.append(category)
    if q.strip():
        like = f"%{q.strip()}%"
        where.append("(t.title like ? or t.description like ? or t.category like ? or exists("
                     "select 1 from events e where e.ticket_id=t.id and e.body like ?))")
        args += [like, like, like, like]
        if q.strip().upper().startswith("DK-") and q.strip()[3:].isdigit():
            where[-1] = "(" + where[-1] + " or t.id = ?)"
            args.append(int(q.strip()[3:]))
    if not is_tech(user):
        where.append("t.created_by = ?")
        args.append(user["id"])
    sql = ("select t.*, (select count(*) from events e where e.ticket_id=t.id and e.kind in ('note','comment')) notes, "
           "(select count(*) from attachments a where a.ticket_id=t.id) files, "
           "(select min(at) from reminders r where r.ticket_id=t.id and r.active=1) next_reminder "
           "from tickets t" + (" where " + " and ".join(where) if where else "") +
           " order by case t.status when 'done' then 1 else 0 end, "
           "case t.priority when 'urgent' then 0 when 'high' then 1 when 'normal' then 2 else 3 end, t.updated desc limit 500")
    rows = [_list_row(t) for t in db.q(sql, args)]
    scope = "" if is_tech(user) else f" where created_by={int(user['id'])}"
    counts = {r["status"]: r["n"] for r in db.q(f"select status, count(*) n from tickets{scope} group by status")}
    cats = [r["category"] for r in db.q(
        f"select distinct category from tickets{scope}{' and' if scope else ' where'} category != '' order by category")]
    return {"tickets": rows, "counts": counts, "categories": cats}


@app.post("/api/tickets")
async def api_create(request: Request, user=Depends(require_user)):
    body = _clean_ticket(await request.json(), partial=False)
    if not is_tech(user):
        body.pop("status", None)
    now = db.now()
    cols = ["created_by", "created", "updated"] + list(body)
    tid = db.x(f"insert into tickets({','.join(cols)}) values({','.join('?' * len(cols))})",
               [user["id"], now, now] + list(body.values()))
    _event(tid, user["id"], "created", body["title"])
    return {"id": tid, "ref": db.ref(tid)}


@app.get("/api/tickets/{tid}")
def api_ticket(tid: int, user=Depends(require_user)):
    t = _list_row(_ticket(tid, user))
    users = {u["id"]: {"name": u["name"] or u["username"], "role": u["role"]} for u in db.q("select * from users")}
    evs = db.q("select * from events where ticket_id=? " + ("" if is_tech(user) else "and internal=0 ") + "order by ts", (tid,))
    for e in evs:
        e["meta"] = summary.events_json(e["meta"])
        e["user"] = users.get(e["user_id"], {"name": "Dokimē", "role": "system"})
        e["mine"] = e["user_id"] == user["id"]
    att = db.q("select * from attachments where ticket_id=? order by ts desc", (tid,))
    rems = db.q("select * from reminders where ticket_id=? order by active desc, at", (tid,)) if is_tech(user) else []
    for r in rems:
        r["channels"] = json.loads(r["channels"])
    return {"ticket": t, "events": evs, "attachments": att, "reminders": rems}


FIELD_LABEL = {"status": "Status", "priority": "Priority", "category": "Category", "due": "Due date", "title": "Title", "description": "Description"}


@app.patch("/api/tickets/{tid}")
async def api_update(tid: int, request: Request, user=Depends(require_tech)):
    t = _ticket(tid, user)
    _apply_update(t, _clean_ticket(await request.json(), partial=True), user)
    return {"ok": True}


def _apply_update(t: dict, body: dict, user: dict) -> None:
    tid = t["id"]
    changes = {k: v for k, v in body.items() if t.get(k) != v}
    if not changes:
        return
    if "status" in changes:
        changes["closed"] = db.now() if changes["status"] == "done" else None
    db.x(f"update tickets set {', '.join(k + '=?' for k in changes)} where id=?", list(changes.values()) + [tid])
    for k, v in changes.items():
        if k in ("status", "priority"):
            kind = "reopened" if k == "status" and t["status"] == "done" else k
            _event(tid, user["id"], kind, f"{(t[k] or '').replace('_', ' ')} → {str(v).replace('_', ' ')}", {"from": t[k], "to": v})
        elif k in ("title", "category", "due"):
            _event(tid, user["id"], "edit", f"{FIELD_LABEL[k]}: {v or 'cleared'}", {"field": k, "from": t[k], "to": v})
        elif k == "description":
            _event(tid, user["id"], "edit", "Description updated", {"field": k})


@app.post("/api/tickets/bulk")
async def api_bulk(request: Request, user=Depends(require_tech)):
    """Change several tickets at once: {ids, status?, priority?, snooze_minutes?}.
    Returns each ticket's previous status and priority so the client can offer Undo."""
    body = await request.json()
    ids = [int(i) for i in body.get("ids") or [] if str(i).isdigit()][:200]
    if not ids:
        raise HTTPException(422, "Pick at least one ticket.")
    fields = _clean_ticket({k: body[k] for k in ("status", "priority") if k in body}, partial=True)
    minutes = int(body.get("snooze_minutes") or 0)
    previous, snoozed = {}, 0
    for tid in ids:
        t = _ticket(tid, user)
        previous[tid] = {"status": t["status"], "priority": t["priority"]}
        if fields:
            _apply_update(t, fields, user)
        if minutes > 0:
            n = db.one("select count(*) n from reminders where ticket_id=? and active=1", (tid,))["n"]
            if n:
                db.x("update reminders set at=? where ticket_id=? and active=1", (db.now() + 60 * minutes, tid))
                _touch(tid)
                snoozed += n
    return {"ok": True, "previous": previous, "snoozed": snoozed}


@app.delete("/api/tickets/{tid}")
def api_delete(tid: int, user=Depends(require_tech)):
    t = _ticket(tid, user)
    shas = [a["sha256"] for a in db.q("select sha256 from attachments where ticket_id=? and sha256 is not null", (tid,))]
    for table in ("events", "attachments", "reminders"):
        db.x(f"delete from {table} where ticket_id=?", (tid,))
    db.x("delete from tickets where id=?", (tid,))
    for sha in set(shas):
        files.prune_blob(sha)
    if t["vault_path"]:
        db.kv_set("vault_deleted", db.kv_get("vault_deleted", []) + [t["vault_path"]])
        db.kv_set("hub_written", None)
    return {"ok": True}


@app.post("/api/tickets/{tid}/events")
async def api_add_event(tid: int, request: Request, user=Depends(require_user)):
    _ticket(tid, user)
    body = await request.json()
    text = (body.get("body") or "").strip()
    if not text:
        raise HTTPException(422, "Write something first.")
    internal = bool(body.get("internal")) and is_tech(user)
    kind = "note" if internal or is_tech(user) else "comment"
    eid = _event(tid, user["id"], kind, text[:20000], internal=internal)
    st = body.get("status")
    if st in db.STATUSES and is_tech(user):
        t = _ticket(tid, user)
        if t["status"] != st:
            db.x("update tickets set status=?, closed=? where id=?", (st, db.now() if st == "done" else None, tid))
            _event(tid, user["id"], "status", f"{t['status'].replace('_', ' ')} → {st.replace('_', ' ')}", {"from": t["status"], "to": st})
    return {"id": eid}


@app.patch("/api/events/{eid}")
async def api_edit_event(eid: int, request: Request, user=Depends(require_user)):
    e = db.one("select * from events where id=?", (eid,))
    if not e or e["user_id"] != user["id"] or e["kind"] not in ("note", "comment"):
        raise HTTPException(404, "No such note")
    text = ((await request.json()).get("body") or "").strip()
    if not text:
        raise HTTPException(422, "A note can't be empty. Delete it instead.")
    meta = summary.events_json(e["meta"])
    meta["edited"] = db.now()
    db.x("update events set body=?, meta=? where id=?", (text[:20000], json.dumps(meta), eid))
    _touch(e["ticket_id"])
    return {"ok": True}


@app.delete("/api/events/{eid}")
def api_delete_event(eid: int, user=Depends(require_user)):
    e = db.one("select * from events where id=?", (eid,))
    if not e or e["user_id"] != user["id"] or e["kind"] not in ("note", "comment"):
        raise HTTPException(404, "No such note")
    db.x("delete from events where id=?", (eid,))
    _touch(e["ticket_id"])
    return {"ok": True}


@app.post("/api/tickets/{tid}/summarise")
async def api_summarise(tid: int, user=Depends(require_tech)):
    _ticket(tid, user)
    t = await asyncio.to_thread(summary.summarise, tid, True)
    return {"summary": t["summary"], "summary_at": t["summary_at"], "summary_by": t["summary_by"]}


# ---- files --------------------------------------------------------------------------------

@app.post("/api/tickets/{tid}/files")
async def api_upload(tid: int, request: Request, upload: list[UploadFile] = File(...), user=Depends(require_user)):
    _ticket(tid, user)
    out = []
    for up in upload:
        try:
            info = await files.save_upload(up)
        except files.FileError as e:
            raise HTTPException(413, str(e)) from e
        name = Path(up.filename or "file").name[:200]
        aid = db.x("insert into attachments(ticket_id,kind,name,sha256,size,mime,added_by,ts) values(?,?,?,?,?,?,?,?)",
                   (tid, "upload", name, info["sha256"], info["size"], info["mime"], user["id"], db.now()))
        _event(tid, user["id"], "file", name, {"attachment_id": aid, "size": info["size"], "dedup": info["dedup"]})
        out.append({"id": aid, "name": name, "dedup": info["dedup"]})
    return {"files": out}


@app.post("/api/tickets/{tid}/links")
async def api_link(tid: int, request: Request, user=Depends(require_tech)):
    _ticket(tid, user)
    body = await request.json()
    if body.get("url"):
        url = body["url"].strip()
        if not url.startswith(("http://", "https://")):
            raise HTTPException(422, "Links must start with http:// or https://")
        name = (body.get("name") or "").strip() or urllib.parse.urlparse(url).netloc + urllib.parse.urlparse(url).path
        aid = db.x("insert into attachments(ticket_id,kind,name,url,added_by,ts) values(?,?,?,?,?,?)",
                   (tid, "url", name[:200], url, user["id"], db.now()))
        _event(tid, user["id"], "link", name[:200], {"attachment_id": aid, "url": url})
        return {"id": aid}
    try:
        path = files.clean(body.get("path", ""))
        st = await asyncio.to_thread(files.stat_path, body.get("root", ""), path)
    except files.FileError as e:
        raise HTTPException(422, str(e)) from e
    if db.one("select 1 from attachments where ticket_id=? and kind='path' and root=? and path=?", (tid, body["root"], path)):
        raise HTTPException(409, "That file is already linked to this ticket.")
    name = path.rsplit("/", 1)[-1]
    aid = db.x("insert into attachments(ticket_id,kind,name,root,path,size,mime,added_by,ts) values(?,?,?,?,?,?,?,?,?)",
               (tid, "path", name, body["root"], path, st.get("size"), mimetypes.guess_type(name)[0] or "", user["id"], db.now()))
    _event(tid, user["id"], "link", f"{body['root']}:/{path}", {"attachment_id": aid})
    return {"id": aid}


@app.get("/api/attachments/{aid}/raw")
async def api_raw(aid: int, download: int = 0, user=Depends(require_user)):
    a = db.one("select * from attachments where id=?", (aid,))
    if not a:
        raise HTTPException(404, "No such file")
    _ticket(a["ticket_id"], user)
    disp = ("attachment" if download else "inline") + "; filename*=UTF-8''" + urllib.parse.quote(a["name"])
    mime = a["mime"] or mimetypes.guess_type(a["name"])[0] or "application/octet-stream"
    # Never render uploaded HTML/SVG inline on our own origin.
    if any(x in mime for x in ("html", "svg", "xml", "javascript")):
        disp = disp.replace("inline", "attachment")
    hdrs = {"Content-Disposition": disp, "Content-Security-Policy": "sandbox; default-src 'none'; img-src 'self'; media-src 'self'; style-src 'unsafe-inline'"}
    if a["kind"] == "url":
        return RedirectResponse(a["url"])
    if a["kind"] == "upload":
        p = files.blob_path(a["sha256"])
        if not p.exists():
            raise HTTPException(410, "The stored copy is missing.")
        return FileResponse(p, media_type=mime, headers=hdrs)
    try:
        r = files.root(a["root"])
        if r.get("kind") == "webdav":
            h, body = await files.stream_dav(a["root"], a["path"])
            return StreamingResponse(body, media_type=mime, headers={**hdrs, **({"Content-Length": h["content-length"]} if "content-length" in h else {})})
        return FileResponse(files.open_local(a["root"], a["path"]), media_type=mime, headers=hdrs)
    except files.FileError as e:
        raise HTTPException(410, str(e)) from e


@app.delete("/api/attachments/{aid}")
def api_del_attachment(aid: int, user=Depends(require_tech)):
    a = db.one("select * from attachments where id=?", (aid,))
    if not a:
        raise HTTPException(404, "No such file")
    db.x("delete from attachments where id=?", (aid,))
    if a["sha256"]:
        files.prune_blob(a["sha256"])
    _event(a["ticket_id"], user["id"], "edit", f"Removed file {a['name']}", {"field": "file"})
    return {"ok": True}


@app.get("/api/roots")
def api_roots(user=Depends(require_tech)):
    return [{"name": r["name"], "kind": r.get("kind", "dir")} for r in files.roots()]


@app.get("/api/roots/{name}/browse")
async def api_browse(name: str, path: str = "", user=Depends(require_tech)):
    try:
        return await asyncio.to_thread(files.browse, name, path)
    except files.FileError as e:
        raise HTTPException(422, str(e)) from e
    except httpx.HTTPError as e:
        raise HTTPException(502, f"Couldn't reach {name}: {e}") from e


# ---- reminders ------------------------------------------------------------------------------

def _clean_reminder(body: dict) -> dict:
    out = {}
    if "at" in body:
        try:
            out["at"] = float(body["at"])
        except (TypeError, ValueError) as e:
            raise HTTPException(422, "Pick a date and time.") from e
    if "repeat" in body:
        if body["repeat"] not in ("none", "daily", "weekdays", "weekly", "monthly"):
            raise HTTPException(422, "Unknown repeat.")
        out["repeat"] = body["repeat"]
    if "channels" in body:
        ch = [c for c in body["channels"] if c in ("discord", "email")]
        if not ch:
            raise HTTPException(422, "Pick Discord, email or both.")
        out["channels"] = json.dumps(ch)
    if "message" in body:
        out["message"] = (body.get("message") or "").strip()[:500]
    if "active" in body:
        out["active"] = 1 if body["active"] else 0
    return out


@app.post("/api/tickets/{tid}/reminders")
async def api_add_reminder(tid: int, request: Request, user=Depends(require_tech)):
    _ticket(tid, user)
    r = _clean_reminder({"repeat": "none", "channels": ["discord"], "message": "", **(await request.json())})
    if "at" not in r:
        raise HTTPException(422, "Pick a date and time.")
    if r["at"] < db.now() - 60:
        raise HTTPException(422, "That time has already passed. Pick a time in the future.")
    rid = db.x("insert into reminders(ticket_id,at,repeat,channels,message,created_by,created) values(?,?,?,?,?,?,?)",
               (tid, r["at"], r["repeat"], r["channels"], r["message"], user["id"], db.now()))
    _event(tid, user["id"], "reminder", f"{summary.friendly(r['at'])}{'' if r['repeat'] == 'none' else ', ' + r['repeat']}"
           f"{': ' + r['message'] if r['message'] else ''}", {"reminder_id": rid}, internal=True)
    return {"id": rid}


@app.patch("/api/reminders/{rid}")
async def api_edit_reminder(rid: int, request: Request, user=Depends(require_tech)):
    rem = db.one("select * from reminders where id=?", (rid,))
    if not rem:
        raise HTTPException(404, "No such reminder")
    body = await request.json()
    if "snooze_minutes" in body:
        body = {"at": db.now() + 60 * int(body["snooze_minutes"]), "active": True}
    elif body.get("retry"):
        # Send again on the next pass of the reminder loop (within 30 seconds).
        body = {"at": db.now(), "active": True}
    r = _clean_reminder(body)
    if r:
        db.x(f"update reminders set {', '.join(k + '=?' for k in r)} where id=?", list(r.values()) + [rid])
        _touch(rem["ticket_id"])
    return {"ok": True}


@app.delete("/api/reminders/{rid}")
def api_del_reminder(rid: int, user=Depends(require_tech)):
    rem = db.one("select * from reminders where id=?", (rid,))
    if rem:
        db.x("delete from reminders where id=?", (rid,))
        _touch(rem["ticket_id"])
    return {"ok": True}


@app.get("/api/reminders")
def api_reminders(user=Depends(require_tech)):
    rows = db.q("select r.*, t.title, t.status, t.priority from reminders r join tickets t on t.id=r.ticket_id "
                "order by r.active desc, r.at limit 300")
    for r in rows:
        r["channels"] = json.loads(r["channels"])
        r["ref"] = db.ref(r["ticket_id"])
    return rows


# ---- settings & tests -----------------------------------------------------------------------

@app.get("/api/settings")
def api_settings(user=Depends(require_tech)):
    return {"settings": db.masked_settings(), "vault": vault.STATE, "version": VERSION}


@app.put("/api/settings")
async def api_save_settings(request: Request, user=Depends(require_tech)):
    body = await request.json()
    allowed = {k: v for k, v in body.items() if k in db.DEFAULT_SETTINGS}
    for r in allowed.get("roots", []):
        if r.get("kind") not in ("dir", "webdav") or not (r.get("name") or "").strip():
            raise HTTPException(422, "Every file location needs a name and a type.")
    db.save_settings(allowed)
    db.kv_set("hub_written", None)
    return {"settings": db.masked_settings()}


@app.post("/api/test/{what}")
async def api_test(what: str, user=Depends(require_tech)):
    try:
        if what == "discord":
            await asyncio.to_thread(notify.send_discord, "Dokimē test", "Reminders will arrive here.")
        elif what == "email":
            await asyncio.to_thread(notify.send_email, "Dokimē test", "Reminders will arrive at this address.")
        elif what == "ai":
            txt = await asyncio.to_thread(summary.ask, "Reply with the single word: ready", 20)
            return {"ok": True, "detail": f"The model answered: {txt[:80]}"}
        elif what == "vault":
            n = await asyncio.to_thread(vault.sync_once, True)
            return {"ok": True, "detail": f"Wrote {n} ticket note{'s' if n != 1 else ''} and the hub note."}
        else:
            raise HTTPException(404)
    except HTTPException:
        raise
    except Exception as e:  # noqa: BLE001
        return JSONResponse({"ok": False, "detail": str(e)[:300]}, status_code=400)
    return {"ok": True, "detail": "Sent."}


def run() -> None:
    import uvicorn
    uvicorn.run(app, host=os.environ.get("DOCKET_HOST", "0.0.0.0"), port=int(os.environ.get("DOCKET_PORT", "8420")),
                proxy_headers=True, forwarded_allow_ips="*")


if __name__ == "__main__":
    run()
