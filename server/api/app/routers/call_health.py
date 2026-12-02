"""Media connection measurements and provider capacity for support."""
import uuid
from datetime import timedelta
from typing import Literal

from fastapi import APIRouter, Response
from pydantic import BaseModel, Field
from sqlalchemy import func, select

from ..deps import AdminUser, DbSession
from ..livekit_pool import inspect_pool
from ..models import CallHealthEvent, Class, Recording, RecordingStatus, utcnow
from ..security import SlidingWindowLimiter
from ..tokens import ParticipantContext

router = APIRouter(tags=["call health"])
events_limiter = SlidingWindowLimiter(limit=24, window_seconds=300)


class HealthEventIn(BaseModel):
    event: Literal["connected", "connect_failed", "poor_connection", "reconnected", "microphone_failed"]
    duration_ms: int | None = Field(default=None, ge=0, le=600_000)


@router.post("/classes/{class_id}/call-health", status_code=204)
def record_event(class_id: uuid.UUID, event: HealthEventIn, ctx: ParticipantContext, db: DbSession):
    participant, klass = ctx
    events_limiter.check(f"call-health:{participant.id}")
    db.add(CallHealthEvent(class_id=klass.id, event=event.event, duration_ms=event.duration_ms))
    db.commit()
    return Response(status_code=204)


@router.get("/admin/call-health")
async def health_report(user: AdminUser, db: DbSession):
    since = utcnow() - timedelta(hours=24)
    counts = dict(db.execute(
        select(CallHealthEvent.event, func.count()).where(CallHealthEvent.at >= since)
        .group_by(CallHealthEvent.event)
    ).all())
    recordings = dict(db.execute(
        select(Recording.status, func.count()).where(
            Recording.capture_group.is_(None), Recording.started_at >= since,
        ).group_by(Recording.status)
    ).all())
    recent = db.execute(
        select(CallHealthEvent, Class.title).join(Class, Class.id == CallHealthEvent.class_id)
        .where(CallHealthEvent.at >= since, CallHealthEvent.event != "connected")
        .order_by(CallHealthEvent.at.desc()).limit(30)
    ).all()
    providers = await inspect_pool(db, enabled_only=True)
    return {
        "counts": counts,
        "recordings_ready": recordings.get(RecordingStatus.completed, 0),
        "recordings_failed": recordings.get(RecordingStatus.failed, 0),
        "recent": [
            {"event": row.event, "class_title": title, "at": row.at, "duration_ms": row.duration_ms}
            for row, title in recent
        ],
        "providers": [
            {"id": item.provider.id, "name": item.provider.name, "capacity": item.provider.capacity,
             "room_limit": item.provider.room_limit, "reserved": item.reserved, "connected": item.connected,
             "reachable": item.rooms is not None}
            for item in providers
        ],
    }
