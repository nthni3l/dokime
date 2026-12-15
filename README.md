# Dokimē

A small, self-hosted ticket log for one person (or a household). Log anything you're working on as a
ticket, add notes, upload or link files, set reminders that reach you on Discord or by email, and keep a
running summary of each ticket, optionally written into an Obsidian vault.

![The ticket list](docs/screenshots/tickets.webp)

- **Stack:** Python (FastAPI) + SQLite, plain HTML/CSS/JS with no build step. One process, about 60 MB of RAM.
- **Sign-in, two ways:**
  - **Built-in accounts:** works out of the box. Sign in as `admin` / `admin` and you're asked for a new
    password straight away, then add people under **Settings → People**.
  - **Authentik (optional):** or any OpenID Connect provider that sends a `groups` claim. Group membership
    decides the role.
  - **Both together:** you can use both at once, for example Authentik for your household and built-in
    accounts for the odd person without one.
  - **Roles:** technicians can do everything; customers only see their own tickets.
- **Files without duplicates:** uploads are stored once by SHA-256, and "Link existing file" points at a
  file in a mounted folder or a WebDAV share instead of copying it.
- **Reminders:** once or repeating (daily, weekdays, weekly, monthly), to a Discord webhook and/or SMTP email.
  Failed sends are shown with the reason and a "Send again" button.
- **Summaries + Obsidian:** a minute after a ticket changes, its summary is refreshed (AI through OpenRouter
  or Anthropic if you add a key, otherwise a plain summary from the timeline). It can also be written into
  your vault as one note per ticket plus a `Tickets Hub.md` overview, over WebDAV (e.g. Nextcloud) or to a local folder.
- **Phone friendly:** bottom tab bar, quick actions on each ticket, bottom sheets, installable to the home screen.
- **Themes:** "paper" (light) and "evening" (dark), or follow the device.

No data ships with the app: a fresh install starts empty, and every integration is set up from the Settings page.

## Screenshots

The tickets and people below are made up.

