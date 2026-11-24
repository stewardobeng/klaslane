"""Session recording via LiveKit Egress: start, stop, list, download and delete."""
from __future__ import annotations

import json
import logging
import os
import secrets
import uuid
from datetime import datetime
from pathlib import Path
from typing import Annotated

from livekit import api
from fastapi import APIRouter, Header, HTTPException, Query, Request, Response
from fastapi.responses import FileResponse, RedirectResponse
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session

from .. import livekit_svc
from ..config import settings
from ..deps import AdminUser, CurrentUser, DbSession, _user_from_token, audit, can_manage, get_class_for_read, get_managed_class
from ..livekit_connection import LOCAL_ID, class_connection, delete_recording_object, recording_download_url
from ..models import (
    Class,
    ClassParticipant,
    FirefliesJob,
    ClassStatus,
    ParticipantStatus,
    Recording,
    RecordingStatus,
    User,
    utcnow,
)
from ..schemas import AdminRecordingOut, RecordingOut
from ..tokens import resolve_participant
from ..ws import hub

router = APIRouter(tags=["recordings"])
logger = logging.getLogger(__name__)
deletable_statuses = (RecordingStatus.completed, RecordingStatus.failed)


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
        status=RecordingStatus.completed,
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


def delete_recording(db: Session, recording_id: uuid.UUID, user: User) -> bool:
    rec = db.scalar(select(Recording).where(Recording.id == recording_id).with_for_update())
    if rec is None:
        return False
    klass = get_managed_class(db, rec.class_id, user)
    if rec.status not in deletable_statuses:
        raise HTTPException(status_code=409, detail="Wait for the recording to finish before deleting it")
    job = db.get(FirefliesJob, recording_id)
    if job and job.state in ("queued", "uploading", "confirming", "processing"):
        raise HTTPException(status_code=409, detail="Wait for transcription before deleting this recording")
    try:
        if rec.object_key:
            storage = class_connection(klass).storage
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
    db.commit()
    return True


@router.delete("/recordings/{recording_id}", status_code=204)
def remove_recording(recording_id: uuid.UUID, user: CurrentUser, db: DbSession):
    if not delete_recording(db, recording_id, user):
        raise HTTPException(status_code=404, detail="Recording not found")
    return Response(status_code=204)


@router.delete("/admin/recordings")
def remove_all_recordings(user: AdminUser, db: DbSession):
    rows = db.execute(select(Recording.id, Recording.status)).all()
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
        select(Recording).where(Recording.class_id == klass.id).order_by(Recording.started_at.desc())
    ).all()
    return [RecordingOut.model_validate(r) for r in rows]


@router.post("/classes/{class_id}/recordings/start", response_model=RecordingOut)
async def start_recording(class_id: uuid.UUID, user: CurrentUser, db: DbSession):
    klass = get_managed_class(db, class_id, user)
    if klass.mediasoup_enabled:
        raise HTTPException(status_code=409, detail="Start recording from the mediasoup room")
    if klass.status == ClassStatus.ended:
        raise HTTPException(status_code=409, detail="Class has ended")
    connection = class_connection(klass)
    remote = klass.livekit_provider_id not in (None, LOCAL_ID)
    if remote and not connection.storage:
        raise HTTPException(status_code=409, detail="An administrator must configure recording storage for this media provider")
    active = db.scalar(
        select(Recording).where(
            Recording.class_id == klass.id,
            Recording.status.in_([RecordingStatus.starting, RecordingStatus.active]),
        )
    )
    if active:
        raise HTTPException(status_code=409, detail="A recording is already in progress")

    rec = Recording(id=uuid.uuid4(), class_id=klass.id, status=RecordingStatus.starting, started_by=user.id)
    if remote:
        rec.object_key = f"chalkline/recordings/{klass.id}/{rec.id}.mp4"
    db.add(rec)
    db.commit()

    room = livekit_svc.room_name(str(klass.id))
    if await livekit_svc.count_participants(room, connection) == 0:
        rec.status = RecordingStatus.failed
        rec.error = "No participants in the room"
        db.commit()
        raise HTTPException(status_code=409, detail="Nobody is in the room yet, start recording once class begins")
    try:
        egress = await livekit_svc.start_recording(room, str(klass.id), connection, object_key=rec.object_key)
    except Exception:
        rec.status = RecordingStatus.failed
        rec.error = "The media provider could not start the recording."
        db.commit()
        raise HTTPException(status_code=502, detail=rec.error) from None

    rec.egress_id = egress.egress_id
    if egress.status == api.EgressStatus.EGRESS_ACTIVE:
        rec.status = RecordingStatus.active
        klass.recording_enabled = True
    audit(db, "recording.started", actor_id=user.id, class_id=klass.id, egress_id=egress.egress_id)
    db.commit()

    out = RecordingOut.model_validate(rec)
    event = "started" if rec.status == RecordingStatus.active else "starting"
    await hub.broadcast(str(klass.id), {"type": "recording", "event": event, "recording": out.model_dump(mode="json")})
    return out


