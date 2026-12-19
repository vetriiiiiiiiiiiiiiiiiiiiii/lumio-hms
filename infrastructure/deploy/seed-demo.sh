#!/usr/bin/env bash
# Prototype only: creates a demo organization with two hospitals, a platform admin and one admin per
# hospital. Prints the generated password ONCE. All demo admins must set up MFA at first sign-in.
set -euo pipefail
APP_DIR="${APP_DIR:-/opt/lumio-hms}"
set -a; . /etc/lumio-hms/lumio-hms.env; set +a
PASSWORD="$(openssl rand -base64 18 | tr -d '/+=')Aa1"
cd "$APP_DIR"
sudo -u lumio -H env HOME="$APP_DIR" COREPACK_HOME="$APP_DIR/.cache/corepack" DATABASE_URL="$DATABASE_URL" NODE_ENV=production \
  ALLOW_DEMO_SEED=true SEED_ADMIN_PASSWORD="$PASSWORD" corepack pnpm --filter @lumio/db seed:demo
cat <<MSG

Demo accounts (one password for all, shown once; existing accounts keep their old password):
  superadmin@lumio.local        Lumio platform admin
  admin.hosp-a@lumio.local      Lumio Demo Hospital A admin
  admin.hosp-b@lumio.local      Lumio Demo Hospital B admin
  reception.hosp-a@lumio.local  Hospital A reception (also .hosp-b)
  dr.meena.hosp-a@lumio.local   Hospital A cardiologist (also dr.arun.hosp-a, and .hosp-b)
  Password: $PASSWORD
MSG
