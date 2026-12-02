"""Screen-share approvals for individual live-room participants."""
from __future__ import annotations

import asyncio
import uuid
from weakref import WeakValueDictionary

from livekit import api
from sqlalchemy.orm import Session

from . import livekit_svc
from .livekit_connection import class_connection
from .models import ClassParticipant
from .ws import hub

_locks: WeakValueDictionary[uuid.UUID, asyncio.Lock] = WeakValueDictionary()


def participant_lock(participant_id: uuid.UUID) -> asyncio.Lock:
    lock = _locks.get(participant_id)
    if lock is None:
        lock = _locks[participant_id] = asyncio.Lock()
    return lock


async def notify(participant: ClassParticipant, outcome: str | None = None) -> None:
    room_id = str(participant.class_id)
    event = {"type": "screen_share_changed"}
    await hub.broadcast_to_roles(room_id, event, ("host", "instructor"))
    await hub.send_to(room_id, str(participant.id), {**event, "outcome": outcome})


def publish_sources(participant: ClassParticipant, screen_allowed: bool) -> list[str]:
    sources = []
    if not participant.camera_locked:
        sources.append("camera")
    if not participant.mic_locked:
        sources.append("microphone")
    if screen_allowed:
        sources.extend(("screen_share", "screen_share_audio"))
    return sources


async def apply_publish_permissions(participant: ClassParticipant, screen_allowed: bool) -> None:
    sources = [api.TrackSource.Value(source.upper()) for source in publish_sources(participant, screen_allowed)]
    await livekit_svc.set_publish_sources(
        livekit_svc.room_name(str(participant.class_id)), participant.identity, sources,
        class_connection(participant.klass),
    )


async def revoke(participant: ClassParticipant) -> None:
    try:
        await apply_publish_permissions(participant, False)
    except api.TwirpError as exc:
        if exc.code != api.TwirpErrorCode.NOT_FOUND:
            raise
    participant.screen_share_status = "idle"
    participant.screen_share_track_sid = None


async def track_changed(db: Session, participant: ClassParticipant, track_sid: str, published: bool) -> None:
    async with participant_lock(participant.id):
        db.refresh(participant)
        if participant.user_id == participant.klass.host_id:
            return
        if participant.screen_share_status != "approved":
            if published:
                # Remove screen permission from sessions opened with older tokens.
                previous = participant.screen_share_status
                await revoke(participant)
                participant.screen_share_status = previous
                db.commit()
            return
        if published:
            participant.screen_share_track_sid = track_sid
            db.commit()
        elif participant.screen_share_track_sid == track_sid:
            await revoke(participant)
            db.commit()
            await notify(participant)
