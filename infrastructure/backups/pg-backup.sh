#!/usr/bin/env bash
# Nightly encrypted PostgreSQL backup. Run from cron on the VPS, e.g.:
#   15 2 * * * /opt/lumio-hms/infrastructure/backups/pg-backup.sh >> /var/log/lumio-backup.log 2>&1
# Requires: docker compose stack running, BACKUP_DIR, BACKUP_GPG_RECIPIENT (public key on host).
# Restore drills are mandatory (docs/DEPLOYMENT.md §Backups). Not yet exercised (Phase 9).
set -euo pipefail
: "${BACKUP_DIR:?set BACKUP_DIR}"
: "${BACKUP_GPG_RECIPIENT:?set BACKUP_GPG_RECIPIENT}"
RETENTION_DAYS="${RETENTION_DAYS:-30}"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
OUT="${BACKUP_DIR}/lumio_hms_${STAMP}.dump.gpg"
mkdir -p "$BACKUP_DIR"
docker compose exec -T postgres pg_dump -U lumio -d lumio_hms --format=custom --no-owner \
  | gpg --batch --yes --encrypt --recipient "$BACKUP_GPG_RECIPIENT" --output "$OUT"
sha256sum "$OUT" > "${OUT}.sha256"
find "$BACKUP_DIR" -name 'lumio_hms_*.dump.gpg*' -mtime +"$RETENTION_DAYS" -delete
echo "backup ok: $OUT"
