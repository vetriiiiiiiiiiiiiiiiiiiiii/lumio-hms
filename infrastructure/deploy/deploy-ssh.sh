#!/usr/bin/env bash
# Forced command for the GitHub Actions deploy key (installed as /usr/local/sbin/lumio-hms-deploy-ssh).
# The key can do exactly one thing: ask for a deploy of one commit that is on origin/main.
set -euo pipefail
if [[ "${SSH_ORIGINAL_COMMAND:-}" =~ ^deploy\ ([0-9a-f]{40})$ ]]; then
  exec sudo -n /usr/local/sbin/lumio-hms-deploy "${BASH_REMATCH[1]}"
fi
echo "Refused: this key only accepts 'deploy <40-character commit sha>'." >&2
exit 2
