#!/usr/bin/env bash
# Prototype only: new passwords for the demo accounts (…@lumio.local), printed ONCE. Hospital staff share one that
# you can hand out at a demonstration; superadmin@lumio.local gets its own, which you keep to yourself.
# Real staff and patient accounts are not touched. Run as root on the server.
set -euo pipefail
APP_DIR="${APP_DIR:-/opt/lumio-hms}"
set -a; . /etc/lumio-hms/lumio-hms.env; set +a
PASSWORD="$(openssl rand -base64 18 | tr -d '/+=')Aa1"
PLATFORM_PASSWORD="$(openssl rand -base64 18 | tr -d '/+=')Aa1"
cd "$APP_DIR"
sudo -u lumio -H env HOME="$APP_DIR" COREPACK_HOME="$APP_DIR/.cache/corepack" DATABASE_URL="$DATABASE_URL" \
  SEED_ADMIN_PASSWORD="$PASSWORD" SEED_PLATFORM_PASSWORD="$PLATFORM_PASSWORD" corepack pnpm --filter @lumio/db seed:reset-demo-password
echo
echo "Hospital staff demo password (safe to hand out at a demo): $PASSWORD"
echo "superadmin@lumio.local password (keep private):            $PLATFORM_PASSWORD"
