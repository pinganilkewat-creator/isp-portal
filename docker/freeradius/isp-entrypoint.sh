#!/bin/sh
# Writes the "fallback RADIUS" settings, then starts FreeRADIUS as the official image does.
#
# Fallback: logins for usernames the portal doesn't have are passed to another RADIUS server (e.g. the billing
# system you are moving away from), and so are their accounting updates. Customers the portal knows are answered
# here. Off unless RADIUS_FALLBACK_HOST and RADIUS_FALLBACK_SECRET are set (see deploy/radius/set-fallback.sh).
#
#   RADIUS_FALLBACK_HOST      address of the other RADIUS server
#   RADIUS_FALLBACK_SECRET    the shared secret that server expects
#   RADIUS_FALLBACK_AUTH_PORT default 1812
#   RADIUS_FALLBACK_ACCT_PORT default 1813
#   RADIUS_FALLBACK_NAS_IP    optional: NAS-IP-Address to present to it (the address it knows your router by)
set -e

POLICY=/etc/raddb/policy.d/isp_fallback
PROXY=/etc/raddb/proxy.conf
[ -f "$PROXY.orig" ] || cp "$PROXY" "$PROXY.orig"
cp "$PROXY.orig" "$PROXY"

if [ -n "${RADIUS_FALLBACK_HOST:-}" ] && [ -n "${RADIUS_FALLBACK_SECRET:-}" ]; then
  case "$RADIUS_FALLBACK_SECRET" in *'"'*|*'\'*) echo "RADIUS_FALLBACK_SECRET must not contain quotes or backslashes" >&2; exit 1 ;; esac
  case "$RADIUS_FALLBACK_HOST" in *[!A-Za-z0-9.:-]*) echo "RADIUS_FALLBACK_HOST must be an address or host name" >&2; exit 1 ;; esac
  cat >> "$PROXY" <<EOF

# ── Added by isp-entrypoint.sh: fallback to the previous RADIUS ──
home_server isp_fallback_auth {
	type = auth
	ipaddr = ${RADIUS_FALLBACK_HOST}
	port = ${RADIUS_FALLBACK_AUTH_PORT:-1812}
	secret = "${RADIUS_FALLBACK_SECRET}"
	require_message_authenticator = auto
	response_window = 5
	zombie_period = 20
	revive_interval = 30
	status_check = none
}
home_server isp_fallback_acct {
	type = acct
	ipaddr = ${RADIUS_FALLBACK_HOST}
	port = ${RADIUS_FALLBACK_ACCT_PORT:-1813}
	secret = "${RADIUS_FALLBACK_SECRET}"
	response_window = 5
	zombie_period = 20
	revive_interval = 30
	status_check = none
}
home_server_pool isp_fallback_auth_pool {
	type = fail-over
	home_server = isp_fallback_auth
}
home_server_pool isp_fallback_acct_pool {
	type = fail-over
	home_server = isp_fallback_acct
}
realm isp_fallback {
	auth_pool = isp_fallback_auth_pool
	acct_pool = isp_fallback_acct_pool
	nostrip
}
EOF
  NAS_LINE="noop"
  if [ -n "${RADIUS_FALLBACK_NAS_IP:-}" ]; then
    case "$RADIUS_FALLBACK_NAS_IP" in *[!0-9.]*) echo "RADIUS_FALLBACK_NAS_IP must be an IPv4 address" >&2; exit 1 ;; esac
    NAS_LINE="update proxy-request { &NAS-IP-Address := ${RADIUS_FALLBACK_NAS_IP} }"
  fi
  cat > "$POLICY" <<EOF
# Written by isp-entrypoint.sh: fallback ON (${RADIUS_FALLBACK_HOST})
isp_fallback_auth {
	update control { &Proxy-To-Realm := "isp_fallback" }
}
isp_fallback_acct {
	if ("%{sql:SELECT COUNT(*) FROM radcheck WHERE username = '%{User-Name}'}" == 0) {
		update control { &Proxy-To-Realm := "isp_fallback" }
	}
}
isp_fallback_preproxy {
	if (&control:Proxy-To-Realm == "isp_fallback") {
		${NAS_LINE}
	}
}
EOF
  echo "isp-entrypoint: fallback RADIUS ON -> ${RADIUS_FALLBACK_HOST}:${RADIUS_FALLBACK_AUTH_PORT:-1812} (unknown usernames only)"
else
  cat > "$POLICY" <<'EOF'
# Written by isp-entrypoint.sh: fallback OFF (unknown usernames are rejected)
isp_fallback_auth {
	noop
}
isp_fallback_acct {
	noop
}
isp_fallback_preproxy {
	noop
}
EOF
  echo "isp-entrypoint: fallback RADIUS off"
fi

exec /docker-entrypoint.sh "$@"
