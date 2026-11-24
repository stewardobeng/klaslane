"""Assign new rooms by health and available seats, then keep their provider fixed."""
from __future__ import annotations

import asyncio
from dataclasses import dataclass
from datetime import timedelta

from fastapi import HTTPException
from sqlalchemy import select, text
from sqlalchemy.orm import Session

from . import livekit_svc
from .livekit_connection import LOCAL_ID, connection_for
from .models import Class, ClassStatus, LiveKitProvider, utcnow


@dataclass
class Usage:
    provider: LiveKitProvider
    rooms: list[dict] | None
    connected: int
    reserved: int


async def inspect_pool(db: Session, *, enabled_only: bool = False) -> list[Usage]:
    query = select(LiveKitProvider).order_by(LiveKitProvider.name)
    if enabled_only:
        query = query.where(LiveKitProvider.enabled)
    providers = db.scalars(query).all()
    reservations = db.execute(
        select(Class.id, Class.livekit_provider_id, Class.livekit_seats, Class.livekit_assigned_at)
        .where(Class.livekit_provider_id.is_not(None))
        .where(Class.status.in_([ClassStatus.scheduled, ClassStatus.live]))
    ).all()
    recent = utcnow() - timedelta(minutes=2)

    async def inspect(provider: LiveKitProvider) -> Usage:
        try:
            rooms = await livekit_svc.list_rooms(connection_for(provider))
        except Exception:
            return Usage(provider, None, 0, 0)
        by_name = {room["name"]: room["participants"] for room in rooms}
        connected = sum(by_name.values())
        for room_id, provider_id, seats, assigned_at in reservations:
            if provider_id != provider.id:
                continue
            name = livekit_svc.room_name(str(room_id))
            if name in by_name or (assigned_at and assigned_at > recent):
                by_name[name] = max(seats or 0, by_name.get(name, 0))
        return Usage(provider, rooms, connected, sum(by_name.values()))

    return await asyncio.gather(*(inspect(provider) for provider in providers))


async def assign_room(db: Session, klass: Class) -> None:
    if klass.livekit_provider_id or klass.status == ClassStatus.live:
        return

    # A transaction-scoped lock keeps simultaneous launches from reserving the same seats.
    # Try asynchronously so another request never blocks the API's event loop on this lock.
    try:
        async with asyncio.timeout(12):
            while not db.scalar(text("SELECT pg_try_advisory_xact_lock(78146022)")):
                await asyncio.sleep(0.05)
    except TimeoutError:
        db.rollback()
        raise HTTPException(status_code=503, detail="Media server selection is busy. Try again.") from None

    db.refresh(klass)
    if klass.livekit_provider_id or klass.status == ClassStatus.live:
        db.commit()
        return
    if klass.status != ClassStatus.scheduled:
        db.rollback()
        raise HTTPException(status_code=409, detail="This session has ended")

    usage = await inspect_pool(db, enabled_only=True)
    candidates = sorted(
        (entry for entry in usage if entry.rooms is not None
         and entry.reserved + entry.provider.room_limit <= entry.provider.capacity),
        key=lambda entry: (
            entry.provider.id == LOCAL_ID,
            (entry.reserved + entry.provider.room_limit) / entry.provider.capacity,
            entry.provider.name,
        ),
    )
    for candidate in candidates:
        provider = candidate.provider
        try:
            await livekit_svc.ensure_room(
                livekit_svc.room_name(str(klass.id)), connection_for(provider), seats=provider.room_limit
            )
        except Exception:
            continue
        klass.livekit_provider = provider
        klass.livekit_seats = provider.room_limit
        klass.livekit_assigned_at = utcnow()
        db.commit()
        return

    db.rollback()
    raise HTTPException(status_code=503, detail="All media servers are full or unavailable. Try again shortly.")
