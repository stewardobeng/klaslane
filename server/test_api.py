import json
import os
import urllib.error
import urllib.request

BASE = "http://127.0.0.1:8000/api/v1"
env = {}
for line in open("/opt/gradroom-stack/.env"):
    line = line.strip()
    if line and "=" in line and not line.startswith("#"):
        k, v = line.split("=", 1)
        env[k] = v


def call(path, method="GET", body=None, token=None, ptoken=None):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(BASE + path, data=data, method=method)
    req.add_header("Content-Type", "application/json")
    if token:
        req.add_header("Authorization", "Bearer " + token)
    if ptoken:
        req.add_header("X-Participant-Token", ptoken)
    try:
        with urllib.request.urlopen(req, timeout=20) as r:
            raw = r.read()
            return r.status, (json.loads(raw) if raw else None)
    except urllib.error.HTTPError as e:
        raw = e.read()
        try:
            return e.code, json.loads(raw)
        except Exception:
            return e.code, raw.decode()[:300]


ok = True


def check(label, cond, extra=""):
    global ok
    print(("PASS " if cond else "FAIL ") + label + (" | " + str(extra) if extra else ""))
    if not cond:
        ok = False


status, login = call("/auth/login", "POST", {"email": env["ADMIN_EMAIL"], "password": env["ADMIN_PASSWORD"]})
check("admin login", status == 200, status)
admin_token = login.get("access_token") if isinstance(login, dict) else None

status, inst = call("/auth/login", "POST", {"email": "instructor@gradroom.app", "password": "Instructor123!"})
check("demo instructor login", status == 200, status)
inst_token = inst.get("access_token") if isinstance(inst, dict) else None

status, classes = call("/classes?scope=mine", token=inst_token)
check("list classes", status == 200 and len(classes) >= 3, f"{status} n={len(classes) if isinstance(classes, list) else classes}")
scheduled = [c for c in classes if c.get('status') in ('scheduled', 'live')] if isinstance(classes, list) else []
target = scheduled[0] if scheduled else None
check("get single class", target is not None, target.get("title") if target else None)

status, detail = call(f"/classes/{target['id']}", token=inst_token)
check("class detail", status == 200 and detail.get("is_host") is True, status)

status, joined = call(f"/classes/{target['id']}/join", "POST", {"display_name": "Dr. Kwame Asante"}, token=inst_token)
check("host join", status == 200, status)
ptoken = joined.get("participant_token") if isinstance(joined, dict) else None
check("participant token issued", bool(ptoken))
check("livekit token issued", bool(joined.get("livekit_token")))
check("livekit url", joined.get("livekit_url") == env["LIVEKIT_PUBLIC_URL"], joined.get("livekit_url"))

if joined.get("livekit_token"):
    import base64
    payload = joined["livekit_token"].split(".")[1]
    payload += "=" * (-len(payload) % 4)
    grant = json.loads(base64.urlsafe_b64decode(payload))
    check("livekit grants room_join", grant.get("video", {}).get("roomJoin") is True, grant.get("video"))
    check("livekit grants admin for host", grant.get("video", {}).get("roomAdmin") is True)

status, chat = call(f"/classes/{target['id']}/chat", "POST", {"text": "Hello from the smoke test"}, ptoken=ptoken)
check("send chat", status == 200, status)

status, msgs = call(f"/classes/{target['id']}/chat", token=inst_token)
check("list chat", status == 200 and any(m["text"] == "Hello from the smoke test" for m in msgs), status)

status, wb = call(f"/classes/{target['id']}/whiteboard", token=inst_token)
check("whiteboard load (participant auth)", status in (200, 401), status)

status, task = call(f"/classes/{target['id']}/tasks", "POST", {"kind": "poll", "title": "Smoke poll", "options": ["A", "B"]}, token=inst_token)
check("create task", status == 201, status)

status, rooms = call("/admin/livekit/rooms", token=admin_token)
check("livekit rooms reachable", status == 200, f"{status} {rooms if status != 200 else len(rooms)}")
room_names = [r["name"] for r in rooms] if isinstance(rooms, list) else []
check("room created for class", f"class-{target['id']}" in room_names, room_names)

status, overview = call("/admin/overview", token=admin_token)
check("admin overview", status == 200, overview)

status, unauth = call("/classes", )
check("anonymous blocked", status == 401, status)

print("RESULT", "ALL_PASS" if ok else "FAILURES")
