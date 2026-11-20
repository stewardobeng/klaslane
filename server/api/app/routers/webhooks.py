"""LiveKit webhooks: participant presence and egress lifecycle."""
from __future__ import annotations

import logging
import uuid
from pathlib import Path

from fastapi import APIRouter, HTTPException, Request
from livekit import api
from sqlalchemy import select

from ..config import settings
from ..db import SessionLocal
from ..models import (
    Class,
    ClassParticipant,
    ClassStatus,
    ParticipantStatus,
    Recording,
    RecordingStatus,
    utcnow,
)
from ..ws import hub

router = APIRouter(prefix="/webhooks", tags=["webhooks"])
log = logging.getLogger("gradroom.webhooks")


@router.post("/livekit", status_code=200)
async def livekit_webhook(request: Request):
    raw = await request.body()
    body = raw.decode("utf-8")
    auth_header = request.headers.get("Authorization", "")
    receiver = api.WebhookReceiver(api.TokenVerifier(settings.livekit_api_key, settings.livekit_api_secret))
    try:
        event = receiver.receive(body, auth_header)
    except Exception as exc:
        raise HTTPException(status_code=401, detail=f"Invalid webhook signature: {exc}") from exc

    event_type = event.event
    db = SessionLocal()
    try:
        if event_type in ("participant_joined", "participant_left"):
            info = event.participant
            if not info:
                return {"ok": True}
            room_name = info.room.name if getattr(info, "room", None) else ""
            class_id_str = room_name.replace("class-", "", 1)
            try:
                class_id = uuid.UUID(class_id_str)
            except ValueError:
                return {"ok": True}
            participant = db.scalar(
                select(ClassParticipant).where(
                    ClassParticipant.class_id == class_id, ClassParticipant.identity == info.identity
                )
            )
            if participant and event_type == "participant_left" and participant.status == ParticipantStatus.admitted:
                participant.status = ParticipantStatus.left
                participant.left_at = utcnow()
                db.commit()
                await hub.broadcast(str(class_id), {"type": "presence", "event": "media_left", "identity": info.identity})
            elif participant and event_type == "participant_joined":
                participant.last_seen_at = utcnow()
                db.commit()

        elif event_type in ("room_started", "room_finished"):
            info = event.room
            class_id_str = (info.name or "").replace("class-", "", 1)
            try:
                class_id = uuid.UUID(class_id_str)
            except ValueError:
                return {"ok": True}
            klass = db.get(Class, class_id)
            if klass and event_type == "room_started" and klass.status == ClassStatus.scheduled:
                klass.status = ClassStatus.live
                klass.started_at = utcnow()
                db.commit()
            elif klass and event_type == "room_finished" and klass.status == ClassStatus.live:
                klass.status = ClassStatus.ended
                klass.ended_at = utcnow()
                db.commit()
                await hub.broadcast(str(class_id), {"type": "ended"})

        elif event_type in ("egress_started", "egress_updated", "egress_ended"):
            info = event.egress_info
            if not info:
                return {"ok": True}
            rec = db.scalar(select(Recording).where(Recording.egress_id == info.egress_id))
            if not rec:
                return {"ok": True}
            if event_type == "egress_ended":
                status = str(getattr(info, "status", "")).upper()
                failed = "FAILED" in status or "ABORTED" in status
                rec.status = RecordingStatus.failed if failed else RecordingStatus.completed
                rec.ended_at = utcnow()
                rec.error = getattr(info, "error", None)
                file_info = getattr(info, "file", None)
                if file_info:
                    name = getattr(file_info, "filename", None)
                    if name:
                        rec.file_name = Path(name).name
                        local = Path(settings.recordings_dir) / rec.file_name
                        if local.exists():
                            rec.size_bytes = local.stat().st_size
                if rec.started_at and rec.ended_at:
                    rec.duration_sec = int((rec.ended_at - rec.started_at).total_seconds())
                klass = db.get(Class, rec.class_id)
                if klass:
                    klass.recording_enabled = False
                db.commit()
                await hub.broadcast(
                    str(rec.class_id),
                    {
                        "type": "recording",
                        "event": "ready" if rec.status == RecordingStatus.completed else "failed",
                        "recording_id": str(rec.id),
                        "file_name": rec.file_name,
                    },
                )
            elif event_type == "egress_updated":
                if rec.status == RecordingStatus.starting:
                    rec.status = RecordingStatus.active
                    db.commit()

        return {"ok": True}
    finally:
        db.close()
