# ISP Billing & Network Management Portal

Monorepo (npm workspaces):

| Path | What |
|---|---|
| `apps/api` | NestJS + Prisma API (MariaDB). Auth, roles, 2FA, audit log, settings. |
| `apps/admin` | React + Vite admin dashboard (port 5173) |
| `apps/portal` | React + Vite customer portal, installable PWA (port 5174): home, Wi-Fi, support, account (no billing screens) |
| `packages/shared` | Types, roles/permissions, optical-status logic (used by API and both apps) |
| `packages/ui` | Shared React pieces: API client, auth, theme, badges |

## Build phases

1. **Foundation** ✅ monorepo, schema (app + FreeRADIUS tables), staff and customer login, 2FA, roles, audit log, theme, optical thresholds
2. **Network core** ✅ routers (NAS), plans, customers with PPPoE/hotspot provisioning, active sessions, CoA disconnect and speed change
   with RouterOS API fallback, DHCP option 43 helper, IP pools and static IPs, expiry and FUP jobs, usage graphs
3. **Billing** ✅ prepaid renewals, invoices and receipts (printable), cash/bank payments, eSewa and Khalti with
   server-side verification, recharge cards, auto-renew and reconnect on payment, resellers with prepaid wallets
4. **ONTs (GenieACS)** ✅ device sync and auto-linking, vendor profiles, Rx power history and alerts, remote tasks, parameter
   browser, firmware campaigns, provisioning templates; customer Wi-Fi change, router restart, connected devices
5. **Operations** ✅ tickets with technician assignment and SLA due times (also from the customer portal), new-connection
   jobs through to activation, inventory with serial tracking, SMS alerts (Sparrow or Aakash), staff alert digest,
   LibreNMS/Zabbix webhook with outage SMS, reports with CSV export
6. **Follow-up and control** ✅ branches and branch-scoped staff, custom roles, plan codes and availability, credit
   recharge, overdue invoices, payment follow-up (did not renew, promises to pay, renewal requests, outstanding by age,
   collections forecast), business reports with monthly targets in Nepali or English months, RADIUS login and session
   logs, a searchable audit log, and a new dashboard
7. **Settings and money control** ✅ settings hub, automation rules, staff alert contacts, portal sign-in by SMS code,
   portal invite SMS, backup download, required two-factor rules, signed webhooks, read-only API keys, branding,
   integration check, and Wallet & Recharge (ISP/branch/reseller/staff wallets, transfers, approvals, daily close)

## Run it locally

Requires Node 22+ and Docker.

```bash
npm install
cp apps/api/.env.example apps/api/.env   # then set JWT_ACCESS_SECRET and APP_ENCRYPTION_KEY
docker compose up -d                     # MariaDB + Redis
npm run prisma:deploy -w @isp/api        # applies prisma/migrations (all tables, including FreeRADIUS ones)
npm run db:seed                          # super admin + default thresholds + demo customer
docker compose --profile radius up -d    # optional: FreeRADIUS on 1812/1813 UDP
```

After schema changes, create a new migration with `npm run db:migrate -- --name <change>`.

Then, in three terminals:

```bash
npm run dev:api      # http://localhost:3000/api
npm run dev:admin    # http://localhost:5173  (sign in with SEED_ADMIN_EMAIL / SEED_ADMIN_PASSWORD)
npm run dev:portal   # http://localhost:5174  (demo.customer / SEED_DEMO_CUSTOMER_PASSWORD)
```

Other commands: `npm test` (optical-status tests), `npm run typecheck`, `npm run build`.

## Production install (Raspberry Pi 4)

[deploy/raspberry-pi/INSTALL.md](deploy/raspberry-pi/INSTALL.md) installs everything on one Raspberry Pi 4 (8 GB,
SSD) running Ubuntu Server LTS:
- MariaDB, FreeRADIUS and MongoDB in Docker
- the API and GenieACS under systemd
- nginx with HTTPS, firewall and nightly backups

The files it uses are in the same folder.

## Connecting MikroTik routers

1. Add the router under **Routers (NAS)** with its NAS IP and a RADIUS secret, then **restart FreeRADIUS**
   (it loads routers from the `nas` table only at startup).
2. Open **Setup script** for that router and paste it into the router terminal. It enables RADIUS for PPPoE and
   hotspot, accounting with 5-minute interim updates, and `/radius incoming` (CoA, port 3799).
