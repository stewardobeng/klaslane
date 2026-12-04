"""Session recording via LiveKit Egress: start, stop, list, download and delete."""
from __future__ import annotations

import asyncio
import json
import logging
import os
import secrets
import uuid
from datetime import datetime
from pathlib import Path
from typing import Annotated, Literal
from weakref import WeakValueDictionary

from livekit import api
from fastapi import APIRouter, Header, HTTPException, Query, Request, Response
from fastapi.responses import FileResponse, RedirectResponse
from pydantic import BaseModel
from sqlalchemy import or_, select
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session

from .. import livekit_svc
from ..config import settings
from ..deps import AdminUser, CurrentUser, DbSession, _user_from_token, audit, can_manage, get_class_for_read, get_managed_class
from ..livekit_connection import LOCAL_ID, class_connection, delete_recording_object, recording_connection, recording_file_url, _recording_storage_client
from ..models import (
    CallHealthEvent,
    Class,
    ClassParticipant,
    Classroom,
    FirefliesJob,
    ClassStatus,
    LiveKitProvider,
    ParticipantStatus,
    Recording,
    RecordingStatus,
    User,
    utcnow,
)
from ..recording_publication import _delete_part_files, queue_publication
from ..recording_compression import delete_compression_source
from ..schemas import AdminRecordingOut, RecordingOut
from ..tokens import ParticipantContext, resolve_participant
from ..ws import hub

router = APIRouter(tags=["recordings"])
logger = logging.getLogger(__name__)
deletable_statuses = (RecordingStatus.completed, RecordingStatus.failed)
_recording_locks: WeakValueDictionary[uuid.UUID, asyncio.Lock] = WeakValueDictionary()


def _recording_lock(class_id: uuid.UUID) -> asyncio.Lock:
    return _recording_locks.setdefault(class_id, asyncio.Lock())


def _current_recording(db: Session, class_id: uuid.UUID) -> Recording | None:
    return db.scalar(
        select(Recording)
        .where(
            Recording.class_id == class_id,
            or_(
                Recording.status.in_((RecordingStatus.starting, RecordingStatus.active)),
                Recording.paused_at.is_not(None),
            ),
        )
        .order_by(Recording.started_at.desc())
        .limit(1)
    )


@router.get("/classes/{class_id}/recordings/current", response_model=RecordingOut | None)
def current_recording(class_id: uuid.UUID, ctx: ParticipantContext, db: DbSession):
    participant, klass = ctx
    if participant.status != ParticipantStatus.admitted or klass.status == ClassStatus.ended:
        return None
    return _current_recording(db, class_id)



class MediasoupArchiveIn(BaseModel):
    id: uuid.UUID
    class_id: uuid.UUID
    started_at: datetime
    ended_at: datetime


@router.post("/internal/mediasoup/archive", status_code=204)
def register_mediasoup_archive(
    payload: MediasoupArchiveIn,
    db: DbSession,
    authorization: Annotated[str | None, Header()] = None,
):
    expected_path = settings.mediasoup_archive_secret_file
    expected = Path(expected_path).read_text().strip() if expected_path else ""
    if not expected or not secrets.compare_digest(authorization or "", f"Bearer {expected}"):
        raise HTTPException(status_code=401, detail="Recorder authorization required")
    if (
        payload.started_at.tzinfo is None
        or payload.ended_at.tzinfo is None
        or payload.ended_at <= payload.started_at
    ):
        raise HTTPException(status_code=422, detail="Invalid recording timestamps")
    klass = db.scalar(select(Class).where(Class.id == payload.class_id).with_for_update())
    if not klass:
        raise HTTPException(status_code=404, detail="Class not found")
    existing = db.get(Recording, payload.id)
    if existing:
        if existing.class_id != klass.id:
            raise HTTPException(status_code=409, detail="Recording identifier already exists")
        return Response(status_code=204)
    filename = f"mediasoup-{klass.id}-{payload.id}.webm"
    path = Path(settings.recordings_dir) / filename
    if not path.is_file():
        raise HTTPException(status_code=404, detail="Recording media not found")
    size = path.stat().st_size
    if not 0 < size <= 2_000_000_000:
        raise HTTPException(status_code=422, detail="Invalid recording size")
    db.add(Recording(
        id=payload.id,
        class_id=klass.id,
        started_by=klass.host_id,
        status=RecordingStatus.processing if settings.recording_compression_enabled else RecordingStatus.completed,
        compression_pending=settings.recording_compression_enabled,
        file_name=filename,
        started_at=payload.started_at,
        ended_at=payload.ended_at,
        duration_sec=round((payload.ended_at - payload.started_at).total_seconds()),
        size_bytes=size,
    ))
    audit(db, "recording.archived", actor_id=klass.host_id, class_id=klass.id, recording_id=str(payload.id))
    db.commit()
    return Response(status_code=204)


