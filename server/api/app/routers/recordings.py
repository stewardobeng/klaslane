"""Session recording via LiveKit Egress: start, stop, list, download."""
from __future__ import annotations

import os
import uuid
from pathlib import Path
from typing import Annotated

from fastapi import APIRouter, Header, HTTPException, Query, Request
from fastapi.responses import FileResponse
from sqlalchemy import select

from .. import livekit_svc
from ..config import settings
from ..deps import CurrentUser, DbSession, _user_from_token, audit, get_class_for_read, get_managed_class
from ..models import (
    Class,
    ClassParticipant,
    ClassStatus,
    ParticipantStatus,
    Recording,
    RecordingStatus,
    UserRole,
    utcnow,
)
from ..schemas import RecordingOut
from ..tokens import resolve_participant
from ..ws import hub

router = APIRouter(tags=["recordings"])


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
    if klass.status == ClassStatus.ended:
        raise HTTPException(status_code=409, detail="Class has ended")
    active = db.scalar(
        select(Recording).where(
            Recording.class_id == klass.id,
            Recording.status.in_([RecordingStatus.starting, RecordingStatus.active]),
        )
    )
    if active:
        raise HTTPException(status_code=409, detail="A recording is already in progress")

    rec = Recording(class_id=klass.id, status=RecordingStatus.starting, started_by=user.id)
    db.add(rec)
    db.commit()

    room = livekit_svc.room_name(str(klass.id))
    await livekit_svc.ensure_room(room)
    if await livekit_svc.count_participants(room) == 0:
        rec.status = RecordingStatus.failed
        rec.error = "No participants in the room"
        db.commit()
        raise HTTPException(status_code=409, detail="Nobody is in the room yet, start recording once class begins")
    try:
        egress_id = await livekit_svc.start_recording(room, str(klass.id))
    except Exception as exc:
        rec.status = RecordingStatus.failed
        rec.error = str(exc)[:500]
        db.commit()
        raise HTTPException(status_code=502, detail=f"Recording could not start: {exc}") from exc

    rec.egress_id = egress_id
    rec.status = RecordingStatus.active
    klass.recording_enabled = True
    audit(db, "recording.started", actor_id=user.id, class_id=klass.id, egress_id=egress_id)
    db.commit()

    out = RecordingOut.model_validate(rec)
    await hub.broadcast(str(klass.id), {"type": "recording", "event": "started", "recording": out.model_dump(mode="json")})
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
        await livekit_svc.stop_recording(rec.egress_id)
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

    allowed = False
    token = x_participant_token or pt
    if token:
        try:
            participant, klass = resolve_participant(db, token)
            allowed = klass.id == rec.class_id
        except HTTPException:
            allowed = False
    if not allowed:
        bearer = request.headers.get("authorization") or ""
        raw = bearer.split(" ", 1)[1] if bearer.lower().startswith("bearer ") else request.cookies.get("gr_at")
        if raw:
            try:
                user = _user_from_token(db, raw)
            except HTTPException:
                user = None
            if user:
                klass = db.get(Class, rec.class_id)
                if klass and (user.role == UserRole.admin or klass.host_id == user.id):
                    allowed = True
                elif klass:
                    member = db.scalar(
                        select(ClassParticipant).where(
                            ClassParticipant.class_id == klass.id,
                            ClassParticipant.user_id == user.id,
                            ClassParticipant.status == ParticipantStatus.admitted,
                        )
                    )
                    allowed = member is not None
    if not allowed:
        raise HTTPException(status_code=403, detail="You do not have access to this recording")

    if not rec.file_name:
        raise HTTPException(status_code=409, detail="Recording is still being processed")
    path = Path(settings.recordings_dir) / rec.file_name
    if not path.exists():
        raise HTTPException(status_code=410, detail="Recording file missing on disk")
    return FileResponse(path, media_type="video/mp4", filename=rec.file_name)


def resolve_recording_path(name: str) -> Path | None:
    candidate = Path(settings.recordings_dir) / os.path.basename(name)
    return candidate if candidate.exists() else None
