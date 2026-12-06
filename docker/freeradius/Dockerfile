# FreeRADIUS 3.2 reading users, plans and routers from the portal's MariaDB.
# The official image keeps its configuration in /etc/raddb.
FROM freeradius/freeradius-server:latest-3.2

COPY raddb/mods-available/sql /etc/raddb/mods-available/sql
COPY raddb/clients.conf /etc/raddb/clients.conf
COPY raddb/postauth-query.conf /tmp/postauth-query.conf

# Enable SQL, and turn on the "session" SQL check so a plan's Simultaneous-Use limit is enforced.
RUN ln -sf ../mods-available/sql /etc/raddb/mods-enabled/sql \
 && sed -i '/^session {/,/^}/ s/^#[[:space:]]*sql$/\tsql/' /etc/raddb/sites-available/default \
 && grep -A6 '^session {' /etc/raddb/sites-available/default \
 && Q=/etc/raddb/mods-config/sql/main/mysql/queries.conf \
 && sed -i '/^post-auth {/,/^}/d' $Q && cat /tmp/postauth-query.conf >> $Q && grep -q callingstationid $Q

# Optional fallback to another RADIUS for usernames the portal doesn't have (off by default; see isp-entrypoint.sh).
# Hooks: after the SQL lookup in authorize, at the end of preacct, in pre-proxy, and around SQL accounting
# (sessions of users passed to the other RADIUS are recorded there, not here).
COPY isp-entrypoint.sh /isp-entrypoint.sh
RUN chmod 755 /isp-entrypoint.sh \
 && printf 'isp_fallback_auth {\n\tnoop\n}\nisp_fallback_acct {\n\tnoop\n}\nisp_fallback_preproxy {\n\tnoop\n}\n' > /etc/raddb/policy.d/isp_fallback \
 && S=/etc/raddb/sites-available/default \
 && sed -i '/^authorize {/,/^}/ s/^\t-sql$/\t-sql\n\tif (notfound) {\n\t\tisp_fallback_auth\n\t}/' $S \
 && sed -i '/^preacct {/,/^}/ s/^}$/\tisp_fallback_acct\n}/' $S \
 && sed -i '/^pre-proxy {/,/^}/ s/^}$/\tisp_fallback_preproxy\n}/' $S \
 && sed -i '/^accounting {/,/^}/ s/^\t-sql$/\tif (!\&control:Proxy-To-Realm || \&control:Proxy-To-Realm != "isp_fallback") {\n\t\t-sql\n\t}/' $S \
 && grep -q '!&control:Proxy-To-Realm ||' $S \
 && grep -c 'isp_fallback_auth' $S | grep -q 1 && grep -q 'isp_fallback_acct' $S && grep -q 'isp_fallback_preproxy' $S
ENTRYPOINT ["/isp-entrypoint.sh"]
CMD ["freeradius"]

