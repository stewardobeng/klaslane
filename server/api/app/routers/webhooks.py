"""Accept signed events from the LiveKit provider assigned to each room."""
from __future__ import annotations

import asyncio
import logging
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path

from fastapi import APIRouter, HTTPException, Request
from starlette.concurrency import run_in_threadpool
from livekit import api
from sqlalchemy import and_, or_, select, update

from .attendance import freeze_roster, track_presence

from .. import livekit_svc, screen_sharing
from ..recording_publication import finish_room_capture, queue_publication
from ..config import settings
from ..email_delivery import classroom_started
from ..db import SessionLocal
from ..livekit_connection import LOCAL_ID, connection_for, recording_connection
from ..models import Class, ClassParticipant, ClassStatus, LiveKitProvider, Recording, RecordingStatus, utcnow
from ..schemas import RecordingOut
from ..ws import hub

router = APIRouter(prefix="/webhooks", tags=["webhooks"])
log = logging.getLogger(__name__)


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
        klass = db.get(Class, class_id, with_for_update=True)
        if klass and klass.status == ClassStatus.scheduled:
            klass.status = ClassStatus.live
            klass.started_at = utcnow()
            classroom_started(db, klass)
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
            freeze_roster(db, klass)
            klass.status = ClassStatus.ended
            klass.ended_at = utcnow()
            captures = finish_room_capture(db, klass)
            db.commit()
            await hub.broadcast(class_id, {"type": "ended"})
            for egress_id, recorder in captures:
                try:
                    await livekit_svc.stop_recording(egress_id, recorder)
                except Exception:
                    pass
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
                await enforce_media_locks(db, participant)
            elif participant and event_type == "participant_left":
                if participant.user_id == klass.host_id:
                    paused = db.scalar(select(Recording).where(
                        Recording.class_id == klass.id, Recording.paused_at.is_not(None),
                    ).order_by(Recording.started_at.desc()).limit(1).with_for_update())
                    if paused:
                        paused.paused_at = None
                        queue_publication(db, paused)
                        db.commit()
                        await hub.broadcast(class_id, {
                            "type": "recording", "event": "stopped", "recording_id": str(paused.id),
                        })
                async with screen_sharing.participant_lock(participant.id):
                    db.refresh(participant)
                    if participant.screen_share_status != "idle":
                        participant.screen_share_status = "idle"
                        participant.screen_share_track_sid = None
                        db.commit()
                        await screen_sharing.notify(participant)
            elif participant and event.track.source == api.TrackSource.SCREEN_SHARE:
                await screen_sharing.track_changed(db, participant, event.track.sid, event_type == "track_published")
            elif participant and event_type == "track_published" and event.track.source in (
                api.TrackSource.CAMERA, api.TrackSource.MICROPHONE,
            ):
                await enforce_media_locks(db, participant, event.track.source)

        return {"ok": True}


async def enforce_media_locks(db, participant: ClassParticipant, source: api.TrackSource | None = None) -> None:
    if participant.user_id == participant.klass.host_id or not (participant.mic_locked or participant.camera_locked):
        return
    async with screen_sharing.participant_lock(participant.id):
        db.refresh(participant)
        locked = (
            participant.camera_locked and source in (None, api.TrackSource.CAMERA)
            or participant.mic_locked and source in (None, api.TrackSource.MICROPHONE)
        )
        if not locked:
            return
        try:
            await screen_sharing.apply_publish_permissions(participant, participant.screen_share_status == "approved")
        except api.TwirpError as exc:
            if exc.code != "not_found":
                raise


