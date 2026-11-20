# Gradroom deployment (Chalkline)

Live at **https://gradroom.steprotech.com** on OCI instance 150.136.55.240 (ericattah06 tenancy, ARM64 Ampere A1).
Frontend on `127.0.0.1:3100` (systemd `gradroom`), backend stack in `/opt/gradroom-stack` (Docker Compose), Caddy terminates TLS and routes.

## Topology

```
browser ──TLS──> Caddy :443
                  ├── /            → 127.0.0.1:3100   TanStack Start SSR (systemd: gradroom)
                  ├── /api/*       → 127.0.0.1:8000   FastAPI (container: api)
                  ├── /rtc*        → 127.0.0.1:7880   LiveKit signalling (ws)
                  └── /twirp/*     → 127.0.0.1:7880   LiveKit server API
browser ──WebRTC media──> 150.136.55.240:7882/udp   (single-port ICE, 7881/tcp failover)
containers: db (postgres:16), redis, livekit, egress, api
```

## Services

| Unit                         | What                            | Notes                                                       |
| ---------------------------- | ------------------------------- | ----------------------------------------------------------- |
| `gradroom.service`           | Frontend SSR                    | `/opt/gradroom`, `node .output/server/index.mjs`, port 3100 |
| `caddy.service`              | TLS + reverse proxy             | `/etc/caddy/Caddyfile`, Let's Encrypt auto-renew            |
| `gradroom-stack-*` (compose) | db, redis, livekit, egress, api | `/opt/gradroom-stack/docker-compose.yml`                    |

## Common operations

```bash
# stack status / logs
cd /opt/gradroom-stack && docker compose ps
docker logs -f gradroom-stack-api-1
docker logs -f gradroom-stack-egress-1

# restart API after a code change (rebuild required)
cd /opt/gradroom-stack && docker compose build api && docker compose up -d --no-deps api

# frontend rebuild
cd /opt/gradroom && NITRO_PRESET=node-server bun run build && sudo systemctl restart gradroom

# full stack refresh (also re-renders livekit/egress config from .env)
cd /opt/gradroom-stack && ./install.sh
```

**Never ship the yaml templates over the rendered files**: `install.sh` renders `livekit/livekit.yaml` and
`egress/egress.yaml` from `.env`. After it runs, keep them as-is and restart the containers so they reload.

## Configuration

Secrets live only in `/opt/gradroom-stack/.env` (mode 0600, not in git):

- `POSTGRES_PASSWORD`, `JWT_SECRET`, `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET`
- `ADMIN_EMAIL`, `ADMIN_PASSWORD` (seeded once at first boot)
- `PUBLIC_ORIGIN=https://gradroom.steprotech.com`, `LIVEKIT_PUBLIC_URL=wss://gradroom.steprotech.com`
- `COOKIE_SECURE=true`, `SEED_DEMO=true` (demo accounts below)

Retrieve the admin password on the server:

```bash
sudo grep '^ADMIN_PASSWORD=' /opt/gradroom-stack/.env
```

## Data and backups

| Path                                         | Contents                                      |
| -------------------------------------------- | --------------------------------------------- |
| `/opt/gradroom-stack/data/postgres`          | Postgres data directory                       |
| `/opt/gradroom-stack/data/recordings/videos` | MP4 recordings (uid 1001, egress writes here) |
| `/opt/gradroom-stack/data/uploads`           | Shared documents (PDF/images)                 |

```bash
# database dump
docker exec gradroom-stack-db-1 pg_dump -U gradroom gradroom | gzip > ~/gradroom-$(date +%F).sql.gz
# recordings
tar czf ~/gradroom-recordings-$(date +%F).tar.gz -C /opt/gradroom-stack/data recordings
```

## Recording

Recording is LiveKit Egress (room composite, 1280x720 @15fps, H.264/AAC). Host presses **Record** in the room.

- Egress refuses jobs when no participant is in the room (API returns 409 with a clear message).
- Egress runs with `cpus: 1.2` and `mem_limit: 2g`. Its CPU cost model is tuned to 0.5 so jobs are accepted on this 2 vCPU box.
- Output path must be **absolute** (`/out/videos/<file>.mp4`); a relative path resolves against the container root and fails with `mkdir: permission denied`.
- `/out` must be owned by uid 1001 (the `egress` user) or the mp4 cannot be written.
- Completion is reported by the `egress_ended` webhook; the file size is read from disk at that moment.

## Firewall

OCI security list allows all TCP/UDP; the host iptables is the real boundary (`/etc/iptables/rules.v4`).
Open ports: 22, 80, 443, 7881/tcp, 7882/udp, 3478/udp, 5349/tcp. The app port 3100 and API 8000 stay on loopback.

New ACCEPT rules must be inserted **before** the trailing `REJECT` rule, then `netfilter-persistent save`.

## Demo accounts

| Role       | Email                   | Password       |
| ---------- | ----------------------- | -------------- |
| Instructor | instructor@gradroom.app | Instructor123! |
| Student    | student@gradroom.app    | Student123!    |

These exist only because `SEED_DEMO=true`. Set it to `false` for production and remove the rows.

## Limits on this host

2 vCPU / 6 GB ARM. Comfortable for roughly 6 to 10 participants at 720p without recording, fewer while a
recording runs. There is no TURN server yet: clients behind symmetric NAT or UDP-blocking networks may fail to
connect media. Enable LiveKit's built-in TURN (`turn.enabled` plus 5349/tcp) if that shows up in the field.

## Rollback

- Frontend: `cd /opt/gradroom && git log --oneline` then rebuild from a previous commit; service restart only affects the UI.
- Backend: `cd /opt/gradroom-stack && docker compose down` stops the stack; the DB volume persists.
- The whole stack is additive: nothing else runs on this host.
