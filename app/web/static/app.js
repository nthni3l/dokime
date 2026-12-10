/* Dokimē client: a small router over the JSON API. No build step. */
(() => {
  "use strict";
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const view = $("#view");
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const STATUS = { open: "Open", in_progress: "In progress", waiting: "Waiting", done: "Done" };
  const PRIOS = ["low", "normal", "high", "urgent"];
  const REPEAT = { none: "Once", daily: "Every day", weekdays: "Weekdays", weekly: "Every week", monthly: "Every month" };
  let me = null;
  let pulse = { channels: {}, failed_reminders: 0, customers: 0 };
  const isTech = () => me && me.role === "technician";
  const DRAFT = (id) => "dokime-draft-" + id;

  // ---- icons (stroke paths, 24px grid) ----
  const P = {
    list: '<path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    bell: '<path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"/>',
    cog: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>',
    search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
    back: '<path d="m15 18-6-6 6-6"/>',
    note: '<path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/>',
    flag: '<path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z"/><path d="M4 22v-7"/>',
    clip: '<path d="m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48"/>',
    file: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6"/>',
    image: '<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.09-3.09a2 2 0 0 0-2.82 0L6 21"/>',
    folder: '<path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/>',
    link: '<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>',
    upload: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m17 8-5-5-5 5M12 3v12"/>',
    download: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m7 10 5 5 5-5M12 15V3"/>',
    trash: '<path d="M3 6h18M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>',
    edit: '<path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/>',
    spark: '<path d="M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M5.6 18.4l2.1-2.1M16.3 7.7l2.1-2.1"/>',
    refresh: '<path d="M21 12a9 9 0 1 1-3-6.7L21 8"/><path d="M21 3v5h-5"/>',
    check: '<path d="M20 6 9 17l-5-5"/>',
    clock: '<circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/>',
    cal: '<rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/>',
    msg: '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>',
    out: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9"/>',
    dot: '<circle cx="12" cy="12" r="4"/>',
    tag: '<path d="M12 2H2v10l9.29 9.29a1 1 0 0 0 1.41 0l8.59-8.59a1 1 0 0 0 0-1.41Z"/><path d="M7 7h.01"/>',
    eye: '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/>',
    snooze: '<path d="M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20Z"/><path d="M9 9h6l-6 6h6"/>',
    discord: '<path d="M8 12h.01M16 12h.01"/><path d="M7.5 7.5c3-1 6-1 9 0M7 16.5c3 1.3 7 1.3 10 0"/><path d="M15.5 17 17 20c2-.5 4-2 5-3.5 0-4-1-8-3-11-1.5-.8-3-1.3-4.5-1.5l-.5 1M8.5 17 7 20c-2-.5-4-2-5-3.5 0-4 1-8 3-11 1.5-.8 3-1.3 4.5-1.5l.5 1"/>',
    x: '<path d="M18 6 6 18M6 6l12 12"/>',
    filter: '<path d="M3 5h18M6 12h12M10 19h4"/>',
    mail: '<rect x="2" y="4" width="20" height="16" rx="2"/><path d="m22 7-10 6L2 7"/>',
    users: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75"/>',
    key: '<circle cx="7.5" cy="15.5" r="5.5"/><path d="m21 2-9.6 9.6M15.5 7.5l3 3L22 7l-3-3"/>',
    copy: '<rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>',
    power: '<path d="M12 2v10"/><path d="M18.4 6.6a9 9 0 1 1-12.77.04"/>',
  };
  const ic = (n, cls = "i") => `<svg class="${cls}" viewBox="0 0 24 24" aria-hidden="true">${P[n] || P.dot}</svg>`;

  // ---- api ----
  async function api(path, opts = {}) {
    const o = { ...opts, headers: { "x-docket": "1", ...(opts.headers || {}) } };
    if (o.json !== undefined) { o.body = JSON.stringify(o.json); o.headers["content-type"] = "application/json"; delete o.json; }
    const r = await fetch(path, o);
    if (r.status === 401) { location.href = "/login?next=" + encodeURIComponent(location.pathname); throw new Error("signed out"); }
    const data = r.headers.get("content-type")?.includes("json") ? await r.json() : null;
    if (!r.ok) throw new Error((data && (data.detail || data.error)) || `Request failed (${r.status})`);
    return data;
  }

  // toast(msg) · toast(msg, true) for an error · toast(msg, { bad, action: { label, run | href }, ms })
  function toast(msg, opt = {}) {
    if (typeof opt === "boolean") opt = { bad: opt };
    const { bad = false, action = null } = opt;
    const ms = opt.ms ?? (bad ? 10000 : action ? 7000 : 3000);
    const el = document.createElement("div");
    el.className = "toast" + (bad ? " bad" : "");
    if (bad) el.setAttribute("role", "alert");
    el.innerHTML = ic(bad ? "flag" : "check") + `<span>${esc(msg)}</span>`;
    if (action) {
      const a = document.createElement(action.href ? "a" : "button");
      a.className = "t-act"; a.textContent = action.label;
      if (action.href) { a.href = action.href; a.setAttribute("data-link", ""); a.addEventListener("click", () => el.remove()); }
      else { a.type = "button"; a.onclick = () => { el.remove(); action.run(); }; }
      el.append(a);
    }
    if (bad || action) {
      const x = document.createElement("button");
      x.type = "button"; x.className = "t-x"; x.setAttribute("aria-label", "Dismiss"); x.innerHTML = ic("x");
      x.onclick = () => { el.remove(); opt.onClose && opt.onClose(); };
      el.append(x);
    }
    $("#toasts").append(el);
    const timer = setTimeout(() => { el.remove(); opt.onClose && opt.onClose(); }, ms);
    el.addEventListener("click", (e) => { if (e.target.closest(".t-act, .t-x")) clearTimeout(timer); });
    return el;
  }
  const SETTINGS_HINT = /discord|webhook|smtp|e-?mail|vault|webdav|nextcloud|api key|provider|model/i;
  const fail = (e) => {
    const msg = e.message || String(e);
    toast(msg, { bad: true, action: isTech() && SETTINGS_HINT.test(msg) && location.pathname !== "/settings" ? { label: "Open settings", href: "/settings" } : null });
  };
  // Remove something now in the UI, and on the server only once the Undo window has passed.
  function deferDelete(el, url, label, after) {
    el.hidden = true;
    let undone = false;
    const commit = () => { if (undone) return; undone = true; window.removeEventListener("pagehide", commit);
      fetch(url, { method: "DELETE", headers: { "x-docket": "1" }, keepalive: true }).then(() => after && after()).catch(fail); };
    window.addEventListener("pagehide", commit);
    toast(label, { action: { label: "Undo", run: () => { undone = true; window.removeEventListener("pagehide", commit); el.hidden = false; } }, ms: 6000, onClose: commit });
  }

  // Deleting a ticket: leave the page at once, delete on the server only once the Undo window has passed.
  const deleting = new Set();
  function deferTicketDelete(t) {
    deleting.add(t.id);
    let undone = false;
    const reload = () => { if (location.pathname === "/") loadList(); };
    const commit = () => { if (undone) return; undone = true; window.removeEventListener("pagehide", commit);
      fetch("/api/tickets/" + t.id, { method: "DELETE", headers: { "x-docket": "1" }, keepalive: true })
        .then(() => { deleting.delete(t.id); reload(); }).catch(fail); };
    window.addEventListener("pagehide", commit);
    go("/");
    toast(`${t.ref} deleted`, { action: { label: "Undo", run: () => { undone = true; window.removeEventListener("pagehide", commit); deleting.delete(t.id); reload(); toast(`${t.ref} kept`); } }, ms: 8000, onClose: commit });
  }

  // ---- time ----
  const rtf = new Intl.RelativeTimeFormat("en-GB", { numeric: "auto" });
  function ago(ts) {
    const s = (ts * 1000 - Date.now()) / 1000, a = Math.abs(s);
    if (a < 60) return "just now";
    if (a < 3600) return rtf.format(Math.round(s / 60), "minute");
    if (a < 86400) return rtf.format(Math.round(s / 3600), "hour");
    if (a < 86400 * 30) return rtf.format(Math.round(s / 86400), "day");
    return new Date(ts * 1000).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
  }
  const fmt = (ts) => new Date(ts * 1000).toLocaleString("en-GB", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
  const fmtWhen = (v) => v ? new Date(v).toLocaleString("en-GB", { weekday: "long", day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" }) : "";
  const fmtDate = (d) => new Date(d + "T12:00").toLocaleDateString("en-GB", { day: "numeric", month: "short" });
  const today = () => new Date().toISOString().slice(0, 10);
  const size = (n) => n == null ? "" : n < 1024 ? n + " B" : n < 1048576 ? (n / 1024).toFixed(0) + " KB" : n < 1073741824 ? (n / 1048576).toFixed(1) + " MB" : (n / 1073741824).toFixed(2) + " GB";
  function localInput(d) { const p = (n) => String(n).padStart(2, "0"); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`; }

  // ---- sheet ----
  const sheet = $("#sheet");
  function openSheet(title, html, bind) {
    $("#sheet-title").textContent = title;
    $("#sheet-body").innerHTML = html;
    if (!sheet.open) sheet.showModal();
    bind && bind($("#sheet-body"));
    const first = $("#sheet-body [autofocus]");
    if (first) setTimeout(() => first.focus(), 50);
  }
  const closeSheet = () => { if (sheet.open) { sheet.close(); } delete sheet.dataset.dirty; };
  // A tap outside closes the sheet, unless something has been typed into it.
  sheet.addEventListener("click", (e) => { if (e.target === sheet && !sheet.dataset.dirty) closeSheet(); });
  sheet.addEventListener("input", (e) => { if (e.target.matches("textarea, input[type=text], input[type=url], input:not([type])") && e.target.value.trim()) sheet.dataset.dirty = "1"; });
  sheet.addEventListener("close", () => { delete sheet.dataset.dirty; sheet.style.transform = ""; });
  // Esc keeps typed text: the first press warns, a second press within a few seconds discards it.
  let escAt = 0;
  sheet.addEventListener("cancel", (e) => {
    if (!sheet.dataset.dirty || Date.now() - escAt < 4000) return;
    e.preventDefault(); escAt = Date.now();
    toast("You've typed something here. Press Esc again to discard it.");
  });
  // Phones: drag the sheet down by its grip or header to dismiss it.
  (() => {
    let y0 = null, dy = 0, t0 = 0;
    const start = (e) => { if (!matchMedia("(max-width: 860px)").matches || e.target.closest("button")) return;
      y0 = e.clientY; dy = 0; t0 = Date.now(); sheet.style.transition = "none"; e.currentTarget.setPointerCapture(e.pointerId); };
    const move = (e) => { if (y0 === null) return; dy = Math.max(0, e.clientY - y0); sheet.style.transform = dy ? `translateY(${dy}px)` : ""; };
    const end = () => {
      if (y0 === null) return;
      const fast = dy / Math.max(1, Date.now() - t0) > 0.6;
      y0 = null; sheet.style.transition = "transform .25s var(--ease-enter)";
      if ((dy > 110 || (fast && dy > 30)) && !sheet.dataset.dirty) { sheet.style.transform = "translateY(100%)"; setTimeout(closeSheet, 200); }
      else { sheet.style.transform = ""; if (dy > 110 && sheet.dataset.dirty) toast("You've typed something here. Close it with the × to discard it."); }
    };
    $$(".sheet-grip, .sheet-head", sheet).forEach((h) => { h.addEventListener("pointerdown", start); h.addEventListener("pointermove", move);
      h.addEventListener("pointerup", end); h.addEventListener("pointercancel", end); });
  })();

  // ---- chrome ----
  function chrome(active) {
    const navItems = [["/", "list", "Tickets", "tickets"]];
    if (isTech()) navItems.push(["/reminders", "bell", "Reminders", "reminders"], ["/settings", "cog", "Settings", "settings"]);
    $("#nav").innerHTML = navItems.map(([h, i, l, k]) =>
      `<a href="${h}" data-link ${active === k || (k === "tickets" && String(active).startsWith("s:")) ? 'aria-current="page"' : ""}>${ic(i)}${l}<span class="count" data-count="${k}"></span></a>`).join("");
    $("#top-search").hidden = false;
    const tabs = [["/", "list", "Tickets", "tickets"], ["/new", "plus", "New", "new", "plus"]];
    if (isTech()) tabs.push(["/reminders", "bell", "Reminders", "reminders"], ["/settings", "cog", "Settings", "settings"]);
    $("#tabbar").style.setProperty("--tabs", tabs.length);
    $("#tabbar").innerHTML = tabs.map(([h, i, l, k, c]) =>
      `<a href="${h}" data-link class="${c || ""}" data-tab="${k}" ${active === k ? 'aria-current="page"' : ""}>${ic(i)}<span>${l}</span></a>`).join("");
    const initials = (me.name || me.username).split(/[\s.]+/).map((w) => w[0]).join("").slice(0, 2).toUpperCase();
    $("#me").innerHTML = `<div class="me-row"><span class="avatar" aria-hidden="true">${esc(initials)}</span><span class="who"><b>${esc(me.name || me.username)}</b><span>${esc(me.role)}</span></span>
      <button class="btn icon ghost" type="button" id="logout" aria-label="Sign out">${ic("out")}</button></div>${themeSeg("rail-theme")}`;
    $("#logout").onclick = logout;
    bindThemeSeg($("#rail-theme"));
    document.body.classList.remove("has-actionbar");
    showPulse();
    loadPulse();
  }
  // Theme: paper, evening, or follow the system. The head script in app.html applies it before first paint.
  const THEMES = [["paper", "Paper"], ["evening", "Evening"], ["auto", "Auto"]];
  const themePref = () => { try { return localStorage.getItem("dokime-theme") || "auto"; } catch { return "auto"; } };
  function themeSeg(id) {
    const cur = themePref();
    return `<div class="theme-seg" id="${id}" role="radiogroup" aria-label="Theme">${THEMES.map(([k, l]) =>
      `<button type="button" role="radio" data-theme-pick="${k}" aria-checked="${cur === k}" tabindex="${cur === k ? 0 : -1}">${l}</button>`).join("")}</div>`;
  }
  function bindThemeSeg(el) {
    if (!el) return;
    const btns = [...el.querySelectorAll("button")];
    const pick = (b) => {
      try { localStorage.setItem("dokime-theme", b.dataset.themePick); } catch { /* private mode: this visit only */ }
      window.dokimeTheme?.apply();
      $$(".theme-seg button").forEach((x) => { const on = x.dataset.themePick === b.dataset.themePick; x.setAttribute("aria-checked", on); x.tabIndex = on ? 0 : -1; });
    };
    btns.forEach((b, i) => {
      b.onclick = () => pick(b);
      b.onkeydown = (e) => {
        const d = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
        if (!d) return;
        e.preventDefault();
        btns[(i + d + btns.length) % btns.length].focus();
      };
    });
  }
  async function loadPulse() {
    if (!isTech()) return;
    try { pulse = await api("/api/pulse"); showPulse(); } catch { /* the badge can wait */ }
  }
  function showPulse() {
    const n = pulse.failed_reminders || 0, label = n ? `${n} failed reminder${n > 1 ? "s" : ""}` : "";
    const c = $('[data-count="reminders"]');
    if (c) { c.innerHTML = n ? `${ic("flag")}${n} failed` : ""; c.className = "count" + (n ? " bad" : ""); c.title = label; }
    const tab = $('#tabbar [data-tab="reminders"]');
    if (tab) { tab.classList.toggle("bad", !!n); tab.querySelector("span").textContent = n ? `${n} failed` : "Reminders";
      n ? tab.setAttribute("aria-label", `Reminders, ${label}`) : tab.removeAttribute("aria-label"); }
  }
  function setCounts(counts) {
    const active = Object.entries(counts).filter(([k]) => k !== "done").reduce((a, [, n]) => a + n, 0);
    const el = $('[data-count="tickets"]'); if (el) el.textContent = active || "";
    for (const k of Object.keys(STATUS)) { const c = $(`[data-count="s:${k}"]`); if (c) c.textContent = counts[k] || ""; }
  }
  async function logout() {
    const r = await api("/api/logout", { method: "POST" }).catch(() => ({}));
    location.href = "/login";
  }
  function title(t, top) { document.title = t ? `${t} · Dokimē` : "Dokimē"; $("#top-title").textContent = top ?? t ?? ""; }

  // ---- router ----
  document.addEventListener("click", (e) => {
    const a = e.target.closest("a[data-link]");
    if (!a || e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
    e.preventDefault();
    go(a.getAttribute("href"));
  });
  window.addEventListener("popstate", route);
  function go(href) { history.pushState({}, "", href); route(); }
  const focusSearch = () => { if (location.pathname !== "/") go("/"); setTimeout(() => $("#q")?.focus(), 80); };
  $("#top-search").onclick = focusSearch;
  // Shortcuts: "/" searches, "n" starts a new ticket. Ignored while typing or with a sheet open.
  document.addEventListener("keydown", (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey || sheet.open || !me) return;
    if (e.target.closest("input, textarea, select, [contenteditable]")) return;
    if (e.key === "Escape" && picking) { picking = false; picked.clear(); loadList(); return; }
    if (e.key === "/") { e.preventDefault(); focusSearch(); }
    else if (e.key === "n" || e.key === "N") { e.preventDefault(); go("/new"); }
  });

  async function route() {
    closeSheet();
    picking = false; picked.clear();
    const p = location.pathname;
    try {
      if (p === "/new") return await newView();
      if (p === "/reminders" && isTech()) return await remindersView();
      if (p === "/settings" && isTech()) return await settingsView();
      const m = p.match(/^\/t\/(\d+)$/);
      if (m) return await ticketView(+m[1]);
      return await listView();
    } catch (e) {
      if (e.message !== "signed out") { view.innerHTML = `<div class="panel empty">${ic("flag")}<p>${esc(e.message)}</p><a class="btn" href="/" data-link>Back to tickets</a></div>`; }
    } finally { view.focus({ preventScroll: true }); }
  }

  // ---- list ----
  let listState = { status: "active", q: "", priority: "", category: "" };
  let picking = false; const picked = new Set(); let shown = [];
  async function listView() {
    const qs = new URLSearchParams(location.search);
    if (qs.get("status")) listState.status = qs.get("status");
    chrome(listState.status === "active" || listState.status === "all" ? "tickets" : "s:" + listState.status);
    title("Tickets");
    $("#top-search").hidden = true;
    view.innerHTML = `
      <div class="page-head list-head"><div><h1>Tickets</h1><p id="list-sub" class="muted">&nbsp;</p></div></div>
      <div class="toolbar">
        <label class="search"><span class="sr">Search tickets</span>${ic("search")}
          <input class="input" id="q" type="search" placeholder="${matchMedia("(max-width: 860px)").matches ? "Search" : "Search titles, notes, DK numbers"}" value="${esc(listState.q)}" autocomplete="off" aria-keyshortcuts="/"><kbd class="kbd" aria-hidden="true">/</kbd></label>
        ${isTech() ? `<button class="btn sel-toggle" type="button" id="sel-toggle" aria-pressed="false" aria-label="Select tickets">${ic("check")}<span>Select</span></button>` : ""}
        <button class="btn f-toggle" type="button" id="f-toggle" aria-expanded="false" aria-controls="filters">${ic("filter")}<span>Filter</span></button>
        <div class="filters" id="filters">
          <label class="sr" for="f-prio">Priority</label>
          <select class="input" id="f-prio"><option value="">Any priority</option>${PRIOS.map((p) => `<option value="${p}" ${listState.priority === p ? "selected" : ""}>${p[0].toUpperCase() + p.slice(1)}</option>`).join("")}</select>
          <label class="sr" for="f-cat">Category</label>
          <select class="input" id="f-cat"><option value="">Any category</option></select>
        </div>
      </div>
      <div class="chips" id="chips" role="group" aria-label="Status"></div>
      <ul class="tlist" id="tlist"><li class="empty">Loading…</li></ul>
      <div class="bulkbar" id="bulkbar" role="toolbar" aria-label="Bulk actions" hidden>
        <span class="bulk-n" id="bulk-n" aria-live="polite"></span>
        <button class="btn ghost sm" type="button" id="bulk-all">Select all</button>
        <span class="bulk-acts">
          <button class="btn primary" type="button" data-bulk="close">${ic("check")}<span>Close tickets</span></button>
          <button class="btn" type="button" data-bulk="status">${ic("flag")}<span>Status</span></button>
          <button class="btn" type="button" data-bulk="priority">${ic("list")}<span>Priority</span></button>
          <button class="btn" type="button" data-bulk="snooze">${ic("snooze")}<span>Snooze reminders</span></button>
        </span>
        <button class="btn icon ghost" type="button" id="bulk-x" aria-label="Stop selecting">${ic("x")}</button>
      </div>`;
    let timer;
    $("#q").addEventListener("input", (e) => { clearTimeout(timer); timer = setTimeout(() => { listState.q = e.target.value; loadList(); }, 220); });
    $("#f-prio").onchange = (e) => { listState.priority = e.target.value; loadList(); };
    $("#f-cat").onchange = (e) => { listState.category = e.target.value; loadList(); };
    const fShow = () => { const n = (listState.priority ? 1 : 0) + (listState.category ? 1 : 0);
      $("#f-toggle span").textContent = n ? `Filter · ${n}` : "Filter"; };
    $("#f-toggle").onclick = (e) => { const open = $("#filters").classList.toggle("open"); e.currentTarget.setAttribute("aria-expanded", open); };
    if (listState.priority || listState.category) { $("#filters").classList.add("open"); $("#f-toggle").setAttribute("aria-expanded", "true"); }
    ["#f-prio", "#f-cat"].forEach((id) => $(id).addEventListener("change", fShow)); fShow();
    picking = false; picked.clear();
    if (isTech()) bindBulk();
    await loadList();
  }
  async function loadList() {
    const qs = new URLSearchParams({ status: listState.status, q: listState.q, priority: listState.priority, category: listState.category });
    const d = await api("/api/tickets?" + qs);
    d.tickets = d.tickets.filter((t) => !deleting.has(t.id));
    setCounts(d.counts);
    const total = Object.values(d.counts).reduce((a, b) => a + b, 0);
    const active = total - (d.counts.done || 0);
    $("#list-sub").textContent = total ? `${active} active, ${d.counts.done || 0} done` : "Nothing logged yet";
    const chips = [["active", "Active", active], ...Object.entries(STATUS).map(([k, l]) => [k, l, d.counts[k] || 0]), ["all", "All", total]];
    $("#chips").innerHTML = chips.map(([k, l, n]) => `<button class="chip" type="button" data-s="${k}" aria-pressed="${listState.status === k}">${l}<span class="n">${n}</span></button>`).join("");
    $$("#chips .chip").forEach((b) => b.onclick = () => { listState.status = b.dataset.s; history.replaceState({}, "", b.dataset.s === "active" ? "/" : "/?status=" + b.dataset.s); chrome(["active", "all"].includes(b.dataset.s) ? "tickets" : "s:" + b.dataset.s); setCounts(d.counts); loadList(); });
    const cat = $("#f-cat");
    cat.innerHTML = `<option value="">Any category</option>` + d.categories.map((c) => `<option ${c === listState.category ? "selected" : ""}>${esc(c)}</option>`).join("");
    const list = $("#tlist");
    if (!d.tickets.length) {
      list.innerHTML = `<li class="empty">${ic("list")}<p>${listState.q ? "No tickets match that search." : "No tickets here."}</p>${listState.q ? "" : '<a class="btn primary" href="/new" data-link>' + ic("plus") + "Log the first one</a>"}</li>`;
      return;
    }
    const td = today();
    list.innerHTML = d.tickets.map((t) => {
      const overdue = t.due && t.due < td && t.status !== "done";
      const prio = t.priority === "urgent" || t.priority === "high"
        ? `<span class="p-${t.priority}">${ic("flag")}${t.priority === "urgent" ? "Urgent" : "High"}</span>` : "";
      const [pre, num] = t.ref.split("-");
      const label = `${esc(t.ref)} ${esc(t.title)}, ${STATUS[t.status]}${t.priority !== "normal" ? ", " + t.priority + " priority" : ""}`;
      const open = picking ? `<button class="trow ${t.status}" type="button" role="checkbox" aria-checked="${picked.has(t.id)}" data-pick-id="${t.id}" aria-label="${label}">`
        : `<a class="trow ${t.status}" href="/t/${t.id}" data-link aria-label="${label}">`;
      return `<li>${open}
        <span class="tk-main">
          <span class="t-title">${esc(t.title)}</span>
          <span class="t-meta">${prio}
            ${t.category ? `<span>${ic("tag")}${esc(t.category)}</span>` : ""}
            ${t.due ? `<span class="${overdue ? "overdue" : ""}">${ic("cal")}${overdue ? "Overdue · " : "Due "}${fmtDate(t.due)}</span>` : ""}
            ${t.notes ? `<span>${ic("msg")}${t.notes}</span>` : ""}
            ${t.files ? `<span>${ic("clip")}${t.files}</span>` : ""}
            ${t.next_reminder ? `<span>${ic("bell")}${fmt(t.next_reminder)}</span>` : ""}
            <span>${ago(t.updated)}</span></span>
        </span>
        <span class="tk-stub" aria-hidden="true">${picking ? `<span class="punch">${ic("check")}</span>` : ""}<span class="tk-no"><small>${pre}</small>${num}</span><span class="pill ${t.status}">${STATUS[t.status]}</span></span>${picking ? "</button>" : "</a>"}</li>`;
    }).join("");
    list.classList.toggle("picking", picking);
    shown = d.tickets.map((t) => t.id);
    for (const id of [...picked]) if (!shown.includes(id)) picked.delete(id);
    $$("[data-pick-id]", list).forEach((b) => b.onclick = () => {
      const id = +b.dataset.pickId;
      picked.has(id) ? picked.delete(id) : picked.add(id);
      b.setAttribute("aria-checked", picked.has(id)); bulkShow();
    });
    bulkShow();
  }

  // ---- bulk actions on the list ----
  function bulkShow() {
    const bar = $("#bulkbar"); if (!bar) return;
    bar.hidden = !picking;
    document.body.classList.toggle("has-actionbar", picking);
    $("#sel-toggle")?.setAttribute("aria-pressed", picking);
    const n = picked.size;
    $("#bulk-n").textContent = n ? `${n} selected` : "Tap tickets to select";
    $("#bulk-all").textContent = n && n === shown.length ? "Clear" : "Select all";
    $$("[data-bulk]", bar).forEach((b) => b.disabled = !n);
  }
  function bindBulk() {
    const setPicking = (on) => { picking = on; if (!on) picked.clear(); loadList(); };
    $("#sel-toggle").onclick = () => setPicking(!picking);
    $("#bulk-x").onclick = () => setPicking(false);
    $("#bulk-all").onclick = () => {
      if (picked.size === shown.length) picked.clear(); else shown.forEach((id) => picked.add(id));
      $$("[data-pick-id]").forEach((b) => b.setAttribute("aria-checked", picked.has(+b.dataset.pickId))); bulkShow();
    };
    const run = async (change, verb) => {
      const ids = [...picked];
      try {
        const r = await api("/api/tickets/bulk", { method: "POST", json: { ids, ...change } });
        closeSheet(); picked.clear(); picking = false; loadList(); loadPulse();
        const n = `${ids.length} ticket${ids.length > 1 ? "s" : ""}`;
        if (change.snooze_minutes) return toast(r.snoozed ? `Snoozed ${r.snoozed} reminder${r.snoozed > 1 ? "s" : ""} on ${n}` : `None of those tickets have a reminder coming up`);
        const key = change.status ? "status" : "priority";
        toast(`${verb} ${n}`, { action: { label: "Undo", run: async () => {
          try {
            await Promise.all(Object.entries(r.previous).map(([id, p]) => api("/api/tickets/" + id, { method: "PATCH", json: { [key]: p[key] } })));
            toast("Undone"); loadList();
          } catch (x) { fail(x); }
        } } });
      } catch (x) { fail(x); }
    };
    const choose = (title, items, make) => openSheet(title, `<div class="big-choices">${items.map(([v, html]) => `<button class="btn" type="button" data-v="${v}">${html}</button>`).join("")}</div>`,
      (s) => $$("[data-v]", s).forEach((b) => b.onclick = () => make(b.dataset.v, b)));
    $$("[data-bulk]").forEach((b) => b.onclick = () => {
      const n = picked.size, what = `${n} ticket${n > 1 ? "s" : ""}`;
      if (b.dataset.bulk === "close") return run({ status: "done" }, "Closed");
      if (b.dataset.bulk === "status") return choose(`Status for ${what}`, Object.entries(STATUS).map(([k, l]) => [k, `<span class="pill ${k}">${l}</span>`]),
        (v) => run({ status: v }, `Marked ${STATUS[v].toLowerCase()}:`));
      if (b.dataset.bulk === "priority") return choose(`Priority for ${what}`, PRIOS.map((p) => [p, `<span class="prio ${p}">${p}</span>`]),
        (v) => run({ priority: v }, `Set ${v} priority on`));
      const now = new Date(), tom = new Date(now); tom.setDate(now.getDate() + 1); tom.setHours(9, 0, 0, 0);
      choose(`Snooze reminders on ${what}`, [[60, ic("snooze") + "1 hour"], [180, ic("snooze") + "3 hours"], [Math.round((tom - now) / 60000), ic("snooze") + "Tomorrow 9:00"], [7 * 1440, ic("snooze") + "1 week"]],
        (v) => run({ snooze_minutes: +v }));
    });
  }

  // ---- new ----
  async function newView() {
    chrome("new");
    title("New ticket");
    let cats = [];
    try { cats = (await api("/api/tickets?status=all&q=__none__")).categories; } catch { /* fine */ }
    view.innerHTML = `
      <a class="back" href="/" data-link>${ic("back")}Tickets</a>
      <div class="page-head"><div><h1>New ticket</h1><p class="muted">Log something you're working on. You can add notes, files and reminders after.</p></div></div>
      <form class="panel panel-body form narrow" id="new-form" novalidate>
        <div class="field"><label for="n-title">Title</label><input class="input" id="n-title" required maxlength="200" placeholder="What needs doing?" autofocus></div>
        <div class="field"><label for="n-desc">Details</label><textarea class="input" id="n-desc" placeholder="Background, links, what done looks like"></textarea></div>
        <div class="field"><span class="label">Priority</span><div class="seg" role="radiogroup" aria-label="Priority">
          ${PRIOS.map((p) => `<label><input type="radio" name="prio" value="${p}" ${p === "normal" ? "checked" : ""}><span>${p}</span></label>`).join("")}</div></div>
        <div class="row2">
          <div class="field"><label for="n-cat">Category</label><input class="input" id="n-cat" list="cats" maxlength="60" placeholder="Home, Homelab, Admin…"><datalist id="cats">${cats.map((c) => `<option value="${esc(c)}">`).join("")}</datalist></div>
          <div class="field"><label for="n-due">Due date</label><input class="input" id="n-due" type="date"></div>
        </div>
        <div class="alert bad" id="n-err" role="alert" hidden>${ic("flag")}<span></span></div>
        <div class="btn-row"><button class="btn primary" type="submit">${ic("plus")}Create ticket</button><a class="btn ghost" href="/" data-link>Cancel</a></div>
      </form>`;
    $("#n-title").focus();
    $("#new-form").onsubmit = async (e) => {
      e.preventDefault();
      const err = $("#n-err");
      err.hidden = true;
      const body = { title: $("#n-title").value.trim(), description: $("#n-desc").value, priority: $('input[name="prio"]:checked').value, category: $("#n-cat").value, due: $("#n-due").value };
      if (!body.title) { err.querySelector("span").textContent = "Give the ticket a title."; err.hidden = false; $("#n-title").focus(); return; }
      const btn = e.submitter || $("#new-form button[type=submit]");
      btn.disabled = true;
      try { const r = await api("/api/tickets", { method: "POST", json: body }); toast(`${r.ref} created`); go("/t/" + r.id); }
      catch (x) { err.querySelector("span").textContent = x.message; err.hidden = false; btn.disabled = false; }
    };
  }

  // ---- ticket ----
  let cur = null;
  async function ticketView(id, keepScroll) {
    const d = await api("/api/tickets/" + id);
    cur = d;
    const t = d.ticket, tech = isTech();
    chrome("tickets");
    title(`${t.ref} ${t.title}`, t.ref);
    const y = window.scrollY;
    const overdue = t.due && t.due < today() && t.status !== "done";
    view.innerHTML = `
      <a class="back" href="/" data-link>${ic("back")}Tickets</a>
      <div class="d-ticket ${t.status === "done" ? "done" : ""}">
       <div class="dt-main">
        <div class="d-title-row"><h1 class="d-title">${esc(t.title)}</h1>
          ${tech ? `<button class="btn sm" type="button" id="edit-t" aria-label="Edit title and details">${ic("edit")}<span class="lbl">Edit</span></button>` : ""}</div>
        <div class="d-props">
          ${tech ? `<div class="status-seg" role="radiogroup" aria-label="Status">${Object.entries(STATUS).map(([k, l]) => `<button type="button" role="radio" data-st="${k}" aria-checked="${t.status === k}" tabindex="${t.status === k ? 0 : -1}">${l}</button>`).join("")}</div>
          <button class="prop status-prop" type="button" id="p-status"><span class="k">Status</span>${STATUS[t.status]}</button>` : ""}
          <button class="prop" type="button" id="p-prio" ${tech ? "" : "disabled"}><span class="k">Priority</span><span class="prio ${t.priority}">${t.priority}</span></button>
          <button class="prop" type="button" id="p-cat" ${tech ? "" : "disabled"}><span class="k">Category</span>${esc(t.category || "None")}</button>
          <button class="prop" type="button" id="p-due" ${tech ? "" : "disabled"}><span class="k">Due</span><span class="${overdue ? "bad-text" : ""}">${t.due ? fmtDate(t.due) : "None"}</span></button>
        </div>
        <div class="d-when">Opened ${ago(t.created)} · updated ${ago(t.updated)}</div>
       </div>
       <div class="dt-stub">
        <span class="adm" aria-hidden="true">Admit one</span>
        <span class="tk-no"><small>${esc(t.ref.split("-")[0])}</small>${esc(t.ref.split("-")[1] || "")}</span>
        <span class="pill ${t.status}" id="stub-status">${STATUS[t.status]}</span>
       </div>
      </div>
      <div class="d-grid">
        <div class="d-main">
          ${summaryPanel(t, tech, d.events.some((e) => e.kind === "note" || e.kind === "comment"))}
          ${t.description ? `<section class="panel desc-panel"><div class="panel-head"><h2>Details</h2></div><div class="panel-body desc">${esc(t.description)}</div></section>` : ""}
          <section class="panel composer" aria-labelledby="comp-h"><div class="panel-body">
            <label id="comp-h" class="sr" for="note">Add a note</label>
            <textarea class="input" id="note" placeholder="Add a note: what you did, what you found, what's next"></textarea>
            <div class="composer-row">
              ${tech && pulse.customers ? `<label class="switch"><input type="checkbox" id="internal"><span class="track"></span>Hide from customer</label>` : ""}
              <span class="note-hint"><kbd class="kbd">Ctrl</kbd> <kbd class="kbd">Enter</kbd> adds the note</span>
              ${tech && t.status !== "done" ? `<button class="btn sm" type="button" id="note-done">${ic("check")}Add and close</button>` : ""}
              <button class="btn primary sm" type="button" id="note-add">${ic("note")}Add note</button>
            </div></div></section>
          <section class="tl-sec" aria-labelledby="tl-h"><h2 id="tl-h" class="sr">Timeline</h2><ol class="timeline" id="timeline"></ol></section>
        </div>
        <div class="d-side">
          <section class="panel" aria-labelledby="files-h">
            <div class="panel-head"><h2 id="files-h">${ic("clip")}Files <span class="faint">${d.attachments.length || ""}</span></h2></div>
            <div class="panel-body">
              <label class="drop" id="drop">${ic("upload")}<span><b>Drop files here</b> or <span class="u">${matchMedia("(hover: none)").matches ? "tap" : "click"} to choose</span></span>
                <input type="file" id="file-in" class="sr" multiple></label>
              ${tech ? `<div class="btn-row"><button class="btn sm" type="button" id="link-path">${ic("folder")}Link existing file</button><button class="btn sm" type="button" id="link-url">${ic("link")}Add link</button></div>` : ""}
              <ul class="flist" id="flist"></ul>
            </div>
          </section>
          ${tech ? `<section class="panel" aria-labelledby="rem-h">
            <div class="panel-head"><h2 id="rem-h">${ic("bell")}Reminders</h2><button class="btn sm" type="button" id="add-rem">${ic("plus")}Add reminder</button></div>
            <div class="panel-body"><ul class="rlist" id="rlist"></ul></div></section>
            <button class="btn ghost sm danger" type="button" id="del-t">${ic("trash")}Delete ticket</button>` : ""}
        </div>
      </div>
      <div class="actionbar" role="toolbar" aria-label="Quick actions">
        <button class="btn primary" type="button" id="qa-note">${ic("note")}Note</button>
        ${tech ? `<button class="btn" type="button" id="qa-status">${ic("flag")}Status</button><button class="btn" type="button" id="qa-rem">${ic("bell")}Remind</button>` : ""}
        <button class="btn" type="button" id="qa-file">${ic("clip")}Attach</button>
      </div>`;
    document.body.classList.add("has-actionbar");
    if (keepScroll) window.scrollTo(0, y); else window.scrollTo(0, 0);
    renderTimeline(d.events);
    renderFiles(d.attachments);
    if (tech) renderReminders(d.reminders);
    bindTicket(t);
  }

  const sumBy = (by, hasNotes) => by === "ai" ? "Written by AI · " : hasNotes ? "From the latest note · " : "From the ticket · ";
  function summaryPanel(t, tech, hasNotes) {
    const ai = t.summary_by === "ai";
    const refreshBtn = tech ? `<button class="btn icon ghost" type="button" id="resum" aria-label="Rewrite the summary" title="Rewrite the summary">${ic("refresh")}</button>` : "";
    const by = t.summary_at ? sumBy(t.summary_by, hasNotes) + ago(t.summary_at) : "";
    return `<section class="panel summary ${ai ? "ai" : "plain"}" aria-labelledby="sum-h">
      <div class="panel-head"><h2 id="sum-h">${ai ? ic("spark") : ""}Where it stands</h2>${refreshBtn}</div>
      <div class="panel-body"><p id="sum-text">${esc(t.summary || "Nothing yet. A summary is written a minute after the ticket changes and copied to Obsidian.")}</p>
        <div class="by" id="sum-by">${by}</div></div></section>`;
  }

  const EV = {
    created: ["plus", "Opened the ticket"], status: ["flag", "Status"], reopened: ["refresh", "Reopened"], priority: ["flag", "Priority"],
    file: ["upload", "Uploaded"], link: ["link", "Linked"], reminder: ["bell", "Reminder set for", " "], reminder_sent: ["bell", "Reminder sent"], reminder_failed: ["flag", "Reminder failed"], edit: ["edit", ""],
  };
  const dayKey = (ts) => new Date(ts * 1000).toDateString();
  function dayLabel(ts) {
    const d = new Date(ts * 1000), t = new Date(), y = new Date(); y.setDate(t.getDate() - 1);
    if (d.toDateString() === t.toDateString()) return "Today";
    if (d.toDateString() === y.toDateString()) return "Yesterday";
    return d.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", ...(d.getFullYear() !== t.getFullYear() ? { year: "numeric" } : {}) });
  }
  function renderTimeline(evs) {
    const el = $("#timeline");
    let lastDay = null;
    el.innerHTML = [...evs].reverse().map((e) => {
      const k = dayKey(e.ts), head = k !== lastDay ? `<li class="ev-day" aria-hidden="true"><span>${dayLabel(e.ts)}</span></li>` : "";
      lastDay = k;
      return head + evRow(e);
    }).join("");
    bindTimeline(el, evs);
  }
  // Under a day heading, entries show the time of day, like lines in a ledger.
  const clock = (ts) => new Date(ts * 1000).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
  function evRow(e) {
      if (e.kind === "note" || e.kind === "comment") {
        return `<li class="ev-note ${e.internal ? "internal" : ""}" data-id="${e.id}"><header><b>${esc(e.user.name)}</b>
          ${e.internal ? '<span class="tag">Private</span>' : ""}${e.kind === "comment" ? '<span class="tag">Comment</span>' : ""}
          <time datetime="${new Date(e.ts * 1000).toISOString()}" title="${fmt(e.ts)}">${clock(e.ts)}</time>${e.meta.edited ? '<span class="faint">· edited</span>' : ""}
          ${e.mine ? `<span class="acts"><button class="btn icon ghost" type="button" data-edit="${e.id}" aria-label="Edit note">${ic("edit")}</button><button class="btn icon ghost" type="button" data-del="${e.id}" aria-label="Delete note">${ic("trash")}</button></span>` : ""}
          </header><div class="body">${esc(e.body)}</div></li>`;
      }
      const failedSend = e.kind === "reminder_sent" && e.meta.errors && e.meta.errors.length;
      const [icon, label, sep = ": "] = EV[failedSend ? "reminder_failed" : e.kind] || ["dot", e.kind];
      let txt = label ? `${label}${e.body ? sep + esc(e.body) : ""}` : esc(e.body);
      if (e.kind === "created") txt = label;
      // Older entries were written as "08 Dec 2026 16:33"; show them like every other time in the app.
      if (e.kind === "reminder") txt = txt.replace(/(\d{2}) (\w{3}) (\d{4}) (\d{2}):(\d{2})/, (m, d, mo, y, h, mi) => {
        const dt = new Date(`${d} ${mo} ${y} ${h}:${mi}`); return isNaN(dt) ? m : fmt(dt.getTime() / 1000); });
      if (failedSend) txt += `<span class="ev-err">${esc(e.meta.errors.join("; "))}</span>`;
      return `<li class="ev-sys ${failedSend ? "bad" : ""}">${ic(icon)}<span class="txt">${txt} <span class="faint">· ${esc(e.user.name)}</span></span><time datetime="${new Date(e.ts * 1000).toISOString()}" title="${fmt(e.ts)}">${clock(e.ts)}</time></li>`;
  }
  function bindTimeline(el, evs) {
    $$("[data-del]", el).forEach((b) => b.onclick = () => deferDelete(b.closest("li"), "/api/events/" + b.dataset.del, "Note deleted", refresh));
    $$("[data-edit]", el).forEach((b) => b.onclick = () => {
      const e = evs.find((x) => x.id === +b.dataset.edit);
      openSheet("Edit note", `<div class="field"><label for="ed-body" class="sr">Note</label><textarea class="input" id="ed-body" autofocus>${esc(e.body)}</textarea></div>
        <button class="btn primary" type="button" id="ed-save">Save note</button>`, (s) => {
        $("#ed-save", s).onclick = async () => {
          try { await api("/api/events/" + e.id, { method: "PATCH", json: { body: $("#ed-body", s).value } }); closeSheet(); refresh(); } catch (x) { fail(x); }
        };
      });
    });
  }

  function fileIcon(a) {
    if (a.kind === "url") return "link";
    if (a.kind === "path") return (a.mime || "").startsWith("image/") ? "image" : "folder";
    return (a.mime || "").startsWith("image/") ? "image" : "file";
  }
  function renderFiles(list) {
    const el = $("#flist");
    if (!list.length) { el.innerHTML = ""; return; }
    el.innerHTML = list.map((a) => {
      const href = a.kind === "url" ? a.url : `/api/attachments/${a.id}/raw`;
      const sub = a.kind === "path" ? `${esc(a.root)}:/${esc(a.path)}` : a.kind === "url" ? esc(new URL(a.url).host) : `Uploaded · ${size(a.size)}`;
      return `<li class="fitem"><span class="ficon">${ic(fileIcon(a))}</span>
        <span class="f-main"><a class="fname" href="${esc(href)}" target="_blank" rel="noopener">${esc(a.name)}</a><span class="fsub" title="${sub}">${sub}</span></span>
        <span class="f-acts">${a.kind !== "url" ? `<a class="btn icon ghost" href="/api/attachments/${a.id}/raw?download=1" aria-label="Download ${esc(a.name)}">${ic("download")}</a>` : ""}
        ${isTech() ? `<button class="btn icon ghost" type="button" data-rm="${a.id}" aria-label="Remove ${esc(a.name)}">${ic("trash")}</button>` : ""}</span></li>`;
    }).join("");
    $$("[data-rm]", el).forEach((b) => b.onclick = () => {
      const a = list.find((x) => x.id === +b.dataset.rm);
      deferDelete(b.closest("li"), "/api/attachments/" + a.id, a.kind === "path" ? `Unlinked ${a.name}. The file itself stays where it is.` : a.kind === "url" ? `Removed the link to ${a.name}` : `Removed ${a.name}`, refresh);
    });
  }

  function renderReminders(list) {
    const el = $("#rlist");
    if (!list.length) { el.innerHTML = `<li class="fine">No reminders. Add one to get a nudge on Discord or by email.</li>`; return; }
    el.innerHTML = list.map(remItem).join("");
    bindRemItems(el);
  }
  function remItem(r, withTicket) {
    const failed = !!r.last_error;
    const overdue = r.active && r.at * 1000 < Date.now();
    const ch = r.channels.map((c) => c === "discord" ? "Discord" : "Email").join(" + ");
    const when = r.active ? fmt(r.at) : failed ? `Failed ${r.last_sent ? ago(r.last_sent) : ""}` : `Sent ${r.last_sent ? ago(r.last_sent) : ""}`;
    return `<li class="ritem ${r.active ? "" : "off"} ${failed ? "failed" : ""}">
      <div class="r-main">${withTicket ? `<a class="ref" href="/t/${r.ticket_id}" data-link>${r.ref}</a> <a class="r-title" href="/t/${r.ticket_id}" data-link>${esc(r.title)}</a><br>` : ""}
        <span class="when ${overdue ? "overdue" : ""}">${failed && r.active ? fmt(r.at) + " · last send failed" : when}</span>
        <div class="what">${REPEAT[r.repeat]} · ${ch}${r.message ? " · " + esc(r.message) : ""}</div></div>
      <div class="acts">${r.active ? `<button class="btn icon ghost" type="button" data-snooze="${r.id}" aria-label="Snooze" title="Snooze">${ic("snooze")}</button>` : ""}
        <button class="btn icon ghost" type="button" data-rdel="${r.id}" aria-label="Delete reminder" title="Delete">${ic("trash")}</button></div>
      ${failed ? `<div class="err">${esc(r.last_error)}</div>
        <div class="fix"><button class="btn sm" type="button" data-retry="${r.id}">${ic("refresh")}Send again</button><a class="btn sm ghost" href="/settings" data-link>${ic("cog")}Check settings</a></div>` : ""}</li>`;
  }
  function bindRemItems(el, after = refresh) {
    const done = () => { loadPulse(); after(); };
    $$("[data-snooze]", el).forEach((b) => b.onclick = () => {
      const now = new Date(), tom = new Date(now); tom.setDate(now.getDate() + 1); tom.setHours(9, 0, 0, 0);
      const opts = [["1 hour", 60], ["3 hours", 180], ["Tomorrow 9:00", Math.round((tom - now) / 60000)], ["1 week", 7 * 1440]];
      openSheet("Snooze until", `<div class="big-choices">${opts.map(([l, m]) => `<button class="btn" type="button" data-m="${m}">${ic("snooze")}${l}</button>`).join("")}</div>`, (s) =>
        $$("[data-m]", s).forEach((x) => x.onclick = async () => {
          try { await api("/api/reminders/" + b.dataset.snooze, { method: "PATCH", json: { snooze_minutes: +x.dataset.m } }); closeSheet(); toast(`Snoozed for ${x.textContent.trim().replace("Tomorrow 9:00", "until tomorrow 9:00")}`); done(); } catch (e) { fail(e); }
        }));
    });
    $$("[data-retry]", el).forEach((b) => b.onclick = async () => {
      try { await api("/api/reminders/" + b.dataset.retry, { method: "PATCH", json: { retry: true } }); toast("Sending again within 30 seconds"); done(); } catch (x) { fail(x); }
    });
    $$("[data-rdel]", el).forEach((b) => b.onclick = () => deferDelete(b.closest("li"), "/api/reminders/" + b.dataset.rdel, "Reminder deleted", done));
  }

  const refresh = () => cur && ticketView(cur.ticket.id, true);

  function bindTicket(t) {
    const tech = isTech();
    // Drafts survive a reload or a stray tap, per ticket, until the note is added.
    const draftKey = DRAFT(t.id);
    const ta = $("#note");
    ta.value = sessionStorage.getItem(draftKey) || "";
    ta.addEventListener("input", () => ta.value.trim() ? sessionStorage.setItem(draftKey, ta.value) : sessionStorage.removeItem(draftKey));
    const prevStatus = t.status;
    // Closing tears the stub off the ticket, then the page settles into its closed state.
    const tearThen = (fn) => {
      const tk = $(".d-ticket");
      if (!tk || tk.classList.contains("done") || matchMedia("(prefers-reduced-motion: reduce)").matches) return fn();
      tk.classList.add("tearing"); setTimeout(fn, 520);
    };
    const added = (status) => {
      sessionStorage.removeItem(draftKey);
      if (status === "done") { toast(`Note added and ${t.ref} closed`, { action: { label: "Undo close", run: () => setStatus(prevStatus) } }); tearThen(refresh); }
      else { toast("Note added"); refresh(); }
    };
    const addNote = async (status) => {
      const body = ta.value.trim();
      if (!body) { ta.focus(); return; }
      try {
        await api(`/api/tickets/${t.id}/events`, { method: "POST", json: { body, internal: $("#internal")?.checked, status } });
        ta.value = ""; added(status);
      } catch (x) { fail(x); }
    };
    $("#note-add").onclick = () => addNote();
    $("#note-done") && ($("#note-done").onclick = () => addNote("done"));
    $("#note").addEventListener("keydown", (e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) addNote(); });

    async function setStatus(st) {
      const was = t.status;
      try {
        await api("/api/tickets/" + t.id, { method: "PATCH", json: { status: st } }); closeSheet();
        st === "done" ? tearThen(refresh) : refresh();
        toast(`Marked ${STATUS[st].toLowerCase()}`, st === "done" && was !== "done" ? { action: { label: "Undo", run: () => api("/api/tickets/" + t.id, { method: "PATCH", json: { status: was } }).then(refresh, fail) } } : {});
      } catch (x) { fail(x); }
    }
    const seg = $$("[data-st]");
    seg.forEach((b, i) => {
      b.onclick = () => b.dataset.st !== t.status && setStatus(b.dataset.st);
      b.onkeydown = (e) => { // radio-group arrow keys
        const d = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
        if (d) { e.preventDefault(); seg[(i + d + seg.length) % seg.length].focus(); }
      };
    });
    const statusSheet = () => openSheet("Status", `<div class="big-choices">${Object.entries(STATUS).map(([k, l]) =>
      `<button class="btn" type="button" data-pick="${k}" aria-pressed="${t.status === k}"><span class="pill ${k}">${l}</span></button>`).join("")}</div>`,
      (s) => $$("[data-pick]", s).forEach((b) => b.onclick = () => setStatus(b.dataset.pick)));

    if (tech) {
      $("#p-prio").onclick = () => openSheet("Priority", `<div class="big-choices">${PRIOS.map((p) =>
        `<button class="btn" type="button" data-pick="${p}" aria-pressed="${t.priority === p}"><span class="prio ${p}">${p}</span></button>`).join("")}</div>`,
        (s) => $$("[data-pick]", s).forEach((b) => b.onclick = async () => {
          try { await api("/api/tickets/" + t.id, { method: "PATCH", json: { priority: b.dataset.pick } }); closeSheet(); refresh(); } catch (x) { fail(x); }
        }));
      $("#p-cat").onclick = () => openSheet("Category", `<div class="field"><label for="c-in">Category</label><input class="input" id="c-in" value="${esc(t.category)}" maxlength="60" autofocus></div>
        <button class="btn primary" type="button" id="c-save">Save category</button>`, (s) => {
        $("#c-save", s).onclick = async () => { try { await api("/api/tickets/" + t.id, { method: "PATCH", json: { category: $("#c-in", s).value } }); closeSheet(); refresh(); } catch (x) { fail(x); } };
      });
      $("#p-due").onclick = () => openSheet("Due date", `<div class="field"><label for="d-in">Due date</label><input class="input" type="date" id="d-in" value="${t.due || ""}" autofocus></div>
        <div class="btn-row"><button class="btn primary" type="button" id="d-save">Save date</button><button class="btn ghost" type="button" id="d-clear">Clear</button></div>`, (s) => {
        const save = async (v) => { try { await api("/api/tickets/" + t.id, { method: "PATCH", json: { due: v } }); closeSheet(); refresh(); } catch (x) { fail(x); } };
        $("#d-save", s).onclick = () => save($("#d-in", s).value);
        $("#d-clear", s).onclick = () => save("");
      });
      $("#edit-t").onclick = () => openSheet("Edit ticket", `<div class="field"><label for="e-title">Title</label><input class="input" id="e-title" value="${esc(t.title)}" maxlength="200" autofocus></div>
        <div class="field"><label for="e-desc">Details</label><textarea class="input" id="e-desc">${esc(t.description)}</textarea></div>
        <button class="btn primary" type="button" id="e-save">Save changes</button>`, (s) => {
        $("#e-save", s).onclick = async () => {
          try { await api("/api/tickets/" + t.id, { method: "PATCH", json: { title: $("#e-title", s).value, description: $("#e-desc", s).value } }); closeSheet(); refresh(); } catch (x) { fail(x); }
        };
      });
      $("#resum").onclick = async (e) => {
        const b = e.currentTarget; b.disabled = true; b.innerHTML = '<span class="spin"></span>';
        try { const r = await api(`/api/tickets/${t.id}/summarise`, { method: "POST" }); $("#sum-text").textContent = r.summary; $("#sum-by").textContent = sumBy(r.summary_by, cur.events.some((e) => e.kind === "note" || e.kind === "comment")) + "just now"; }
        catch (x) { fail(x); }
        b.disabled = false; b.innerHTML = ic("refresh");
      };
      $("#add-rem").onclick = () => reminderSheet(t);
      $("#link-path").onclick = () => pathPicker(t);
      $("#link-url").onclick = () => openSheet("Add a link", `<div class="field"><label for="u-url">Address</label><input class="input" id="u-url" type="url" placeholder="https://" autofocus></div>
        <div class="field"><label for="u-name">Name <span class="faint">(optional)</span></label><input class="input" id="u-name"></div>
        <button class="btn primary" type="button" id="u-save">Add link</button>`, (s) => {
        $("#u-save", s).onclick = async () => { try { await api(`/api/tickets/${t.id}/links`, { method: "POST", json: { url: $("#u-url", s).value, name: $("#u-name", s).value } }); closeSheet(); refresh(); } catch (x) { fail(x); } };
      });
      $("#del-t").onclick = () => deferTicketDelete(t);
      $("#qa-status").onclick = statusSheet;
      $("#p-status").onclick = statusSheet;
      $("#qa-rem").onclick = () => reminderSheet(t);
    }

    // uploads
    const fileIn = $("#file-in"), drop = $("#drop");
    const upload = async (fileList) => {
      if (!fileList.length) return;
      const fd = new FormData();
      [...fileList].forEach((f) => fd.append("upload", f));
      toast(`Uploading ${fileList.length} file${fileList.length > 1 ? "s" : ""}…`);
      try {
        const r = await api(`/api/tickets/${t.id}/files`, { method: "POST", body: fd });
        const dup = r.files.filter((f) => f.dedup).length;
        toast(dup ? `Added. ${dup} already stored, so no extra copy was kept.` : "Files added");
        closeSheet(); refresh();
      } catch (x) { fail(x); }
    };
    fileIn.onchange = () => upload(fileIn.files);
    ["dragenter", "dragover"].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add("over"); }));
    ["dragleave", "drop"].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove("over"); }));
    drop.addEventListener("drop", (e) => upload(e.dataTransfer.files));

    $("#qa-note").onclick = () => openSheet("Add a note", `<div class="field"><label for="s-note" class="sr">Note</label><textarea class="input" id="s-note" placeholder="What happened?" autofocus>${esc(sessionStorage.getItem(draftKey) || "")}</textarea></div>
      ${tech && pulse.customers ? `<label class="switch"><input type="checkbox" id="s-int"><span class="track"></span>Hide from customer</label>` : ""}
      <button class="btn primary" type="button" id="s-add">${ic("note")}Add note</button>
      ${tech && t.status !== "done" ? `<button class="btn ghost" type="button" id="s-done">${ic("check")}Add and close the ticket</button>` : ""}`, (s) => {
      const box = $("#s-note", s);
      box.addEventListener("input", () => box.value.trim() ? sessionStorage.setItem(draftKey, box.value) : sessionStorage.removeItem(draftKey));
      const send = async (status) => {
        const body = box.value.trim(); if (!body) return box.focus();
        try { await api(`/api/tickets/${t.id}/events`, { method: "POST", json: { body, internal: $("#s-int", s)?.checked, status } }); closeSheet(); added(status); } catch (x) { fail(x); }
      };
      $("#s-add", s).onclick = () => send();
      $("#s-done", s) && ($("#s-done", s).onclick = () => send("done"));
    });
    $("#qa-file").onclick = () => openSheet("Attach", `<div class="big-choices">
        <label class="btn file-btn">${ic("image")}Photo or file<input type="file" id="s-file" class="sr" multiple></label>
        ${tech ? `<button class="btn" type="button" id="s-path">${ic("folder")}Existing file</button><button class="btn" type="button" id="s-url">${ic("link")}Link</button>` : ""}</div>`, (s) => {
      $("#s-file", s).onchange = (e) => upload(e.target.files);
      $("#s-path", s) && ($("#s-path", s).onclick = () => pathPicker(t));
      $("#s-url", s) && ($("#s-url", s).onclick = () => $("#link-url").click());
    });
  }

  async function reminderSheet(t) {
    await loadPulse();
    const ch = pulse.channels || {}, any = ch.discord || ch.email;
    const at = (d) => localInput(d);
    const d = new Date();
    const inHour = new Date(d.getTime() + 3600e3);
    const evening = new Date(d); evening.setHours(18, 0, 0, 0);
    const tomorrow = new Date(d); tomorrow.setDate(d.getDate() + 1); tomorrow.setHours(9, 0, 0, 0);
    const monday = new Date(d); monday.setDate(d.getDate() + ((8 - d.getDay()) % 7 || 7)); monday.setHours(9, 0, 0, 0);
    const presets = [["In 1 hour", inHour], ...(evening - d > 30 * 60e3 ? [["This evening", evening]] : []), ["Tomorrow 9:00", tomorrow], ["Monday 9:00", monday]];
    const chan = (k, icon, label) => `<label><input type="checkbox" name="ch" value="${k}" ${ch[k] ? "" : "disabled"} ${ch[k] && (k === "discord" || !ch.discord) ? "checked" : ""}><span>${icon === "discord" ? '<img class="logo-i" src="/static/discord.svg" alt="">' : ic(icon)}&nbsp;${label}${ch[k] ? "" : '<small class="nset">&nbsp;· not set up</small>'}</span></label>`;
    openSheet("Add a reminder", `
      ${any ? "" : `<div class="alert warn">${ic("flag")}<span>Discord and email aren't set up yet, so a reminder would have nowhere to go. <a class="inline-link" href="/settings" data-link>Set one up in Settings</a>.</span></div>`}
      <div class="presets" role="group" aria-label="Quick times">${presets.map(([l, v]) => `<button class="chip" type="button" data-at="${at(v)}" aria-pressed="${v === tomorrow}">${l}</button>`).join("")}</div>
      <div class="field"><label for="r-at">When</label><input class="input" type="datetime-local" id="r-at" value="${at(tomorrow)}" min="${at(d)}"></div>
      <p class="when-read" id="r-read" aria-live="polite">${fmtWhen(at(tomorrow))}</p>
      <div class="field"><label for="r-rep">Repeat</label><select class="input" id="r-rep">${Object.entries(REPEAT).map(([k, l]) => `<option value="${k}">${l}</option>`).join("")}</select></div>
      <div class="field"><span class="label">Send to</span><div class="seg">${chan("discord", "discord", "Discord")}${chan("email", "mail", "Email")}</div></div>
      <div class="field"><label for="r-msg">Message <span class="faint">(optional)</span></label><input class="input" id="r-msg" maxlength="500" placeholder="Chase the reply, check the backup ran…"></div>
      <div class="alert bad" id="r-err" role="alert" hidden>${ic("flag")}<span></span></div>
      <button class="btn primary" type="button" id="r-save" ${any ? "" : "disabled"}>${ic("bell")}Set reminder</button>`, (s) => {
      const input = $("#r-at", s), read = $("#r-read", s), err = $("#r-err", s);
      const sync = () => { read.textContent = fmtWhen(input.value); $$("[data-at]", s).forEach((x) => x.setAttribute("aria-pressed", x.dataset.at === input.value)); };
      $$("[data-at]", s).forEach((b) => b.onclick = () => { input.value = b.dataset.at; sync(); });
      input.addEventListener("input", sync);
      const bad = (m) => { err.querySelector("span").textContent = m; err.hidden = false; };
      $("#r-save", s).onclick = async () => {
        err.hidden = true;
        const v = input.value;
        const channels = $$('input[name="ch"]:checked', s).map((c) => c.value);
        if (!v) return bad("Pick a date and time.");
        if (new Date(v).getTime() < Date.now() - 60e3) return bad("That time has already passed. Pick a time in the future.");
        if (!channels.length) return bad("Pick where to send it.");
        try {
          await api(`/api/tickets/${t.id}/reminders`, { method: "POST", json: { at: new Date(v).getTime() / 1000, repeat: $("#r-rep", s).value, channels, message: $("#r-msg", s).value } });
          closeSheet(); toast(`Reminder set for ${fmtWhen(v)}`); refresh();
        } catch (x) { bad(x.message); }
      };
    });
  }

  async function pathPicker(t) {
    let roots;
    try { roots = await api("/api/roots"); } catch (x) { return fail(x); }
    if (!roots.length) {
      return openSheet("Link an existing file", `<p class="sheet-note">No file locations are set up yet. Add a mounted folder or a Nextcloud WebDAV folder in Settings, then you can link files from there without keeping a second copy.</p>
        <a class="btn primary" href="/settings" data-link>${ic("cog")}Open settings</a>`);
    }
    let rootName = roots[0].name, path = "";
    const draw = async () => {
      const body = $("#sheet-body");
      body.innerHTML = `${roots.length > 1 ? `<div class="chips">${roots.map((r) => `<button class="chip" type="button" data-root="${esc(r.name)}" aria-pressed="${r.name === rootName}">${esc(r.name)}</button>`).join("")}</div>` : ""}
        <div class="crumbs" id="crumbs"></div><ul class="picker" id="picker"><li class="empty">Loading…</li></ul>
        <p class="fine">Dokimē keeps only the path. The file stays where it is.</p>`;
      $$("[data-root]", body).forEach((b) => b.onclick = () => { rootName = b.dataset.root; path = ""; draw(); });
      const parts = path ? path.split("/") : [];
      $("#crumbs").innerHTML = [`<button type="button" data-p="">${esc(rootName)}</button>`, ...parts.map((p, i) => `<span class="faint">/</span><button type="button" data-p="${esc(parts.slice(0, i + 1).join("/"))}">${esc(p)}</button>`)].join("");
      $$("#crumbs [data-p]").forEach((b) => b.onclick = () => { path = b.dataset.p; draw(); });
      try {
        const d = await api(`/api/roots/${encodeURIComponent(rootName)}/browse?path=${encodeURIComponent(path)}`);
        const ul = $("#picker");
        ul.innerHTML = d.entries.length ? d.entries.map((e, i) => `<li><button type="button" data-i="${i}">${ic(e.dir ? "folder" : "file")}<span class="nm">${esc(e.name)}</span><span class="sz">${e.dir ? "" : size(e.size)}</span></button></li>`).join("")
          : `<li class="empty">This folder is empty.</li>`;
        $$("[data-i]", ul).forEach((b) => b.onclick = async () => {
          const e = d.entries[+b.dataset.i], p = path ? path + "/" + e.name : e.name;
          if (e.dir) { path = p; return draw(); }
          try { await api(`/api/tickets/${t.id}/links`, { method: "POST", json: { root: rootName, path: p } }); closeSheet(); toast(`Linked ${e.name}`); refresh(); } catch (x) { fail(x); }
        });
      } catch (x) { $("#picker").innerHTML = `<li class="empty">${esc(x.message)}</li>`; }
    };
    openSheet("Link an existing file", "", () => {});
    draw();
  }

  // ---- reminders page ----
  async function remindersView() {
    chrome("reminders");
    title("Reminders");
    const list = await api("/api/reminders");
    const failed = list.filter((r) => r.last_error);
    const active = list.filter((r) => r.active && !r.last_error), done = list.filter((r) => !r.active && !r.last_error);
    const now = Date.now() / 1000, eod = new Date(); eod.setHours(23, 59, 59, 999);
    const groups = [["Overdue", active.filter((r) => r.at < now)], ["Today", active.filter((r) => r.at >= now && r.at * 1000 <= eod)], ["Later", active.filter((r) => r.at * 1000 > eod)]];
    const sec = (l, g, extra = "") => `<section class="panel"><div class="panel-head"><div><h2>${l} <span class="faint">${g.length}</span></h2>${extra}</div></div>
        <div class="panel-body"><ul class="rlist">${g.map((r) => remItem(r, true)).join("")}</ul></div></section>`;
    view.innerHTML = `<div class="page-head"><div><h1>Reminders</h1><p class="muted">Set them on a ticket. They go to Discord or email when they fall due.</p></div></div>
      <div class="settings">
        ${failed.length ? sec("Failed to send", failed, `<p class="sheet-note">Fix the channel in Settings, then send them again.</p>`) : ""}
        ${groups.filter(([, g]) => g.length).map(([l, g]) => sec(l, g)).join("")
          || `<div class="panel empty">${ic("bell")}<p>Nothing coming up. Add a reminder from any ticket.</p><a class="btn" href="/" data-link>${ic("list")}Go to tickets</a></div>`}
        ${done.length ? sec("Sent", done.slice(0, 50)) : ""}</div>`;
    bindRemItems(view, remindersView);
  }

  // ---- settings ----
  async function settingsView() {
    chrome("settings");
    title("Settings");
    const { settings: s, vault, version } = await api("/api/settings");
    const f = (id, label, val, attrs = "") => `<div class="field"><label for="${id}">${label}</label><input class="input" id="${id}" value="${esc(val ?? "")}" ${attrs}></div>`;
    const sel = (id, label, val, opts) => `<div class="field"><label for="${id}">${label}</label><select class="input" id="${id}">${opts.map(([v, l]) => `<option value="${v}" ${v === val ? "selected" : ""}>${l}</option>`).join("")}</select></div>`;
    const test = (k, l) => `<div class="btn-row test-row"><button class="btn sm" type="button" data-test="${k}">${l}</button><span class="test-out" data-out="${k}"></span></div>`;
    view.innerHTML = `<div class="page-head"><div><h1>Settings</h1><p class="muted">Dokimē ${esc(version)} · signed in as ${esc(me.name || me.username)}</p></div>
      <button class="btn" type="button" id="signout">${ic("out")}Sign out</button></div>
      <div class="settings people-wrap" id="people"></div>
      <form class="settings" id="sf" novalidate>
        <section class="panel"><div class="panel-head"><div><h2>Appearance</h2><p>Paper in daylight, evening for a dark room, or auto to follow this device. Changes straight away, on this device only.</p></div></div><div class="panel-body">${themeSeg("set-theme")}</div></section>
        <section class="panel"><div class="panel-head"><div><h2>General</h2><p>The public address is used in reminder links and Obsidian notes.</p></div></div><div class="panel-body">
          <div class="row2">${f("s-url", "Public address", s.public_url, 'placeholder="https://tickets.example.com"')}${f("s-tz", "Time zone", s.timezone)}</div></div></section>

        <section class="panel"><div class="panel-head"><div><h2><img class="logo-i" src="/static/discord.svg" alt="">Discord</h2><p>Create a webhook in a channel's settings (Integrations → Webhooks) and paste its URL.</p></div></div><div class="panel-body">
          <div class="row2">${f("s-dw", "Webhook URL", s.discord.webhook_url, 'type="password" autocomplete="off" placeholder="https://discord.com/api/webhooks/…"')}${f("s-dm", "Mention <span class='faint'>(optional)</span>", s.discord.mention, 'placeholder="<@your user id>"')}</div>
          ${test("discord", "Save and send a test")}</div></section>

        <section class="panel"><div class="panel-head"><div><h2>${ic("mail")}Email</h2><p>Any SMTP server, such as the mail account your other self-hosted apps send from.</p></div></div><div class="panel-body">
          <div class="row3">${f("s-eh", "SMTP server", s.email.host, 'placeholder="smtp.example.com"')}${f("s-ep", "Port", s.email.port, 'inputmode="numeric"')}${sel("s-es", "Security", s.email.security, [["starttls", "STARTTLS"], ["ssl", "SSL/TLS"], ["none", "None"]])}</div>
          <div class="row2">${f("s-eu", "Username", s.email.username, 'autocomplete="off"')}${f("s-epw", "Password", s.email.password, 'type="password" autocomplete="new-password"')}</div>
          <div class="row2">${f("s-ef", "From", s.email.from, 'placeholder="Dokimē <dokime@example.com>"')}${f("s-et", "Send reminders to", s.email.to, 'type="email"')}</div>
          ${test("email", "Save and send a test")}</div></section>

        <section class="panel"><div class="panel-head"><div><h2>${ic("spark")}AI summaries</h2><p>Optional. Without a key Dokimē writes a plain summary from the timeline.</p></div></div><div class="panel-body">
          ${sel("s-ap", "Provider", s.ai.provider, [["none", "None (plain summaries)"], ["openrouter", "OpenRouter"], ["anthropic", "Anthropic"]])}
          <div class="fold" data-ai><div class="row3">${f("s-am", "Model", s.ai.model, 'placeholder="default"')}${f("s-amin", "Minutes between AI runs", s.ai.min_minutes, 'inputmode="numeric"')}${f("s-ak", "API key", s.ai.api_key, 'type="password" autocomplete="off"')}</div>
          ${test("ai", "Save and test the model")}</div></div></section>

        <section class="panel"><div class="panel-head"><div><h2>${ic("note")}Obsidian</h2><p>Each ticket gets a note with its summary and timeline, plus a "Tickets Hub" note of what's going on.</p></div></div><div class="panel-body">
          ${sel("s-vm", "Write notes to", s.vault.mode, [["none", "Nowhere yet"], ["webdav", "Nextcloud (WebDAV)"], ["dir", "A folder on this server"]])}
          <div class="row2" data-vm="webdav">${f("s-vu", "WebDAV folder of the vault", s.vault.webdav_url, 'placeholder="https://cloud.example.com/remote.php/dav/files/you/Obsidian/Vault"')}${f("s-vf", "Folder inside the vault", s.vault.folder)}</div>
          <div class="row2" data-vm="webdav">${f("s-vus", "Nextcloud user", s.vault.username, 'autocomplete="off"')}${f("s-vpw", "App password", s.vault.password, 'type="password" autocomplete="new-password"')}</div>
          <div class="row2" data-vm="dir">${f("s-vd", "Vault folder on this server", s.vault.dir, 'placeholder="/mnt/vault"')}${f("s-vf2", "Folder inside the vault", s.vault.folder)}</div>
          <p class="fine" data-vm-any>${vault.last_run ? `Last sync ${ago(vault.last_run)}${vault.last_error ? ` · <span class="bad-text">${esc(vault.last_error)}</span>` : " · OK"}` : "Syncs every minute once set up."}</p>
          <div data-vm-any>${test("vault", "Save and sync now")}</div></div></section>

        <section class="panel"><div class="panel-head"><div><h2>${ic("folder")}File locations</h2><p>Places you can link files from without keeping a second copy: a folder mounted on this server, or a Nextcloud WebDAV folder.</p></div>
          <button class="btn sm" type="button" id="add-root">${ic("plus")}Add location</button></div><div class="panel-body" id="roots"></div></section>

        <div class="save-bar"><span class="hint" id="save-hint">Secrets show as dots. Leave them as they are to keep them. Test buttons save first.</span><button class="btn primary" type="submit">${ic("check")}Save settings</button></div>
      </form>`;
    bindThemeSeg($("#set-theme"));
    $("#signout").onclick = logout;
    drawPeople().catch(fail);
    const showVm = () => { const m = $("#s-vm").value;
      $$("[data-vm]").forEach((el) => el.hidden = el.dataset.vm !== m); $$("[data-vm-any]").forEach((el) => el.hidden = m === "none"); };
    $("#s-vm").onchange = showVm; showVm();
    const showAi = () => $("[data-ai]").hidden = $("#s-ap").value === "none";
    $("#s-ap").addEventListener("change", showAi); showAi();
    // The save bar says when something hasn't been saved yet, and the page warns before it's lost.
    const hint = $("#save-hint"), bar = $(".save-bar"), calm = hint.textContent;
    let unsaved = false;
    const markDirty = () => { if (unsaved) return; unsaved = true; bar.classList.add("dirty"); hint.textContent = "Unsaved changes. Secrets show as dots; leave them to keep them."; };
    const markSaved = () => { unsaved = false; bar.classList.remove("dirty"); hint.textContent = calm; };
    $("#sf").addEventListener("input", markDirty); $("#sf").addEventListener("change", markDirty);
    window.onbeforeunload = (e) => { if (unsaved && location.pathname === "/settings") { e.preventDefault(); e.returnValue = ""; } };
    const rootsEl = $("#roots");
    const rootRow = (r) => `<div class="root-row">
      <div class="field"><label>Name</label><input class="input" data-k="name" value="${esc(r.name || "")}" placeholder="Media"></div>
      <div class="field"><label>Type</label><select class="input" data-k="kind"><option value="dir" ${r.kind !== "webdav" ? "selected" : ""}>Folder</option><option value="webdav" ${r.kind === "webdav" ? "selected" : ""}>WebDAV</option></select></div>
      <div class="field"><label>Path or WebDAV URL</label><input class="input" data-k="loc" value="${esc(r.kind === "webdav" ? r.url || "" : r.path || "")}" placeholder="/mnt/media or https://…/remote.php/dav/files/you"></div>
      <button class="btn icon ghost" type="button" data-rmroot aria-label="Remove location">${ic("trash")}</button>
      <div class="creds" ${r.kind === "webdav" ? "" : "hidden"}><input class="input" data-k="username" value="${esc(r.username || "")}" placeholder="User" aria-label="WebDAV user"><input class="input" data-k="password" type="password" value="${esc(r.password || "")}" placeholder="App password" aria-label="WebDAV app password"></div></div>`;
    const drawRoots = (list) => {
      rootsEl.innerHTML = list.length ? list.map(rootRow).join("") : `<p class="fine">None yet.</p>`;
      $$(".root-row", rootsEl).forEach((row) => {
        row.querySelector("[data-rmroot]").onclick = () => { row.remove(); markDirty(); if (!$(".root-row", rootsEl)) drawRoots([]); };
        row.querySelector('[data-k="kind"]').onchange = (e) => row.querySelector(".creds").hidden = e.target.value !== "webdav";
      });
    };
    drawRoots(s.roots);
    $("#add-root").onclick = () => { const cur = readRoots(); cur.push({ kind: "dir" }); drawRoots(cur); markDirty(); $$(".root-row input", rootsEl).at(-3)?.focus(); };
    function readRoots() {
      return $$(".root-row", rootsEl).map((row) => {
        const v = (k) => row.querySelector(`[data-k="${k}"]`).value.trim();
        const kind = v("kind");
        return kind === "webdav" ? { name: v("name"), kind, url: v("loc"), username: v("username"), password: v("password") } : { name: v("name"), kind, path: v("loc") };
      });
    }
    const collect = () => {
      const mode = $("#s-vm").value;
      return {
        public_url: $("#s-url").value.trim(), timezone: $("#s-tz").value.trim() || "Europe/London",
        discord: { webhook_url: $("#s-dw").value.trim(), mention: $("#s-dm").value.trim() },
        email: { host: $("#s-eh").value.trim(), port: +$("#s-ep").value || 587, security: $("#s-es").value, username: $("#s-eu").value.trim(), password: $("#s-epw").value, from: $("#s-ef").value.trim(), to: $("#s-et").value.trim() },
        ai: { provider: $("#s-ap").value, model: $("#s-am").value.trim(), min_minutes: +$("#s-amin").value || 10, api_key: $("#s-ak").value.trim() },
        vault: { mode, webdav_url: $("#s-vu").value.trim(), username: $("#s-vus").value.trim(), password: $("#s-vpw").value, dir: $("#s-vd").value.trim(), folder: (mode === "dir" ? $("#s-vf2") : $("#s-vf")).value.trim() || "Tickets" },
        roots: readRoots().filter((r) => r.name),
      };
    };
    const save = async () => { await api("/api/settings", { method: "PUT", json: collect() }); markSaved(); };
    $("#sf").onsubmit = async (e) => { e.preventDefault(); try { await save(); toast("Settings saved"); loadPulse(); } catch (x) { fail(x); } };
    $$("[data-test]").forEach((b) => b.onclick = async () => {
      const out = $(`[data-out="${b.dataset.test}"]`);
      out.className = "test-out"; out.textContent = "Working…"; b.disabled = true;
      try {
        await save();
        const r = await fetch("/api/test/" + b.dataset.test, { method: "POST", headers: { "x-docket": "1" } }).then((x) => x.json());
        out.className = "test-out " + (r.ok ? "ok" : "bad"); out.textContent = r.detail; loadPulse();
      } catch (x) { out.className = "test-out bad"; out.textContent = x.message; }
      b.disabled = false;
    });
  }

  // ---- people: built-in accounts, and everyone who has signed in with Authentik ----
  const initialsOf = (p) => (p.name || p.username).split(/[\s._-]+/).filter(Boolean).map((w) => w[0]).join("").slice(0, 2).toUpperCase();
  const roleSeg = (name, val) => `<div class="seg" role="radiogroup" aria-label="Role">${[["technician", "Technician"], ["customer", "Customer"]].map(([v, l]) =>
    `<label><input type="radio" name="${name}" value="${v}" ${v === val ? "checked" : ""}><span>${l}</span></label>`).join("")}</div>`;
  const ROLE_HINT = `<p class="fine">Technicians see and do everything. Customers see only their own tickets, and can comment and upload.</p>`;

  function showSecret(heading, who, pw) {
    delete sheet.dataset.dirty;
    openSheet(heading, `<p>Give ${esc(who)} this password. It's shown only once, and they'll be asked to choose their own when they sign in.</p>
      <div class="secret"><code id="pw">${esc(pw)}</code><button class="btn sm" type="button" id="cp">${ic("copy")}Copy</button></div>
      <div class="btn-row"><button class="btn primary" type="button" id="done">Done</button></div>`, (b) => {
      b.querySelector("#cp").onclick = async () => { try { await navigator.clipboard.writeText(pw); toast("Password copied"); } catch { toast("Select it and copy it by hand", true); } };
      b.querySelector("#done").onclick = closeSheet;
    });
  }

  async function drawPeople() {
    const box = $("#people");
    if (!box) return;
    const { users, local, sso, min_length } = await api("/api/users");
    const meta = (p) => [p.role === "technician" ? "Technician" : "Customer",
      p.kind === "local" ? "Dokimē account" : p.kind === "sso" ? "Authentik" : "Dev login",
      p.disabled ? "Switched off" : p.must_change ? "New password needed" : p.last_seen ? "Seen " + ago(p.last_seen) : "Not signed in yet"].join(" · ");
    const row = (p) => `<li class="person ${p.disabled ? "off" : ""}" data-id="${p.id}">
      <span class="avatar" aria-hidden="true">${esc(initialsOf(p))}</span>
      <div class="p-who"><b>${esc(p.name || p.username)}</b>${p.id === me.id ? ' <span class="faint">(you)</span>' : ""}
        <div class="meta"><span class="uname">${esc(p.username)}</span> · ${esc(meta(p))}</div></div>
      <div class="acts">${p.kind === "local" ? `<button class="btn sm" type="button" data-act="edit">${ic("edit")}Edit</button>` : ""}
        ${p.kind === "local" && p.id !== me.id ? `<button class="btn sm" type="button" data-act="reset">${ic("key")}Reset password</button>` : ""}
        ${p.id !== me.id ? `<button class="btn sm ${p.disabled ? "" : "ghost"}" type="button" data-act="power">${ic("power")}${p.disabled ? "Switch on" : "Switch off"}</button>` : ""}</div></li>`;
    const lead = local && sso ? "People sign in with Authentik or with a Dokimē account made here."
      : local ? "Make an account for each person who needs to sign in. Authentik isn't set up, so these are the only accounts."
      : "Everyone signs in with Authentik. Make a Dokimē account for someone without one; signing in with a username and password then turns on.";
    box.innerHTML = `<section class="panel"><div class="panel-head"><div><h2>${ic("users")}People <span class="faint">${users.length}</span></h2><p>${lead}</p></div>
        <button class="btn sm" type="button" id="add-person">${ic("plus")}Add person</button></div>
        <div class="panel-body"><ul class="people">${users.map(row).join("")}</ul></div></section>
      ${me.kind === "local" ? `<section class="panel"><div class="panel-head"><div><h2>${ic("key")}Your password</h2><p>Changing it signs you out on your other devices.</p></div></div>
        <form class="panel-body" id="my-pw" novalidate><div class="row3">
          <div class="field"><label for="mp-cur">Current password</label><input class="input" id="mp-cur" type="password" autocomplete="current-password"></div>
          <div class="field"><label for="mp-new">New password</label><input class="input" id="mp-new" type="password" autocomplete="new-password" aria-describedby="mp-hint"></div>
          <div class="field"><label for="mp-new2">New password again</label><input class="input" id="mp-new2" type="password" autocomplete="new-password"></div></div>
          <div class="btn-row"><span class="fine" id="mp-hint">At least ${min_length} characters.</span><button class="btn" type="submit">${ic("check")}Change password</button></div></form></section>` : ""}`;

    const find = (id) => users.find((u) => u.id === id);
    $("#add-person").onclick = () => addPerson(min_length);
    $$(".person [data-act]", box).forEach((b) => b.onclick = async () => {
      const p = find(+b.closest(".person").dataset.id);
      try {
        if (b.dataset.act === "edit") return editPerson(p);
        if (b.dataset.act === "reset") {
          const r = await api(`/api/users/${p.id}`, { method: "PATCH", json: { reset_password: true } });
          showSecret("New temporary password", p.name || p.username, r.password);
        } else {
          await api(`/api/users/${p.id}`, { method: "PATCH", json: { disabled: !p.disabled } });
          toast(p.disabled ? `${p.name || p.username} can sign in again` : `${p.name || p.username} is switched off and signed out`);
        }
        drawPeople().catch(fail);
      } catch (x) { fail(x); }
    });
    const f = $("#my-pw");
    if (f) f.onsubmit = async (e) => {
      e.preventDefault();
      if ($("#mp-new").value !== $("#mp-new2").value) return toast("The two new passwords don't match.", true);
      try {
        await api("/api/me/password", { method: "POST", json: { current: $("#mp-cur").value, new: $("#mp-new").value } });
        f.reset(); toast("Password changed");
      } catch (x) { fail(x); }
    };
  }

  function addPerson(minLength) {
    openSheet("Add person", `<div id="ap" class="stack">
      <div class="row2"><div class="field"><label for="ap-u">Username</label><input class="input" id="ap-u" autocapitalize="none" spellcheck="false" autocomplete="off" placeholder="sam.carter" autofocus></div>
        <div class="field"><label for="ap-n">Name</label><input class="input" id="ap-n" autocomplete="off" placeholder="Sam Carter"></div></div>
      <div class="field"><label for="ap-e">Email <span class="faint">(optional)</span></label><input class="input" id="ap-e" type="email" autocomplete="off"></div>
      <div class="field"><span class="label">Role</span>${roleSeg("ap-r", "customer")}${ROLE_HINT}</div>
      <div class="field"><label for="ap-p">Password <span class="faint">(optional)</span></label><input class="input" id="ap-p" type="password" autocomplete="new-password" aria-describedby="ap-ph">
        <span class="fine" id="ap-ph">Leave it empty and Dokimē makes a temporary one for you to pass on. At least ${minLength} characters.</span></div>
      <label class="check"><input type="checkbox" id="ap-mc" checked> Ask them to choose their own password when they first sign in</label>
      <div class="btn-row"><button class="btn primary" type="button" data-go>${ic("plus")}Add person</button></div></div>`, (b) => {
      onSubmitKeys(b, async () => {
        const body = { username: b.querySelector("#ap-u").value, name: b.querySelector("#ap-n").value, email: b.querySelector("#ap-e").value,
          role: b.querySelector('[name="ap-r"]:checked').value, password: b.querySelector("#ap-p").value, must_change: b.querySelector("#ap-mc").checked };
        try {
          const r = await api("/api/users", { method: "POST", json: body });
          const who = r.user.name || r.user.username;
          if (r.password) showSecret(`${who} can sign in`, `${who} (username ${r.user.username})`, r.password);
          else { closeSheet(); toast(`${who} can sign in as ${r.user.username}`); }
          drawPeople().catch(fail);
        } catch (x) { fail(x); }
      });
    });
  }
  // Sheets live inside the dialog's own form, so a sheet can't hold a <form>: the button and Enter do the submitting.
  function onSubmitKeys(box, run) {
    const go = box.querySelector("[data-go]");
    const fire = async () => { if (go.disabled) return; go.disabled = true; try { await run(); } finally { go.disabled = false; } };
    go.onclick = fire;
    box.addEventListener("keydown", (e) => { if (e.key === "Enter" && e.target.matches("input:not([type=checkbox]):not([type=radio])")) { e.preventDefault(); fire(); } });
  }

  function editPerson(p) {
    openSheet(`Edit ${p.name || p.username}`, `<div id="ep" class="stack">
      <div class="field"><label for="ep-n">Name</label><input class="input" id="ep-n" value="${esc(p.name)}" autofocus></div>
      <div class="field"><label for="ep-e">Email</label><input class="input" id="ep-e" type="email" value="${esc(p.email)}"></div>
      <div class="field"><span class="label">Role</span>${roleSeg("ep-r", p.role)}${ROLE_HINT}</div>
      <p class="fine">Username: ${esc(p.username)}. Usernames can't be changed.</p>
      <div class="btn-row"><button class="btn primary" type="button" data-go>${ic("check")}Save</button></div></div>`, (b) => {
      onSubmitKeys(b, async () => {
        try {
          await api(`/api/users/${p.id}`, { method: "PATCH", json: { name: b.querySelector("#ep-n").value, email: b.querySelector("#ep-e").value, role: b.querySelector('[name="ep-r"]:checked').value } });
          closeSheet(); toast("Saved");
          if (p.id === me.id) { me = await api("/api/me"); chrome("settings"); }
          drawPeople().catch(fail);
        } catch (x) { fail(x); }
      });
    });
  }

  // ---- boot ----
  (async () => {
    try { me = await api("/api/me"); } catch { return; }
    await loadPulse();
    route();
  })();
})();
