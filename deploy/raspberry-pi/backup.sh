#!/usr/bin/env bash
# Nightly backup of the portal database, GenieACS, the API settings and field-app photos to /var/backups/isp-portal, keeping 14 days.
# Install:  sudo cp backup.sh /usr/local/bin/isp-backup && sudo chmod 700 /usr/local/bin/isp-backup
#           echo '30 2 * * * root /usr/local/bin/isp-backup' | sudo tee /etc/cron.d/isp-backup
# Copy the folder off the Pi as well (USB disk, another server, cloud): a backup on the same SSD
# does not survive the SSD failing.
set -euo pipefail
cd /opt/isp-portal/deploy/raspberry-pi
DIR=/var/backups/isp-portal
STAMP=$(date -u +%Y%m%d-%H%M)
mkdir -p "$DIR"
# Readable by the portal's user so System health can see the newest backup (the files themselves stay 600)
chown root:isp "$DIR" 2>/dev/null || true
chmod 750 "$DIR"
source ./.env

docker compose exec -T mariadb mariadb-dump -uroot -p"$DB_ROOT_PASSWORD" \
  --single-transaction --routines --triggers isp | gzip > "$DIR/isp-$STAMP.sql.gz"
docker compose exec -T mongodb mongodump --quiet --db genieacs --archive | gzip > "$DIR/genieacs-$STAMP.archive.gz"
cp /opt/isp-portal/apps/api/.env "$DIR/api-env-$STAMP" && chmod 600 "$DIR/api-env-$STAMP"
chmod 640 "$DIR/isp-$STAMP.sql.gz" && chgrp isp "$DIR/isp-$STAMP.sql.gz" 2>/dev/null || true
# Technicians' job photos and customer signatures (field app)
UPLOADS=${UPLOAD_DIR:-/opt/isp-portal/apps/api/uploads}
if [ -d "$UPLOADS" ]; then tar -C "$UPLOADS" -czf "$DIR/uploads-$STAMP.tar.gz" . && chmod 600 "$DIR/uploads-$STAMP.tar.gz"; fi

find "$DIR" -type f -mtime +14 -delete
echo "Backup written to $DIR ($STAMP)"