3. Optional: give the portal an API login (port 8728, or 8729 with TLS) so it can test the router, list live users,
   and disconnect users when a RADIUS disconnect is refused.
4. Create **IP pools** (dynamic pools must match `/ip pool` names) and **Plans**, then add customers.

How changes reach live sessions:

| Change | What happens |
|---|---|
| Plan speed edited | CoA `Mikrotik-Rate-Limit` to every online customer on the plan; if refused, they are disconnected and reconnect at the new speed |
| Customer suspended / expired / closed | `Auth-Type := Reject` in radcheck, then disconnect |
| Username, static IP or MAC lock changed | Disconnect, so the next login picks it up |
| Data cap reached (checked every 10 min) | Customer moves to the plan's `_fup` RADIUS group, CoA to the FUP speed |

**MariaDB must run in UTC** (`default-time-zone = '+00:00'` in its config; `docker-compose.yml` already does this).
FreeRADIUS stores session times in the database's time zone and the API reads them as UTC, so on a server set to
Nepal time (+05:45) uptimes, stale sessions and usage would be off by 5h45m. The API logs a warning at startup and
`/api/health` reports `"databaseUtc": false` when this is wrong.

FreeRADIUS in Docker Desktop sees every router as the Docker gateway address. On a Linux server, use host
networking for the `freeradius` service (see the comment in `docker-compose.yml`).

## Billing

Prepaid. Money received (cash, bank, eSewa, Khalti, recharge card) goes into the customer's **credit**, which pays open
invoices oldest first. A paid **renewal invoice** moves the expiry date forward by the plan's validity:

- paid early, the new period starts when the current one ends (the data-cap cycle resets when it begins);
- paid after expiry, it starts immediately, the customer is unblocked in RADIUS and can reconnect at once.

Jobs: renewal invoices are created `renewalLeadDays` before expiry (paid straight away from credit if possible); pending
online payments are re-checked with the gateway every 2 minutes; expired customers are blocked every minute.

**Customer self-service billing is switched off.** The portal has no Bill screen, and the API does not register the
customer billing routes (`/portal/billing`, `/portal/payments/*`, `/portal/vouchers/redeem`) or the eSewa/Khalti return
URLs, so customers can't pay online or redeem recharge cards themselves. Staff record every payment and redeem cards
from the customer's page in the admin app, as cash, bank or other (record a transfer to your eSewa or Khalti wallet as
other, with a note). To turn
online payments back on, add `PortalBillingController` and `GatewayReturnController` to `controllers` in
`apps/api/src/billing/billing.module.ts` and restore the portal Bill screens. The rest of this section describes
that mode.

**Online payments** (when switched on) are never trusted from the browser redirect alone: eSewa callbacks must carry a valid HMAC signature
*and* the eSewa status API must report `COMPLETE` for the same amount; Khalti payments must look up as `Completed` for the
same amount in paisa. Mismatched amounts are marked failed and logged. Configure in `apps/api/.env`:

