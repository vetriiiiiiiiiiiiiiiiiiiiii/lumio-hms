#!/usr/bin/env bash
# Nightly encrypted PostgreSQL backup. Run from cron on the VPS, e.g.:
#   15 2 * * * /opt/lumio-hms/infrastructure/backups/pg-backup.sh >> /var/log/lumio-backup.log 2>&1
# Requires: PostgreSQL on this host (run as root), BACKUP_DIR, BACKUP_GPG_RECIPIENT (public key on host).
# Restore drills are mandatory: infrastructure/backups/restore-drill.sh (docs/DEPLOYMENT.md §Backups).
set -euo pipefail
: "${BACKUP_DIR:?set BACKUP_DIR}"
: "${BACKUP_GPG_RECIPIENT:?set BACKUP_GPG_RECIPIENT}"
RETENTION_DAYS="${RETENTION_DAYS:-30}"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
OUT="${BACKUP_DIR}/lumio_hms_${STAMP}.dump.gpg"
mkdir -p "$BACKUP_DIR"
sudo -u postgres pg_dump -d lumio_hms --format=custom --no-owner \
  | gpg --batch --yes --encrypt --recipient "$BACKUP_GPG_RECIPIENT" --output "$OUT"
sha256sum "$OUT" > "${OUT}.sha256"
# Uploaded files (radiology images, reports) live outside the database: archive them too.
STORAGE_DIR="${STORAGE_DIR:-/var/lib/lumio-hms/storage}"
# Files kept in S3 (STORAGE_DRIVER=s3): first make the local folder a copy of the bucket, as the
# lumio user with the API's settings, so the archive below includes them. A failed copy fails the backup.
APP_ENV="${APP_ENV:-/etc/lumio-hms/lumio-hms.env}"
if [ -f "$APP_ENV" ] && grep -q '^STORAGE_DRIVER=s3' "$APP_ENV"; then
  ( set -a; . "$APP_ENV"; set +a; cd /opt/lumio-hms/apps/api \
    && exec setpriv --reuid=lumio --regid=lumio --init-groups /usr/bin/node dist/storage/mirror-from-s3.js ) \
    || { echo "backup FAILED: could not copy the S3 bucket" >&2; exit 1; }
fi
if [ -d "$STORAGE_DIR" ]; then
  FILES="${BACKUP_DIR}/lumio_hms_files_${STAMP}.tar.gz.gpg"
  tar -C "$(dirname "$STORAGE_DIR")" -czf - "$(basename "$STORAGE_DIR")" \
    | gpg --batch --yes --encrypt --recipient "$BACKUP_GPG_RECIPIENT" --output "$FILES"
  sha256sum "$FILES" > "${FILES}.sha256"
fi
find "$BACKUP_DIR" \( -name 'lumio_hms_*.dump.gpg*' -o -name 'lumio_hms_files_*.tar.gz.gpg*' \) -mtime +"$RETENTION_DAYS" -delete
echo "backup ok: $OUT"
