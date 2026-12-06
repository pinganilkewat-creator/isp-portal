#!/usr/bin/env bash
# Installs the ISP portal for testing on Ubuntu: WSL on a Windows PC, or a normal Ubuntu install.
#
#   From a git clone:      cd isp-portal && bash deploy/wsl/install.sh
#   Downloaded from a Mac: curl -fsSL http://<mac-ip>:8099/install.sh | PC_IP=<pc-wifi-ip> bash
#   Unattended (no screen): ADMIN_LOGIN_FILE=/root/isp-first-login.txt bash deploy/wsl/install.sh
#
# What it sets up (all inside Ubuntu, in ~/isp-portal):
#   - Docker with MariaDB and FreeRADIUS (the same containers as the Linux server install)
#   - Node.js 22, the API on port 3000, the admin on 5183 and the customer portal on 5174 (systemd services)
#   - a first super-admin login, shown once at the end
# Safe to run again: it keeps the database, passwords and .env files, and updates the code.
set -euo pipefail

SRC="${SRC:-http://192.168.100.64:8099}"
DIR="$HOME/isp-portal"
FROM_CLONE=0
# Run from inside a clone (bash deploy/wsl/install.sh): use that folder and skip the download.
if [ -n "${BASH_SOURCE[0]:-}" ] && [ -f "${BASH_SOURCE[0]}" ]; then
  CANDIDATE="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
  if [ -f "$CANDIDATE/package.json" ] && [ -d "$CANDIDATE/apps/api" ]; then DIR="$CANDIDATE"; FROM_CLONE=1; fi
fi
LOG="$HOME/isp-portal-install.log"

say()  { printf '\n\033[1;34m==> %s\033[0m\n' "$*"; }
warn() { printf '\033[1;33m!! %s\033[0m\n' "$*"; }
die()  { printf '\033[1;31mXX %s\033[0m\n' "$*"; echo "Full log: $LOG"; exit 1; }
trap 'die "Stopped at line $LINENO. Send the last lines of $LOG (or this screen) to Claude."' ERR
exec > >(tee -a "$LOG") 2>&1

[ "$(id -u)" -ne 0 ] || die "Run this as your normal Ubuntu user, not root."
grep -qi ubuntu /etc/os-release || die "This script is for Ubuntu."
IS_WSL=0
grep -qiE 'microsoft|wsl' /proc/version && IS_WSL=1

say "Checking sudo (enter your Ubuntu password if asked)"
sudo -n true 2>/dev/null || sudo -v < /dev/tty || die "sudo is needed to install Docker and Node.js."
# Keep sudo alive while the script runs.
( while true; do sudo -n true; sleep 50; done ) 2>/dev/null & SUDO_KEEP=$!
trap 'kill $SUDO_KEEP 2>/dev/null || true' EXIT

# ── systemd (services start on their own when Ubuntu starts) ─────────────
if [ "$(ps -p 1 -o comm=)" != "systemd" ]; then
  [ "$IS_WSL" = 1 ] || die "This Ubuntu isn't running systemd."
  say "Turning on systemd in WSL"
  if ! grep -q '^systemd=true' /etc/wsl.conf 2>/dev/null; then
    printf '[boot]\nsystemd=true\n' | sudo tee -a /etc/wsl.conf >/dev/null
  fi
  echo
  echo "Systemd is now enabled but needs a WSL restart. Do this, then run the same command again:"
  echo "  1. In Windows PowerShell:  wsl --shutdown"
  echo "  2. Open Ubuntu again and paste the install command again."
  exit 0
fi

# ── Addresses ────────────────────────────────────────────────────────────
WSL_IP="$(ip -4 route get 1.1.1.1 2>/dev/null | awk '{for(i=1;i<=NF;i++) if($i=="src"){print $(i+1); exit}}')"
PC_IP="${PC_IP:-$WSL_IP}"
MIRRORED=0
[ "$WSL_IP" = "$PC_IP" ] && MIRRORED=1
say "PC address on Wi-Fi: $PC_IP (Ubuntu's own address: $WSL_IP)"

# ── Packages ─────────────────────────────────────────────────────────────
say "Installing Docker and basic tools"
sudo apt-get update -qq
sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq ca-certificates curl openssl tar gzip jq >/dev/null
if ! command -v docker >/dev/null; then
  sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq docker.io >/dev/null
