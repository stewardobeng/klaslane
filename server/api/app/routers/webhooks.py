"""Accept signed events from the LiveKit provider assigned to each room."""
from __future__ import annotations

import uuid
from datetime import datetime, timezone
from pathlib import Path

from fastapi import APIRouter, HTTPException, Request
from starlette.concurrency import run_in_threadpool
from livekit import api
from sqlalchemy import and_, or_, select, update

from .attendance import freeze_roster, track_presence
from .meeting_requests import finish_permission

from .. import screen_sharing
from ..config import settings
from ..db import SessionLocal
from ..livekit_connection import LOCAL_ID, connection_for
from ..models import Class, ClassParticipant, ClassStatus, LiveKitProvider, Recording, RecordingStatus, utcnow
from ..schemas import RecordingOut
from ..ws import hub

router = APIRouter(prefix="/webhooks", tags=["webhooks"])


def class_in_event(db, room_name: str, provider_id: uuid.UUID) -> Class | None:
    if not room_name.startswith("class-"):
        return None
    try:
        klass = db.get(Class, uuid.UUID(room_name.removeprefix("class-")))
    except ValueError:
        return None
    if not klass or (klass.livekit_provider_id or LOCAL_ID) != provider_id:
        return None
    return klass


def mark_room_started(class_id: uuid.UUID) -> None:
    # Room creation can emit this event while the join transaction still holds the row.
    with SessionLocal() as db:
        db.execute(
            update(Class)
            .where(Class.id == class_id, Class.status == ClassStatus.scheduled)
            .values(status=ClassStatus.live, started_at=utcnow())
        )
        db.commit()


@router.post("/livekit", status_code=200)
@router.post("/livekit/{provider_id}", status_code=200)
async def livekit_webhook(request: Request, provider_id: uuid.UUID = LOCAL_ID):
    raw = await request.body()
    auth_header = request.headers.get("Authorization", "")
    with SessionLocal() as db:
        provider = db.get(LiveKitProvider, provider_id)
        if not provider:
            raise HTTPException(status_code=401, detail="Unknown media provider")
        try:
            connection = connection_for(provider)
            receiver = api.WebhookReceiver(api.TokenVerifier(connection.api_key, connection.api_secret))
            event = receiver.receive(raw.decode("utf-8"), auth_header)
        except Exception:
            raise HTTPException(status_code=401, detail="Invalid media event signature") from None

        event_type = event.event
        if event_type in ("egress_started", "egress_updated", "egress_ended"):
            await handle_egress(db, event.egress_info, provider_id, event_type)
            return {"ok": True}

        klass = class_in_event(db, event.room.name, provider_id)
        if not klass:
            return {"ok": True}
        class_id = str(klass.id)
        if event_type == "room_started" and klass.status == ClassStatus.scheduled:
            await run_in_threadpool(mark_room_started, klass.id)
        elif event_type == "room_finished" and klass.status == ClassStatus.live and not klass.mediasoup_enabled:
            finish_permission(db, klass.id)
            freeze_roster(db, klass)
            klass.status = ClassStatus.ended
            klass.ended_at = utcnow()
            db.commit()
            await hub.broadcast(class_id, {"type": "ended"})
        elif event_type in ("participant_joined", "participant_left", "track_published", "track_unpublished"):
            participant = db.scalar(
                select(ClassParticipant).where(
                    ClassParticipant.class_id == klass.id,
                    ClassParticipant.identity == event.participant.identity,
                )
            )
            if participant and event_type in ("participant_joined", "participant_left"):
                at = datetime.fromtimestamp(event.created_at, tz=timezone.utc) if event.created_at else utcnow()
                track_presence(db, klass, participant, event.participant.sid, at, event_type == "participant_joined")
                db.commit()
            if participant and event_type == "participant_joined":
                participant.last_seen_at = utcnow()
                db.commit()
            elif participant and event_type == "participant_left":
                async with screen_sharing.participant_lock(participant.id):
                    db.refresh(participant)
                    if participant.screen_share_status != "idle":
                        participant.screen_share_status = "idle"
                        participant.screen_share_track_sid = None
                        db.commit()
                        await screen_sharing.notify(participant)
            elif participant and event.track.source == api.TrackSource.SCREEN_SHARE:
                await screen_sharing.track_changed(db, participant, event.track.sid, event_type == "track_published")

        return {"ok": True}


async def handle_egress(db, info, provider_id: uuid.UUID, event_type: str) -> None:
    if not info.egress_id:
        return
    rec = db.scalar(
        select(Recording).join(Class, Recording.class_id == Class.id)
        .where(Recording.egress_id == info.egress_id)
        .where(or_(
            Class.livekit_provider_id == provider_id,
            and_(provider_id == LOCAL_ID, Class.livekit_provider_id.is_(None)),
        ))
    )
    if not rec or rec.status in (RecordingStatus.completed, RecordingStatus.failed):
        return
    klass = db.get(Class, rec.class_id)
    if info.room_name and info.room_name != f"class-{klass.id}":
        return
    if event_type != "egress_ended":
        if rec.status == RecordingStatus.starting and info.status == api.EgressStatus.EGRESS_ACTIVE:
            rec.status = RecordingStatus.active
            klass.recording_enabled = True
            db.commit()
            await hub.broadcast(
                str(klass.id),
                {"type": "recording", "event": "started", "recording": RecordingOut.model_validate(rec).model_dump(mode="json")},
            )
        return

    file_info = info.file_results[0] if info.file_results else info.file
    name = Path(file_info.filename).name if file_info.filename else None
    local = Path(settings.recordings_dir) / name if name and not rec.object_key else None
    failed = info.status in (api.EgressStatus.EGRESS_FAILED, api.EgressStatus.EGRESS_ABORTED)
    if rec.object_key:
        complete = bool(name == Path(rec.object_key).name and file_info.size > 0)
        size = file_info.size
    else:
        complete = bool(local and local.is_file())
        size = local.stat().st_size if complete else 0
    if complete and not failed:
        rec.status = RecordingStatus.completed
        rec.file_name = name
        rec.size_bytes = size
        rec.error = None
    else:
        rec.status = RecordingStatus.failed
        rec.error = "The media provider did not complete the recording."
    rec.ended_at = utcnow()
    rec.duration_sec = int((rec.ended_at - rec.started_at).total_seconds())
    klass.recording_enabled = False
    db.commit()
    await hub.broadcast(
        str(klass.id),
        {
            "type": "recording",
            "event": "ready" if rec.status == RecordingStatus.completed else "failed",
            "recording_id": str(rec.id),
            "file_name": rec.file_name,
        },
    )
