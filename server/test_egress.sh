#!/usr/bin/env bash
# Prove the egress recording pipeline with a real publisher in the room.
set -uo pipefail
cd /opt/gradroom-stack
set -a; . ./.env; set +a
export LIVEKIT_URL=ws://127.0.0.1:7880
export LIVEKIT_API_KEY LIVEKIT_API_SECRET

python3 - <<'PY' > /tmp/room.txt
import json, urllib.request
BASE="http://127.0.0.1:8000/api/v1"
import os
env={}
for line in open("/opt/gradroom-stack/.env"):
    line=line.strip()
    if line and "=" in line and not line.startswith("#"):
        k,v=line.split("=",1); env[k]=v
def call(p,m="GET",b=None,t=None):
    d=json.dumps(b).encode() if b is not None else None
    r=urllib.request.Request(BASE+p,data=d,method=m); r.add_header("Content-Type","application/json")
    if t: r.add_header("Authorization","Bearer "+t)
    with urllib.request.urlopen(r,timeout=20) as x:
        raw=x.read(); return json.loads(raw) if raw else None
tok=call("/auth/login","POST",{"email":"instructor@gradroom.app","password":"Instructor123!"})["access_token"]
cs=call("/classes?scope=mine",t=tok)
k=[c for c in cs if c["status"] in ("scheduled","live")][0]
open("/tmp/token.txt","w").write(tok)
print(k["id"])
PY
CLASS_ID=$(cat /tmp/room.txt)
ROOM="class-$CLASS_ID"
echo "room=$ROOM"

lk room join --publish-demo -i "test-publisher" -r "$ROOM" > /tmp/lk.log 2>&1 &
LK_PID=$!
sleep 12
echo "publisher alive: $(kill -0 $LK_PID 2>/dev/null && echo yes || echo no)"

python3 - <<PY
import json, time, urllib.request
BASE="http://127.0.0.1:8000/api/v1"
tok=open("/tmp/token.txt").read().strip()
def call(p,m="GET",b=None):
    d=json.dumps(b).encode() if b is not None else None
    r=urllib.request.Request(BASE+p,data=d,method=m)
    r.add_header("Content-Type","application/json"); r.add_header("Authorization","Bearer "+tok)
    try:
        with urllib.request.urlopen(r,timeout=30) as x:
            raw=x.read(); return x.status,(json.loads(raw) if raw else None)
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode()[:200]
cid="$CLASS_ID"
print("start:", call(f"/classes/{cid}/recordings/start","POST"))
time.sleep(25)
print("stop:", call(f"/classes/{cid}/recordings/stop","POST"))
for i in range(18):
    time.sleep(5)
    s,lst=call(f"/classes/{cid}/recordings")
    latest=lst[0] if isinstance(lst,list) and lst else {}
    print(f"  t+{(i+1)*5}s", latest.get("status"), latest.get("file_name"), latest.get("size_bytes"), latest.get("error") or "")
    if latest.get("status") in ("completed","failed"):
        break
PY
kill $LK_PID 2>/dev/null
echo "== files"
sudo -n ls -la /opt/gradroom-stack/data/recordings | tail -3