fi
if ! sudo docker compose version >/dev/null 2>&1; then
  sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq docker-compose-v2 >/dev/null \
    || sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq docker-compose-plugin >/dev/null \
    || die "Couldn't install Docker Compose."
fi
sudo systemctl enable --now docker >/dev/null
sudo usermod -aG docker "$USER" || true

NODE_MAJOR=0
command -v node >/dev/null && NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
if [ "$NODE_MAJOR" -lt 22 ]; then
  say "Installing Node.js 22"
  curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash - >/dev/null
  sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq nodejs >/dev/null
fi
echo "Node $(node -v), npm $(npm -v), $(sudo docker --version)"

# ── Code ─────────────────────────────────────────────────────────────────
if [ "$FROM_CLONE" = 1 ]; then
  say "Using the code in $DIR"
else
say "Downloading the portal from the Mac ($SRC)"
TMP="$(mktemp -d)"
curl -fsSL "$SRC/isp-portal.tgz" -o "$TMP/isp-portal.tgz" || die "Can't download from $SRC. Is the Mac on the same Wi-Fi and still sharing the files?"
curl -fsSL "$SRC/isp-portal.tgz.sha256" -o "$TMP/sum" || die "Can't download the checksum."
(cd "$TMP" && echo "$(cat sum)  isp-portal.tgz" | sha256sum -c --quiet) || die "The download is damaged; run the command again."
mkdir -p "$DIR"
# Never overwrite the .env files or uploads of an earlier install.
tar -xzf "$TMP/isp-portal.tgz" -C "$DIR" --exclude='apps/api/.env' --exclude='deploy/raspberry-pi/.env' --exclude='apps/api/uploads'
rm -rf "$TMP"
fi
cd "$DIR"

# ── Database and FreeRADIUS ──────────────────────────────────────────────
COMPOSE=(sudo docker compose -f deploy/raspberry-pi/docker-compose.yml --env-file deploy/raspberry-pi/.env)
if [ ! -f deploy/raspberry-pi/.env ]; then
  say "Creating database passwords"
  printf 'DB_ROOT_PASSWORD=%s\nDB_PASSWORD=%s\n' "$(openssl rand -hex 18)" "$(openssl rand -hex 18)" > deploy/raspberry-pi/.env
  chmod 600 deploy/raspberry-pi/.env
fi
DB_PASSWORD="$(grep '^DB_PASSWORD=' deploy/raspberry-pi/.env | cut -d= -f2-)"

say "Starting MariaDB and FreeRADIUS (the first FreeRADIUS build takes a few minutes)"
"${COMPOSE[@]}" up -d --build mariadb freeradius
for i in $(seq 1 60); do
  [ "$(sudo docker inspect -f '{{.State.Health.Status}}' "$("${COMPOSE[@]}" ps -q mariadb)" 2>/dev/null)" = healthy ] && break
  [ "$i" = 60 ] && die "MariaDB didn't start. See: ${COMPOSE[*]} logs mariadb"
  sleep 3
done
echo "MariaDB is up."

# ── API settings ─────────────────────────────────────────────────────────
NEW_ADMIN_PASSWORD=""
if [ ! -f apps/api/.env ]; then
  say "Creating apps/api/.env"
  NEW_ADMIN_PASSWORD="$(openssl rand -base64 18 | tr -d '/+=' | cut -c1-16)"
  cat > apps/api/.env <<EOF
