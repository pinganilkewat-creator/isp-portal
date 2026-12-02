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
