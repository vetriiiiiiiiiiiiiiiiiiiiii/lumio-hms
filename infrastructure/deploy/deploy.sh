#!/usr/bin/env bash
# Build and (re)start Lumio HMS.
#   Manual:      sudo lumio-hms-deploy            (deploys the latest origin/main)
#   Exact commit: sudo lumio-hms-deploy <sha>      (must be a commit on origin/main)
#   GitHub Actions reaches it through lumio-hms-deploy-ssh (a forced SSH command) on every push to main.
# setup-server.sh installs this file to /usr/local/sbin/lumio-hms-deploy (root-owned), so pushes to the
# repository cannot change what runs as root. Builds run as the unprivileged "lumio" user.
set -euo pipefail
APP_DIR="${APP_DIR:-/opt/lumio-hms}"
ENV_FILE=/etc/lumio-hms/lumio-hms.env
LOCK=/run/lumio-hms-deploy.lock
cd "$APP_DIR"

exec 9>"$LOCK"
flock -n 9 || { echo "Another deploy is running." >&2; exit 1; }

run() { sudo -u lumio -H env HOME="$APP_DIR" COREPACK_HOME="$APP_DIR/.cache/corepack" "$@"; }

REF="${1:-}"

if [[ "${SKIP_PULL:-0}" != 1 ]]; then
  echo "==> Fetch origin/main"
  run git fetch --quiet origin main
  if [[ -n "$REF" ]]; then
    [[ "$REF" =~ ^[0-9a-f]{40}$ ]] || { echo "Refused: ref must be a full 40-character commit sha" >&2; exit 2; }
    run git merge-base --is-ancestor "$REF" origin/main || { echo "Refused: $REF is not on origin/main" >&2; exit 2; }
    run git checkout --quiet --detach "$REF"
  else
    run git checkout --quiet --detach origin/main
  fi
  echo "    Deploying $(run git rev-parse --short HEAD): $(run git log -1 --pretty=%s)"
fi

echo "==> Install dependencies"
# Server needs only the API, website and their workspace packages (no Electron/Capacitor).
run corepack pnpm install --frozen-lockfile --filter @lumio/api... --filter @lumio/web... --filter @lumio/voice-bridge...

echo "==> Build API and website"
# Rewrites in the website are fixed at build time.
run env API_INTERNAL_URL=http://127.0.0.1:4100 corepack pnpm turbo run build --filter=@lumio/api... --filter=@lumio/web... --filter=@lumio/voice-bridge...

echo "==> Private storage"
install -d -m 700 -o lumio -g lumio /var/lib/lumio-hms /var/lib/lumio-hms/storage
grep -q "^STORAGE_LOCAL_DIR=" "$ENV_FILE" || printf 'STORAGE_DRIVER=local\nSTORAGE_LOCAL_DIR=/var/lib/lumio-hms/storage\nATTACHMENT_MAX_MB=25\n' >> "$ENV_FILE"
# Settings that let several API processes share live updates and the sign-in limit (fine with one too).
grep -q "^REALTIME_ADAPTER=" "$ENV_FILE" || printf 'REALTIME_ADAPTER=postgres\n' >> "$ENV_FILE"
grep -q "^RATE_LIMIT_STORE=" "$ENV_FILE" || printf 'RATE_LIMIT_STORE=postgres\n' >> "$ENV_FILE"
grep -q "^API_INSTANCES=" "$ENV_FILE" || printf '# Number of API processes behind nginx (1-8). More use more memory (~200 MB each).\nAPI_INSTANCES=1\n' >> "$ENV_FILE"

set -a; . "$ENV_FILE"; set +a
if [[ -f /etc/lumio-hms/backup.env ]]; then
  echo "==> Backup before migrations"
  # Aborts the deploy if the backup fails: never migrate without a fresh restore point.
  ( set -a; . /etc/lumio-hms/backup.env; set +a; /usr/local/sbin/lumio-hms-backup )
else
  echo "==> No /etc/lumio-hms/backup.env: skipping the pre-migration backup (docs/DEPLOYMENT.md, Backups)"
fi

