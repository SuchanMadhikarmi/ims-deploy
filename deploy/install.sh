#!/usr/bin/env bash
# Installs or updates IMS Deploy. Run it from anywhere as the user who runs updatedsmart.sh today:
#   ./deploy/install.sh
set -euo pipefail

[[ $EUID -ne 0 ]] || { echo "Run this as the deploy user, not as root. It asks for sudo when needed."; exit 1; }
DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$DIR"
[[ "$DIR" != *[[:space:]\|\&]* ]] || { echo "The folder path must not contain spaces, | or &: $DIR"; exit 1; }

NODE="$(command -v node)" || { echo "Node.js is missing. Install version 22.18 or newer."; exit 1; }
NODE="$(readlink -f "$NODE")"
"$NODE" -e 'const [a,b]=process.versions.node.split(".").map(Number); process.exit(a>22||(a===22&&b>=18)?0:1)' ||
  { echo "Node.js 22.18 or newer is needed. Found $("$NODE" --version)."; exit 1; }

echo "Building"
npm ci --no-audit --no-fund
npm run build

echo "Installing the root helper"
sudo install -o root -g root -m 755 helper/ims-deploy-helper /usr/local/sbin/ims-deploy-helper

if [[ ! -e /etc/ims-deploy.conf ]]; then
  sudo install -o root -g root -m 644 /dev/stdin /etc/ims-deploy.conf <<CONF
BACKEND_BASE=$HOME
FRONTEND_BASE=/var/www/html
PORT=4100
COOKIE_SECURE=1
CONF
  echo "Created /etc/ims-deploy.conf"
fi

tmp="$(mktemp -d)"
trap 'rm -rf -- "$tmp"' EXIT
sed "s|__USER__|$(id -un)|" deploy/sudoers-ims-deploy > "$tmp/sudoers"
sudo visudo -cf "$tmp/sudoers"
sudo install -o root -g root -m 440 "$tmp/sudoers" /etc/sudoers.d/ims-deploy

sed -e "s|__USER__|$(id -un)|" -e "s|__DIR__|$DIR|" -e "s|__NODE__|$NODE|" deploy/ims-deploy.service > "$tmp/unit"
sudo install -o root -g root -m 644 "$tmp/unit" /etc/systemd/system/ims-deploy.service

if [[ ! -s data/users.json ]]; then
  echo "Create the first user"
  npm run --silent add-user
fi

sudo systemctl daemon-reload
sudo systemctl enable ims-deploy
sudo systemctl restart ims-deploy
sleep 2
systemctl is-active --quiet ims-deploy || { echo "IMS Deploy did not start:"; sudo journalctl -u ims-deploy -n 20 --no-pager; exit 1; }
echo "IMS Deploy is running. Next: set up nginx with deploy/nginx-ims-deploy.conf (see README.md)."
