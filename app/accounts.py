"""Local Dokimē accounts: password hashing and a small guard against password guessing.

Passwords are hashed with scrypt from the standard library, so no extra packages are needed.
Stored form: scrypt$<n>$<r>$<p>$<salt b64>$<hash b64>.
"""
from __future__ import annotations

import base64
import hashlib
import hmac
import re
import secrets
import string
import time

N, R, P = 2 ** 14, 8, 1
MIN_LENGTH = 8
USERNAME = re.compile(r"^[a-z0-9][a-z0-9._-]{1,39}$")


def hash_password(pw: str) -> str:
    salt = secrets.token_bytes(16)
    h = hashlib.scrypt(pw.encode(), salt=salt, n=N, r=R, p=P, dklen=32)
    return "scrypt${}${}${}${}${}".format(N, R, P, base64.b64encode(salt).decode(), base64.b64encode(h).decode())


def check_password(pw: str, stored: str | None) -> bool:
    try:
        _, n, r, p, salt, h = (stored or "").split("$")
        got = hashlib.scrypt(pw.encode(), salt=base64.b64decode(salt), n=int(n), r=int(r), p=int(p), dklen=32)
        return hmac.compare_digest(got, base64.b64decode(h))
    except (ValueError, TypeError):
        return False


# A dummy hash so a sign-in for an unknown name takes as long as one for a real name.
_DUMMY = hash_password(secrets.token_urlsafe(12))


def burn_time(pw: str) -> None:
    check_password(pw, _DUMMY)


def password_problem(pw: str) -> str | None:
    if len(pw) < MIN_LENGTH:
        return f"Use at least {MIN_LENGTH} characters."
    if len(pw) > 200:
        return "That password is too long."
    if pw.lower() in ("password", "admin", "dokime", "12345678", "changeme"):
        return "Pick something harder to guess."
    return None


def clean_username(name: str) -> str:
    return (name or "").strip().lower()


def temp_password() -> str:
    """Easy to read out or type: three groups of four letters and digits, no look-alikes."""
    alphabet = "".join(c for c in string.ascii_lowercase + string.digits if c not in "0o1il")
    return "-".join("".join(secrets.choice(alphabet) for _ in range(4)) for _ in range(3))


# ---- guessing guard ----------------------------------------------------------------
# After 5 wrong passwords for the same name or from the same address within 15 minutes,
# that name or address waits 15 minutes. Kept in memory: a restart clears it.

WINDOW = 15 * 60
LIMIT = 5
_fails: dict[str, list[float]] = {}


def _recent(key: str) -> list[float]:
    now = time.time()
    lst = [t for t in _fails.get(key, []) if t > now - WINDOW]
    if lst:
        _fails[key] = lst
    else:
        _fails.pop(key, None)
    return lst


def blocked(*keys: str) -> int:
    """Seconds left before another try is allowed, or 0."""
    wait = 0
    for k in keys:
        lst = _recent(k)
        if len(lst) >= LIMIT:
            wait = max(wait, int(lst[-LIMIT] + WINDOW - time.time()) + 1)
    return wait


def failed(*keys: str) -> None:
    for k in keys:
        _fails.setdefault(k, []).append(time.time())
    if len(_fails) > 5000:  # keep memory bounded
        for k in list(_fails)[:1000]:
            _recent(k)


def succeeded(*keys: str) -> None:
    for k in keys:
        _fails.pop(k, None)