@router.get("/admin/recordings", response_model=list[AdminRecordingOut])
def list_admin_recordings(user: AdminUser, db: DbSession):
    rows = db.execute(
        select(Recording, Class.title).join(Class, Recording.class_id == Class.id)
        .where(Recording.capture_group.is_(None))
        .order_by(Recording.started_at.desc(), Recording.id)
    )
    return [
        AdminRecordingOut(
            **RecordingOut.model_validate(recording).model_dump(),
            class_id=recording.class_id,
            class_title=title,
        )
        for recording, title in rows
    ]


def _delete_local_recording(rec: Recording) -> None:
    directory = Path(settings.recordings_dir)
    manifest = directory / f"{Path(rec.egress_id).name}.json" if rec.egress_id else None
    if rec.file_name:
        (directory / Path(rec.file_name).name).unlink(missing_ok=True)
    elif manifest and manifest.is_file():
        # Failed egress may leave a partial file referenced only by its manifest.
        with manifest.open() as file:
            metadata = json.load(file)
        if metadata.get("egress_id") == rec.egress_id:
            for entry in metadata.get("files", []):
                name = Path(entry.get("filename") or "").name
                if name.startswith(f"{rec.class_id}-") and name.endswith(".mp4"):
                    (directory / name).unlink(missing_ok=True)
    if manifest:
        manifest.unlink(missing_ok=True)


def ensure_recording_deletable(db: Session, rec: Recording) -> None:
    if rec.paused_at or rec.status not in deletable_statuses:
        raise HTTPException(status_code=409, detail="Wait for the recording to finish before deleting it")
    job = db.get(FirefliesJob, rec.id)
    if job and job.state in ("queued", "uploading", "confirming", "processing"):
        raise HTTPException(status_code=409, detail="Wait for transcription before deleting this recording")


def delete_recording(db: Session, recording_id: uuid.UUID, user: User, *, commit: bool = True) -> bool:
    rec = db.scalar(select(Recording).where(Recording.id == recording_id).with_for_update())
    if rec is None or rec.capture_group:
        return False
    klass = get_managed_class(db, rec.class_id, user)
    ensure_recording_deletable(db, rec)
    try:
        storage = recording_connection(db, rec, klass).storage if rec.object_key else None
        client = _recording_storage_client(storage) if storage else None
        for part in db.scalars(select(Recording).where(Recording.capture_group == rec.id)).all():
            _delete_part_files(part, Path(settings.recordings_dir), storage, client)
            db.delete(part)
        if rec.compression_source_expires_at:
            delete_compression_source(rec, storage)
        if rec.object_key:
            if not storage:
                raise RuntimeError("Recording storage is unavailable")
            delete_recording_object(storage, rec.object_key)
        else:
            _delete_local_recording(rec)
    except Exception:
        logger.warning("Could not remove media for recording %s", rec.id)
        raise HTTPException(status_code=503, detail="Could not remove the recording from storage") from None

    audit(db, "recording.deleted", actor_id=user.id, class_id=klass.id, recording_id=str(rec.id))
    db.delete(rec)
    if commit:
        db.commit()
    return True


@router.delete("/recordings/{recording_id}", status_code=204)
def remove_recording(recording_id: uuid.UUID, user: CurrentUser, db: DbSession):
    if not delete_recording(db, recording_id, user):
        raise HTTPException(status_code=404, detail="Recording not found")
    return Response(status_code=204)


