#!/usr/bin/env bash
# One-time setup of Lumio HMS on an Ubuntu 22.04/24.04 server that already runs nginx.
# Run as root from a checkout of the repository:  sudo bash infrastructure/deploy/setup-server.sh
# It does NOT touch existing nginx sites; it only adds /etc/nginx/sites-available/hms.lumiodigital.store.
set -euo pipefail

APP_DIR="${APP_DIR:-/opt/lumio-hms}"
ENV_DIR=/etc/lumio-hms
ENV_FILE="$ENV_DIR/lumio-hms.env"
DOMAIN="${DOMAIN:-hms.lumiodigital.store}"
HERE="$(cd "$(dirname "$0")" && pwd)"

[[ $EUID -eq 0 ]] || { echo "Run as root (sudo)." >&2; exit 1; }
[[ -d "$APP_DIR/.git" ]] || { echo "Clone the repository to $APP_DIR first (see docs/DEPLOYMENT.md)." >&2; exit 1; }

echo "==> Checking ports 3100 and 4100 are free"
if ! systemctl is-active --quiet lumio-hms-api && ss -ltn | awk '{print $4}' | grep -Eq ':(3100|4100)$'; then
  echo "Port 3100 or 4100 is already in use. Edit the ports in the systemd units, env file and nginx site." >&2
  exit 1
fi

echo "==> Node.js 22"
if ! command -v node >/dev/null || [[ "$(node -p 'process.versions.node.split(".")[0]')" -lt 22 ]]; then
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  apt-get install -y nodejs
fi
corepack enable

echo "==> PostgreSQL 17"
if ! command -v psql >/dev/null; then
  apt-get install -y postgresql-common
  /usr/share/postgresql-common/pgdg/apt.postgresql.org.sh -y
  apt-get install -y postgresql-17
fi
systemctl enable --now postgresql

echo "==> Service user and directories"
id lumio >/dev/null 2>&1 || useradd --system --home "$APP_DIR" --shell /usr/sbin/nologin lumio
chown -R lumio:lumio "$APP_DIR"
install -d -m 750 -o root -g lumio "$ENV_DIR"
# Private file storage (radiology images, reports). Outside the code checkout; include it in backups.
install -d -m 700 -o lumio -g lumio /var/lib/lumio-hms /var/lib/lumio-hms/storage

if [[ ! -f "$ENV_FILE" ]]; then
  echo "==> Database and secrets (first run)"
  # HMS has its own database login (lumio_hms) and database, so it never shares another site's.
  # If they exist without a settings file, their password is unknown: stop rather than guess.
  for q in "SELECT 1 FROM pg_roles WHERE rolname='lumio_hms'" "SELECT 1 FROM pg_database WHERE datname='lumio_hms'"; do
    if [[ "$(sudo -u postgres psql -tAc "$q")" == 1 ]]; then
      echo "A PostgreSQL role or database named lumio_hms already exists but $ENV_FILE does not. Remove them or restore the settings file, then run again." >&2
      exit 1
    fi
  done
  DB_PASSWORD="$(openssl rand -hex 24)"
  sudo -u postgres psql -v ON_ERROR_STOP=1 -c "CREATE ROLE lumio_hms LOGIN PASSWORD '${DB_PASSWORD}'"
  sudo -u postgres createdb -O lumio_hms lumio_hms
  sed -e "s#__DB_PASSWORD__#${DB_PASSWORD}#" \
      -e "s#^JWT_ACCESS_SECRET=.*#JWT_ACCESS_SECRET=$(openssl rand -base64 48 | tr -d '\n')#" \
      -e "s#^JWT_MFA_CHALLENGE_SECRET=.*#JWT_MFA_CHALLENGE_SECRET=$(openssl rand -base64 48 | tr -d '\n')#" \
      -e "s#^FIELD_ENCRYPTION_KEY=.*#FIELD_ENCRYPTION_KEY=$(openssl rand -base64 32 | tr -d '\n')#" \
      "$HERE/env.production.example" > "$ENV_FILE"
  chown root:lumio "$ENV_FILE"; chmod 640 "$ENV_FILE"
  echo "    Wrote $ENV_FILE (back it up: losing FIELD_ENCRYPTION_KEY disables all MFA enrolments)."
