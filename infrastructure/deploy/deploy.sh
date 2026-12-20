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
run corepack pnpm install --frozen-lockfile --filter @lumio/api... --filter @lumio/web...

echo "==> Build API and website"
# Rewrites in the website are fixed at build time.
run env API_INTERNAL_URL=http://127.0.0.1:4100 corepack pnpm turbo run build --filter=@lumio/api... --filter=@lumio/web...

echo "==> Private storage"
install -d -m 700 -o lumio -g lumio /var/lib/lumio-hms /var/lib/lumio-hms/storage
grep -q "^STORAGE_LOCAL_DIR=" "$ENV_FILE" || printf 'STORAGE_DRIVER=local\nSTORAGE_LOCAL_DIR=/var/lib/lumio-hms/storage\nATTACHMENT_MAX_MB=25\n' >> "$ENV_FILE"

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

echo "==> Release $(run git rev-parse --short HEAD)"
printf 'APP_RELEASE=%s\n' "$(run git rev-parse --short=12 HEAD)" > /etc/lumio-hms/release.env
chmod 644 /etc/lumio-hms/release.env

echo "==> Restart services"
install -m 644 "$APP_DIR/infrastructure/deploy/lumio-hms-api.service" "$APP_DIR/infrastructure/deploy/lumio-hms-web.service" /etc/systemd/system/
systemctl daemon-reload
systemctl enable lumio-hms-api lumio-hms-web >/dev/null
systemctl restart lumio-hms-api lumio-hms-web
# Wait up to 60 s for the API to report ready; fail the deploy (with logs) if it never does.
READY=""
for _ in $(seq 1 30); do
  if READY=$(curl -fsS http://127.0.0.1:4100/api/v1/health/ready 2>/dev/null); then break; fi
  READY=""; sleep 2
done
if [[ -z "$READY" ]]; then
  echo "FAILED: the API did not become ready. Last log lines:" >&2
  journalctl -u lumio-hms-api -n 40 --no-pager >&2 || true
  exit 1
fi
echo "$READY"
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