@router.delete("/admin/recordings")
def remove_all_recordings(user: AdminUser, db: DbSession):
    rows = db.execute(select(Recording.id, Recording.status).where(Recording.capture_group.is_(None))).all()
    deleted = failed = skipped = 0
    for recording_id, status in rows:
        if status not in deletable_statuses:
            skipped += 1
            continue
        try:
            deleted += int(delete_recording(db, recording_id, user))
        except HTTPException as error:
            db.rollback()
            if error.status_code == 409:
                skipped += 1
            else:
                failed += 1
        except SQLAlchemyError:
            db.rollback()
            logger.warning("Could not commit deletion for recording %s", recording_id)
            failed += 1
    return {"deleted": deleted, "skipped": skipped, "failed": failed}



@router.get("/classes/{class_id}/recordings", response_model=list[RecordingOut])
def list_recordings(class_id: uuid.UUID, user: CurrentUser, db: DbSession):
    klass = get_class_for_read(db, class_id, user)
    rows = db.scalars(
        select(Recording).where(Recording.class_id == klass.id, Recording.capture_group.is_(None)).order_by(Recording.started_at.desc())
    ).all()
    return [RecordingOut.model_validate(r) for r in rows]


@router.post("/classes/{class_id}/recordings/start", response_model=RecordingOut)
async def start_recording(class_id: uuid.UUID, user: CurrentUser, db: DbSession):
    async with _recording_lock(class_id):
        klass = get_managed_class(db, class_id, user)
        if _current_recording(db, class_id):
            raise HTTPException(409, "A recording is already in progress")
        return await _start_recording(klass, user, db)


@router.post("/classes/{class_id}/recordings/resume", response_model=RecordingOut)
async def resume_recording(class_id: uuid.UUID, user: CurrentUser, db: DbSession):
    async with _recording_lock(class_id):
        klass = get_managed_class(db, class_id, user)
        paused = _current_recording(db, class_id)
        if not paused or not paused.paused_at:
            raise HTTPException(409, "There is no paused recording to resume")
        return await _start_recording(klass, user, db, paused)


