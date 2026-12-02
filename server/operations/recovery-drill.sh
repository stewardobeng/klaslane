#!/usr/bin/env bash
set -euo pipefail
umask 077

if [[ $# != 3 ]]; then
  printf 'Usage: %s COMPOSE_DIRECTORY PRIVATE_BACKUP_DIRECTORY SAMPLE_MP4\n' "$0" >&2
  exit 2
fi

stack=$(realpath "$1")
backup=$(realpath "$2")
sample=$(realpath "$3")
if [[ ! -d "$backup" || ! -f "$sample" || "$sample" != "$stack/data/recordings/"* ]]; then
  printf 'Choose an existing private backup directory and a recording from this stack.\n' >&2
  exit 2
fi

cd "$stack"
database_image=$(docker inspect --format '{{.Config.Image}}' "$(docker compose ps -q db)")
api_image=$(docker inspect --format '{{.Config.Image}}' "$(docker compose ps -q api)")
bundle=$(mktemp -d "$backup/recovery-$(date -u +%Y%m%d)-XXXXXXXX")
restore_container="klaslane-${bundle##*/}"
trap 'docker container rm -f "$restore_container" >/dev/null 2>&1 || true' EXIT

docker compose exec -T db sh -c 'pg_dump --format=custom --no-owner --no-acl -U "$POSTGRES_USER" "$POSTGRES_DB"' > "$bundle/postgres.dump"
cp -- "$sample" "$bundle/recording.mp4"
(
  cd "$bundle"
  sha256sum postgres.dump recording.mp4 > SHA256SUMS
  sha256sum -c SHA256SUMS
)

docker run --detach --network none --name "$restore_container" \
  --env POSTGRES_HOST_AUTH_METHOD=trust --env POSTGRES_DB=recovery "$database_image" >/dev/null
for attempt in {1..30}; do
  if docker exec "$restore_container" pg_isready -q -h 127.0.0.1 -U postgres -d recovery; then
    break
  fi
  sleep 1
done
docker exec -i "$restore_container" pg_restore --exit-on-error --no-owner --no-acl \
  -U postgres -d recovery < "$bundle/postgres.dump"
docker exec "$restore_container" psql -X -v ON_ERROR_STOP=1 -U postgres -d recovery -c \
  "SELECT (SELECT count(*) FROM classrooms) AS classrooms, (SELECT count(*) FROM recordings) AS recordings;"

docker run --rm --network none --entrypoint ffprobe \
  --mount "type=bind,source=$bundle,target=/recovery,readonly" "$api_image" \
  -v error -select_streams v:0 -show_entries stream=codec_name,width,height \
  -of json /recovery/recording.mp4
printf 'Recovery drill completed. Local backup bundle: %s\n' "$bundle"
