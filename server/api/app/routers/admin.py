"""Admin endpoints and health probes."""
from __future__ import annotations

import shutil
import time
import uuid
from pathlib import Path
from typing import Any

from fastapi import APIRouter, HTTPException
from sqlalchemy import func, select

from ..config import settings
from ..deps import AdminUser, DbSession
from ..livekit_pool import inspect_pool
from ..models import Class, ClassStatus, Recording, SchoolMember, User, UserRole
from ..schemas import ClassOut, UserOut

router = APIRouter(tags=["admin"])


class AdminUserOut(UserOut):
    school_admin: bool


@router.get("/healthz")
def healthz():
    return {"status": "ok", "service": "gradroom-api"}


@router.get("/readyz")
def readyz(db: DbSession):
    db.execute(select(1))
    return {"status": "ready"}


@router.get("/admin/overview")
def overview(user: AdminUser, db: DbSession):
    return {
        "users": int(db.scalar(select(func.count(User.id))) or 0),
        "instructors": int(db.scalar(select(func.count(User.id)).where(User.role == UserRole.instructor)) or 0),
        "students": int(db.scalar(select(func.count(User.id)).where(User.role == UserRole.student)) or 0),
        "classes": int(db.scalar(select(func.count(Class.id))) or 0),
        "live_classes": int(db.scalar(select(func.count(Class.id)).where(Class.status == ClassStatus.live)) or 0),
        "recordings": int(db.scalar(select(func.count(Recording.id))) or 0),
    }


def _cpu_times() -> tuple[int, int]:
    with Path("/proc/stat").open() as stats:
        counters = [int(value) for value in stats.readline().split()[1:9]]
    return sum(counters), counters[3] + counters[4]


@router.get("/admin/system-usage")
def system_usage(user: AdminUser, db: DbSession):
    total_before, idle_before = _cpu_times()
    with Path("/proc/meminfo").open() as stats:
        memory = {
            parts[0]: int(parts[1]) * 1024
            for line in stats
            if (parts := line.split()) and parts[0] in ("MemTotal:", "MemAvailable:")
        }
    disk = shutil.disk_usage(settings.recordings_dir)
    recorded_bytes = db.scalar(select(func.coalesce(func.sum(Recording.size_bytes), 0)))
    time.sleep(0.2)
    total_after, idle_after = _cpu_times()
    elapsed = total_after - total_before
    cpu_percent = 100 * (elapsed - (idle_after - idle_before)) / elapsed if elapsed > 0 else 0
    return {
        "cpu_percent": round(max(0, min(100, cpu_percent)), 1),
        "memory": {"used_bytes": memory["MemTotal:"] - memory["MemAvailable:"], "total_bytes": memory["MemTotal:"]},
        "storage": {"used_bytes": disk.used, "total_bytes": disk.total},
        "recording_bytes": int(recorded_bytes),
    }


@router.get("/admin/users", response_model=list[AdminUserOut])
def list_users(user: AdminUser, db: DbSession):
    manages_school = select(SchoolMember.user_id).where(
        SchoolMember.user_id == User.id, SchoolMember.role == "admin",
    ).exists()
    rows = db.execute(select(User, manages_school).order_by(User.created_at.desc()).limit(200))
    return [
        AdminUserOut(**UserOut.model_validate(account).model_dump(), school_admin=school_admin)
        for account, school_admin in rows
    ]


@router.patch("/admin/users/{user_id}", response_model=UserOut)
def update_user(user_id: uuid.UUID, payload: dict[str, Any], user: AdminUser, db: DbSession):
    target = db.get(User, user_id)
    if not target:
        raise HTTPException(status_code=404, detail="User not found")
    if payload.get("role") in ("admin", "instructor", "student"):
        target.role = UserRole(payload["role"])
    if "is_active" in payload:
        target.is_active = bool(payload["is_active"])
    if payload.get("name"):
        target.name = str(payload["name"])[:120]
    db.commit()
    return UserOut.model_validate(target)


@router.get("/admin/livekit/rooms")
async def livekit_rooms(user: AdminUser, db: DbSession):
    return [
        {**room, "provider_id": entry.provider.id, "provider_name": entry.provider.name}
        for entry in await inspect_pool(db)
        for room in entry.rooms or []
    ]


@router.get("/admin/classes", response_model=list[ClassOut])
def all_classes(user: AdminUser, db: DbSession):
    rows = db.scalars(select(Class).order_by(Class.start_at.desc()).limit(200)).all()
    out = []
    for c in rows:
        o = ClassOut.model_validate(c)
        o.is_host = True
        out.append(o)
    return out
