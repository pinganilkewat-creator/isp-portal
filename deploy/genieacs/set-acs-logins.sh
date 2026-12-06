#!/usr/bin/env bash
# Sets the TR-069 logins in GenieACS's own settings (MongoDB "config" collection). Run it ON THE SERVER:
#
#   bash deploy/genieacs/set-acs-logins.sh          # asks for the logins (typing is hidden)
#   bash deploy/genieacs/set-acs-logins.sh --show   # which logins are set (never shows passwords)
#   bash deploy/genieacs/set-acs-logins.sh --off    # stop checking the ACS login (accept any ONT again)
#
# Two different logins, matching the ONT's TR-069 profile on the OLT:
#   ACS login (acs-username / acs-password): what ONTs send when they call GenieACS on port 7547.
#       GenieACS rejects ONTs that send anything else. You can allow several (one per old portal).
#   CPE login (cpe-username / cpe-password): what GenieACS sends to an ONT's port 7547 to make it call in now
#       ("connection request"). With it, Wi-Fi, VLAN and reboot changes apply in seconds instead of at the
#       ONT's next periodic contact.
#
# The passwords go straight from your keyboard into MongoDB. They are not put in any file, log, git or command line.
set -euo pipefail

say()  { printf '\n\033[1;34m==> %s\033[0m\n' "$*"; }
die()  { printf '\033[1;31mXX %s\033[0m\n' "$*" >&2; exit 1; }

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
COMPOSE_FILE="$ROOT/deploy/raspberry-pi/docker-compose.yml"
COMPOSE_ENV="$ROOT/deploy/raspberry-pi/.env"
MODE="${1:-set}"

# ── How to reach GenieACS's MongoDB ──────────────────────────────────────
# MONGO_CMD overrides everything (a command that reads a script on stdin), e.g. for a GenieACS on another server:
#   MONGO_CMD='mongosh --quiet mongodb://10.0.0.20:27017/genieacs' bash deploy/genieacs/set-acs-logins.sh
mongo_run() {
  if [ -n "${MONGO_CMD:-}" ]; then
    bash -c "$MONGO_CMD"
  elif [ -f "$COMPOSE_FILE" ] && sudo docker compose -f "$COMPOSE_FILE" --env-file "$COMPOSE_ENV" ps -q mongodb 2>/dev/null | grep -q .; then
    sudo docker compose -f "$COMPOSE_FILE" --env-file "$COMPOSE_ENV" exec -T mongodb mongo genieacs --quiet
  elif command -v mongosh >/dev/null; then
    mongosh --quiet "mongodb://127.0.0.1:27017/genieacs"
  elif command -v mongo >/dev/null; then
    mongo --quiet "mongodb://127.0.0.1:27017/genieacs"
  else
    die "Can't find GenieACS's MongoDB. Start it (docker compose ... up -d mongodb) or set MONGO_CMD."
  fi
}

restart_cwmp() {
  if systemctl list-unit-files 'genieacs@.service' >/dev/null 2>&1 && systemctl is-active --quiet genieacs@cwmp; then
    sudo systemctl restart genieacs@cwmp && echo "Restarted genieacs@cwmp so it uses the new settings."
  else
    echo "Restart GenieACS's CWMP service yourself so it picks this up (it also reloads on its own within a minute)."
  fi
}

# JSON string literal (for the MongoDB script) of a value passed in the environment.
json_of() { V="$1" python3 -c 'import json,os;print(json.dumps(os.environ["V"]))'; }

# GenieACS expression string literal. Quotes and backslashes are refused rather than escaped, to stay unambiguous.
check_value() {
  local what="$1" v="$2"
  [ -n "$v" ] || die "$what is empty."
  [ "${#v}" -le 128 ] || die "$what is longer than 128 characters."
  case "$v" in *'"'*|*'\'*) die "$what contains \" or \\, which GenieACS settings can't hold. Choose another one on the OLT profile and here." ;; esac
  printf '%s' "$v" | LC_ALL=C grep -q '[[:cntrl:]]' && die "$what contains a control character."
  return 0
}

ask_secret() { # prompt -> value (asked twice)
  local a b
  read -rsp "$1: " a < /dev/tty; echo > /dev/tty
  read -rsp "Type it again: " b < /dev/tty; echo > /dev/tty
  [ "$a" = "$b" ] || die "The two entries don't match."
  printf '%s' "$a"
}

