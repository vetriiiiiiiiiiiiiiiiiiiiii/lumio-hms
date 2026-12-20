#!/usr/bin/env bash
# Backup → restore drill. Proves a backup can be restored into an empty database with every table,
# row, constraint, trigger and migration intact.
#
# Mode 1 — live drill (CI and before a release): dump SOURCE_DATABASE_URL, restore into
#          SCRATCH_DATABASE_URL (must be an empty database), compare row counts table by table.
#   SOURCE_DATABASE_URL=... SCRATCH_DATABASE_URL=... infrastructure/backups/restore-drill.sh
#
# Mode 2 — backup file drill (monthly on the server): restore an encrypted nightly backup made by
#          pg-backup.sh into SCRATCH_DATABASE_URL and check it.
#   BACKUP_FILE=/var/backups/lumio/lumio_hms_....dump.gpg SCRATCH_DATABASE_URL=... restore-drill.sh
#
# PG_DUMP / PG_RESTORE / PSQL may be overridden (CI runs them from the postgres:17 image).
set -euo pipefail
: "${SCRATCH_DATABASE_URL:?set SCRATCH_DATABASE_URL (an empty database)}"
PG_DUMP="${PG_DUMP:-pg_dump}"
PG_RESTORE="${PG_RESTORE:-pg_restore}"
PSQL="${PSQL:-psql}"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
DUMP="$WORK/drill.dump"

q() { $PSQL "$1" -X -A -t -v ON_ERROR_STOP=1 -c "$2"; }

existing=$(q "$SCRATCH_DATABASE_URL" "SELECT count(*) FROM information_schema.tables WHERE table_schema = 'public'")
if [ "$existing" != "0" ]; then echo "SCRATCH database is not empty ($existing tables); refusing to restore over it" >&2; exit 2; fi

if [ -n "${BACKUP_FILE:-}" ]; then
  echo "• decrypting $BACKUP_FILE"
  [ -f "${BACKUP_FILE}.sha256" ] && (cd "$(dirname "$BACKUP_FILE")" && sha256sum -c "$(basename "$BACKUP_FILE").sha256")
  gpg --batch --decrypt --output "$DUMP" "$BACKUP_FILE"
else
  : "${SOURCE_DATABASE_URL:?set SOURCE_DATABASE_URL or BACKUP_FILE}"
  echo "• dumping source"
  $PG_DUMP --format=custom --no-owner --no-privileges "$SOURCE_DATABASE_URL" > "$DUMP"
fi
echo "• dump size: $(wc -c < "$DUMP") bytes"

echo "• restoring into scratch database"
$PG_RESTORE --no-owner --no-privileges --exit-on-error --dbname "$SCRATCH_DATABASE_URL" < "$DUMP"

tables_sql="SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY 1"
counts() {
  local url="$1"
  for t in $(q "$url" "$tables_sql"); do
    printf '%s %s\n' "$t" "$(q "$url" "SELECT count(*) FROM \"$t\"")"
  done
}
counts "$SCRATCH_DATABASE_URL" > "$WORK/restored.txt"
echo "• restored $(wc -l < "$WORK/restored.txt") tables, $(awk '{s+=$2} END {print s}' "$WORK/restored.txt") rows"

triggers_sql="SELECT count(*) FROM pg_trigger WHERE NOT tgisinternal"
checks_sql="SELECT count(*) FROM pg_constraint WHERE contype IN ('c','f','u','x')"
migr_sql="SELECT count(*) FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL"
r_trig=$(q "$SCRATCH_DATABASE_URL" "$triggers_sql"); r_chk=$(q "$SCRATCH_DATABASE_URL" "$checks_sql"); r_mig=$(q "$SCRATCH_DATABASE_URL" "$migr_sql")
echo "• restored: $r_trig triggers, $r_chk constraints, $r_mig applied migrations"
[ "$r_trig" -gt 0 ] && [ "$r_chk" -gt 0 ] && [ "$r_mig" -gt 0 ] || { echo "FAIL: restored database is missing triggers, constraints or migrations" >&2; exit 1; }

# The append-only audit trigger must still refuse changes after a restore.
if q "$SCRATCH_DATABASE_URL" "DELETE FROM audit_logs WHERE id = (SELECT id FROM audit_logs LIMIT 1)" >/dev/null 2>&1 && [ "$(q "$SCRATCH_DATABASE_URL" 'SELECT count(*) FROM audit_logs')" != "$(grep '^audit_logs ' "$WORK/restored.txt" | awk '{print $2}')" ]; then
  echo "FAIL: audit log accepted a DELETE after restore" >&2; exit 1
fi
echo "• audit log still append-only"

if [ -z "${BACKUP_FILE:-}" ]; then
  counts "$SOURCE_DATABASE_URL" > "$WORK/source.txt"
  if ! diff -u "$WORK/source.txt" "$WORK/restored.txt"; then echo "FAIL: row counts differ between source and restore" >&2; exit 1; fi
  s_trig=$(q "$SOURCE_DATABASE_URL" "$triggers_sql"); s_chk=$(q "$SOURCE_DATABASE_URL" "$checks_sql"); s_mig=$(q "$SOURCE_DATABASE_URL" "$migr_sql")
  [ "$s_trig" = "$r_trig" ] && [ "$s_chk" = "$r_chk" ] && [ "$s_mig" = "$r_mig" ] || { echo "FAIL: triggers/constraints/migrations differ (source $s_trig/$s_chk/$s_mig)" >&2; exit 1; }
  echo "• row counts, triggers, constraints and migrations match the source"
fi
echo "RESTORE DRILL PASSED $(date -u +%Y-%m-%dT%H:%M:%SZ)"