async def _start_recording(klass: Class, user: User, db: Session, paused: Recording | None = None):
    if klass.mediasoup_enabled:
        raise HTTPException(status_code=409, detail="Start recording from the mediasoup room")
    if klass.status == ClassStatus.ended:
        raise HTTPException(status_code=409, detail="Class has ended")
    media = class_connection(klass)
    if paused:
        profile_id = paused.recording_provider_id
    elif klass.classroom_id:
        classroom = db.get(Classroom, klass.classroom_id)
        profile_id = (
            klass.recording_provider_id or classroom.recording_provider_id
            if classroom.recording_provider_id else LOCAL_ID
        )
    else:
        profile_id = klass.recording_provider_id
        if profile_id is None:
            profile_id = db.scalar(select(LiveKitProvider.id).where(LiveKitProvider.recording_default))
    cloud = profile_id not in (None, LOCAL_ID)
    if cloud:
        profile = db.get(LiveKitProvider, profile_id)
        if not profile or not profile.recording_only or (not paused and not profile.enabled):
            raise HTTPException(409, "The assigned cloud recording profile is unavailable")
    remote_media = klass.livekit_provider_id not in (None, LOCAL_ID)
    if not profile_id and remote_media and not media.storage:
        raise HTTPException(status_code=409, detail="An administrator must configure recording storage for this media provider")
    room = livekit_svc.room_name(str(klass.id))
    if await livekit_svc.count_participants(room, media) == 0:
        raise HTTPException(status_code=409, detail="Nobody is in the room yet, start recording once class begins")
    rec = Recording(
        id=uuid.uuid4(), class_id=klass.id, status=RecordingStatus.starting, started_by=user.id,
        capture_group=paused.capture_group if paused and paused.capture_group else uuid.uuid4(),
        recording_provider_id=profile_id,
    )
    if paused and paused.paused_at:
        rec.elapsed_before_sec = paused.elapsed_before_sec + max(0, int((paused.paused_at - paused.started_at).total_seconds()))
        rec.continuation_of = paused.continuation_of or paused.id
    if cloud:
        rec.object_key = f"chalkline/recordings/{klass.id}/{rec.id}/capture.m3u8"
    elif profile_id is None and remote_media:
        rec.object_key = f"chalkline/recordings/{klass.id}/{rec.id}.mp4"
    connection = recording_connection(db, rec, klass)
    if cloud and not connection.storage:
        raise HTTPException(409, "Configure private storage for the assigned cloud recording profile")
    db.add(rec)
    db.commit()

    try:
        if cloud or (profile_id == LOCAL_ID and remote_media):
            egress = await livekit_svc.start_web_recording(
                room, str(klass.id), str(rec.id), media, connection, rec.object_key,
            )
        else:
            egress = await livekit_svc.start_recording(
                room, str(klass.id), connection, object_key=rec.object_key, part_id=str(rec.id),
            )
    except Exception as exc:
        rec.status = RecordingStatus.failed
        rec.error = "The media provider could not start the recording."
        db.add(CallHealthEvent(class_id=klass.id, event="recording_start_failed"))
        db.commit()
        if isinstance(exc, api.TwirpError) and (
            exc.code in ("unavailable", "resource_exhausted", "deadline_exceeded")
            or "no response from servers" in str(exc).lower()
        ):
            raise HTTPException(503, "Recording workers are busy or unavailable. Try again shortly.") from None
        raise HTTPException(status_code=502, detail=rec.error) from None

    rec.egress_id = egress.egress_id
    if paused:
        paused.paused_at = None
    db.refresh(klass)
    if klass.status == ClassStatus.ended:
        rec.status = RecordingStatus.processing
        queue_publication(db, rec)
        db.commit()
        try:
            await livekit_svc.stop_recording(rec.egress_id, connection)
        except api.TwirpError:
            pass
        raise HTTPException(409, "The class ended while the recorder was starting")
    if egress.status == api.EgressStatus.EGRESS_ACTIVE:
        rec.status = RecordingStatus.active
        rec.started_at = utcnow()
        klass.recording_enabled = True
    audit(db, "recording.started", actor_id=user.id, class_id=klass.id, egress_id=egress.egress_id)
    db.commit()

    out = RecordingOut.model_validate(rec)
    event = "started" if rec.status == RecordingStatus.active else "starting"
    await hub.broadcast(str(klass.id), {"type": "recording", "event": event, "recording": out.model_dump(mode="json")})
    return out


@router.post("/classes/{class_id}/recordings/stop", response_model=RecordingOut)
async def stop_recording(class_id: uuid.UUID, user: CurrentUser, db: DbSession):
    async with _recording_lock(class_id):
        return await _end_part(class_id, user, db, pause=False)


@router.post("/classes/{class_id}/recordings/pause", response_model=RecordingOut)
async def pause_recording(class_id: uuid.UUID, user: CurrentUser, db: DbSession):
    async with _recording_lock(class_id):
        return await _end_part(class_id, user, db, pause=True)


async def _end_part(class_id: uuid.UUID, user: User, db: Session, *, pause: bool):
    klass = get_managed_class(db, class_id, user)
    rec = _current_recording(db, class_id)
    if not rec:
        raise HTTPException(404, "No recording is in progress")
    if pause and (rec.paused_at or rec.status != RecordingStatus.active):
        raise HTTPException(409, "Only an active recording can be paused")
    if rec.paused_at:
        rec.paused_at = None
    else:
        if pause:
            rec.paused_at = utcnow()
            db.commit()
        if rec.egress_id:
            try:
                await livekit_svc.stop_recording(rec.egress_id, recording_connection(db, rec, klass))
            except Exception:
                db.refresh(rec)
                if rec.status not in deletable_statuses:
                    if pause:
                        rec.paused_at = None
                        db.commit()
                    raise HTTPException(502, "The media provider could not stop the recording") from None
            db.refresh(rec)
        if rec.status not in deletable_statuses:
            rec.status = RecordingStatus.processing
    if not pause:
        queue_publication(db, rec)
    klass.recording_enabled = False
    event = "paused" if pause else "stopped"
    audit(db, f"recording.{event}", actor_id=user.id, class_id=class_id, egress_id=rec.egress_id)
    db.commit()
    out = RecordingOut.model_validate(rec)
    await hub.broadcast(str(class_id), {
        "type": "recording", "event": event, "recording_id": str(rec.id),
        "recording": out.model_dump(mode="json"),
    })
    return out