# Test install on WSL. HTTP only, so NODE_ENV stays development (secure cookies need HTTPS).
NODE_ENV=development
PORT=3000
DATABASE_URL="mysql://isp:${DB_PASSWORD}@127.0.0.1:3306/isp"
RADIUS_DB_PASSWORD=${DB_PASSWORD}
JWT_ACCESS_SECRET=$(openssl rand -base64 32)
APP_ENCRYPTION_KEY=$(openssl rand -base64 32)
CORS_ORIGINS=
TRUST_PROXY=0
RADIUS_SERVER_IP=${PC_IP}
JOBS_ENABLED=1
BUSINESS_TIME_ZONE=Asia/Kathmandu
PORTAL_URL=http://${PC_IP}:5174
PUBLIC_API_URL=http://${PC_IP}:5174
ESEWA_ENABLED=1
ESEWA_MODE=test
ESEWA_PRODUCT_CODE=
ESEWA_SECRET_KEY=
KHALTI_ENABLED=0
KHALTI_MODE=test
KHALTI_SECRET_KEY=
SEED_ADMIN_EMAIL=admin@example.test
SEED_ADMIN_PASSWORD=${NEW_ADMIN_PASSWORD}
SEED_DEMO_CUSTOMER_PASSWORD=
GENIEACS_NBI_URL=
GENIEACS_NBI_USERNAME=
GENIEACS_NBI_PASSWORD=
SMS_PROVIDER=log
SMS_TOKEN=
SMS_FROM=
SMS_API_URL=
MONITORING_HOOK_TOKEN=
UPLOAD_DIR=
BACKUP_DIR=${HOME}/isp-backups
TELEGRAM_MODE=
EOF
  chmod 600 apps/api/.env
fi

# ── Build ────────────────────────────────────────────────────────────────
say "Installing packages (several minutes)"
npm ci --no-audit --no-fund --loglevel=error
say "Building the shared code, API, admin and portal"
npm run build --silent
say "Creating the database tables"
npm run prisma:deploy -w @isp/api --silent
# Create the first super admin whenever the database has none (also fixes a run that stopped halfway).
ADMINS="$(cd apps/api && node --env-file=.env -e "const {PrismaClient}=require('@prisma/client');const d=new PrismaClient();d.staff.count({where:{role:'SUPER_ADMIN'}}).then(n=>{console.log(n);return d.\$disconnect()})")"
if [ "$ADMINS" = 0 ]; then
  say "Creating the first super admin"
  [ -n "$NEW_ADMIN_PASSWORD" ] || NEW_ADMIN_PASSWORD="$(openssl rand -base64 18 | tr -d '/+=' | cut -c1-16)"
  (cd apps/api && P="$NEW_ADMIN_PASSWORD" node --env-file=.env -e "const b=require('bcryptjs');const {PrismaClient}=require('@prisma/client');const d=new PrismaClient();d.staff.upsert({where:{email:'admin@example.test'},update:{passwordHash:b.hashSync(process.env.P,12),role:'SUPER_ADMIN',isActive:true},create:{email:'admin@example.test',name:'Super Admin',role:'SUPER_ADMIN',passwordHash:b.hashSync(process.env.P,12)}}).then(()=>d.\$disconnect())")
  # The seed also adds default settings; it never changes an existing admin.
  SEED_ADMIN_PASSWORD="$NEW_ADMIN_PASSWORD" npm run db:seed --silent >/dev/null 2>&1 || true
else
  NEW_ADMIN_PASSWORD=""
fi
sed -i 's/^SEED_ADMIN_PASSWORD=.*/SEED_ADMIN_PASSWORD=/' apps/api/.env
"${COMPOSE[@]}" restart freeradius >/dev/null

# ── Services ─────────────────────────────────────────────────────────────
say "Creating the services (they start whenever Ubuntu starts)"
NODE_BIN="$(command -v node)"
unit() { # name description workdir command...
  local name="$1" desc="$2" wd="$3"; shift 3
  sudo tee "/etc/systemd/system/$name.service" >/dev/null <<EOF
[Unit]
Description=$desc
After=network-online.target docker.service
Wants=network-online.target

[Service]
Type=simple
User=$USER
WorkingDirectory=$wd
Environment=PATH=$(dirname "$NODE_BIN"):/usr/local/bin:/usr/bin:/bin
ExecStart=$*
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target
EOF
}
unit isp-api    "ISP portal API"            "$DIR/apps/api"    "$NODE_BIN dist/main.js"
unit isp-admin  "ISP portal admin (5183)"   "$DIR/apps/admin"  "$NODE_BIN $DIR/node_modules/vite/bin/vite.js preview --host 0.0.0.0 --port 5183 --strictPort"
unit isp-portal "ISP customer portal (5174)" "$DIR/apps/portal" "$NODE_BIN $DIR/node_modules/vite/bin/vite.js preview --host 0.0.0.0 --port 5174 --strictPort"
sudo systemctl daemon-reload
sudo systemctl enable isp-api isp-admin isp-portal >/dev/null 2>&1
sudo systemctl restart isp-api isp-admin isp-portal

