"""Repeatable API smoke suite: provisions its own class, exercises it, then cleans up."""

import json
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
        with urllib.request.urlopen(req, timeout=25) as r:
            raw = r.read()
            return r.status, (json.loads(raw) if raw else None)
    except urllib.error.HTTPError as e:
        raw = e.read()
        try:
            return e.code, json.loads(raw)
        except Exception:
            return e.code, raw.decode()[:300]


failures = []


def check(label, cond, extra=""):
    print(("PASS " if cond else "FAIL ") + label + (" | " + str(extra) if extra and not cond else ""))
    if not cond:
        failures.append(label)


status, admin = call("/auth/login", "POST", {"email": env["ADMIN_EMAIL"], "password": env["ADMIN_PASSWORD"]})
check("admin login", status == 200, status)
admin_token = admin.get("access_token") if isinstance(admin, dict) else None

status, inst = call("/auth/login", "POST", {"email": "instructor@gradroom.app", "password": "Instructor123!"})
check("instructor login", status == 200, status)
token = inst.get("access_token") if isinstance(inst, dict) else None

status, unauth = call("/classes")
check("anonymous blocked", status == 401, status)

from datetime import datetime, timedelta, timezone

start = (datetime.now(timezone.utc) + timedelta(minutes=5)).isoformat()
status, klass = call(
    "/classes",
    "POST",
    {"title": "API smoke class", "subject": "Quality", "description": "temporary", "start_at": start, "duration_min": 20, "waiting_room": False},
    token=token,
)
check("create class", status == 201, status)
cid = klass["id"] if isinstance(klass, dict) else None

try:
    status, detail = call(f"/classes/{cid}", token=token)
    check("class detail", status == 200 and detail.get("is_host") is True, status)

    status, joined = call(f"/classes/{cid}/join", "POST", {"display_name": "Dr. Kwame Asante"}, token=token)
    check("host join", status == 200, status)
    ptoken = joined.get("participant_token")
    check("participant token issued", bool(ptoken))
    check("livekit token issued", bool(joined.get("livekit_token")))
    check("livekit url", joined.get("livekit_url") == env["LIVEKIT_PUBLIC_URL"], joined.get("livekit_url"))

    if joined.get("livekit_token"):
        import base64

        payload = joined["livekit_token"].split(".")[1]
        payload += "=" * (-len(payload) % 4)
        grant = json.loads(base64.urlsafe_b64decode(payload))
        video = grant.get("video", {})
        check("livekit room_join grant", video.get("roomJoin") is True, video)
        check("livekit room_admin for host", video.get("roomAdmin") is True, video)

    status, msg = call(f"/classes/{cid}/chat", "POST", {"text": "smoke test message"}, ptoken=ptoken)
    check("send chat", status == 200, status)
    status, msgs = call(f"/classes/{cid}/chat", token=token)
    check("chat persisted", status == 200 and any(m["text"] == "smoke test message" for m in msgs), status)

    status, pages = call(f"/classes/{cid}/whiteboard", ptoken=ptoken)
    check("whiteboard for participant", status == 200, status)

    status, task = call(f"/classes/{cid}/tasks", "POST", {"kind": "poll", "title": "smoke poll", "options": ["A", "B"]}, token=token)
    check("create task", status == 201, status)
    if status == 201:
        status, _ = call(f"/classes/{cid}/tasks/{task['id']}/respond", "POST", {"answer_index": 0}, ptoken=ptoken)
        check("answer task", status == 200, status)

    status, rooms = call("/admin/livekit/rooms", token=admin_token)
    names = [r["name"] for r in rooms] if isinstance(rooms, list) else []
    check("livekit api reachable", status == 200, status)
    check("room exists for class", f"class-{cid}" in names, names)

    status, rec = call(f"/classes/{cid}/recordings", token=token)
    check("recordings list", status == 200, status)

    status, overview = call("/admin/overview", token=admin_token)
    check("admin overview", status == 200 and overview.get("classes", 0) >= 1, overview)

    status, _ = call("/classes", "GET", token=token)
    check("instructor sees own classes", status == 200, status)
finally:
    if cid:
        status, _ = call(f"/classes/{cid}", "DELETE", token=token)
        check("cleanup class", status == 204, status)

print("RESULT", "ALL_PASS" if not failures else f"{len(failures)} FAILURES: {failures}")
