#!/usr/bin/env bash
# One-time preparation of a fresh Ubuntu 22.04/24.04 VPS (run as root).
# Idempotent: safe to run again.
#   - Docker Engine + Compose plugin from Docker's official repository
#   - firewall (ufw): SSH, HTTP, HTTPS (incl. HTTP/3)
#   - 2 GB swap file (headroom for image builds on a 4 GB machine)
#   - automatic security updates
#   - "deploy" user for GitHub Actions, restricted to scripts/deploy-gate.sh
#     (its SSH key is added by hand, see README "Automatyczny deploy")
set -euo pipefail

APP_DIR=/opt/sailboats
DEPLOY_USER=deploy

if [[ $EUID -ne 0 ]]; then
  echo "Uruchom jako root (sudo $0)." >&2
  exit 1
fi

export DEBIAN_FRONTEND=noninteractive
apt-get update
apt-get install -y ca-certificates curl git ufw unattended-upgrades

# --- Docker (official repository; Ubuntu's docker.io lacks the compose plugin) ---
if ! command -v docker >/dev/null 2>&1; then
  install -m 0755 -d /etc/apt/keyrings
  curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
  chmod a+r /etc/apt/keyrings/docker.asc
  . /etc/os-release
  echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu ${VERSION_CODENAME} stable" \
    > /etc/apt/sources.list.d/docker.list
  apt-get update
  apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
fi
systemctl enable --now docker

# --- Firewall ---
# Note: ports published by Docker bypass ufw; the stack publishes only 80/443.
ufw allow OpenSSH
ufw allow 80/tcp
ufw allow 443/tcp
ufw allow 443/udp
ufw --force enable

# --- Swap (2 GB) ---
if ! swapon --show | grep -q '/swapfile'; then
  fallocate -l 2G /swapfile
  chmod 600 /swapfile
  mkswap /swapfile
  swapon /swapfile
  grep -q '^/swapfile' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi
sysctl -w vm.swappiness=10 >/dev/null
grep -q '^vm.swappiness' /etc/sysctl.conf || echo 'vm.swappiness=10' >> /etc/sysctl.conf

# --- Automatic security updates ---
dpkg-reconfigure -f noninteractive unattended-upgrades

# --- Deploy user (GitHub Actions) ---
# Member of the docker group, which is root-equivalent: its key is therefore
# pinned to the forced command /usr/local/bin/sailboats-deploy in
# authorized_keys, so it can only deploy commits of origin/main.
if ! id "$DEPLOY_USER" >/dev/null 2>&1; then
  useradd --create-home --shell /bin/bash "$DEPLOY_USER"
fi
usermod -aG docker "$DEPLOY_USER"
install -m 0700 -o "$DEPLOY_USER" -g "$DEPLOY_USER" -d "/home/${DEPLOY_USER}/.ssh"
install -m 0755 -o root -g root "$(dirname "$0")/deploy-gate.sh" /usr/local/bin/sailboats-deploy
if [[ -d "${APP_DIR}/.git" ]]; then
  chown -R "${DEPLOY_USER}:${DEPLOY_USER}" "$APP_DIR"
  # root (and other admins) may still run git there.
  git config --system --get-all safe.directory | grep -qxF "$APP_DIR" \
    || git config --system --add safe.directory "$APP_DIR"
fi

docker --version
docker compose version
echo "Gotowe. Następny krok: sklonuj repozytorium, utwórz .env i uruchom ./scripts/deploy.sh"
