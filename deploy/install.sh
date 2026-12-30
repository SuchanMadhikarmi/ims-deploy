#!/usr/bin/env bash
# Installs or updates IMS Deploy. Run it from anywhere as the user who runs updatedsmart.sh today:
#   ./deploy/install.sh
set -euo pipefail

[[ $EUID -ne 0 ]] || { echo "Run this as the deploy user, not as root. It asks for sudo when needed."; exit 1; }
DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$DIR"
[[ "$DIR" != *[[:space:]\|\&]* ]] || { echo "The folder path must not contain spaces, | or &: $DIR"; exit 1; }

# Use the server's Node.js if it is new enough. Otherwise put a private copy in .node/.
# This build also runs on old systems such as Ubuntu 18.04 (glibc 2.17 or newer).
NODE_VERSION=v24.24.0
NODE_SHA256=bfb8d5a13d03c45f656b8dabc1b65447334aa95e6876846fcb7b8174b2a5e3ee
node_ok() { "$1" -e 'const [a,b]=process.versions.node.split(".").map(Number); process.exit(a>22||(a===22&&b>=18)?0:1)' 2>/dev/null; }

NODE="$(command -v node || true)"
if [[ -z "$NODE" ]] || ! node_ok "$NODE"; then
  NODE="$DIR/.node/bin/node"
  if [[ ! -x "$NODE" || "$("$NODE" --version)" != "$NODE_VERSION" ]]; then
    [[ "$(uname -m)" == x86_64 ]] || { echo "Install Node.js 22.18 or newer, then run this again."; exit 1; }
    echo "Downloading Node.js $NODE_VERSION into .node/ (only for this app)"
    rm -rf .node .node-new
    mkdir .node-new
    curl -fL --retry 3 --progress-bar -o .node-new/node.tar.gz \
      "https://unofficial-builds.nodejs.org/download/release/$NODE_VERSION/node-$NODE_VERSION-linux-x64-glibc-217.tar.gz"
    echo "$NODE_SHA256  .node-new/node.tar.gz" | sha256sum -c --quiet
    tar -xzf .node-new/node.tar.gz -C .node-new --strip-components=1
    rm .node-new/node.tar.gz
    mv .node-new .node
  fi
  node_ok "$NODE" || { echo "Node.js does not run on this system."; exit 1; }
fi
NODE="$(readlink -f "$NODE")"
export PATH="$(dirname "$NODE"):$PATH"

# The web page comes prebuilt in dist/, so nothing is compiled here.
echo "Installing packages"
npm ci --omit=dev --no-audit --no-fund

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
  ./deploy/add-user.sh
fi

sudo systemctl daemon-reload
sudo systemctl enable ims-deploy
sudo systemctl restart ims-deploy
sleep 2
systemctl is-active --quiet ims-deploy || { echo "IMS Deploy did not start:"; sudo journalctl -u ims-deploy -n 20 --no-pager; exit 1; }
echo "IMS Deploy is running. Next: set up nginx with deploy/nginx-ims-deploy.conf (see README.md)."
