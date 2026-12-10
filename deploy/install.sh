#!/usr/bin/env bash
# Install or upgrade Dokimē on Debian 12/13 (an LXC or a VM). Run as root from the unpacked project folder:
#   bash deploy/install.sh
# Code goes to /opt/docket, data to /var/lib/docket, settings to /etc/docket/docket.env (kept on upgrade).
set -euo pipefail
SRC="$(cd "$(dirname "$0")/.." && pwd)"
apt-get update -qq
DEBIAN_FRONTEND=noninteractive apt-get install -y -qq python3 python3-venv ca-certificates tzdata curl >/dev/null
id docket >/dev/null 2>&1 || useradd --system --home /var/lib/docket --shell /usr/sbin/nologin docket
install -d -o docket -g docket -m 750 /var/lib/docket
install -d -m 755 /opt/docket /etc/docket

# Replace the code, keep the venv if requirements are unchanged.
rm -rf /opt/docket/app.new && cp -r "$SRC/app" /opt/docket/app.new
rm -rf /opt/docket/app.previous; [ -d /opt/docket/app ] && mv /opt/docket/app /opt/docket/app.previous
mv /opt/docket/app.new /opt/docket/app
find /opt/docket/app -name __pycache__ -prune -exec rm -rf {} +
if ! cmp -s "$SRC/requirements.txt" /opt/docket/requirements.txt; then
  [ -d /opt/docket/venv ] || python3 -m venv /opt/docket/venv
  /opt/docket/venv/bin/pip install -q --upgrade pip
  /opt/docket/venv/bin/pip install -q -r "$SRC/requirements.txt"
  cp "$SRC/requirements.txt" /opt/docket/requirements.txt
fi

if [ ! -f /etc/docket/docket.env ]; then
  cp "$SRC/deploy/docket.env.example" /etc/docket/docket.env
  echo "==> Created /etc/docket/docket.env. Set DOCKET_PUBLIC_URL (and Authentik, if you use it), then: systemctl restart docket"
  echo "==> Without Authentik, sign in as admin / admin: you will be asked for a new password straight away."
fi
chown root:docket /etc/docket/docket.env && chmod 640 /etc/docket/docket.env

cat > /etc/systemd/system/docket.service <<'UNIT'
[Unit]
Description=Dokimē ticket log
After=network-online.target
Wants=network-online.target

[Service]
User=docket
Group=docket
EnvironmentFile=/etc/docket/docket.env
Environment=DOCKET_DATA=/var/lib/docket
WorkingDirectory=/opt/docket
ExecStart=/opt/docket/venv/bin/python -m app.main
Restart=on-failure
RestartSec=3
NoNewPrivileges=true
ProtectSystem=strict
ReadWritePaths=/var/lib/docket
# Add any mounted vault or file-location folders Dokimē must write to here, e.g. ReadWritePaths=/mnt/vault
ProtectHome=true
PrivateTmp=true

[Install]
WantedBy=multi-user.target
UNIT
systemctl daemon-reload
systemctl enable --now docket >/dev/null
systemctl restart docket
sleep 2
systemctl is-active docket && curl -fsS "http://127.0.0.1:${DOCKET_PORT:-8420}/health" 2>/dev/null || true
echo
