"""Admin-managed Fireflies credentials and recording transcription."""
from __future__ import annotations

import hashlib
import uuid

from fastapi import APIRouter, HTTPException, Response
from pydantic import BaseModel, Field, SecretStr
from sqlalchemy import select, update
from sqlalchemy.exc import IntegrityError

from ..deps import AdminUser, CurrentUser, DbSession, audit, can_manage, get_class_for_read, get_managed_class
from ..fireflies import Rejected, graphql
from ..livekit_connection import encrypt_credentials
from ..models import ClassParticipant, FirefliesJob, FirefliesKey, ParticipantStatus, Recording, RecordingStatus, utcnow

router = APIRouter(tags=["transcription"])


class KeyInput(BaseModel):
    label: str = Field(min_length=1, max_length=100)
    key: SecretStr = Field(min_length=8, max_length=512)


class KeyState(BaseModel):
    enabled: bool


def key_info(row: FirefliesKey):
    return {"id": row.id, "label": row.label, "enabled": row.enabled, "available_at": row.ready_at,
            "last_used_at": row.used_at}


@router.get("/admin/fireflies/keys")
def list_keys(user: AdminUser, db: DbSession):
    return [key_info(row) for row in db.scalars(select(FirefliesKey).order_by(FirefliesKey.label))]


@router.post("/admin/fireflies/keys", status_code=201)
def add_key(payload: KeyInput, user: AdminUser, db: DbSession):
    key = payload.key.get_secret_value().strip()
    label = payload.label.strip()
    if not label or not key or any(c.isspace() for c in key):
        raise HTTPException(422, "Enter a label and a valid API key")
    try:
        owner = graphql(key, "query { user { user_id } }")["user"]["user_id"]
    except Rejected as exc:
        raise HTTPException(422 if exc.reason == "access" else 502, "Fireflies could not verify this API key") from None
    except Exception:
        raise HTTPException(502, "Fireflies could not verify this API key") from None
    row = FirefliesKey(label=label, owner=str(owner), fingerprint=hashlib.sha256(key.encode()).hexdigest(),
                      secret=encrypt_credentials({"key": key}))
    db.add(row)
    try:
        db.flush()
        audit(db, "fireflies.key_added", actor_id=user.id, key_id=str(row.id))
        db.commit()
    except IntegrityError:
        db.rollback()
        raise HTTPException(409, "This Fireflies key is already registered") from None
    return key_info(row)


@router.patch("/admin/fireflies/keys/{key_id}")
def update_key(key_id: uuid.UUID, payload: KeyState, user: AdminUser, db: DbSession):
    row = db.get(FirefliesKey, key_id, with_for_update=True)
    if not row:
        raise HTTPException(404, "Fireflies key not found")
    row.enabled = payload.enabled
    if row.enabled:
        row.ready_at = utcnow()
    audit(db, "fireflies.key_updated", actor_id=user.id, key_id=str(row.id), enabled=row.enabled)
    db.commit()
    return key_info(row)


@router.delete("/admin/fireflies/keys/{key_id}", status_code=204)
def delete_key(key_id: uuid.UUID, user: AdminUser, db: DbSession):
    row = db.get(FirefliesKey, key_id, with_for_update=True)
    if not row:
        raise HTTPException(404, "Fireflies key not found")
    if db.scalar(select(FirefliesJob.recording_id).where(
        FirefliesJob.key_id == key_id, FirefliesJob.state.in_(("uploading", "confirming", "processing"))
    ).limit(1)):
        raise HTTPException(409, "Wait for this key's active transcriptions before removing it")
    db.execute(update(FirefliesJob).where(FirefliesJob.key_id == key_id).values(key_id=None))
    db.delete(row)
    audit(db, "fireflies.key_removed", actor_id=user.id, key_id=str(key_id))
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        raise HTTPException(409, "This key is in use") from None
    return Response(status_code=204)


def job_info(job: FirefliesJob | None):
    return {"state": job.state if job else "idle", "error": job.error if job else None,
            "result": job.result if job and job.state == "completed" else None}


@router.get("/recordings/{recording_id}/transcript")
def transcript(recording_id: uuid.UUID, user: CurrentUser, db: DbSession, response: Response):
    rec = db.get(Recording, recording_id)
    if not rec or rec.capture_group:
        raise HTTPException(404, "Recording not found")
    klass = get_class_for_read(db, rec.class_id, user)
    if not klass.classroom_id and not can_manage(user, klass):
        if not db.scalar(select(ClassParticipant.id).where(
            ClassParticipant.class_id == klass.id, ClassParticipant.user_id == user.id,
            ClassParticipant.status == ParticipantStatus.admitted
        ).limit(1)):
            raise HTTPException(403, "You do not have access to this transcript")
    response.headers["Cache-Control"] = "no-store"
    return job_info(db.get(FirefliesJob, recording_id))


def _vtt_time(seconds: float) -> str:
    hours, rest = divmod(round(seconds * 1000), 3_600_000)
    minutes, rest = divmod(rest, 60_000)
    seconds, milliseconds = divmod(rest, 1000)
    return f"{hours:02}:{minutes:02}:{seconds:02}.{milliseconds:03}"


@router.get("/recordings/{recording_id}/captions.vtt", response_class=Response)
def captions(recording_id: uuid.UUID, user: CurrentUser, db: DbSession, response: Response):
    result = transcript(recording_id, user, db, response)["result"]
    if not result:
        raise HTTPException(404, "Captions are not ready")
    cues = []
    for sentence in result.get("sentences", []):
        start, end = sentence.get("start_time"), sentence.get("end_time")
        if not isinstance(start, (int, float)) or not isinstance(end, (int, float)) or not 0 <= start < end <= 172800:
            continue
        line = " ".join(str(sentence.get("text") or "").split())
        if line:
            safe = line.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
            cues.append(f"{_vtt_time(start)} --> {_vtt_time(end)}\n{safe}")
    return Response("WEBVTT\n\n" + "\n\n".join(cues) + "\n", media_type="text/vtt",
                    headers={"Cache-Control": "no-store"})


@router.post("/recordings/{recording_id}/transcript", status_code=202)
def queue_transcript(recording_id: uuid.UUID, user: CurrentUser, db: DbSession):
    rec = db.scalar(select(Recording).where(Recording.id == recording_id).with_for_update())
    if not rec or rec.capture_group:
        raise HTTPException(404, "Recording not found")
    get_managed_class(db, rec.class_id, user)
    if rec.status != RecordingStatus.completed:
        raise HTTPException(409, "Wait until the recording is ready")
    job = db.get(FirefliesJob, recording_id)
    if job and job.state != "failed":
        return job_info(job)
    if not db.scalar(select(FirefliesKey.id).where(FirefliesKey.enabled).limit(1)):
        raise HTTPException(503, "An administrator must enable a Fireflies API key")
    if job:
        # Reuse an existing remote job and its original account.
        if not job.key_id:
            job.upload = None
            job.meeting_id = None
        job.state = "uploading" if job.upload else "confirming" if job.meeting_id else "queued"
        job.created_at = utcnow()
        job.next_at = utcnow()
        job.attempts = 0
        job.error = None
    else:
        job = FirefliesJob(recording_id=recording_id)
        db.add(job)
    audit(db, "fireflies.transcription_requested", actor_id=user.id, class_id=rec.class_id, recording_id=str(rec.id))
    db.commit()
    return job_info(job)
