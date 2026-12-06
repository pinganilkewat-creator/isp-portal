#!/usr/bin/env bash
# Turns the RADIUS fallback on or off. Run it ON THE SERVER:
#
#   bash deploy/radius/set-fallback.sh          # asks for the old RADIUS address and secret (typing hidden)
#   bash deploy/radius/set-fallback.sh --show   # is it on, and where to (never shows the secret)
#   bash deploy/radius/set-fallback.sh --off    # unknown usernames are rejected again
#
# With the fallback on, the portal's FreeRADIUS answers customers it has and passes every other login (and its
# accounting) to your previous RADIUS. Point your MikroTiks at the portal and move customers over one by one: as
# each customer is added to the portal, they start being answered here instead.
#
# The secret is stored only in deploy/raspberry-pi/.env (owner-only), never in git or logs.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
ENVF="$ROOT/deploy/raspberry-pi/.env"
COMPOSE=(sudo docker compose -f "$ROOT/deploy/raspberry-pi/docker-compose.yml" --env-file "$ENVF")
KEYS="RADIUS_FALLBACK_HOST RADIUS_FALLBACK_SECRET RADIUS_FALLBACK_AUTH_PORT RADIUS_FALLBACK_ACCT_PORT RADIUS_FALLBACK_NAS_IP"
die() { printf '\033[1;31mXX %s\033[0m\n' "$*" >&2; exit 1; }
[ -f "$ENVF" ] || die "No $ENVF: install the portal first."

strip_keys() { local k; for k in $KEYS; do sed -i "/^$k=/d" "$ENVF"; done; }
apply() {
  echo "Rebuilding and restarting FreeRADIUS (a few seconds without RADIUS)..."
  "${COMPOSE[@]}" up -d --build freeradius 2>&1 | grep -viE "buildx|bake" | tail -2
  sleep 3
  sudo docker logs --since 30s "$("${COMPOSE[@]}" ps -q freeradius)" 2>&1 | grep -E "isp-entrypoint|Ready to process|ERROR|Errors" | head -5
}

case "${1:-set}" in
  --show)
    host=$(grep -E "^RADIUS_FALLBACK_HOST=" "$ENVF" | cut -d= -f2- || true)
    if [ -n "$host" ]; then
      echo "Fallback ON: unknown usernames go to $host (auth port $(grep -E '^RADIUS_FALLBACK_AUTH_PORT=' "$ENVF" | cut -d= -f2- || echo 1812), NAS-IP $(grep -E '^RADIUS_FALLBACK_NAS_IP=' "$ENVF" | cut -d= -f2- || echo 'unchanged'))"
    else
      echo "Fallback off: unknown usernames are rejected."
    fi
    exit 0 ;;
  --off)
    strip_keys
    apply
    echo "Fallback off."
    exit 0 ;;
  set) ;;
  *) die "Unknown option ${1} (use --show or --off, or nothing to turn it on)" ;;
esac

echo "Unknown usernames will be passed to your previous RADIUS. Typing of the secret is hidden."
read -rp "Previous RADIUS address (IP or host name, as reachable from this server): " HOST < /dev/tty
[[ "$HOST" =~ ^[A-Za-z0-9.:-]+$ ]] || die "Enter an IP address or host name."
read -rp "Authentication port [1812]: " AP < /dev/tty; AP=${AP:-1812}
read -rp "Accounting port [1813]: " CP < /dev/tty; CP=${CP:-1813}
[[ "$AP" =~ ^[0-9]+$ && "$CP" =~ ^[0-9]+$ ]] || die "Ports are numbers."
read -rsp "Shared secret the previous RADIUS expects from your routers: " S1 < /dev/tty; echo
read -rsp "Type it again: " S2 < /dev/tty; echo
[ "$S1" = "$S2" ] || die "The two entries don't match."
[ -n "$S1" ] || die "The secret is empty."
case "$S1" in *'"'*|*'\'*|*' '*) die "The secret can't contain quotes, backslashes or spaces here." ;; esac
read -rp "NAS-IP-Address to present to it (the address it knows your router by; empty = keep the router's own): " NI < /dev/tty
[ -z "$NI" ] || [[ "$NI" =~ ^[0-9]+(\.[0-9]+){3}$ ]] || die "Enter an IPv4 address or leave it empty."

strip_keys
{
  echo "RADIUS_FALLBACK_HOST=$HOST"
  echo "RADIUS_FALLBACK_SECRET=$S1"
  echo "RADIUS_FALLBACK_AUTH_PORT=$AP"
  echo "RADIUS_FALLBACK_ACCT_PORT=$CP"
  [ -z "$NI" ] || echo "RADIUS_FALLBACK_NAS_IP=$NI"
} >> "$ENVF"
unset S1 S2
chmod 600 "$ENVF"
apply
cat <<EOF

Fallback ON. Check it before pointing a live router here:
  - a username the portal doesn't have, with its right password, should log in (answered by $HOST)
  - the same with a wrong password should be rejected
  - the old RADIUS must accept requests from this server's address (or your router must NAT them; see INSTALL.md)
To turn it off: bash deploy/radius/set-fallback.sh --off
EOF
