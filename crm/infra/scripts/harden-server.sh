#!/usr/bin/env bash
# FlyDesk server hardening for a fresh Ubuntu 24.04 VPS (Contabo). Idempotent: safe to re-run;
# every step prints what it checks and what it changes.
#
# Run as root (first login uses the key you gave Contabo, or the root password once):
#   DEPLOY_SSH_PUBKEY="ssh-ed25519 AAAA... you@laptop" ADMIN_CIDR="203.0.113.7/32" \
#     bash infra/scripts/harden-server.sh
#
# Environment
#   DEPLOY_USER        login used by people and CI (default: deploy)
#   DEPLOY_SSH_PUBKEY  public key(s) to authorise for DEPLOY_USER, newline-separated. If empty, root's
#                      authorized_keys are copied. The script refuses to disable root/password login
#                      unless DEPLOY_USER ends up with at least one key.
#   ADMIN_CIDR         optional: only this CIDR may reach SSH (e.g. office IP /32 or the WireGuard
#                      subnet). Empty: SSH open to all, rate-limited by UFW and fail2ban.
#   SSH_PORT           default 22
#   WIREGUARD_PORT     optional: open this UDP port for WireGuard (e.g. 51820)
#   GRANT_SUDO         yes (default) gives DEPLOY_USER passwordless sudo. Membership of the docker
#                      group is root-equivalent anyway; set "no" if you keep a separate admin account.
#   SWAP_SIZE          swap file size to create if the host has none (default 4G; "0" to skip)
set -Eeuo pipefail

DEPLOY_USER="${DEPLOY_USER:-deploy}"
DEPLOY_SSH_PUBKEY="${DEPLOY_SSH_PUBKEY:-}"
ADMIN_CIDR="${ADMIN_CIDR:-}"
SSH_PORT="${SSH_PORT:-22}"
WIREGUARD_PORT="${WIREGUARD_PORT:-}"
GRANT_SUDO="${GRANT_SUDO:-yes}"
SWAP_SIZE="${SWAP_SIZE:-4G}"
FLYDESK_ROOT="/srv/flydesk"

step() { printf '\n\033[1;32m==> %s\033[0m\n' "$*"; }
info() { printf '    %s\n' "$*"; }
warn() { printf '\033[1;33m    WARN: %s\033[0m\n' "$*"; }
die() { printf '\033[1;31mERROR: %s\033[0m\n' "$*" >&2; exit 1; }
trap 'die "failed at line $LINENO: $BASH_COMMAND"' ERR

# Write a file only when its content differs; prints whether it changed.
write_file() {
  local path="$1" mode="$2" tmp
  tmp="$(mktemp)"
  cat >"$tmp"
  if [[ -f "$path" ]] && cmp -s "$tmp" "$path"; then
    info "unchanged: $path"
    rm -f "$tmp"
    return 1
  fi
  install -D -m "$mode" "$tmp" "$path"
  rm -f "$tmp"
  info "written:   $path"
  return 0
}

# ─────────────────────────────────────────────────────────────────────────────
step "Preflight"
[[ $EUID -eq 0 ]] || die "run as root"
. /etc/os-release
info "OS: $PRETTY_NAME"
[[ "$ID" == "ubuntu" && "$VERSION_ID" == "24.04" ]] || warn "written for Ubuntu 24.04; continuing on $PRETTY_NAME"
[[ "$SSH_PORT" =~ ^[0-9]+$ ]] || die "SSH_PORT must be a number"
export DEBIAN_FRONTEND=noninteractive

# ─────────────────────────────────────────────────────────────────────────────
step "System packages and updates"
apt-get update -q
apt-get -y -q upgrade
apt-get install -y -q --no-install-recommends \
  ufw fail2ban unattended-upgrades apt-listchanges ca-certificates curl gnupg jq \
  needrestart rsync chrony
info "installed: ufw fail2ban unattended-upgrades curl jq chrony"

step "Time zone and clock"
timedatectl set-timezone UTC
systemctl enable --now chrony >/dev/null
info "timezone UTC (the apps store UTC and display Asia/Dubai)"

# ─────────────────────────────────────────────────────────────────────────────
step "Deploy user: $DEPLOY_USER"
if id "$DEPLOY_USER" >/dev/null 2>&1; then
  info "user exists"
else
  adduser --disabled-password --gecos "FlyDesk deploy" "$DEPLOY_USER" >/dev/null
  info "created user (password login disabled)"
fi
passwd -l "$DEPLOY_USER" >/dev/null 2>&1 || true

