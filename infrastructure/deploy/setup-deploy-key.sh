#!/usr/bin/env bash
# Optional: let GitHub Actions deploy on every push to main.
#   sudo bash infrastructure/deploy/setup-deploy-key.sh "<public key line from GitHub deploy key>"
# Creates a "deploy" user whose only SSH ability is running lumio-hms-deploy-ssh.
set -euo pipefail
[[ $EUID -eq 0 ]] || { echo "Run as root (sudo)." >&2; exit 1; }
PUBKEY="${1:?Pass the public key (one line, starts with ssh-ed25519)}"
[[ "$PUBKEY" =~ ^ssh-ed25519\ [A-Za-z0-9+/=]+(\ .*)?$ ]] || { echo "Expected an ssh-ed25519 public key." >&2; exit 1; }
HERE="$(cd "$(dirname "$0")" && pwd)"

install -m 755 -o root -g root "$HERE/deploy.sh" /usr/local/sbin/lumio-hms-deploy
install -m 755 -o root -g root "$HERE/deploy-ssh.sh" /usr/local/sbin/lumio-hms-deploy-ssh

id deploy >/dev/null 2>&1 || useradd --create-home --shell /bin/bash deploy
install -d -m 700 -o deploy -g deploy /home/deploy/.ssh
echo "command=\"/usr/local/sbin/lumio-hms-deploy-ssh\",no-pty,no-port-forwarding,no-agent-forwarding,no-X11-forwarding $PUBKEY" > /home/deploy/.ssh/authorized_keys
chown deploy:deploy /home/deploy/.ssh/authorized_keys; chmod 600 /home/deploy/.ssh/authorized_keys

echo 'deploy ALL=(root) NOPASSWD: /usr/local/sbin/lumio-hms-deploy' > /etc/sudoers.d/lumio-hms-deploy
chmod 440 /etc/sudoers.d/lumio-hms-deploy
visudo -cf /etc/sudoers.d/lumio-hms-deploy

echo
echo "Deploy user ready. Add this as the DEPLOY_KNOWN_HOSTS secret in GitHub:"
ssh-keyscan -t ed25519 localhost 2>/dev/null | sed "s/^localhost/$(curl -fsS -4 ifconfig.me 2>/dev/null || hostname -I | awk '{print $1}')/"
