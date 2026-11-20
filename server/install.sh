#!/usr/bin/env bash
# Install/refresh the Gradroom backend stack on 150.136.55.240.
set -euo pipefail
cd /opt/gradroom-stack

if [ ! -f .env ]; then
  cat > .env <<EOF
POSTGRES_PASSWORD=$(openssl rand -hex 24)
JWT_SECRET=$(openssl rand -hex 48)
LIVEKIT_API_KEY=gradroomlk
LIVEKIT_API_SECRET=$(openssl rand -hex 32)
LIVEKIT_PUBLIC_URL=wss://gradroom.steprotech.com
PUBLIC_ORIGIN=https://gradroom.steprotech.com
COOKIE_SECURE=true
ADMIN_EMAIL=admin@gradroom.steprotech.com
ADMIN_PASSWORD=$(openssl rand -base64 24 | tr -d '/+=' | cut -c1-20)
SEED_DEMO=true
EOF
  chmod 600 .env
  echo "generated .env"
fi

set -a
# shellcheck disable=SC1091
. ./.env
set +a

# Render livekit.yaml and egress.yaml from .env so the API key/secret match everywhere.
cat > livekit/livekit.yaml <<EOF
port: 7880
bind_addresses:
  - ""
rtc:
  tcp_port: 7881
  udp_port: 7882
  use_external_ip: true
redis:
  address: redis:6379
turn:
  enabled: false
logging:
  level: info
  json: false
room:
  auto_create: true
  empty_timeout: 300
  departure_timeout: 20
  max_participants: 25
keys:
  ${LIVEKIT_API_KEY}: ${LIVEKIT_API_SECRET}
webhook:
  api_key: ${LIVEKIT_API_KEY}
  urls:
    - http://api:8000/api/v1/webhooks/livekit
EOF

cat > egress/egress.yaml <<EOF
log_level: info
api_key: ${LIVEKIT_API_KEY}
api_secret: ${LIVEKIT_API_SECRET}
ws_url: ws://livekit:7880
redis:
  address: redis:6379
health_port: 7889
prometheus_port: 0
insecure: true
cpu_cost:
  room_composite_cpu_cost: 0.5
  web_cpu_cost: 0.5
  track_composite_cpu_cost: 0.5
  track_cpu_cost: 0.25
EOF

mkdir -p data/postgres data/recordings/videos data/uploads
# egress runs as uid 1001 inside its container and must own the recording volume
chown -R 1001:1001 data/recordings
chmod -R 775 data/recordings
chmod 755 data/uploads

docker compose build api
docker compose up -d db redis livekit
sleep 6
docker compose up -d api egress
sleep 8
docker compose ps
