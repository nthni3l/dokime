#!/usr/bin/env bash
# Run on a Proxmox host. Creates a small Debian LXC and installs Dokimē in it.
#   bash proxmox-create-ct.sh <ctid> <ip/cidr> <gateway> [storage] [bridge]
# Needs docket.tar.gz (the project, packed without .venv/data-dev) next to this script.
# On a plain VM instead: copy docket.tar.gz over, unpack it and run deploy/install.sh as root.
set -euo pipefail
CTID="$1"; IP="$2"; GW="$3"; STORAGE="${4:-local-lvm}"; BRIDGE="${5:-vmbr0}"
HERE="$(cd "$(dirname "$0")" && pwd)"
[ -f "$HERE/docket.tar.gz" ] || { echo "Put docket.tar.gz next to this script"; exit 1; }
pveam update >/dev/null
TEMPLATE="$(pveam available --section system | awk '/debian-13-standard/ {print $2}' | sort | tail -1)"
[ -n "$TEMPLATE" ] || TEMPLATE="$(pveam available --section system | awk '/debian-12-standard/ {print $2}' | sort | tail -1)"
pveam list local | grep -q "$TEMPLATE" || pveam download local "$TEMPLATE"
pct create "$CTID" "local:vztmpl/$TEMPLATE" --hostname dokime --cores 1 --memory 512 --swap 256 \
  --rootfs "$STORAGE:8" --net0 "name=eth0,bridge=$BRIDGE,ip=$IP,gw=$GW" --unprivileged 1 \
  --features nesting=1 --onboot 1 --start 1
sleep 8
pct push "$CTID" "$HERE/docket.tar.gz" /root/docket.tar.gz
pct exec "$CTID" -- bash -c "rm -rf /root/docket && mkdir -p /root/docket && tar --no-same-owner -xzf /root/docket.tar.gz -C /root/docket && bash /root/docket/deploy/install.sh"