async def handle_egress(db, info, provider_id: uuid.UUID, event_type: str) -> None:
    if not info.egress_id:
        return
    rec = db.scalar(
        select(Recording).join(Class, Recording.class_id == Class.id)
        .where(Recording.egress_id == info.egress_id)
        .where(or_(
            Recording.recording_provider_id == provider_id,
            and_(Recording.recording_provider_id.is_(None), or_(
                Class.livekit_provider_id == provider_id,
                and_(provider_id == LOCAL_ID, Class.livekit_provider_id.is_(None)),
            )),
        )).with_for_update(of=Recording)
    )
    if not rec or rec.compression_pending or rec.status in (RecordingStatus.completed, RecordingStatus.failed):
        return
    klass = db.get(Class, rec.class_id)
    if info.room_name and info.room_name != f"class-{klass.id}":
        return
    if event_type != "egress_ended":
        if (klass.status != ClassStatus.ended and rec.status == RecordingStatus.starting
                and info.status == api.EgressStatus.EGRESS_ACTIVE):
            rec.status = RecordingStatus.active
            rec.started_at = utcnow()
            klass.recording_enabled = True
            db.commit()
            await hub.broadcast(
                str(klass.id),
                {"type": "recording", "event": "started", "recording": RecordingOut.model_validate(rec).model_dump(mode="json")},
            )
        return

    was_capturing = rec.status in (RecordingStatus.starting, RecordingStatus.active)
    file_info = info.file_results[0] if info.file_results else info.file
    name = Path(file_info.filename).name if file_info.filename else None
    local = Path(settings.recordings_dir) / name if name and not rec.object_key else None
    failed = info.status in (api.EgressStatus.EGRESS_FAILED, api.EgressStatus.EGRESS_ABORTED)
    if rec.recording_provider_id not in (None, LOCAL_ID):
        output = info.segment_results[0] if info.segment_results else info.segments
        name = Path(output.playlist_name).name
        complete = name == Path(rec.object_key).name and output.segment_count > 0
        size = output.size
        failed = failed and not complete
    elif rec.object_key:
        complete = bool(name == Path(rec.object_key).name and file_info.size > 0)
        size = file_info.size
    else:
        complete = bool(local and local.is_file())
        size = local.stat().st_size if complete else 0
    if complete and not failed:
        rec.compression_pending = settings.recording_compression_enabled and not rec.capture_group
        rec.status = RecordingStatus.processing if rec.compression_pending else RecordingStatus.completed
        rec.file_name = name
        rec.size_bytes = size
        rec.error = None
    else:
        rec.status = RecordingStatus.failed
        rec.error = "The media provider did not complete the recording."
    rec.ended_at = utcnow()
    rec.duration_sec = int((rec.ended_at - rec.started_at).total_seconds())
    if not db.scalar(select(Recording.id).where(
        Recording.class_id == klass.id,
        Recording.id != rec.id,
        Recording.status.in_((RecordingStatus.starting, RecordingStatus.active)),
    ).limit(1)):
        klass.recording_enabled = False
    if rec.capture_group:
        if was_capturing and not rec.paused_at:
            queue_publication(db, rec)
        db.commit()
        if was_capturing and not rec.paused_at:
            await hub.broadcast(str(klass.id), {
                "type": "recording", "event": "stopped", "recording_id": str(rec.id),
            })
        return
    db.commit()
    await hub.broadcast(
        str(klass.id),
        {
            "type": "recording",
            "event": {
                RecordingStatus.completed: "ready",
                RecordingStatus.processing: "stopped",
                RecordingStatus.failed: "failed",
            }[rec.status],
            "recording_id": str(rec.id),
            "file_name": rec.file_name,
        },
    )


async def reconcile_cloud_recordings() -> None:
    terminal = {
        api.EgressStatus.EGRESS_COMPLETE, api.EgressStatus.EGRESS_FAILED,
        api.EgressStatus.EGRESS_ABORTED, api.EgressStatus.EGRESS_LIMIT_REACHED,
    }
    while True:
        try:
            with SessionLocal() as db:
                rows = db.execute(
                    select(Recording, Class).join(Class, Class.id == Recording.class_id)
                    .where(Recording.recording_provider_id != LOCAL_ID, Recording.egress_id.is_not(None),
                           Recording.status.in_((RecordingStatus.starting, RecordingStatus.active, RecordingStatus.processing)),
                           ~Recording.compression_pending,
                           Recording.started_at < utcnow() - timedelta(seconds=15))
                )
                jobs = [(part.egress_id, part.recording_provider_id, recording_connection(db, part, klass),
                         klass.status == ClassStatus.ended) for part, klass in rows]
            for egress_id, provider_id, connection, ended in jobs:
                try:
                    info = await livekit_svc.recording_status(egress_id, connection)
                    if info is None:
                        continue
                    if ended and info.status in (api.EgressStatus.EGRESS_STARTING, api.EgressStatus.EGRESS_ACTIVE):
                        await livekit_svc.stop_recording(egress_id, connection)
                    else:
                        with SessionLocal() as db:
                            await handle_egress(db, info, provider_id, "egress_ended" if info.status in terminal else "egress_updated")
                except Exception:
                    log.warning("Could not check cloud recorder job %s", egress_id)
        except Exception:
            log.exception("Cloud recording status check failed")
        await asyncio.sleep(30)
