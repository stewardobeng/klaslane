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


async def revoke(participant: ClassParticipant) -> None:
    try:
        await livekit_svc.set_screen_share(
            livekit_svc.room_name(str(participant.class_id)), participant.identity, False,
            class_connection(participant.klass),
        )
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