| Setting | Test | Live |
|---|---|---|
| `ESEWA_MODE` | `test` (uses eSewa's public `EPAYTEST` merchant) | `live` + `ESEWA_PRODUCT_CODE`, `ESEWA_SECRET_KEY` |
| `KHALTI_MODE` | `test` + `live_secret_key` from test-admin.khalti.com | `live` + key from admin.khalti.com |
| `PUBLIC_API_URL`, `PORTAL_URL` | `http://localhost:5174` | your public https addresses |

eSewa test login: eSewa ID `9711111111`, password `Nepal@123`, token `123456` (from eSewa's developer docs).
Khalti test login: `9800000001`, MPIN `1111`, OTP `987654` (from Khalti's docs).

**Resellers** (sub-franchises) get a prepaid wallet. A reseller login (Staff page, role *Reseller*) sees only its own
customers and can record cash only; each collection takes `amount × (100 − commission)%` from the wallet.

## ONTs and GenieACS

Set `GENIEACS_NBI_URL` (the NBI, default port 7557). Every 5 minutes the API copies device state from GenieACS and
links each ONT to the customer whose PPPoE username it reports; the rest can be linked in bulk (`serial,customer`).

**Vendor profiles** say where each brand keeps Rx power (and its unit), Wi-Fi, connected devices, PPPoE username and WAN IP.
Built-in: Huawei, ZTE, Nokia/Alcatel (TR-098) and generic TR-181. They are starting points: if an ONT shows no Rx power
or Wi-Fi, open it, find the path in the parameter browser, and add a profile for that model with a higher priority.

GenieACS only reads what it's asked for. The portal installs a provision and preset named `isp-portal-refresh` that
re-reads each profile's paths at most hourly on every ONT session; it is reinstalled when profiles change.

**WAN settings over TR-069.** On an ONT's page, *WAN: VLAN and PPPoE* changes the VLAN ID, PPPoE username and PPPoE
password of a WAN connection, or copies the linked customer's PPPoE login from their account in one step. The ONT drops
and reconnects its internet when these change, so the admin is asked to confirm. Passwords are never written to the
task history or audit log. The parameter paths come from the vendor profile (*PPPoE password* and *WAN VLAN ID*); a `*`
in them is filled from the chosen connection (for example `WANConnectionDevice.*` takes that connection's index). VLAN
paths differ by vendor and firmware: built-in starting points are Huawei `…WANPPPConnection.N.X_HW_VLAN`, ZTE
`…WANConnectionDevice.N.X_ZTE-COM_WANPONLinkConfig.VLANID`, Nokia `…WANConnectionDevice.N.X_CT-COM_WANGponLinkConfig.VLANIDMark`
and TR-181 `Device.Ethernet.VLANTermination.N.VLANID` (found through the PPP interface's `LowerLayers`). Check them
against a real ONT in the parameter browser before relying on them.

Tested against GenieACS 1.2.16 with simulated Huawei, ZTE, Nokia and TR-181 ONTs (genieacs-sim): sync, auto-link, Rx
conversion, Wi-Fi changes, reboot, connected devices, set parameter, provisioning templates and a firmware campaign.
Not yet tested on physical ONTs — check one of each model you run.

## Operations

**Tickets** get a number like `TKT-2026-000123` and a due time from their priority (urgent 4 h, high 12 h, normal 24 h,
low 72 h). Staff can add internal notes the customer never sees. A customer reply on a resolved ticket reopens it.
Each customer's page has a **Complaints & tickets** card. It shows the customer's whole history, newest first, with
All / Open / Resolved filters. Each entry shows how it came in (My Internet app, phone, walk-in), what the customer
first wrote, when it was reported and when it was resolved. Staff can log a new ticket for that customer from the card.
Tickets are never deleted, so the history stays for future reference.

**New connections** move from requested → surveyed → scheduled → installed → activated. "Create customer account" opens
the customer form prefilled from the job; saving it activates the job, and any ONT serials issued to the job move to
that customer.

**Inventory** tracks ONTs and routers by serial and cable/fittings by quantity. A serial issued to a customer shows the
matching ONT from GenieACS once it comes online. Items at or below their reorder level appear in the staff digest.

### SMS

Set these in `apps/api/.env` and restart the API:

| Variable | Sparrow SMS | Aakash SMS |
|---|---|---|
| `SMS_PROVIDER` | `sparrow` | `aakash` |
| `SMS_TOKEN` | your API token | your auth token |
| `SMS_FROM` | your approved sender ID | (not used) |

With `SMS_PROVIDER=log` (the default) messages are written to the SMS log in Settings but not sent. Wording, the
reminder lead time, quiet hours (Nepal time) and staff alert numbers are edited in **Settings → SMS alerts**. Every
message has a de-duplication key, so a reminder or receipt is never sent twice. Expiry reminders run every 30 minutes;
the staff digest (weak ONTs, open incidents, low stock) runs hourly and repeats an alert at most once a day.

### Monitoring webhook (LibreNMS / Zabbix)

Set `MONITORING_HOOK_TOKEN` to a long random string. Alerts are POSTed as JSON to
`https://<your-api>/api/hooks/monitoring/<token>`. An alert opens an incident; the recovery for the same `id` closes
it. If `host` matches a router's NAS IP, API host or name, the dashboard shows how many customers used that router in
the last 24 hours and lets staff send them an outage SMS.

LibreNMS: *Alerts → Alert transports → API*, method POST, the URL above, body:

```json
{ "source": "librenms", "id": "{{ $alert->id }}", "title": "{{ $alert->title }}", "host": "{{ $alert->hostname }}",
  "severity": "{{ $alert->severity }}", "state": "{{ $alert->state }}" }
```

Zabbix: *Alerts → Media types → Webhook*, with a script that POSTs:

```json
{ "source": "zabbix", "id": "{EVENT.ID}", "title": "{EVENT.NAME}", "host": "{HOST.IP}",
  "severity": "{EVENT.SEVERITY}", "value": "{EVENT.VALUE}" }
```

(`state`/`value` of `0` means recovered.) Staff can also report an outage by hand from the dashboard.

### Reports

**Reports** shows money collected (by day or month, by payment method, by reseller), new customers, renewals, lapsed
customers (expired in the period and not renewed), active customers and ARPU, unpaid invoices by age, and ticket
statistics. Dates follow `BUSINESS_TIME_ZONE` (Asia/Kathmandu). **Download CSV** exports the per-period table.

## Follow-up, branches and roles

**Branches** are offices or areas. A customer and a staff member can each belong to one; staff in a branch see only
that branch's customers (resellers stay limited to their own customers) and new customers they add go to their branch.
A reseller can sit under a branch. Reports split by branch and by reseller.

**Roles.** The five built-in roles stay as presets. Under **Roles** you can make your own: tick the permissions it
grants (they are grouped by area, can be compared with another role, and every change is kept in the role history),
then pick it for a person on the **Staff** page. Permissions are re-read on every request, so changes apply at once.

**Plans** have an optional short code and a "who can sell it" setting: everyone, ISP-level staff only, or ISP staff
plus chosen branches and resellers. "Move customers" moves everyone on a plan to another one (speeds update live).

**Credit recharge.** A customer whose package has ended can be given a few days of service before they pay (Billing
settings: usual grace 3 days, at most 7). Their renewal invoice stays unpaid; when it is paid the grace days come off
the new period, and if it isn't paid the line simply expires again. Manual invoices fall due after "invoice due days"
and show as **Overdue** once unpaid past that.

**Payment follow-up** (Reports):

- *Did not renew*: lines whose package ended in the last 7 to 90 days and haven't renewed, with the value lost, the
  last contact and promise, a "send reminder" SMS, and an optional SMS the day before a promised date.
- *Renewal requests*: customers who tapped **Ask to renew** in the portal (shown when the plan has ended or ends within
  7 days). Staff schedule a call or close it; it closes by itself once the line is renewed.
- *Outstanding by age*: unpaid invoices in age buckets, by branch and reseller, with contact logging.
- *Collections forecast*: money due from packages ending soon, marked likely, uncertain or at risk from each customer's
  history, by week.

A **contact** (call, SMS or visit) can record a promise to pay by a date. It counts as kept when the customer pays
after promising and broken when the date passes without a payment.

**Business reports**: branch and reseller revenue (collected, renewals, new and lost customers, reseller commission),
staff activity (payments taken, credit given, contacts, promises kept or broken, requests handled), manual money
changes (credit, voids, manual invoices, wallet changes and expiry dates set by hand, per person per day) and upgrade
suggestions (customers using far more than others on their plan, or near their data cap, with an SMS offer). Monthly
**targets** can be set for the whole ISP, each branch, reseller and staff member. Months can be Nepali (BS, e.g.
Mangsir 2083) or English (AD); BS months come from the `nepali-date-converter` package.

**RADIUS logs.** *RADIUS logins* lists every login attempt with a plain reason: FreeRADIUS sends the portal's own
reason (account expired, suspended, no plan) as Reply-Message, and the rest are worked out (unknown username, wrong
password, router not allowed by MAC lock, already online). This needs the portal's post-auth query, which the Docker
image installs (`docker/freeradius/raddb/postauth-query.conf`); it records NAS, router MAC and reason, and never stores
the password that was tried. A router rejected 20+ times in an hour is noted in the audit log. *Session log* browses
RADIUS accounting.

## Settings hub

**Settings** groups everything an ISP sets up: General, Billing configuration, Automation, Two-factor, Staff alerts, SMS
messages, Webhooks, API keys, Integration check, Optical thresholds and Branding (Branches, Staff, Roles and Plans link
to their own pages).

- **Automation**: remind N days before a package ends, remind N days after it ended, and expire ended lines every
  minute. Each rule shows how many lines it would act on now; turning expiry off keeps ended lines Active.
- **Staff alerts**: named alert numbers (up to 10), switches for router down/up (routers with an API login are checked
  every 5 minutes; a flapping router sends one message per hour), ONTs silent, weak ONTs, incidents, low stock and low
  wallet balance, and a daily SMS limit (alerts over it are recorded as skipped).
- **General**: ISP details for invoices and SMS; "SMS the portal link to customers without a password" (once a month
  each). Customers set or reset their portal password themselves: **Get a code by SMS** on the portal sign-in page texts
  a 6-digit code (10 minutes, 5 tries, 3 codes an hour; the answer is the same for unknown usernames). Super admins can
  download a **backup** (JSON) after re-entering their password: customers with PPPoE passwords, plans, branches,
  resellers, invoices, payments, cards, routers, pools, staff without passwords, roles, settings, ONTs, tickets, stock.
  Staff password hashes, two-factor secrets and router/RADIUS secrets are never included. Back up MariaDB as well.
- **Two-factor**: require it for all staff or one role from a date. Before the date people see a reminder; from it,
  anyone without two-factor can only reach My security until they set it up, and nobody covered can turn it off.
- **Webhooks**: up to 10 HTTPS endpoints receive JSON for chosen events (customer created/changed/expired, payment,
  invoice, credit recharge, card redeemed, ticket, new connection, incident, router down/up, staff changed…). Each
  request has `X-Webhook-Signature: v1=<HMAC-SHA256 of "<X-Webhook-Timestamp>.<raw body>" with the endpoint secret>`,
  `X-Webhook-Event` and `X-Webhook-Id` (the same on retries). Failures are retried after 1 min, 5 min, 30 min, 2 h and
  6 h; the delivery log shows every attempt and can send again.
- **API keys**: read-only `/api/v1` (`/me`, `/customers`, `/invoices`, `/payments`, each with filters) with scopes, an
  optional IPv4 allow-list, a per-minute limit and an expiry. Only a SHA-256 of the key is stored; it is shown once.
  Errors are `{ "error": { "code", "message", "request_id" } }`.
- **Branding**: name, tab title, colour (must keep white text readable), logo, dark logo, icon, favicon, sign-in
  background, support contacts, sign-in headline/message/layout and the "Powered by" line, applied to both apps before
  sign-in. Images are checked by their content (PNG, JPEG, WebP; PNG or ICO favicon), never SVG. For your own web
  address, point DNS at the server, add it to your web server with a certificate, and set `PORTAL_URL`.
- **Integration check**: whether RADIUS/routers, GenieACS, SMS, online payments, monitoring, webhooks, API keys and
  two-factor are working, off, or need attention, and who can fix each problem.

## Wallet & Recharge

Every wallet has a balance, a credit limit (how far below zero it may go), an optional low-balance alert and a ledger.

- The **ISP main wallet** is the source of float; add money to it with "Add money".
- **Reseller** wallets are prepaid floats (reseller wallets from earlier phases were moved in with their balances, and
  the reseller's balance column is kept in step). A reseller collection takes the plan price less their commission.
- **Branch** wallets hold float to pass on.
- **Staff** wallets track cash: each cash payment a staff member records adds to what they must hand over (voiding it
  takes it off). The **daily close** records the cash counted against what was expected; another person approves it,
  the staff wallet goes back to zero and the counted cash goes into the ISP wallet.
- **Requests** (top-up, credit limit, daily close) wait in the approval queue; nobody can approve their own.
- The **report** shows, per wallet, payments collected, money in and out, reseller commission and cash closed.

## Security notes

- Access tokens (15 min) live in memory only; refresh tokens are httpOnly, `SameSite=Strict` cookies,
  stored hashed and rotated on every use. Reusing an old refresh token signs that account out everywhere.
- Every request re-reads the staff role and active flag, so disabling an account or changing a role applies at once.
- TOTP secrets are encrypted at rest (AES-256-GCM, `APP_ENCRYPTION_KEY`). Login endpoints are rate-limited (5/min/IP).
- Routes are **staff-only by default**; customer routes must opt in with `@Audience('customer')`.
- `docker/mariadb/init.sql` grants broad privileges for `prisma migrate dev`. Do not use it in production.

## Optical Rx power bands (defaults, editable in Settings)

| Status | Rule (dBm) |
|---|---|
| Too strong / overload | above -8.0 |
| Okay / Good | -8.0 to -24.0 |
| Needs maintenance | below -24.0, down to -26.0 |
| Low / Weak power | below -26.0 |