case "$MODE" in
  --show)
    say "TR-069 login settings in GenieACS"
    mongo_run <<'JS'
const has = (id) => !!db.config.findOne({ _id: id });
const acs = db.config.findOne({ _id: 'cwmp.auth' });
const n = acs ? (acs.value.match(/AUTH\(/g) || []).length : 0;
print('ACS login (ONTs calling GenieACS): ' + (acs ? 'checked, ' + n + ' allowed login' + (n === 1 ? '' : 's') : 'not checked (any ONT is accepted)'));
const cr = db.config.findOne({ _id: 'cwmp.connectionRequestAuth' });
print('CPE login (GenieACS waking ONTs):  ' + (cr ? 'set' : "GenieACS default (uses what each ONT reports, often an empty password)"));
JS
    exit 0 ;;
  --off)
    say "Turning off the ACS login check"
    mongo_run <<'JS'
db.config.deleteOne({ _id: 'cwmp.auth' });
print('ACS login check removed: GenieACS accepts any ONT again.');
JS
    restart_cwmp
    exit 0 ;;
  set) ;;
  *) die "Unknown option $MODE (use --show or --off, or nothing to set the logins)" ;;
esac

command -v python3 >/dev/null || die "python3 is needed (sudo apt install -y python3)."
echo "These must match the TR-069 profile on your OLT (acs-username/acs-password and cpe-username/cpe-password)."
echo "Typing is hidden. Nothing is saved anywhere except GenieACS's settings."

# ACS logins: one or more (ONTs set up by different portals may use different ones).
ACS_EXPR=""
COUNT=0
while :; do
  COUNT=$((COUNT + 1))
  echo
  read -rp "ACS username #$COUNT (what ONTs send to GenieACS; leave empty to $( [ "$COUNT" = 1 ] && echo 'not check it' || echo 'finish')): " AU < /dev/tty
  if [ -z "$AU" ]; then
    COUNT=$((COUNT - 1))
    break
  fi
  check_value "ACS username" "$AU"
  AP="$(ask_secret "ACS password for $AU")"
  check_value "ACS password" "$AP"
  PART="AUTH(\"$AU\", \"$AP\")"
  ACS_EXPR="${ACS_EXPR:+$ACS_EXPR OR }$PART"
  unset AP PART
  read -rp "Add another ACS login (for ONTs from another portal)? [y/N] " MORE < /dev/tty
  case "$MORE" in [yY]*) ;; *) break ;; esac
done

echo
read -rp "CPE username (what GenieACS sends to wake an ONT; leave empty to keep GenieACS's default): " CU < /dev/tty
CR_EXPR=""
if [ -n "$CU" ]; then
  check_value "CPE username" "$CU"
  CP="$(ask_secret "CPE password for $CU")"
  check_value "CPE password" "$CP"
  CR_EXPR="AUTH(\"$CU\", \"$CP\")"
  unset CP
fi

[ -n "$ACS_EXPR$CR_EXPR" ] || die "Nothing to change."

say "Saving to GenieACS"
{
  echo "const acs = $(json_of "$ACS_EXPR");"
  echo "const cr = $(json_of "$CR_EXPR");"
  cat <<'JS'
if (acs) db.config.updateOne({ _id: 'cwmp.auth' }, { $set: { value: acs } }, { upsert: true });
if (cr) db.config.updateOne({ _id: 'cwmp.connectionRequestAuth' }, { $set: { value: cr } }, { upsert: true });
print('ACS login check: ' + (acs ? 'on' : 'unchanged') + ' | CPE login: ' + (cr ? 'set' : 'unchanged'));
JS
} | mongo_run
unset ACS_EXPR CR_EXPR
restart_cwmp

cat <<EOF

Done. What to expect:
  - ONTs whose profile sends a different ACS login are now refused (GenieACS logs "Authentication failed").
    Check the ONT list in the portal after their next check-in; to undo: bash deploy/genieacs/set-acs-logins.sh --off
  - "Summon", Wi-Fi and WAN changes from the portal should now say DONE within seconds. If they still say
    "will apply at next contact", GenieACS can't reach the ONT's port 7547 on the management VLAN, or the CPE
    login differs from the ONT's profile.
EOF