home_dir="$(getent passwd "$DEPLOY_USER" | cut -d: -f6)"
install -d -m 700 -o "$DEPLOY_USER" -g "$DEPLOY_USER" "$home_dir/.ssh"
auth_keys="$home_dir/.ssh/authorized_keys"
touch "$auth_keys"
added=0
add_key() {
  local key="$1"
  [[ -z "$key" || "$key" =~ ^# ]] && return 0
  if ! grep -qxF "$key" "$auth_keys"; then
    printf '%s\n' "$key" >>"$auth_keys"
    added=$((added + 1))
  fi
}
if [[ -n "$DEPLOY_SSH_PUBKEY" ]]; then
  while IFS= read -r k; do add_key "$k"; done <<<"$DEPLOY_SSH_PUBKEY"
elif [[ -s /root/.ssh/authorized_keys ]]; then
  info "DEPLOY_SSH_PUBKEY empty: copying root's authorized_keys"
  while IFS= read -r k; do add_key "$k"; done </root/.ssh/authorized_keys
fi
chown "$DEPLOY_USER:$DEPLOY_USER" "$auth_keys"
chmod 600 "$auth_keys"
key_count="$(grep -cE '^(ssh-|ecdsa-|sk-)' "$auth_keys" || true)"
info "authorized keys: $key_count ($added added now)"
[[ "$key_count" -ge 1 ]] || die "no SSH key for $DEPLOY_USER; set DEPLOY_SSH_PUBKEY. Refusing to lock down SSH."

if [[ "$GRANT_SUDO" == "yes" ]]; then
  write_file "/etc/sudoers.d/90-flydesk-$DEPLOY_USER" 0440 <<EOF || true
# Managed by infra/scripts/harden-server.sh
$DEPLOY_USER ALL=(ALL) NOPASSWD:ALL
EOF
  visudo -cf "/etc/sudoers.d/90-flydesk-$DEPLOY_USER" >/dev/null || die "sudoers file invalid"
else
  rm -f "/etc/sudoers.d/90-flydesk-$DEPLOY_USER"
  info "no sudo for $DEPLOY_USER"
fi

# ─────────────────────────────────────────────────────────────────────────────
step "SSH: keys only, no root login, no passwords"
# 00- prefix: sshd uses the first value it reads, so this wins over cloud-init's 50-cloud-init.conf.
if write_file /etc/ssh/sshd_config.d/00-flydesk.conf 0644 <<EOF; then
# Managed by infra/scripts/harden-server.sh
Port $SSH_PORT
PermitRootLogin no
PasswordAuthentication no
KbdInteractiveAuthentication no
PubkeyAuthentication yes
AuthenticationMethods publickey
PermitEmptyPasswords no
MaxAuthTries 3
LoginGraceTime 30
X11Forwarding no
AllowAgentForwarding no
# Local forwarding stays on: admin UIs are reached with ssh -L (see docs/DEPLOYMENT.md).
AllowTcpForwarding local
ClientAliveInterval 300
ClientAliveCountMax 2
AllowUsers $DEPLOY_USER
EOF
  sshd -t || die "sshd config test failed; not restarting ssh"
  systemctl daemon-reload
  systemctl restart ssh.socket 2>/dev/null || true
  systemctl restart ssh
  info "ssh restarted. Keep this session open and test a new login as $DEPLOY_USER before closing it."
fi

# ─────────────────────────────────────────────────────────────────────────────
step "Firewall (UFW)"
ufw --force default deny incoming >/dev/null
ufw --force default allow outgoing >/dev/null
if [[ -n "$ADMIN_CIDR" ]]; then
  ufw allow from "$ADMIN_CIDR" to any port "$SSH_PORT" proto tcp comment 'ssh admin' >/dev/null
  info "ssh $SSH_PORT/tcp allowed from $ADMIN_CIDR only"
  # Remove a previous open-to-all rule if present.
  ufw --force delete limit "$SSH_PORT/tcp" >/dev/null 2>&1 || true
else
  ufw limit "$SSH_PORT/tcp" comment 'ssh (rate limited)' >/dev/null
  info "ssh $SSH_PORT/tcp open to all, rate limited (set ADMIN_CIDR to restrict)"
fi
ufw allow 80/tcp comment 'http (ACME + redirect)' >/dev/null
ufw allow 443/tcp comment 'https' >/dev/null
ufw allow 443/udp comment 'http3' >/dev/null
info "80/tcp, 443/tcp, 443/udp allowed"
if [[ -n "$WIREGUARD_PORT" ]]; then
  ufw allow "$WIREGUARD_PORT/udp" comment 'wireguard' >/dev/null
  info "wireguard $WIREGUARD_PORT/udp allowed"
fi
ufw --force enable >/dev/null
ufw status verbose | sed 's/^/    /'
warn "Docker publishes ports around UFW. Only Caddy may publish on 0.0.0.0; admin UIs bind to ADMIN_BIND_IP."

# ─────────────────────────────────────────────────────────────────────────────
step "fail2ban"
if write_file /etc/fail2ban/jail.d/flydesk.local 0644 <<EOF; then
# Managed by infra/scripts/harden-server.sh
[DEFAULT]
bantime = 1h
bantime.increment = true
findtime = 10m
maxretry = 5
backend = systemd

[sshd]
enabled = true
port = $SSH_PORT
EOF
  systemctl restart fail2ban || true
fi
systemctl enable --now fail2ban >/dev/null
fail2ban-client status sshd 2>/dev/null | sed 's/^/    /' || warn "fail2ban sshd jail not reporting yet"

# ─────────────────────────────────────────────────────────────────────────────
step "Unattended security upgrades"
write_file /etc/apt/apt.conf.d/20auto-upgrades 0644 <<'EOF' || true
APT::Periodic::Update-Package-Lists "1";
APT::Periodic::Unattended-Upgrade "1";
APT::Periodic::AutocleanInterval "7";
EOF
write_file /etc/apt/apt.conf.d/52flydesk-unattended-upgrades 0644 <<'EOF' || true
// Managed by infra/scripts/harden-server.sh
Unattended-Upgrade::Remove-Unused-Kernel-Packages "true";
Unattended-Upgrade::Remove-Unused-Dependencies "true";
// Reboots are scheduled by a human (docs/RUNBOOK.md): a surprise reboot restarts the database.
Unattended-Upgrade::Automatic-Reboot "false";
EOF
systemctl enable --now unattended-upgrades >/dev/null
info "security updates install daily; check /var/run/reboot-required weekly"

# ─────────────────────────────────────────────────────────────────────────────
step "Kernel and memory settings"
if write_file /etc/sysctl.d/90-flydesk.conf 0644 <<'EOF'; then
# Managed by infra/scripts/harden-server.sh
# Redis background saves need overcommit.
vm.overcommit_memory = 1
vm.swappiness = 10
net.core.somaxconn = 4096
# Basic network hardening
net.ipv4.conf.all.rp_filter = 1
net.ipv4.conf.all.accept_redirects = 0
net.ipv4.conf.all.send_redirects = 0
net.ipv6.conf.all.accept_redirects = 0
net.ipv4.tcp_syncookies = 1
kernel.kptr_restrict = 2
kernel.dmesg_restrict = 1
EOF
  sysctl --system >/dev/null || true
fi
if [[ "$SWAP_SIZE" != "0" ]] && ! swapon --show | grep -q .; then
  fallocate -l "$SWAP_SIZE" /swapfile
  chmod 600 /swapfile
  mkswap /swapfile >/dev/null
  swapon /swapfile
  grep -q '^/swapfile ' /etc/fstab || echo '/swapfile none swap sw 0 0' >>/etc/fstab
  info "created $SWAP_SIZE swap file"
else
  info "swap: $(swapon --show --noheadings | awk '{print $1" "$3}' | tr '\n' ' ')"
fi

# ─────────────────────────────────────────────────────────────────────────────
step "Docker Engine (Docker's apt repository)"
if ! command -v docker >/dev/null 2>&1 || ! docker compose version >/dev/null 2>&1; then
  for pkg in docker.io docker-doc docker-compose docker-compose-v2 podman-docker containerd runc; do
    if dpkg -s "$pkg" >/dev/null 2>&1; then apt-get remove -y -q "$pkg"; info "removed distro package $pkg"; fi
  done
  install -m 0755 -d /etc/apt/keyrings
  curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
  chmod a+r /etc/apt/keyrings/docker.asc
  write_file /etc/apt/sources.list.d/docker.sources 0644 <<EOF || true
Types: deb
URIs: https://download.docker.com/linux/ubuntu
Suites: ${UBUNTU_CODENAME:-$VERSION_CODENAME}
Components: stable
Signed-By: /etc/apt/keyrings/docker.asc
EOF
  apt-get update -q
  apt-get install -y -q docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
else
  info "docker already installed: $(docker --version)"
fi
if write_file /etc/docker/daemon.json 0644 <<'EOF'; then
{
  "log-driver": "json-file",
  "log-opts": { "max-size": "20m", "max-file": "5" },
  "live-restore": true,
  "no-new-privileges": true,
  "userland-proxy": false
}
EOF
  systemctl restart docker
fi
systemctl enable --now docker containerd >/dev/null
if id -nG "$DEPLOY_USER" | grep -qw docker; then
  info "$DEPLOY_USER already in docker group"
else
  usermod -aG docker "$DEPLOY_USER"
  info "added $DEPLOY_USER to docker group (root-equivalent: protect this account's keys)"
fi
docker compose version | sed 's/^/    /'

# ─────────────────────────────────────────────────────────────────────────────
step "FlyDesk directories under $FLYDESK_ROOT"
install -d -m 750 -o "$DEPLOY_USER" -g "$DEPLOY_USER" \
  "$FLYDESK_ROOT" "$FLYDESK_ROOT/releases" "$FLYDESK_ROOT/backups" "$FLYDESK_ROOT/logs" "$FLYDESK_ROOT/state"
if [[ -f "$FLYDESK_ROOT/.env" ]]; then
  chown "$DEPLOY_USER:$DEPLOY_USER" "$FLYDESK_ROOT/.env"
  chmod 600 "$FLYDESK_ROOT/.env"
  info ".env present, permissions set to 600"
else
  info "create $FLYDESK_ROOT/.env from .env.example, then: chmod 600 $FLYDESK_ROOT/.env"
fi

step "Done"
info "Next: log in as $DEPLOY_USER in a NEW terminal before closing this one, then follow docs/DEPLOYMENT.md."
