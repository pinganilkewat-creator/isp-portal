# From a blank machine to a live ISP portal

This guide takes a new server from installing Ubuntu all the way to a portal your staff and customers use every
day. The server can be a Raspberry Pi 4 (8 GB, SSD) or any ordinary PC or VPS. It covers:

- the admin portal and the customer portal ("My Internet")
- RADIUS logins for your MikroTik routers
- ONT management through GenieACS (TR-069)
- Huawei OLT provisioning over SSH
- the fibre map, network status and IP management
- SMS, e-mail and Telegram bots
- the technician ("ISP Field") and customer ("My Internet") Android apps
- backups, monitoring and a go-live checklist

Plan for about half a day: two hours for the server, the rest for setup and testing. Every command runs on the
server unless a step says otherwise. Steps marked **(PC)** run on your own computer.

## Contents

1. [What you need](#1-what-you-need)
2. [Install Ubuntu Server](#2-install-ubuntu-server)
3. [First-boot setup](#3-first-boot-setup)
4. [Install Docker and Node.js](#4-install-docker-and-nodejs)
5. [Get the code onto the server](#5-get-the-code-onto-the-server)
6. [Start the database, FreeRADIUS and MongoDB](#6-start-the-database-freeradius-and-mongodb)
7. [Configure and build the portal](#7-configure-and-build-the-portal)
8. [GenieACS (ONT management)](#8-genieacs-ont-management)
9. [nginx and HTTPS](#9-nginx-and-https)
10. [First sign-in and basic setup](#10-first-sign-in-and-basic-setup)
11. [Connect your MikroTik routers](#11-connect-your-mikrotik-routers)
12. [Connect GenieACS in the portal](#12-connect-genieacs-in-the-portal)
13. [Add your Huawei OLTs](#13-add-your-huawei-olts)
14. [Network status and IP management](#14-network-status-and-ip-management)
15. [Draw the fibre map](#15-draw-the-fibre-map)
16. [Telegram bots for the NOC](#16-telegram-bots-for-the-noc)
17. [Staff, roles and the technician app](#17-staff-roles-and-the-technician-app)
18. [Build the Android apps (APK)](#18-build-the-android-apps-apk)
19. [Bring customers in](#19-bring-customers-in)
20. [Backups](#20-backups)
21. [Monitoring and alerts](#21-monitoring-and-alerts)
22. [Updating to a new version](#22-updating-to-a-new-version)
23. [Go-live checklist](#23-go-live-checklist)
24. [Daily and weekly routine](#24-daily-and-weekly-routine)
25. [Troubleshooting](#25-troubleshooting)

## What runs where

| Part | How it runs | Port | Who can reach it |
|---|---|---|---|
| Admin portal, technician app `/field` (static files) | nginx | 80 / 443 | Staff, over HTTPS |
| Customer portal "My Internet" (static files) | nginx | 80 / 443 | Customers, over HTTPS |
| API (NestJS) | systemd `isp-api` | 3000 | Only nginx on the server |
| MariaDB 11.4 | Docker | 3306 | Only the server |
| FreeRADIUS 3.2 | Docker, host network | 1812–1813 UDP | Your MikroTik routers |
| MongoDB 4.4 (for GenieACS) | Docker | 27017 | Only the server |
| GenieACS 1.2 (CWMP / NBI / FS / UI) | systemd `genieacs@…` | 7547 / 7557 / 7567 / 3001 | ONTs reach 7547 and 7567; the rest is server-only |

The server also connects **out** to these:
- your routers: RouterOS API on TCP 8728, RADIUS CoA on UDP 3799, ping
- your OLTs: SSH on TCP 22, directly or through a MikroTik
- your SMS provider
- Telegram (`api.telegram.org`)
- OpenStreetMap map tiles (these load in staff browsers)

A Pi 4 uses about 2.5–3 GB of memory at normal load and is comfortable for a few thousand customers. Above that,
use a PC or VPS, or move MariaDB to a bigger machine first.

---

## 1. What you need

**Server**
- **Raspberry Pi 4 Model B, 8 GB**, the **official 5.1 V / 3 A power supply**, and a **256 GB SSD in a USB 3
  enclosure** plugged into a **blue USB 3 port**. Adapters with the ASMedia chip work best. Also a case with a fan,
  and an Ethernet cable.
- **Or** any x86 PC or VPS with 4+ CPU cores, 8 GB RAM and an SSD.
- **A UPS.** Power cuts are the most common way a database gets corrupted.

**Network and accounts**
- A **domain**, for example `yourisp.com.np`, with two names: `admin.yourisp.com.np` for staff and
  `portal.yourisp.com.np` for customers.
- **Either a public IP** with ports 80 and 443 forwarded to the server, **or** a free Cloudflare account (for when
  you're behind CGNAT).
- An **SMS account** (Sparrow or Aakash) with its API token.
- Optional: **eSewa / Khalti** merchant keys, an **SMTP** mailbox for e-mail, and a **Telegram** account for the
  NOC group.
- The **MikroTik** routers that act as PPPoE servers (NAS), your **OLTs**, and the ONTs' TR-069 settings.

**To build the Android apps:** a Mac or Linux PC (step 18).

## 2. Install Ubuntu Server

### On a Raspberry Pi 4

1. **(PC)** Install **Raspberry Pi Imager** from raspberrypi.com/software.
2. Plug the SSD into the PC. In Imager choose:
   - **Device:** Raspberry Pi 4
   - **OS:** *Other general-purpose OS → Ubuntu → Ubuntu Server LTS (64-bit)*. Use the newest LTS (26.04 or
     24.04).
   - **Storage:** the SSD
3. Click **Edit settings** and set:
   - hostname `isp-server`
   - username `isp`, with a strong password
   - your time zone
   - **Enable SSH → public-key authentication only**, then paste your PC's public key
4. Write the image, plug the SSD into the Pi's **blue USB 3 port** (no SD card), and power on.
5. If it won't boot from USB, the bootloader is too old:
   - In Imager choose *Misc utility images → Bootloader (Pi 4) → USB Boot*, write it to an SD card, and boot from it
     once.
   - Remove the card and boot from the SSD.

### On a PC or VPS

1. **(PC)** Download *Ubuntu Server LTS* from ubuntu.com/download/server and write it to a USB stick with Raspberry
   Pi Imager, balenaEtcher or Rufus. A VPS comes with Ubuntu already, so skip to step 3.
2. Boot from the stick and follow the installer:
   - Use the whole SSD, with LVM (the default).
   - Username `isp`.
   - Tick **Install OpenSSH server** and import your SSH key.
   - Don't install any of the snaps offered.
3. Reboot and remove the stick.

Then connect from your PC:

```bash
ssh isp@<server-address>
```

## 3. First-boot setup

### Update and install basic tools

```bash
sudo apt update && sudo apt full-upgrade -y
sudo apt install -y git curl ca-certificates gnupg ufw unattended-upgrades build-essential openssl freeradius-utils
sudo dpkg-reconfigure -plow unattended-upgrades   # answer Yes: security fixes install themselves
sudo reboot
```

### Give the server a fixed address

Routers, ONTs and OLT scripts all point at this address, so it must never change. Edit
`/etc/netplan/50-cloud-init.yaml` (on a PC installer the file may be `00-installer-config.yaml`). Use your own
values, and replace `eth0` if `ip link` shows another name:

```yaml
network:
  version: 2
  ethernets:
    eth0:
      dhcp4: false
      addresses: [10.0.0.10/24]
      routes: [{ to: default, via: 10.0.0.1 }]
      nameservers: { addresses: [1.1.1.1, 8.8.8.8] }
```

```bash
sudo netplan apply
```

Reconnect with `ssh isp@10.0.0.10`. This guide uses **10.0.0.10**; replace it with yours everywhere.

### Swap and the clock

```bash
sudo fallocate -l 2G /swapfile && sudo chmod 600 /swapfile && sudo mkswap /swapfile && sudo swapon /swapfile
echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab
timedatectl   # must show "System clock synchronized: yes"
```

Leave the server's time zone alone. The database always runs in UTC and the portal shows Nepal time itself
(`BUSINESS_TIME_ZONE`).

### Firewall

```bash
sudo ufw default deny incoming
sudo ufw allow OpenSSH
sudo ufw allow 80,443/tcp                                          # admin and customer sites
sudo ufw allow from 10.0.0.0/24 to any port 1812:1813 proto udp   # RADIUS: your routers' networks only
sudo ufw allow 7547/tcp                                            # TR-069: ONTs call in
sudo ufw allow 7567/tcp                                            # firmware downloads for ONTs
sudo ufw enable
```

Narrow 7547 and 7567 to the ONT management network if you can, for example
`sudo ufw allow from 172.16.0.0/16 to any port 7547 proto tcp`. Outgoing traffic is allowed by default, and the
portal needs it (see *What runs where*).

## 4. Install Docker and Node.js

### Docker Engine and Compose

```bash
sudo install -m 0755 -d /etc/apt/keyrings
curl -fsSL https://download.docker.com/linux/ubuntu/gpg | sudo gpg --dearmor -o /etc/apt/keyrings/docker.gpg
echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.gpg] https://download.docker.com/linux/ubuntu $(. /etc/os-release && echo "$VERSION_CODENAME") stable" | sudo tee /etc/apt/sources.list.d/docker.list
sudo apt update && sudo apt install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
sudo usermod -aG docker isp && newgrp docker
docker run --rm hello-world
```

If Docker has no packages yet for a brand-new Ubuntu release, use Ubuntu's own instead:

```bash
sudo apt install -y docker.io docker-compose-v2
```

### Node.js

The portal needs Node 22 or newer and is developed on 26. You can look over the setup script first with
`curl -fsSL https://deb.nodesource.com/setup_26.x | less`.

```bash
curl -fsSL https://deb.nodesource.com/setup_26.x | sudo -E bash -
sudo apt install -y nodejs
node -v && npm -v
```

## 5. Get the code onto the server

```bash
sudo mkdir -p /opt/isp-portal && sudo chown isp:isp /opt/isp-portal
git clone <your-repository-url> /opt/isp-portal
```

Or, **(PC)**, copy the project folder without build output or secrets:

```bash
rsync -av --exclude node_modules --exclude dist --exclude .env --exclude mobile/keystore --exclude test-logins.txt ./isp-portal/ isp@10.0.0.10:/opt/isp-portal/
```

## 6. Start the database, FreeRADIUS and MongoDB

```bash
cd /opt/isp-portal/deploy/raspberry-pi
umask 077
printf 'DB_ROOT_PASSWORD=%s\nDB_PASSWORD=%s\n' "$(openssl rand -base64 24 | tr -d '/+=')" "$(openssl rand -base64 24 | tr -d '/+=')" > .env
docker compose --env-file .env up -d --build      # the first FreeRADIUS build takes a few minutes
docker compose ps                                  # mariadb "healthy"; freeradius and mongodb "running"
```

FreeRADIUS logs database errors until the tables exist. Step 7 fixes that.

**On an x86 PC or VPS** you can change `mongo:4.4` to `mongo:7` in `docker-compose.yml`. The Pi 4 must stay on 4.4.

## 7. Configure and build the portal

### Create `apps/api/.env`

```bash
cd /opt/isp-portal
cp apps/api/.env.example apps/api/.env && chmod 600 apps/api/.env
grep DB_PASSWORD deploy/raspberry-pi/.env                                     # you need this value below
node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"   # run twice: one per secret
nano apps/api/.env
```

| Setting | Value |
|---|---|
| `NODE_ENV` | `production` (secure cookies; needs HTTPS from step 9) |
| `DATABASE_URL` | `"mysql://isp:<DB_PASSWORD>@127.0.0.1:3306/isp"` |
| `RADIUS_DB_PASSWORD` | the same `<DB_PASSWORD>` |
| `JWT_ACCESS_SECRET` | the first generated value |
| `APP_ENCRYPTION_KEY` | the second generated value. **Back it up separately.** Without it, saved router, OLT, Telegram and GenieACS passwords can't be read. |
| `TRUST_PROXY` | `1` (behind nginx) |
| `RADIUS_SERVER_IP` | `10.0.0.10` (the address routers use to reach the server) |
| `PORTAL_URL` and `PUBLIC_API_URL` | `https://portal.yourisp.com.np`. A public HTTPS address also lets Telegram use webhooks. |
| `GENIEACS_NBI_URL` | `http://127.0.0.1:7557` (it can also be set later in the portal) |
| `SMS_PROVIDER`, `SMS_TOKEN`, `SMS_FROM` | `sparrow` or `aakash`, with your token (it can also be set later in **Notifications → Gateway settings**) |
| `ESEWA_ENABLED` / `KHALTI_*` | leave online payments off until your live merchant keys arrive |
| `SEED_ADMIN_EMAIL`, `SEED_ADMIN_PASSWORD` | the first super-admin login. Cleared again after seeding (below). |
| `SEED_DEMO_CUSTOMER_PASSWORD` | **leave empty**, so no demo customer is created in production |
| `JOBS_ENABLED` | `1` (expiry, sync, alerts and polling run here) |
| `UPLOAD_DIR` | leave empty, so field-app photos go to `apps/api/uploads` |
| `BACKUP_DIR` | `/var/backups/isp-portal` |
| `MONITORING_HOOK_TOKEN` | a long random string, only if you use LibreNMS or Zabbix |

### Build, create the tables and add the first admin

```bash
npm ci
npm run build                                  # shared code, API, admin and portal (5–10 min on a Pi)
npm run prisma:deploy -w @isp/api              # creates every table, including FreeRADIUS's
npm run db:seed                                # creates the super admin from SEED_ADMIN_*
sed -i 's/^SEED_ADMIN_PASSWORD=.*/SEED_ADMIN_PASSWORD=/' apps/api/.env   # don't leave it in the file
docker compose -f deploy/raspberry-pi/docker-compose.yml --env-file deploy/raspberry-pi/.env restart freeradius
```

### Run the API as a service

```bash
sudo cp deploy/raspberry-pi/systemd/isp-api.service /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now isp-api
curl -s http://127.0.0.1:3000/api/health
```

The health check must show `"status":"ok"` and `"databaseUtc":true`. If it doesn't, read `journalctl -u isp-api -e`.

## 8. GenieACS (ONT management)

Skip this step if you don't manage ONTs over TR-069.

```bash
sudo npm install -g genieacs@1.2.16
sudo useradd --system --no-create-home --user-group genieacs
sudo mkdir -p /opt/genieacs/ext /var/log/genieacs
sudo cp deploy/raspberry-pi/systemd/genieacs.env /opt/genieacs/genieacs.env
sudo sed -i "s/^GENIEACS_UI_JWT_SECRET=.*/GENIEACS_UI_JWT_SECRET=$(openssl rand -hex 32)/" /opt/genieacs/genieacs.env
sudo nano /opt/genieacs/genieacs.env      # GENIEACS_FS_URL_PREFIX = an address the ONTs can reach, e.g. http://10.0.0.10:7567
sudo chown -R genieacs:genieacs /opt/genieacs /var/log/genieacs && sudo chmod 600 /opt/genieacs/genieacs.env
sudo cp deploy/raspberry-pi/systemd/genieacs@.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now genieacs@cwmp genieacs@nbi genieacs@fs genieacs@ui
curl -s "http://127.0.0.1:7557/devices/?projection=_id"   # [] until ONTs call in
```

**Point the ONTs at it:** set the ACS URL `http://10.0.0.10:7547/`, usually in the OLT's ONT profile or the ONT's
TR-069 page, and a periodic inform interval of **300 seconds**. Then match the portal's "online" window to it in
step 12.

### ACS and CPE logins (match your OLT's TR-069 profile)

ONT profiles on the OLT usually carry two logins: `acs-username`/`acs-password` (the ONT logging in to GenieACS)
and `cpe-username`/`cpe-password` (GenieACS waking the ONT up). Put the same values into GenieACS **on the server**.
The script asks for them with hidden typing and stores them only in GenieACS's settings, never in a file or git:

```bash
cd /opt/isp-portal && bash deploy/genieacs/set-acs-logins.sh
```

- **ACS login:** after this, GenieACS refuses ONTs that send a different one. If ONTs from other portals use other
  logins, add each one when it asks "Add another ACS login". To accept every ONT again:
  `bash deploy/genieacs/set-acs-logins.sh --off`.
- **CPE login:** with it, **Summon**, Wi-Fi, WAN and reboot from the portal apply in seconds. Without it they wait
  for the ONT's next periodic contact.
- `bash deploy/genieacs/set-acs-logins.sh --show` says what is set, without showing passwords.
- Use logins without `"` or `\` (GenieACS settings can't hold them).

**Routed management VLAN:** when ONTs get their TR-069 address by DHCP on a management VLAN (for example VLAN 881,
`172.16.0.0/22`, gateway `172.16.0.1`) and the ACS URL is another address, the server doesn't need to be on that
VLAN. It needs:

1. The ACS URL's address on the server (or a route/NAT on your router to it), so ONTs reach port 7547.
2. A route back from the server to the ONTs' network through that gateway, so connection requests reach each ONT's
   port 7547. For example, on the server: `sudo ip route add 172.16.0.0/22 via <router address on the server's LAN>`
   (make it permanent in netplan).
3. The firewall open for the ONTs only: `sudo ufw allow from 172.16.0.0/22 to any port 7547,7567 proto tcp`.

**If GenieACS already runs on another server:** you don't need this step. Use that server's **NBI address**
(port **7557**) in step 12. Port 7547 is the ONTs' CWMP port, and the username and password ONTs use there are not
what the portal needs.

## 9. nginx and HTTPS

```bash
sudo apt install -y nginx
sudo cp deploy/raspberry-pi/nginx/isp-portal.conf /etc/nginx/sites-available/isp-portal
sudo sed -i 's/admin.example.com/admin.yourisp.com.np/; s/portal.example.com/portal.yourisp.com.np/' /etc/nginx/sites-available/isp-portal
sudo ln -s ../sites-available/isp-portal /etc/nginx/sites-enabled/ && sudo rm -f /etc/nginx/sites-enabled/default
sudo chmod o+x /opt /opt/isp-portal /opt/isp-portal/apps   # nginx must reach the dist folders
sudo nginx -t && sudo systemctl reload nginx
```

The config allows uploads up to 12 MB, for field photos and Excel imports. Then pick **one** way to get HTTPS.

### Option A: public IP

1. Add DNS **A records** for both names, pointing at your public IP.
2. Forward TCP 80 and 443 to 10.0.0.10.
3. Get the certificates (they renew automatically):

```bash
sudo apt install -y certbot python3-certbot-nginx
sudo certbot --nginx -d admin.yourisp.com.np -d portal.yourisp.com.np --redirect
```

### Option B: behind CGNAT, with Cloudflare Tunnel

1. Move the domain's DNS to Cloudflare.
2. Install `cloudflared` and run:
   - `cloudflared tunnel login`
   - `cloudflared tunnel create isp`
3. Route both names to `http://localhost:80`.
4. So real visitor IPs are logged, add this line inside each `server { }` block and reload nginx:

```nginx
set_real_ip_from 127.0.0.1; real_ip_header CF-Connecting-IP;
```

HTTPS is **required**:
- Without it, staff can't stay signed in with `NODE_ENV=production`.
- The phone apps' GPS and barcode scanner refuse to work without it.

Consider limiting the **admin** site to office IPs, or putting it behind Cloudflare Access. The customer portal must
stay public.

## 10. First sign-in and basic setup

Open `https://admin.yourisp.com.np` and sign in with the seeded admin. Then work down this list:

1. **My security:** turn on **two-factor** right away.
2. **Settings → General:** ISP name, PAN/VAT number, address, support phone. These print on invoices and appear in
   SMS.
3. **Settings → Branding:** logo, colour, name, favicon.
4. **Settings → Optical thresholds:**
   - The defaults are good above −25 dBm, needs maintenance from −25 to −26.99, and critical at −27 or below.
   - Change them only if your network uses other levels.
5. **Price plans:** create your packages (speed, validity, price, FUP, IP pool).
6. **IP pools:** the PPPoE address pools and the static ranges.
7. **Notifications → Gateway settings:**
   - SMS: provider, token and sender. Use **Send test** to check it.
   - E-mail (SMTP): needed for the monthly report.
8. **Notifications → SMS templates & automation:**
   - English and Nepali texts.
   - Which messages go out automatically and which wait for staff to press Send.
   - Reminder days (7 days before expiry).
   - Quiet hours.
9. **Settings → Billing configuration, Automation, Staff alerts:** due dates, grace days, auto-suspend, who gets
   alerts.
10. **Branches, Staff, Roles:** see step 17.

## 11. Connect your MikroTik routers

For each MikroTik that terminates PPPoE:

1. In the admin, open **Routers (NAS) → Add**:
   - **NAS IP:** the router's address as the server sees it.
   - **RADIUS secret:** a strong one.
2. Open the router's **Setup script** and copy it. In the router's terminal, replace `<PORTAL_SERVER_IP>` with
   `10.0.0.10` and `change-this-password` with a strong password, then paste it. The script:
   - adds RADIUS for PPPoE and hotspot, with accounting updates every 5 minutes
   - accepts disconnect and speed-change requests (CoA) on port 3799
   - creates a limited `isp-portal` API user that can only log in from the server
3. Back in the admin, edit the router and enter that **API user and password**. The portal needs them for:
   - **Live users**
   - **Traffic** (live interface graphs)
   - **Live speed** on a customer
   - disconnects when CoA fails
4. Restart FreeRADIUS so it learns the new router:

```bash
docker compose -f /opt/isp-portal/deploy/raspberry-pi/docker-compose.yml --env-file /opt/isp-portal/deploy/raspberry-pi/.env restart freeradius
```

5. Test with a real customer's PPPoE login. You should get `Access-Accept` with `Mikrotik-Rate-Limit`:

```bash
radtest <username> <password> 127.0.0.1 0 testing123
```

6. Connect a real PPPoE client. The session should appear in **Active sessions**, and every attempt in **RADIUS
   logins**.
7. Use the router's **Check** button. It must show the API working. The router also appears in **Network status**
   on its own.

### Moving customers from another RADIUS (fallback)

A MikroTik sends every PPPoE login to the first RADIUS that answers; a reject is final. So you can't point a live
router at the portal until the portal can answer for **all** its customers. The fallback solves this: the portal's
FreeRADIUS answers the customers it has, and passes every other login, and that login's accounting, to your
previous RADIUS. Point the router at the portal once, then move customers over one at a time: each customer you add
to the portal is answered here from then on.

- Logins for customers in the portal never go to the old RADIUS, even with a wrong password.
- Sessions of customers still on the old RADIUS are recorded there, not in the portal.
- Usernames with `@` must have a dot after it (`ram@isp.com`); FreeRADIUS rejects `ram@isp`.

1. **Make the old RADIUS reachable from the server.** If it is reached through your router (for example a VPN to
   your billing provider), route its address from the server through the router, and have the router masquerade
   the server's RADIUS packets so the old system sees the router's address. Example on the router, with the server
   at `10.99.0.2` and the old RADIUS at `10.214.0.1` behind `ISPBillingVPN`:

```
/ip firewall nat add chain=srcnat src-address=10.99.0.2 dst-address=10.214.0.1 protocol=udp dst-port=1812,1813 out-interface=ISPBillingVPN action=masquerade comment="Portal fallback to billing RADIUS"
```

2. **Turn the fallback on** (on the server). It asks for the old RADIUS address, ports and the secret it expects from
   your routers (the one in the router's current `/radius` entry), and optionally the NAS-IP-Address it knows your
   router by:

```bash
cd /opt/isp-portal && bash deploy/radius/set-fallback.sh
```

3. **Test it before touching a router** with a customer that is only in the old system: `radtest <user> <password>
   127.0.0.1 0 testing123` inside the FreeRADIUS container must return Access-Accept, and a wrong password
   Access-Reject.
4. **Point the router at the portal**: add the portal's RADIUS entry *before* the old one, so the old one stays as a
   backup if the portal is unreachable. Add the router in **Routers (NAS)** and restart FreeRADIUS.
5. Move customers over (import, or **Move to this portal** on their ONT). When nobody is left on the old system:
   `bash deploy/radius/set-fallback.sh --off`.

### Routers at other sites: WireGuard tunnel

Branch MikroTiks that can't reach the server directly connect to it through WireGuard (RouterOS 7.1 or newer). Each
one gets a fixed tunnel address, for example `10.88.0.2`, and uses it for RADIUS. The portal reaches the router's
API and CoA through the tunnel. Branch routers need no public IP; only the server's UDP port must be reachable.

1. Install WireGuard and let the portal keep its config up to date:

```bash
sudo apt install -y wireguard
sudo install -d -o isp -g isp -m 700 /var/lib/isp-portal/wireguard
echo 'WIREGUARD_CONFIG_PATH=/var/lib/isp-portal/wireguard/wg-isp.conf' | sudo tee -a /opt/isp-portal/apps/api/.env
sudo cp /opt/isp-portal/deploy/raspberry-pi/systemd/wg-isp-sync.* /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now wg-isp-sync.path wg-quick@wg-isp
sudo systemctl restart isp-api
sudo ufw allow 51820/udp
sudo ufw allow in on wg-isp to any port 1812:1813 proto udp
```

   If the server is behind your own router, forward UDP 51820 to it. (`wg-quick@wg-isp` fails until step 2 writes
   the config; that is expected.)
2. In the admin, open **Routers (NAS)** and scroll to **WireGuard VPN server**. Enter the server's public host name or
   IP and save. This creates the server key and writes `wg-isp.conf`; `wg-isp-sync` copies it to `/etc/wireguard`
   and starts the tunnel.
3. Add each branch router with **Add router → WireGuard tunnel**. The NAS IP is assigned for you. Its **VPN tunnel**
   steps open; copy the script into the MikroTik terminal. It builds the tunnel, the RADIUS entry and a limited
   `isp-portal` API user.
4. Press **Check tunnel**, then restart FreeRADIUS (command above) so it accepts the new address.

To move a router you already added directly onto the tunnel, open its **VPN tunnel**, press **Set up WireGuard
tunnel**, paste the tunnel script, **Check tunnel**, then **Use the tunnel address** and paste the RADIUS commands it
shows. Customers keep logging in on the old address until that last step.

Without `WIREGUARD_CONFIG_PATH`, the **Server config** button shows the file and the commands to apply it by hand.
Copy it again each time you add or remove a tunnel.

## 12. Connect GenieACS in the portal

**ONT devices (ACS) → Settings**

1. **NBI URL:** `http://127.0.0.1:7557` if GenieACS is on this server, or `http://<genieacs-server>:7557`. Add a
   username and password only if you turned on NBI authentication. Press **Test connection**.
2. **Auto-sync every:** 5 minutes.
3. **Online if informed within:** match your ONTs' periodic inform interval. Use 5 minutes if they inform every 300 s;
   if they inform every 30–60 minutes, set 60, or nearly every ONT shows as offline.
4. **Offline alert after:** 2 hours. This drives the customer "router offline" notices.
5. **Save**, then press **Sync now** at the top.

Then check these tabs:
- **Vendor profiles:**
  - Open one real ONT of each model (EG8021V5, EG8145V5, ZTE F670L, Nokia G-140W-C…).
  - In its **TR-069 parameter tree**, check that the RX power, Wi-Fi, PPPoE, VLAN (`X_HW_VLAN`) and service-list
    paths in the profile exist on that firmware. Fix the profile if one differs.
  - Press **Reinstall GenieACS provision** once.
- **Overview:** the last-contact breakdown and signal health. Click any number to see those ONTs.
- **Faults:** retry or clear stuck tasks.
- **Provisioning:** auto-configure new ONTs. Use a template, or a preset and provision of your own.
- **Firmware:** upload `.bin` files. Upgrade from the ONTs tab (tick the boxes, then **Upgrade**).

ONTs are linked to customers automatically by their PPPoE username, or by the serial number the OLT registered for
that customer. Use **Bulk link** for the rest.

## 13. Add your Huawei OLTs

**OLT devices → Add:**

1. Name, model (MA5608T / MA5683T / MA5800 / EA5800), management IP and SSH port.
2. **Reach it through a MikroTik** if the OLT is only reachable from inside your network, the usual setup. Pick the
   router and give an SSH login on that MikroTik. The portal then hops through it.
3. **Credentials:** an OLT user with permission to add ONTs and service ports.
4. **Fetch host key** and confirm the fingerprint, so the portal will only ever talk to this OLT.
5. **Poll now:**
   - Registered ONTs, unregistered ONTs (autofind) and service ports load.
   - The OLT then polls every 5 minutes.

Then use **OLT provisioning**:
- **Registrations:** pick an autofind ONT, a customer, the line and service profiles, and the VLAN.
- **Preview:** shows the exact commands. **Run** sends them.
- Every command and the OLT's reply is kept in **Actions**.

## 14. Network status and IP management

- **Network status:**
  - Routers and OLTs are pinged every minute by themselves.
  - Add other devices (core switches, towers, servers) with **Add device**.
  - A device is called down after 3 missed pings. Staff and Telegram are alerted, and it shows in **History**.
- **IP management:**
  - Add each network with its role, gateway and VLAN.
  - Usage counts customer static IPs, routers, OLTs and your reservations.
  - Networks over 80 % full are flagged.

## 15. Draw the fibre map

**Network → Fibre map.** The map uses OpenStreetMap, so staff browsers need internet access.

1. **Add point:** click the map where your **POP**, **OLT**, poles, **joint closures**, **splitters** (1:2–1:64)
   and **distribution boxes (FDB/FAT)** are.
   - Set **Fed from** to its upstream point, plus the port on it. A straight cable is drawn automatically.
   - For a splitter right after the OLT, choose the OLT and the **PON port** (for example `0/1/3`).
2. **Draw cable:**
   - Click the start point, then the road bends, then the end point. The length is measured along the bends.
   - Choose the core count. Right-click a cable to delete it.
3. **Put customers on the map**, using whichever is easiest:
   - **When creating or editing a customer:** in *Location on the fibre map*, click the house on the map, use the
     phone's GPS, or paste a Google Maps link. Then choose their box and port; the nearest boxes are listed first.
   - **Excel import:** fill the **Latitude** and **Longitude** columns.
   - **On the map:** use **Not on map** to list unplaced customers, pick one, and click their house.
   - **On site:** the technician presses **Save house pin** in the field app.
4. **Search** by username, name, phone or box. Enter jumps straight to the customer.
5. **Click a box or splitter** to see:
   - its free and used ports
   - the path back to the OLT
   - every customer who would lose service if it failed, with a button to SMS them all

**Mass outage detection** runs every minute. When many customers drop together on one router, PON port or box, it:
- opens an incident on the dashboard
- alerts Telegram
- marks the spot on the map with a red circle and banner

It closes the incident when most of them are back.

## 16. Telegram bots for the NOC

1. In Telegram, talk to **@BotFather** → `/newbot` and copy the token. You can make several bots, for example one
   for billing and one for the NOC.
2. Create your staff groups. Add the bot to each one, and send any message in the group.
3. Get the group's **chat ID**. Add **@RawDataBot** for a moment and read `chat.id` (like `-1001234567890`). For forum
   topics, also note the topic ID.
4. In the admin, open **Notifications → Telegram bots**:
   - **Add bot:** paste the token. It's checked with Telegram and stored encrypted.
   - **Test connection** with the chat ID. A test message should appear in the group.
   - **What goes where:** for each task, pick the bot and chat (and topic), set the daily time, and switch it on:
     - expiring users
     - due / unpaid users
     - amount collected
     - weak ONT signal (with its dBm threshold)
     - router / NAS / network alerts (these include outages and system health)
     - ACS faults
     - support tickets
   - Press **Send now** to try each one.
5. Staff can type these commands in the group, and the bot answers there: `/expiring`, `/due`, `/collected`,
   `/powerhigh`, `/faults`, `/tickets`, `/help`.

With a public HTTPS `PUBLIC_API_URL`, Telegram delivers commands by webhook. Without one, the server fetches them
itself (polling), which also works behind CGNAT. The bot list shows which is in use.

## 17. Staff, roles and the technician app

- **Branches:** add them if you have more than one office. Staff in a branch see only its customers.
- **Roles:** the built-in roles are:
  - **Super admin**
  - **Billing**
  - **Technician:** network, devices, tickets and inventory
  - **Support**
  - **Reseller**

  Make custom roles if you need others.
- **Staff → Add:** name, e-mail, role and a password, which they change on first sign-in. Require 2FA for admins in
  **Settings → Two-factor**.
- **Technicians** sign in to the **ISP Field** app with the same e-mail and password. In the app they:
  - see the jobs given to them and the open pool
  - accept, start and complete jobs (remarks required), and every step records GPS
  - call the customer and navigate with Google Maps
  - take photos and the customer's signature
  - save the house pin
  - scan the ONT serial: it comes out of stock and is linked to the customer in ONT devices

  The field app also works in any phone browser at `https://admin.yourisp.com.np/field`.
- Supervisors assign jobs in **Tickets** and **New connections**, and see times, GPS and remarks in **Staff work
  report**.

## 18. Build the Android apps (APK)

There are two apps. Both are thin Android shells that open your live portal, so portal updates reach phones without
a new APK.

| App | For | Opens | Sign-in |
|---|---|---|---|
| **My Internet** (`np.isp.myinternet`) | home customers | `https://portal.yourisp.com.np` | PPPoE username + portal password |
| **ISP Field** (`np.isp.field`) | technicians | `https://admin.yourisp.com.np/field` | staff e-mail + password |

### Build them (PC: Mac or Linux)

1. Install **Node.js 22+** and **JDK 21** (for example Temurin). Check with `java -version`.
2. Install the **Android command-line tools** from developer.android.com/studio#command-tools and unzip them into
   `~/Android/Sdk/cmdline-tools/latest` (Linux) or `~/Library/Android/sdk/cmdline-tools/latest` (Mac).
3. Accept the Android SDK licence and install the platform:

   ```bash
   export ANDROID_HOME=~/Android/Sdk      # Mac: ~/Library/Android/sdk
   $ANDROID_HOME/cmdline-tools/latest/bin/sdkmanager --licenses
   $ANDROID_HOME/cmdline-tools/latest/bin/sdkmanager "platform-tools" "platforms;android-36" "build-tools;35.0.0"
   ```

4. Before your first release, change the names and package IDs to your brand. They can't change after customers
   install the app.
5. Build both apps:

   ```bash
   cd isp-portal/mobile
   npm ci
   CUSTOMER_URL=https://portal.yourisp.com.np \
   FIELD_URL=https://admin.yourisp.com.np/field \
   CUSTOMER_APP_NAME="Your ISP" CUSTOMER_APP_ID=np.com.yourisp.app \
   FIELD_APP_NAME="Your ISP Field" FIELD_APP_ID=np.com.yourisp.field \
   APP_VERSION=1.0.0 APP_VERSION_CODE=1 \
   node build.mjs
   ```

   The signed APKs land in `mobile/dist/`.
6. **Back up `mobile/keystore/` now**: copy it to two safe places and keep it out of git. Android refuses to install
   an update signed with a different key, so losing this folder means every user must uninstall and reinstall.

### Give the apps out

- Put the customer APK on your website (for example `https://portal.yourisp.com.np/app.apk`), print a QR code to it
  on the installation sheet, or send it on WhatsApp or Viber.
- On the phone: open the file → allow *Install unknown apps* for the browser or file manager → **Install**.
- Technicians install **ISP Field** the same way.
- For Google Play, publish an **App Bundle** instead. That needs a Play Console account and a privacy policy.

### New versions

You only need a new APK when the app's name, icon, permissions or server address changes. Raise
`APP_VERSION_CODE` by one each time, so phones accept the update. Everything else updates with the portal itself.

## 19. Bring customers in

1. **Customers → Import:**
   - Download the Excel template, or upload a MikroTik `/ppp secret export` from your old system.
   - Check the preview: errors, swapped coordinates and duplicate usernames are flagged.
   - Then import.
2. Or add customers one by one, with their **location** and **box/port**, as in step 15.
3. **Portal passwords:** customers set their own with **Get a code by SMS** on the My Internet sign-in screen. You can
   also text everyone the link: **Settings → General → SMS the link to customers without a password**.
4. Link the ONTs: this is automatic by PPPoE username or OLT serial. Use **ONT devices → Bulk link** for the rest.
5. Check a few customers with **Why is it not working?** on their page. It checks the account, RADIUS, session, ONT
   signal, OLT, router, outages and the fibre box in one go.

## 20. Backups

```bash
sudo cp /opt/isp-portal/deploy/raspberry-pi/backup.sh /usr/local/bin/isp-backup && sudo chmod 700 /usr/local/bin/isp-backup
echo '30 2 * * * root /usr/local/bin/isp-backup' | sudo tee /etc/cron.d/isp-backup
sudo /usr/local/bin/isp-backup      # run it once now
ls -lh /var/backups/isp-portal
```

Each night it saves:
- the database
- GenieACS
- `apps/api/.env`, which holds `APP_ENCRYPTION_KEY`
- the field-app photos and signatures

It keeps 14 days. **System health** shows when the newest backup was made.

**Copy the folder off the server every day**, to a USB disk, another server or cloud storage. One SSD failure
otherwise loses everything. Store it encrypted, because it contains the `.env`.

**Practise a restore once** before you go live, on a spare machine:

```bash
cd /opt/isp-portal/deploy/raspberry-pi && source .env
gunzip -c isp-YYYYMMDD-HHMM.sql.gz | docker compose --env-file .env exec -T mariadb mariadb -uroot -p"$DB_ROOT_PASSWORD" isp
tar -C /opt/isp-portal/apps/api/uploads -xzf uploads-YYYYMMDD-HHMM.tar.gz
```

## 21. Monitoring and alerts

- **System health** (admin menu): database speed and time zone, RADIUS activity, GenieACS, routers, OLTs, background
  jobs, SMS, Telegram, disk space and backups. It is checked every 5 minutes, and anything that breaks or recovers is
  posted once to the Telegram network-alerts group.
- **Dashboard → Incidents:** outages that were detected automatically, LibreNMS or Zabbix alerts, and manual
  incidents.
- **Network status:** every device's ping, and its down and up history.
- **Reports:** collections, outstanding by age, did not renew, **top data users**, staff work.
- **Server checks:**

| Check | Command or place | Expected |
|---|---|---|
| API | `curl -s http://127.0.0.1:3000/api/health` | `"status":"ok"`, `"databaseUtc":true` |
| Services | `systemctl status isp-api genieacs@cwmp nginx` and `docker compose ps` | all active / running |
| RADIUS | `radtest …` (step 11) | `Access-Accept` |
| Everything | Admin → **System health** | green, or deliberately off |
| Temperature (Pi) | `cat /sys/class/thermal/thermal_zone0/temp` | below 75000 (75 °C) |
| Disk | `df -h /` | under 80 % used |

## 22. Updating to a new version

```bash
cd /opt/isp-portal
sudo /usr/local/bin/isp-backup
git pull                              # or rsync the new code (step 5)
npm ci && npm run build
npm run prisma:deploy -w @isp/api     # applies database changes
sudo systemctl restart isp-api
docker compose -f deploy/raspberry-pi/docker-compose.yml --env-file deploy/raspberry-pi/.env up -d --build   # only if deploy/ changed
```

nginx serves the new admin and portal files straight away; staff may need to reload the page. The phone apps pick
up the change by themselves.

## 23. Go-live checklist

**A week before**
- [ ] HTTPS works on both names. **System health** is all green, or deliberately off.
- [ ] Two-factor is on for every admin. `SEED_ADMIN_PASSWORD` is empty in `.env`.
- [ ] `APP_ENCRYPTION_KEY`, `deploy/raspberry-pi/.env` and `mobile/keystore/` are backed up off the server.
- [ ] The nightly backup runs, a copy goes off-site, and you have done one practice restore.
- [ ] Every router is added, its setup script is applied, `radtest` works, and its API check is green.
- [ ] One real customer of each plan can connect, gets the right speed, and shows in Active sessions.
- [ ] GenieACS is connected. One ONT per model has been checked: RX power, Wi-Fi change, PPPoE/VLAN change.
- [ ] OLTs are added, polled, and one test ONT has been registered from **OLT provisioning**.
- [ ] SMS **Send test** works. Templates and quiet hours are set.
- [ ] Telegram bots are added and each task has had **Send now** tried.
- [ ] The fibre map has your POP, OLTs, splitters and boxes.
- [ ] Staff accounts and roles are made. Technicians have installed **ISP Field** and done one test job (photo,
      signature, house pin, ONT scan).
- [ ] The **My Internet** APK is built with your real URL, name and icon, and installed on a test phone.

**Launch day**
- [ ] Import the customers, then check the preview counts against your old system.
- [ ] Spot-check 10 customers: expiry, plan, balance, and the troubleshooter on their page.
- [ ] Switch your routers' RADIUS over during a quiet hour. Watch **RADIUS logins** for rejects, and fix them with the
      troubleshooter's hints.
- [ ] Text customers the portal and app link.
- [ ] Keep the old system read-only for a month, for reference.

**First week**
- [ ] Each morning, check System health, Incidents, Faults, and the Telegram digests.
- [ ] Check that auto-renewal, expiry, reminders and suspensions happen on the right days.
- [ ] Ask technicians what is slow or missing in the field app.

## 24. Daily and weekly routine

| When | What |
|---|---|
| Every morning | **System health**; overnight **Incidents**; **Notifications → To send** (SMS waiting for approval); Telegram collection and expiry digests |
| During the day | **Tickets** and **My jobs**; **Promises to pay**; **Why is it not working?** for every complaint before sending a technician |
| Weekly | **ONT devices → Overview** (weak-signal list, then plan visits); **ACS Faults**; **IP management** (networks near full); **Top data users**; **Outstanding by age** |
| Monthly | Monthly report e-mail; check the off-site backups really exist; **Staff work report**; clean up the fibre map |

## 25. Troubleshooting

### `databaseUtc: false` or session times off by 5:45

MariaDB isn't running in UTC. Check that `--default-time-zone=+00:00` is in `docker-compose.yml`, then:

```bash
docker compose up -d --force-recreate mariadb
```

### A router's logins are rejected and RADIUS logins shows nothing

FreeRADIUS doesn't know the router yet. Restart it after adding the router, and check that the NAS IP matches the
router's real source address:

```bash
docker compose logs -f freeradius
```

### One customer can't connect

Open the customer and press **Why is it not working?**. It names the most likely cause: expired or suspended, wrong
PPPoE password, MAC lock, weak fibre signal, ONT offline, router down, or a box outage. It also says what to do.

### "Can't reach GenieACS"

Check `systemctl status genieacs@nbi` and `curl http://127.0.0.1:7557/devices`, and that MongoDB is running
(`docker compose ps`). For a GenieACS on another server, the portal needs its **NBI port 7557** reachable, not 7547.

### Most ONTs show "offline" although customers are online

The **Online if informed within** window is shorter than your ONTs' inform interval. Raise it in **ONT devices →
Settings**.

### OLT says "host key mismatch"

The OLT's SSH key changed, after a reset or a replacement. Check that it really is your OLT, then **Fetch host key**
again on the OLT page.

### Live speed or Traffic says "no API login"

Enter the router's API user and password under **Routers (NAS) → Edit** (step 11.3).

### Telegram bot doesn't answer commands

- Check **Notifications → Telegram bots**: the bot must be on.
- The group's chat ID must be set on at least one task for that bot.
- The bot list shows *Webhook* or *Polling*. For polling, `JOBS_ENABLED=1` is needed.
- See **Last 50 messages** for "ignored" commands.

### Field app: GPS or the barcode scanner does nothing

They only work over **HTTPS**. Rebuild the APK with the `https://` address (step 18) and allow location and camera for
the app on the phone.

### Field app: photo upload fails with "413"

nginx's upload limit is too low. The config sets `client_max_body_size 12m`; reload nginx after updating it.

### Customer can't sign in to My Internet

- The username is their **PPPoE username**.
- The password is the **portal password**, not the PPPoE password.
- They can set one with **Get a code by SMS**; this needs the SMS gateway and a phone number on their account.
- Staff can also set it on the customer page under **Passwords → Portal password**.

### Staff keep getting signed out

- Use the site through `https://`.
- Don't share one login between two browsers at once: the second refresh signs out the first, as a safety measure.

### MongoDB stops with "Illegal instruction" (Pi)

The Pi 4 needs **mongo:4.4**, which `docker-compose.yml` already uses. Don't upgrade that image on a Pi.

### The SSD is slow or the Pi freezes under disk load

Some JMicron USB-SATA adapters misbehave with UAS.
1. Find the adapter's ID with `lsusb`, for example `152d:0578`.
2. Add `usb-storage.quirks=152d:0578:u` to the start of `/boot/firmware/cmdline.txt`.
3. Reboot.

### The build runs out of memory

Check that swap is on (`swapon --show`), then run `npm run build` again.