@router.get("/recordings/{recording_id}/file")
def download_recording(
    recording_id: uuid.UUID,
    request: Request,
    db: DbSession,
    x_participant_token: Annotated[str | None, Header(alias="X-Participant-Token")] = None,
    pt: Annotated[str | None, Query()] = None,
    version: Annotated[Literal["original", "compact"] | None, Query()] = None,
    inline: bool = False,
):
    """Serve a recording for download or browser playback.

    A plain browser download link only carries the session cookie, so this accepts either a
    signed-in user (host, admin or an admitted participant of that class) or an in-room
    participant token.
    """
    rec = db.get(Recording, recording_id)
    if not rec or rec.capture_group:
        raise HTTPException(status_code=404, detail="Recording not found")

    klass = db.get(Class, rec.class_id)
    allowed = False
    token = x_participant_token or pt
    if token and klass and not klass.classroom_id:
        try:
            _, token_class = resolve_participant(db, token)
            allowed = token_class.id == rec.class_id
        except HTTPException:
            pass
    if not allowed:
        bearer = request.headers.get("authorization") or ""
        raw = bearer.split(" ", 1)[1] if bearer.lower().startswith("bearer ") else request.cookies.get("gr_at")
        if raw:
            try:
                user = _user_from_token(db, raw)
                if klass and klass.classroom_id:
                    get_class_for_read(db, rec.class_id, user)
                    allowed = True
                elif klass and can_manage(user, klass):
                    allowed = True
                elif klass:
                    allowed = db.scalar(
                        select(ClassParticipant.id).where(
                            ClassParticipant.class_id == klass.id,
                            ClassParticipant.user_id == user.id,
                            ClassParticipant.status == ParticipantStatus.admitted,
                        )
                    ) is not None
            except HTTPException:
                pass
    if not allowed:
        raise HTTPException(status_code=403, detail="You do not have access to this recording")

    if not rec.file_name or rec.status not in (RecordingStatus.processing, RecordingStatus.completed):
        raise HTTPException(status_code=409, detail="Recording is still being processed")
    filename, object_key = rec.file_name, rec.object_key
    compact = rec.has_compact_media
    if not version and (compact or rec.compression_pending) and not object_key:
        # A versioned path keeps subsequent byte-range requests on the same local file.
        query = request.url.include_query_params(version="compact" if compact else "original").query
        return RedirectResponse(f"{request.url.path}?{query}", status_code=307, headers={"Cache-Control": "no-store"})
    if version == "original" and compact:
        if not rec.compression_source_expires_at or rec.compression_source_expires_at <= utcnow():
            raise HTTPException(status_code=410, detail="Open the recording again for the current file")
        filename, object_key = rec.original_media_name, rec.original_media_key
    if version == "compact" and not compact:
        raise HTTPException(status_code=404, detail="Compressed recording is not available")
    if object_key:
        storage = recording_connection(db, rec, klass).storage
        if not storage:
            raise HTTPException(status_code=503, detail="Recording storage is unavailable")
        try:
            url = recording_file_url(storage, object_key, filename, inline=inline)
        except Exception:
            raise HTTPException(status_code=503, detail="Could not open the recording from storage") from None
        return RedirectResponse(url, status_code=307, headers={"Cache-Control": "no-store", "Referrer-Policy": "no-referrer"})
    path = Path(settings.recordings_dir) / filename
    if not path.exists():
        raise HTTPException(status_code=410, detail="Recording file missing on disk")
    return FileResponse(
        path, media_type="video/webm" if path.suffix == ".webm" else "video/mp4", filename=filename,
        content_disposition_type="inline" if inline else "attachment",
        headers={"Cache-Control": "private, no-store"},
    )


def resolve_recording_path(name: str) -> Path | None:
    candidate = Path(settings.recordings_dir) / os.path.basename(name)
    return candidate if candidate.exists() else None