@router.post("/classes/{class_id}/recordings/stop", response_model=RecordingOut)
async def stop_recording(class_id: uuid.UUID, user: CurrentUser, db: DbSession):
    klass = get_managed_class(db, class_id, user)
    rec = db.scalar(
        select(Recording)
        .where(
            Recording.class_id == klass.id,
            Recording.status.in_([RecordingStatus.starting, RecordingStatus.active]),
        )
        .order_by(Recording.started_at.desc())
    )
    if not rec:
        raise HTTPException(status_code=404, detail="No recording is in progress")
    if rec.egress_id:
        try:
            await livekit_svc.stop_recording(rec.egress_id, class_connection(klass))
        except Exception:
            raise HTTPException(status_code=502, detail="The media provider could not stop the recording") from None
        db.refresh(rec)
        if rec.status in (RecordingStatus.completed, RecordingStatus.failed):
            return RecordingOut.model_validate(rec)
    rec.status = RecordingStatus.processing
    klass.recording_enabled = False
    audit(db, "recording.stopped", actor_id=user.id, class_id=klass.id, egress_id=rec.egress_id)
    db.commit()
    out = RecordingOut.model_validate(rec)
    await hub.broadcast(str(klass.id), {"type": "recording", "event": "stopped", "recording": out.model_dump(mode="json")})
    return out


@router.get("/recordings/{recording_id}/file")
def download_recording(
    recording_id: uuid.UUID,
    request: Request,
    db: DbSession,
    x_participant_token: Annotated[str | None, Header(alias="X-Participant-Token")] = None,
    pt: Annotated[str | None, Query()] = None,
):
    """Download a recording.

    A plain browser download link only carries the session cookie, so this accepts either a
    signed-in user (host, admin or an admitted participant of that class) or an in-room
    participant token.
    """
    rec = db.get(Recording, recording_id)
    if not rec:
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

    if not rec.file_name:
        raise HTTPException(status_code=409, detail="Recording is still being processed")
    if rec.object_key:
        storage = class_connection(klass).storage
        if not storage:
            raise HTTPException(status_code=503, detail="Recording storage is unavailable")
        try:
            url = recording_download_url(storage, rec.object_key, rec.file_name)
        except Exception:
            raise HTTPException(status_code=503, detail="Could not create a recording download link") from None
        return RedirectResponse(url, status_code=307, headers={"Cache-Control": "no-store", "Referrer-Policy": "no-referrer"})
    path = Path(settings.recordings_dir) / rec.file_name
    if not path.exists():
        raise HTTPException(status_code=410, detail="Recording file missing on disk")
    return FileResponse(path, media_type="video/webm" if path.suffix == ".webm" else "video/mp4", filename=rec.file_name)


def resolve_recording_path(name: str) -> Path | None:
    candidate = Path(settings.recordings_dir) / os.path.basename(name)
    return candidate if candidate.exists() else None
