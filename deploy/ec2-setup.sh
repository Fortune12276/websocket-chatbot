#!/usr/bin/env bash
# One-shot setup for the chatbot on a fresh Ubuntu 22.04 or 24.04 EC2 instance.
#
# Run it on the server, from inside the cloned repo:
#   bash deploy/ec2-setup.sh
#
# Safe to run again after a `git pull`; it reinstalls dependencies and
# reloads the app without downtime.

set -euo pipefail

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
APP_USER="$(whoami)"
cd "$APP_DIR"

echo "==> [1/5] Installing Node.js 22, Nginx and git"
if ! command -v node >/dev/null 2>&1 || [[ "$(node -v | cut -c2- | cut -d. -f1)" -lt 20 ]]; then
  curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
  sudo apt-get install -y nodejs
fi
sudo apt-get install -y nginx git
echo "    node $(node -v), npm $(npm -v)"

echo "==> [2/5] Installing app dependencies"
npm ci --omit=dev

echo "==> [3/5] Starting the app with pm2"
if ! command -v pm2 >/dev/null 2>&1; then
  sudo npm install -g pm2
fi
pm2 startOrReload deploy/ecosystem.config.cjs
pm2 save
# Make pm2 (and the app) start again automatically after a reboot
sudo env PATH="$PATH" pm2 startup systemd -u "$APP_USER" --hp "$HOME" >/dev/null

echo "==> [4/5] Configuring Nginx as a reverse proxy on port 80"
sudo cp deploy/nginx-chatbot.conf /etc/nginx/sites-available/chatbot
sudo ln -sf /etc/nginx/sites-available/chatbot /etc/nginx/sites-enabled/chatbot
sudo rm -f /etc/nginx/sites-enabled/default
sudo nginx -t
sudo systemctl enable --now nginx
sudo systemctl reload nginx

echo "==> [5/5] Checking that everything answers"
sleep 2
curl -fsS http://127.0.0.1:3000/health && echo "   <- Node app OK"
curl -fsS http://127.0.0.1/health && echo "   <- Nginx proxy OK"
if (exec 3<>/dev/tcp/127.0.0.1/5000) 2>/dev/null; then echo "Raw TCP port 5000 OK"; else echo "Raw TCP port 5000 NOT answering"; fi

PUBLIC_IP="$(curl -fsS --max-time 3 https://checkip.amazonaws.com 2>/dev/null || echo "YOUR-EC2-PUBLIC-IP")"
echo
echo "Done."
echo "  Browser clients:  http://${PUBLIC_IP}"
echo "  Terminal clients: node tcp-client.js ${PUBLIC_IP} 5000"
echo "If either doesn't connect, check the security group allows inbound TCP 80 and 5000."
