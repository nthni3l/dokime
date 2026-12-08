"""Files: uploads kept once by content hash, and links to files that already live somewhere else.

A "root" is a place Dokimē may read from without copying: a mounted folder (kind "dir") or a
WebDAV folder such as Nextcloud (kind "webdav"). Attachments of kind "path" store only the root name
and the path inside it, so nothing is duplicated.
"""
from __future__ import annotations

import hashlib
import mimetypes
import os
import tempfile
import urllib.parse
import xml.etree.ElementTree as ET
from pathlib import Path, PurePosixPath

import httpx

from . import db

MAX_UPLOAD = int(os.environ.get("DOCKET_MAX_UPLOAD_MB", "200")) * 1024 * 1024


class FileError(Exception):
    pass


# ---- uploads ------------------------------------------------------------------

def blob_path(sha: str) -> Path:
    return db.FILES_DIR / sha[:2] / sha


async def save_upload(upload) -> dict:
    """Stream an UploadFile to disk, hashing as it goes. Identical files are stored once."""
    h = hashlib.sha256()
    size = 0
    db.FILES_DIR.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=db.FILES_DIR, prefix=".up-")
    try:
        with os.fdopen(fd, "wb") as out:
            while chunk := await upload.read(1024 * 1024):
                size += len(chunk)
                if size > MAX_UPLOAD:
                    raise FileError(f"That file is over the {MAX_UPLOAD // 1024 // 1024} MB limit.")
                h.update(chunk)
                out.write(chunk)
        sha = h.hexdigest()
        dest = blob_path(sha)
        mime = upload.content_type or mimetypes.guess_type(upload.filename or "")[0] or "application/octet-stream"
        dedup = dest.exists()
        if dedup:
            os.unlink(tmp)
        else:
            dest.parent.mkdir(parents=True, exist_ok=True)
            os.replace(tmp, dest)
            db.x("insert or ignore into blobs(sha256,size,mime,created) values(?,?,?,?)", (sha, size, mime, db.now()))
        return {"sha256": sha, "size": size, "mime": mime, "dedup": dedup}
    except BaseException:
        if os.path.exists(tmp):
            os.unlink(tmp)
        raise


def prune_blob(sha: str) -> None:
    if not db.one("select 1 from attachments where sha256=?", (sha,)):
        try:
            blob_path(sha).unlink()
        except FileNotFoundError:
            pass
        db.x("delete from blobs where sha256=?", (sha,))


# ---- roots ----------------------------------------------------------------------

def roots() -> list[dict]:
    return [r for r in db.settings()["roots"] if r.get("name")]


def root(name: str) -> dict:
    for r in roots():
        if r["name"] == name:
            return r
    raise FileError(f"No file location called {name!r}.")


def clean(path: str) -> str:
    """Normalise a path inside a root and refuse anything that climbs out of it."""
    p = PurePosixPath("/" + (path or "").replace("\\", "/").lstrip("/"))
    parts = []
    for part in p.parts[1:]:
        if part in ("", "."):
            continue
        if part == "..":
            raise FileError("Paths can't go above the location's top folder.")
        parts.append(part)
    return "/".join(parts)


def _dir_full(r: dict, path: str) -> Path:
    base = Path(r["path"]).resolve()
    full = (base / clean(path)).resolve()
    if full != base and base not in full.parents:
        raise FileError("That path is outside the location.")
    return full


def _dav_url(r: dict, path: str) -> str:
    base = r["url"].rstrip("/") + "/"
    return base + urllib.parse.quote(clean(path))


def _dav_auth(r: dict):
    return (r.get("username", ""), r.get("password", "")) if r.get("username") else None


PROPFIND = b"""<?xml version="1.0"?><d:propfind xmlns:d="DAV:"><d:prop>
<d:resourcetype/><d:getcontentlength/><d:getcontenttype/><d:getlastmodified/></d:prop></d:propfind>"""


def browse(name: str, path: str = "") -> dict:
    r = root(name)
    path = clean(path)
    entries = []
    if r.get("kind") == "webdav":
        url = _dav_url(r, path)
        if not url.endswith("/"):
            url += "/"
        res = httpx.request("PROPFIND", url, content=PROPFIND, auth=_dav_auth(r),
                            headers={"Depth": "1", "Content-Type": "application/xml"}, timeout=20)
        if res.status_code == 404:
            raise FileError("That folder doesn't exist.")
        if res.status_code >= 400:
            raise FileError(f"The WebDAV server answered {res.status_code}.")
        ns = {"d": "DAV:"}
        own = urllib.parse.urlparse(url).path.rstrip("/")
        for resp in ET.fromstring(res.content).findall("d:response", ns):
            href = urllib.parse.unquote(urllib.parse.urlparse(resp.findtext("d:href", "", ns)).path).rstrip("/")
            if href == urllib.parse.unquote(own):
                continue
            prop = resp.find("d:propstat/d:prop", ns)
            is_dir = prop is not None and prop.find("d:resourcetype/d:collection", ns) is not None
            size = prop.findtext("d:getcontentlength", "", ns) if prop is not None else ""
            entries.append({"name": href.rsplit("/", 1)[-1], "dir": is_dir, "size": int(size) if size.isdigit() else None})
    else:
        full = _dir_full(r, path)
        if not full.is_dir():
            raise FileError("That folder doesn't exist.")
        for e in os.scandir(full):
            if e.name.startswith("."):
                continue
            try:
                is_dir = e.is_dir()
                entries.append({"name": e.name, "dir": is_dir, "size": None if is_dir else e.stat().st_size})
            except OSError:
                continue
    entries.sort(key=lambda e: (not e["dir"], e["name"].lower()))
    return {"root": name, "path": path, "entries": entries[:2000]}


def stat_path(name: str, path: str) -> dict:
    r = root(name)
    path = clean(path)
    if not path:
        raise FileError("Pick a file, not the top folder.")
    if r.get("kind") == "webdav":
        res = httpx.request("PROPFIND", _dav_url(r, path), content=PROPFIND, auth=_dav_auth(r),
                            headers={"Depth": "0", "Content-Type": "application/xml"}, timeout=20)
        if res.status_code >= 400:
            raise FileError("Dokimē can't see that file.")
        size = None
        try:
            txt = ET.fromstring(res.content).findtext(".//{DAV:}getcontentlength") or ""
            size = int(txt) if txt.isdigit() else None
        except ET.ParseError:
            pass
        return {"size": size}
    full = _dir_full(r, path)
    if not full.exists():
        raise FileError("That file doesn't exist.")
    return {"size": full.stat().st_size if full.is_file() else None}


def open_local(name: str, path: str) -> Path:
    full = _dir_full(root(name), path)
    if not full.is_file():
        raise FileError("That file is no longer there.")
    return full


async def stream_dav(name: str, path: str):
    """Returns (status, headers, async iterator) for a WebDAV file."""
    r = root(name)
    client = httpx.AsyncClient(timeout=60, auth=_dav_auth(r))
    req = client.build_request("GET", _dav_url(r, path))
    res = await client.send(req, stream=True)
    if res.status_code >= 400:
        await res.aclose()
        await client.aclose()
        raise FileError("That file is no longer there.")

    async def body():
        try:
            async for chunk in res.aiter_bytes():
                yield chunk
        finally:
            await res.aclose()
            await client.aclose()

    headers = {k: v for k, v in res.headers.items() if k.lower() in ("content-type", "content-length")}
    return headers, body()
