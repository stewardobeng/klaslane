#!/usr/bin/env bash
# Run from the deployment directory to adjust the existing compressor in place.
set -euo pipefail

worker=$(docker compose ps -q recording-compressor)
if [ -z "$worker" ]; then
  exit 0
fi

limit=0.60
nanocpus=600000000
# Keep the conservative limit whenever the database cannot confirm the host is idle.
if live=$(timeout 3s docker compose exec -T db psql -X -U gradroom -d gradroom -Atq -v ON_ERROR_STOP=1 \
  -c "SELECT EXISTS (SELECT 1 FROM classes WHERE status = 'live');") && [ "$live" = f ]; then
  limit=$(nproc)
  nanocpus=$((limit * 1000000000))
fi

current=$(docker inspect --format '{{.HostConfig.NanoCpus}}' "$worker")
if [ "$current" != "$nanocpus" ]; then
  docker update --cpus "$limit" "$worker" >/dev/null
  printf 'Recording compressor CPU limit set to %s\n' "$limit"
fi
