#!/usr/bin/env bash
# Gradroom deploy/update. The repo is private, so code arrives as a git bundle
# from the operator host instead of a token on this server.
#   usage: ./deploy.sh [/path/to/gradroom.bundle]
set -euo pipefail
cd /opt/gradroom
export PATH=/home/ubuntu/.bun/bin:$PATH
BUNDLE="${1:-/tmp/gradroom.bundle}"
if [ -f "$BUNDLE" ]; then
  git fetch -q "$BUNDLE" "refs/heads/*:refs/remotes/bundle/*"
  git reset --hard -q bundle/main
  rm -f "$BUNDLE"
fi
bun install --frozen-lockfile
rm -rf .output .wrangler
NITRO_PRESET=node-server bun run build
sudo -n systemctl restart gradroom
sleep 4
curl -fsS -o /dev/null -w "gradroom local: %{http_code}\n" http://127.0.0.1:3100/
git log -1 --format="deployed %h %s"
