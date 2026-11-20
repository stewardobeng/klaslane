"""Admin endpoints and health probes."""
from __future__ import annotations

import uuid
from typing import Any

from fastapi import APIRouter, HTTPException
from sqlalchemy import func, select

from .. import livekit_svc
from ..deps import AdminUser, DbSession
from ..models import Class, ClassStatus, Recording, User, UserRole
from ..schemas import ClassOut, UserOut

router = APIRouter(tags=["admin"])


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


@router.get("/admin/users", response_model=list[UserOut])
def list_users(user: AdminUser, db: DbSession):
    rows = db.scalars(select(User).order_by(User.created_at.desc()).limit(200)).all()
    return [UserOut.model_validate(u) for u in rows]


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
async def livekit_rooms(user: AdminUser):
    try:
        return await livekit_svc.list_rooms()
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"LiveKit unavailable: {exc}") from exc


@router.get("/admin/classes", response_model=list[ClassOut])
def all_classes(user: AdminUser, db: DbSession):
    rows = db.scalars(select(Class).order_by(Class.start_at.desc()).limit(200)).all()
    out = []
    for c in rows:
        o = ClassOut.model_validate(c)
        o.is_host = True
        out.append(o)
    return out