echo "==> Database migrations and reference data"
run env DATABASE_URL="$DATABASE_URL" corepack pnpm --filter @lumio/db migrate:deploy
run env DATABASE_URL="$DATABASE_URL" corepack pnpm --filter @lumio/db seed
echo "==> Saved PDF copies for records that have none yet"
# Not fatal: a record that cannot be rendered is listed and retried on the next deploy.
# The lumio user can read the settings file (root:lumio 640); sourcing it keeps quoted values intact.
run bash -c "set -a; . '$ENV_FILE'; set +a; cd '$APP_DIR/apps/api' && WORKERS_ENABLED=false node dist/documents/backfill.js" \
  || echo "WARNING: document backfill did not finish; it runs again on the next deploy" >&2

echo "==> Release $(run git rev-parse --short HEAD)"
printf 'APP_RELEASE=%s\n' "$(run git rev-parse --short=12 HEAD)" > /etc/lumio-hms/release.env
chmod 644 /etc/lumio-hms/release.env

echo "==> Restart services"
N="${API_INSTANCES:-1}"
install -m 644 "$APP_DIR/infrastructure/deploy/lumio-hms-api.service" "$APP_DIR/infrastructure/deploy/lumio-hms-api@.service" "$APP_DIR/infrastructure/deploy/lumio-hms-web.service" /etc/systemd/system/
systemctl daemon-reload
systemctl enable lumio-hms-api lumio-hms-web >/dev/null

# Wait up to 60 s for one API process to report ready; fail the deploy (with its logs) if it never does.
wait_ready() {
  local port="$1" unit="$2" out=""
  for _ in $(seq 1 30); do
    if out=$(curl -fsS "http://127.0.0.1:$port/api/v1/health/ready" 2>/dev/null); then echo "    $unit: $out"; return 0; fi
    sleep 2
  done
  echo "FAILED: $unit did not become ready. Last log lines:" >&2
  journalctl -u "$unit" -n 40 --no-pager >&2 || true
  exit 1
}

# One process at a time, so with API_INSTANCES >= 2 nginx keeps serving from the others (no downtime).
units=(lumio-hms-api)
for ((i = 1; i < N; i++)); do units+=("lumio-hms-api@$((4100 + i))"); done
for ((i = 0; i < N; i++)); do
  systemctl enable "${units[$i]}" >/dev/null 2>&1 || true
  systemctl restart "${units[$i]}"
  wait_ready $((4100 + i)) "${units[$i]}"
done
# Stop processes beyond API_INSTANCES (it was lowered).
for u in $(systemctl list-units --all --plain --no-legend 'lumio-hms-api@*.service' | awk '{print $1}'); do
  port="${u#lumio-hms-api@}"; port="${port%.service}"
  if [[ "$port" =~ ^[0-9]+$ ]] && (( port >= 4100 + N )); then systemctl disable --now "$u" >/dev/null 2>&1 || true; fi
done
if [[ -f /usr/local/lib/lumio-hms-nginx-upstream.sh ]]; then
  . /usr/local/lib/lumio-hms-nginx-upstream.sh
  write_lumio_upstream "$N"
  nginx -t -q && systemctl reload nginx
elif (( N > 1 )); then
  echo "NOTE: run setup-server.sh once more so nginx spreads requests over all $N API processes." >&2
fi
systemctl restart lumio-hms-web
# The voice bridge runs only once /etc/lumio-hms/voice-bridge.env exists.
if [[ -f /etc/systemd/system/lumio-hms-voice-bridge.service && -f /etc/lumio-hms/voice-bridge.env ]]; then
  systemctl enable lumio-hms-voice-bridge >/dev/null 2>&1 || true
  systemctl restart lumio-hms-voice-bridge
fi
WEB=""
for _ in $(seq 1 15); do
  WEB=$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:3100/ || true)
  [[ "$WEB" == 200 ]] && break
  sleep 2
done
echo "website: HTTP $WEB"
if [[ "$WEB" != 200 ]]; then
  echo "FAILED: the website is not answering" >&2
  journalctl -u lumio-hms-web -n 40 --no-pager >&2 || true
  exit 1
fi
echo "Deploy finished."