say "Waiting for the API"
for i in $(seq 1 40); do
  curl -fs -o /dev/null http://127.0.0.1:3000/api/health && curl -fs -o /dev/null http://127.0.0.1:5183/ && break
  [ "$i" = 40 ] && die "The API or admin didn't start. See: journalctl -u isp-api -n 50"
  sleep 3
done

trap - ERR
# ── Done ─────────────────────────────────────────────────────────────────
cat <<EOF

$(printf '\033[1;32m')================  ISP portal installed  ================$(printf '\033[0m')

  Admin:            http://${PC_IP}:5183
  Field app:        http://${PC_IP}:5183/field
  Customer portal:  http://${PC_IP}:5174
  RADIUS server:    ${PC_IP}  (UDP 1812/1813, for your MikroTiks)

EOF
if [ -n "$NEW_ADMIN_PASSWORD" ]; then
  if [ -n "${ADMIN_LOGIN_FILE:-}" ]; then
    # Unattended install (e.g. run over SSH): keep the login in a root-only file instead of on screen.
    printf 'First sign-in: admin@example.test\nPassword: %s\nChange it after signing in (My security), then delete this file.\n' "$NEW_ADMIN_PASSWORD" | sudo install -m 600 -o root -g root /dev/stdin "$ADMIN_LOGIN_FILE"
    echo "  First sign-in:    admin@example.test, password saved in $ADMIN_LOGIN_FILE (root only)"
  else
    # Straight to the screen, not the install log.
    cat > /dev/tty <<EOF
  First sign-in:    admin@example.test
  Password:         ${NEW_ADMIN_PASSWORD}
  Write it down now: it isn't saved anywhere. Change it after signing in (My security).

EOF
  fi
fi
if [ "$IS_WSL" = 0 ]; then
  cat <<'EOF'
If the Ubuntu firewall (ufw) is on, open the ports for phones and MikroTiks:

  sudo ufw allow 5183,5174/tcp
  sudo ufw allow 1812:1813/udp
  sudo ufw allow 51820/udp
EOF
else
cat <<'EOF'
Last step, in Windows PowerShell opened as Administrator (lets phones and MikroTiks reach the PC):

  New-NetFirewallRule -DisplayName "ISP portal web" -Direction Inbound -Protocol TCP -LocalPort 5183,5174 -Action Allow
  New-NetFirewallRule -DisplayName "ISP portal RADIUS" -Direction Inbound -Protocol UDP -LocalPort 1812,1813,51820 -Action Allow
EOF
if [ "$MIRRORED" = 1 ]; then
  cat <<'EOF'
  New-NetFirewallHyperVRule -Name ISP-Portal-TCP -DisplayName "ISP portal web" -Direction Inbound -VMCreatorId '{40E0AC32-46A5-438A-A0B2-2B479E8F2E90}' -Protocol TCP -LocalPorts 5183,5174
  New-NetFirewallHyperVRule -Name ISP-Portal-UDP -DisplayName "ISP portal RADIUS" -Direction Inbound -VMCreatorId '{40E0AC32-46A5-438A-A0B2-2B479E8F2E90}' -Protocol UDP -LocalPorts 1812,1813,51820
EOF
else
  cat <<EOF
  netsh interface portproxy add v4tov4 listenport=5183 listenaddress=0.0.0.0 connectport=5183 connectaddress=${WSL_IP}
  netsh interface portproxy add v4tov4 listenport=5174 listenaddress=0.0.0.0 connectport=5174 connectaddress=${WSL_IP}

  Note: WSL isn't in mirrored network mode, so MikroTiks can't reach RADIUS (UDP) on this PC.
  The web pages work. For RADIUS, turn on mirrored mode (.wslconfig: networkingMode=mirrored), then wsl --shutdown.
EOF
fi
fi
cat <<EOF

Keep the PC on$([ "$IS_WSL" = 1 ] && echo " and Ubuntu running (open the Ubuntu window once after each Windows restart)").
To update later: cd $DIR && git pull && bash deploy/wsl/install.sh
Useful commands:
  sudo systemctl status isp-api          # is the API running?
  journalctl -u isp-api -f               # API log
  sudo systemctl restart isp-api isp-admin isp-portal

Install log: $LOG
EOF
