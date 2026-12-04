#!/usr/bin/env bash
# Provisions a class, publishes a real video track with the LiveKit CLI, records it,
# verifies the produced MP4 with ffprobe, then removes the class.
set -uo pipefail
cd /opt/klaslane-stack
set -a; . ./.env; set +a

python3 - <<'PY' > /tmp/rec_class.txt
import json, urllib.request
from datetime import datetime, timedelta, timezone
B = "http://127.0.0.1:8000/api/v1"
env = {}
for line in open("/opt/klaslane-stack/.env"):
    line = line.strip()
    if line and "=" in line and not line.startswith("#"):
        k, v = line.split("=", 1); env[k] = v
def call(p, m="GET", b=None, t=None, pt=None):
    d = json.dumps(b).encode() if b is not None else None
    r = urllib.request.Request(B + p, data=d, method=m)
    r.add_header("Content-Type", "application/json")
    if t: r.add_header("Authorization", "Bearer " + t)
    if pt: r.add_header("X-Participant-Token", pt)
    with urllib.request.urlopen(r, timeout=25) as x:
        raw = x.read(); return json.loads(raw) if raw else None
tok = call("/auth/login", "POST", {"email": "instructor@gradroom.app", "password": "Instructor123!"})["access_token"]
k = call("/classes", "POST", {"title": "Recording verification", "subject": "Quality", "start_at":
    (datetime.now(timezone.utc) + timedelta(minutes=5)).isoformat(), "duration_min": 15, "waiting_room": False}, t=tok)
open("/tmp/rec_token.txt", "w").write(tok)
print(k["id"])
PY

CLASS_ID=$(cat /tmp/rec_class.txt)
ROOM="class-$CLASS_ID"
echo "class=$CLASS_ID"

export LIVEKIT_URL=ws://127.0.0.1:7880 LIVEKIT_API_KEY LIVEKIT_API_SECRET
lk room join --publish-demo -i rec-publisher -r "$ROOM" > /tmp/rec_lk.log 2>&1 &
LK_PID=$!
sleep 12

python3 - "$CLASS_ID" <<'PY'
import json, sys, time, urllib.request
cid = sys.argv[1]
B = "http://127.0.0.1:8000/api/v1"
tok = open("/tmp/rec_token.txt").read().strip()
def call(p, m="GET", b=None):
    d = json.dumps(b).encode() if b is not None else None
    r = urllib.request.Request(B + p, data=d, method=m)
    r.add_header("Content-Type", "application/json"); r.add_header("Authorization", "Bearer " + tok)
    try:
        with urllib.request.urlopen(r, timeout=30) as x:
            raw = x.read(); return x.status, (json.loads(raw) if raw else None)
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode()[:200]
print("join:", call(f"/classes/{cid}/join", "POST", {"display_name": "Host"})[0])
s, rec = call(f"/classes/{cid}/recordings/start", "POST")
print("start:", s)
if s != 200:
    sys.exit(1)
time.sleep(18)
print("stop:", call(f"/classes/{cid}/recordings/stop", "POST")[0])
for _ in range(20):
    time.sleep(4)
    _, rows = call(f"/classes/{cid}/recordings")
    r = rows[0]
    if r["status"] in ("completed", "failed"):
        print("status:", r["status"], "file:", r["file_name"], "bytes:", r["size_bytes"], "error:", r["error"])
        print("FILE", r["file_name"] or "")
        break
PY

kill $LK_PID 2>/dev/null
FILE=$(ls -t /opt/klaslane-stack/data/recordings/videos/*.mp4 2>/dev/null | head -1)
echo "== artifact"; ls -lh "$FILE"
docker exec klaslane-stack-api-1 ffprobe -v error -show_entries stream=codec_name,width,height \
  -show_entries format=duration,size -of default=noprint_wrappers=1 "/recordings/videos/$(basename "$FILE")" 2>&1 | head -8

echo "== cleanup"
sudo -n docker exec klaslane-stack-db-1 psql -U gradroom -d gradroom -c "DELETE FROM classes WHERE id = '$CLASS_ID';" 2>&1 | tail -1