else
  echo "==> $ENV_FILE exists, keeping it"
fi

echo "==> Deploy command (root-owned copy; updated only by re-running this setup)"
install -m 755 -o root -g root "$HERE/deploy.sh" /usr/local/sbin/lumio-hms-deploy

echo "==> Backup commands and nightly schedule"
install -m 755 -o root -g root "$HERE/../backups/pg-backup.sh" /usr/local/sbin/lumio-hms-backup
install -m 755 -o root -g root "$HERE/../backups/restore-drill.sh" /usr/local/sbin/lumio-hms-restore-drill
cat > /etc/cron.d/lumio-hms-backup <<'CRON'
# Nightly encrypted backup of the database and uploaded files. Runs only once /etc/lumio-hms/backup.env exists.
15 2 * * * root [ -f /etc/lumio-hms/backup.env ] && set -a && . /etc/lumio-hms/backup.env && set +a && /usr/local/sbin/lumio-hms-backup >> /var/log/lumio-hms-backup.log 2>&1
CRON
chmod 644 /etc/cron.d/lumio-hms-backup

echo "==> systemd services"
install -m 644 "$HERE/lumio-hms-api.service" "$HERE/lumio-hms-api@.service" "$HERE/lumio-hms-web.service" "$HERE/lumio-hms-voice-bridge.service" /etc/systemd/system/
install -m 644 -o root -g root "$HERE/nginx-upstream.sh" /usr/local/lib/lumio-hms-nginx-upstream.sh
systemctl daemon-reload

echo "==> nginx site for $DOMAIN"
. /usr/local/lib/lumio-hms-nginx-upstream.sh
[[ -f /etc/nginx/conf.d/lumio-hms-upstream.conf ]] || write_lumio_upstream 1
SITE="/etc/nginx/sites-available/$DOMAIN"
if [[ -f "$SITE" ]]; then
  # Keep the existing file: certbot added the HTTPS settings to it. Only point it at the upstream.
  cp "$SITE" "$SITE.bak-$(date +%Y%m%d%H%M%S)"
  sed -i 's|proxy_pass http://127.0.0.1:4100;|proxy_pass http://lumio_hms_api;|' "$SITE"
  echo "    Kept $SITE (HTTPS settings preserved), API now goes through the lumio_hms_api upstream"
else
  install -m 644 "$HERE/nginx-hms.lumiodigital.store.conf" "$SITE"
fi
# Voice bridge route (harmless while the bridge is not configured: it answers 502).
install -d /etc/nginx/snippets
install -m 644 "$HERE/nginx-voice-bridge.conf" /etc/nginx/snippets/lumio-hms-voice-bridge.conf
if ! grep -q "lumio-hms-voice-bridge.conf" "$SITE"; then
  sed -i '0,/^  location \/ {/s//  include \/etc\/nginx\/snippets\/lumio-hms-voice-bridge.conf;\n\n  location \/ {/' "$SITE"
fi
ln -sf "$SITE" "/etc/nginx/sites-enabled/$DOMAIN"
nginx -t && systemctl reload nginx

echo "==> First build and start"
/usr/local/sbin/lumio-hms-deploy

cat <<MSG

Done. Next:
  1. HTTPS:     certbot --nginx -d $DOMAIN
  2. Demo data: sudo bash $HERE/seed-demo.sh
  3. Check:     curl -s https://$DOMAIN/api/v1/health/ready
  4. Auto-deploy from GitHub: docs/DEPLOYMENT.md §Automatic deployment
MSG
