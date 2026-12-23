#!/usr/bin/env bash
# Prototype only: gives every demo account (…@lumio.local) one new password and prints it ONCE.
# Real staff and patient accounts are not touched. Run as root on the server.
set -euo pipefail
APP_DIR="${APP_DIR:-/opt/lumio-hms}"
set -a; . /etc/lumio-hms/lumio-hms.env; set +a
PASSWORD="$(openssl rand -base64 18 | tr -d '/+=')Aa1"
cd "$APP_DIR"
sudo -u lumio -H env HOME="$APP_DIR" COREPACK_HOME="$APP_DIR/.cache/corepack" DATABASE_URL="$DATABASE_URL" \
  SEED_ADMIN_PASSWORD="$PASSWORD" corepack pnpm --filter @lumio/db seed:reset-demo-password
echo
echo "New password for all demo accounts: $PASSWORD"