| A ticket: summary, details, notes and its timeline | The evening theme |
|---|---|
| ![A ticket with notes, a customer comment and a private note](docs/screenshots/ticket.webp) | ![The ticket list in the evening theme](docs/screenshots/tickets-evening.webp) |
| **Reminders** to Discord or email | **People:** built-in accounts and Authentik sign-ins |
| ![Upcoming reminders](docs/screenshots/reminders.webp) | ![Settings, People](docs/screenshots/people.webp) |
| **Sign in** with a built-in account (an Authentik button appears when it's set up) | **What a customer sees:** only their own tickets |
| ![The sign-in page](docs/screenshots/sign-in.webp) | ![A customer's ticket list](docs/screenshots/customer-view.webp) |

**On a phone:**

<p>
  <img src="docs/screenshots/mobile-tickets.webp" width="260" alt="Ticket list on a phone">
  <img src="docs/screenshots/mobile-ticket.webp" width="260" alt="A ticket on a phone, with Note, Status, Remind and Attach">
  <img src="docs/screenshots/mobile-evening.webp" width="260" alt="A ticket's timeline on a phone in the evening theme">
</p>

## Requirements

- A Debian 12 or 13 machine (LXC container or VM) with about 512 MB of RAM and 2 GB of disk, plus room for your uploads.
- Optional: an OpenID Connect provider for single sign-on. The steps below use [Authentik](https://goauthentik.io).
- A reverse proxy with HTTPS in front of it (Nginx Proxy Manager, Caddy, Traefik, plain nginx…).

## Deploy

### 1. Optional: create the sign-in app in Authentik

Skip this step to use built-in accounts only.

1. **Groups:** create `Dokime Technicians` and `Dokime Customers`, and add yourself to `Dokime Technicians`.
2. **Provider:** create an *OAuth2/OpenID Provider*:
   - Client type: **Confidential**
   - Redirect URI (strict): `https://tickets.example.com/auth/callback` (your own address)
   - Signing key: any certificate (e.g. the self-signed default)
   - Scopes: `openid`, `email`, `profile` (Authentik's stock `profile` scope already includes `groups`)
   - Note the **Client ID** and **Client Secret**.
3. **Application:** create one (slug e.g. `dokime`) that uses the provider, and bind both groups to it so
   only their members can sign in.

The issuer URL is then `https://authentik.example.com/application/o/<slug>/`.
Other providers work too, as long as the userinfo response includes a `groups` list.

### 2. Install

On the server, as root:

```sh
apt-get install -y git
git clone https://github.com/nthni3l/dokime.git /root/dokime
bash /root/dokime/deploy/install.sh
```

This installs Python, creates a `docket` system user, puts the code in `/opt/docket`, keeps data in
`/var/lib/docket`, and starts the `docket` systemd service on port 8420.

**Proxmox shortcut:** on the Proxmox host, `deploy/proxmox-create-ct.sh` creates a small unprivileged
Debian container and runs the installer in it. Pack the project first (`bash deploy/pack.sh` produces
`deploy/docket.tar.gz`), copy the tarball and the script to the host, then:

```sh
bash proxmox-create-ct.sh <ctid> <ip>/24 <gateway> [storage] [bridge]
```

### 3. Configure

Edit `/etc/docket/docket.env` (created by the installer, readable only by root and the service).

**Built-in accounts only:**

```ini
DOCKET_PUBLIC_URL=https://tickets.example.com
# Optional: pick the first account's name and password instead of admin / admin.
DOCKET_ADMIN_USER=admin
DOCKET_ADMIN_PASSWORD=
```

**With Authentik:**

```ini
DOCKET_PUBLIC_URL=https://tickets.example.com
DOCKET_OIDC_ISSUER=https://authentik.example.com/application/o/dokime/
DOCKET_OIDC_CLIENT_ID=...
DOCKET_OIDC_CLIENT_SECRET=...
DOCKET_TECH_GROUPS=Dokime Technicians
DOCKET_CUSTOMER_GROUPS=Dokime Customers
```

**`DOCKET_LOCAL_LOGIN`** decides whether the username and password form is shown:
- **`auto` (default):** on when Authentik isn't set up, or once a technician has made a built-in account.
- **`on`:** always shown.
- **`off`:** Authentik only.

Then `systemctl restart docket`. Check it with `curl http://127.0.0.1:8420/health`.

### 4. Put it behind your proxy

Proxy `https://tickets.example.com` to `http://<server-ip>:8420`. Allow uploads up to the size you want
(`DOCKET_MAX_UPLOAD_MB`, default 200). For nginx, that means `client_max_body_size 200m;`.
`DOCKET_PUBLIC_URL` is used for the sign-in redirect, so the app works even when the proxy talks to it over plain HTTP.

### 5. First sign-in and settings

Open the address and sign in:

- **Built-in accounts:** sign in as `admin` / `admin` (or the `DOCKET_ADMIN_*` values you set). If you used
  the default password, Dokimē asks for a new one before anything else. Do this straight after installing,
  before the address is reachable by anyone else.
- **Authentik:** choose **Continue with Authentik**.

In **Settings** you can manage:

- **People:** add accounts for people without Authentik.
  - **New accounts:** pick a role. Leave the password empty and Dokimē makes a temporary one for you to pass
    on; they choose their own when they first sign in.
  - **Existing accounts:** reset a password, or switch an account off. Switching off signs them out and keeps
    their history.
  - **Authentik accounts:** they show up here after their first sign-in. Their roles come from Authentik
    groups.
- **Your password:** for built-in accounts.

- **Discord:** a channel webhook URL (Channel settings → Integrations → Webhooks).
- **Email:** any SMTP server.
- **AI summaries (optional):** an OpenRouter or Anthropic key.
- **Obsidian (optional):** a WebDAV folder of your vault (e.g. Nextcloud, using an app password) or a
  folder on the server. If you use a local folder, add it to `ReadWritePaths` in
  `/etc/systemd/system/docket.service`.
- **File locations (optional):** mounted folders or WebDAV shares to link files from without copying them.

## Upgrade

```sh
cd /root/dokime && git pull && bash deploy/install.sh
```

Your data and `docket.env` are kept; the previous code stays in `/opt/docket/app.previous`.

## Locked out?

**Another technician:** a technician can reset anyone's password under **Settings → People**.

**No technician left:** if you're the only one, stop the service and make a fresh admin with a password you
choose:

```sh
systemctl stop docket
cd /opt/docket && runuser -u docket -- env DOCKET_DATA=/var/lib/docket venv/bin/python - <<'PY'
from app import accounts, db
db.x("update users set password_hash=?, must_change=1, disabled=0 where sub='local:admin'",
     (accounts.hash_password("a temporary password"),))
PY
systemctl start docket
```

Then sign in as `admin` with that password and you'll be asked for a new one.

**Wrong passwords:** after 5 wrong passwords for one username or from one address, sign-in waits 15 minutes.

## Back up

Everything lives in `/var/lib/docket`: the database `docket.db` and uploads under `files/`.
Back up that folder and `/etc/docket/docket.env`.

## Run locally (development)

```sh
python -m venv .venv
.venv/bin/pip install -r requirements.txt      # Windows: .venv\Scripts\pip
DOCKET_DATA=data-dev DOCKET_PORT=8421 DOCKET_DEV_LOGIN=1 .venv/bin/python -m app.main
```

Without Authentik settings, the first start makes the `admin` / `admin` account.
`DOCKET_DEV_LOGIN=1` adds "Dev technician" and "Dev customer" buttons to the sign-in page. They only
answer requests from 127.0.0.1. Never set it on a real server.

## Layout

- `app/main.py`: routes, sign-in, people, permissions. `app/accounts.py`: password hashing (scrypt) and the
  wrong-password limit. `app/db.py`: schema, migrations and settings. `app/files.py`: uploads,
  file locations, WebDAV. `app/notify.py`: Discord/email and the reminder loop. `app/summary.py`: summaries.
  `app/vault.py`: Obsidian notes and the sync loop.
- `app/web/`: `login.html`, `app.html`, and `static/` (`app.js`, `app.css`, `base.css`, fonts, icons).
- `deploy/`: installer, systemd unit, Proxmox helper, settings example.
