"""Admin-managed LiveKit endpoints and capacity."""
from __future__ import annotations

import uuid

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field, SecretStr
from sqlalchemy import select, text, update
from sqlalchemy.exc import IntegrityError

from .. import livekit_svc
from ..deps import AdminUser, DbSession, audit
from ..livekit_connection import LOCAL_ID, connection_for, encrypt_credentials, read_credentials, secure_origin
from ..livekit_pool import inspect_pool
from ..models import Class, Classroom, ClassStatus, LiveKitProvider, User

router = APIRouter(prefix="/admin/livekit", tags=["admin"])


class StorageIn(BaseModel):
    bucket: str = Field(min_length=3, max_length=63, pattern=r"^[a-z0-9][a-z0-9.-]+[a-z0-9]$")
    region: str = Field(default="us-east-1", min_length=2, max_length=50, pattern=r"^[a-z0-9-]+$")
    endpoint: str | None = Field(default=None, max_length=300)
    access_key: SecretStr
    secret: SecretStr


class ProviderLimits(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    capacity: int = Field(ge=1, le=100_000)
    room_limit: int = Field(ge=1, le=10_000)


class ProviderIn(ProviderLimits):
    url: str = Field(max_length=300)
    api_key: SecretStr
    api_secret: SecretStr
    storage: StorageIn | None = None
    recording_only: bool = False


class ProviderUpdate(ProviderLimits):
    enabled: bool
    storage: StorageIn | None = None
    api_key: SecretStr | None = None
    api_secret: SecretStr | None = None
    recording_default: bool | None = None


class RecordingAssignment(BaseModel):
    provider_id: uuid.UUID | None


def validate_limits(payload: ProviderLimits) -> str:
    if payload.room_limit > payload.capacity:
        raise HTTPException(status_code=422, detail="Room size must fit within provider capacity")
    name = payload.name.strip()
    if not name:
        raise HTTPException(status_code=422, detail="Enter a provider name")
    return name


def storage_fields(payload: StorageIn) -> dict:
    endpoint = secure_origin(payload.endpoint) if payload.endpoint else None
    access_key = payload.access_key.get_secret_value().strip()
    secret = payload.secret.get_secret_value().strip()
    if not access_key or not secret:
        raise ValueError("Enter both storage credentials")
    return {"bucket": payload.bucket, "region": payload.region, "endpoint": endpoint, "access_key": access_key, "secret": secret}


def api_keys(key: SecretStr, secret: SecretStr) -> dict:
    api_key = key.get_secret_value().strip()
    api_secret = secret.get_secret_value().strip()
    if not api_key or not api_secret or len(api_key) > 256 or len(api_secret) > 512:
        raise ValueError("Enter a valid LiveKit API key and secret")
    return {"api_key": api_key, "api_secret": api_secret}


async def test_connection(provider: LiveKitProvider) -> None:
    try:
        await livekit_svc.list_rooms(connection_for(provider))
    except Exception:
        raise HTTPException(status_code=422, detail="Could not connect to LiveKit. Check the URL and API credentials.") from None


def public_provider(provider: LiveKitProvider) -> dict:
    local = provider.id == LOCAL_ID
    return {
        "id": provider.id,
        "name": provider.name,
        "url": provider.url,
        "local": local,
        "capacity": provider.capacity,
        "room_limit": provider.room_limit,
        "enabled": provider.enabled,
        "recording_only": provider.recording_only,
        "recording_default": provider.recording_default,
        "recording_configured": local or bool(read_credentials(provider).get("storage")),
        "webhook_path": None if local else f"/api/v1/webhooks/livekit/{provider.id}",
    }


@router.get("/providers")
async def providers(user: AdminUser, db: DbSession):
    return [
        {
            **public_provider(entry.provider),
            "healthy": entry.rooms is not None,
            "connected": entry.connected,
            "reserved": entry.reserved,
            "rooms": len(entry.rooms or []),
        }
        for entry in await inspect_pool(db, include_recorders=True)
    ]


@router.post("/providers", status_code=201)
async def add_provider(payload: ProviderIn, user: AdminUser, db: DbSession):
    name = validate_limits(payload)
    try:
        url = secure_origin(payload.url, media=True)
        keys = api_keys(payload.api_key, payload.api_secret)
        if payload.storage:
            keys["storage"] = storage_fields(payload.storage)
    except ValueError as error:
        raise HTTPException(status_code=422, detail=str(error)) from None
    if url == connection_for().public_url.rstrip("/"):
        raise HTTPException(status_code=409, detail="This is the built-in LiveKit server")
    if payload.recording_only and (not url.endswith(".livekit.cloud") or not payload.storage):
        raise HTTPException(422, "Use a LiveKit Cloud project URL and configure private recording storage")
    provider = LiveKitProvider(
        name=name, url=url, credentials=encrypt_credentials(keys),
        capacity=payload.capacity, room_limit=payload.room_limit, enabled=False, recording_only=payload.recording_only,
    )
    await test_connection(provider)
    db.add(provider)
    try:
        db.flush()
        audit(db, "livekit.provider.added", actor_id=user.id, provider_id=str(provider.id))
        db.commit()
    except IntegrityError:
        db.rollback()
        raise HTTPException(status_code=409, detail="This LiveKit origin is already in the pool") from None
    return public_provider(provider)


@router.patch("/providers/{provider_id}")
async def update_provider(provider_id: uuid.UUID, payload: ProviderUpdate, user: AdminUser, db: DbSession):
    provider = db.get(LiveKitProvider, provider_id)
    if not provider:
        raise HTTPException(status_code=404, detail="Media provider not found")
    name = validate_limits(payload)
    if payload.api_key is not None or payload.api_secret is not None or payload.storage is not None:
        if provider.id == LOCAL_ID:
            raise HTTPException(status_code=422, detail="The built-in provider uses the server configuration")
        keys = read_credentials(provider)
        try:
            if payload.api_key is not None or payload.api_secret is not None:
                if payload.api_key is None or payload.api_secret is None:
                    raise ValueError("Enter both LiveKit credentials to update them")
                keys.update(api_keys(payload.api_key, payload.api_secret))
            if payload.storage:
                storage = storage_fields(payload.storage)
                previous = keys.get("storage")
                if previous and any(storage[field] != previous[field] for field in ("bucket", "region", "endpoint")):
                    raise ValueError("Keep the existing bucket, region and endpoint so saved recordings remain accessible")
                keys["storage"] = storage
        except ValueError as error:
            raise HTTPException(status_code=422, detail=str(error)) from None
        provider.credentials = encrypt_credentials(keys)
        if payload.api_key is not None:
            await test_connection(provider)
    provider.name = name
    provider.capacity = payload.capacity
    provider.room_limit = payload.room_limit
    provider.enabled = payload.enabled
    if payload.recording_default is not None:
        db.execute(text("SELECT pg_advisory_xact_lock(78146024)"))
        if payload.recording_default:
            if not provider.recording_only or not provider.enabled:
                raise HTTPException(422, "Enable the recording-only profile before making it the default")
            db.execute(update(LiveKitProvider).where(
                LiveKitProvider.id != provider.id, LiveKitProvider.recording_default,
            ).values(recording_default=False))
        provider.recording_default = payload.recording_default
    elif provider.recording_default and not provider.enabled:
        raise HTTPException(422, "Clear the recording default before disabling this profile")
    audit(db, "livekit.provider.updated", actor_id=user.id, provider_id=str(provider.id), enabled=provider.enabled)
    db.commit()
    return public_provider(provider)


@router.get("/recording-assignments")
def recording_assignments(user: AdminUser, db: DbSession):
    classrooms = db.execute(select(Classroom, User.name).join(User, User.id == Classroom.host_id)
                            .order_by(Classroom.title, Classroom.id))
    sessions = db.execute(select(Class, User.name).join(User, User.id == Class.host_id)
                          .where(Class.status.in_((ClassStatus.scheduled, ClassStatus.live)))
                          .order_by(Class.start_at.desc(), Class.id))
    return {
        "classrooms": [{"id": row.id, "title": row.title, "host": name, "provider_id": row.recording_provider_id}
                       for row, name in classrooms],
        "sessions": [{"id": row.id, "title": row.title, "host": name, "provider_id": row.recording_provider_id,
                      "classroom_id": row.classroom_id, "start_at": row.start_at} for row, name in sessions],
    }


@router.put("/recording-assignments/{scope}/{target_id}", status_code=204)
def assign_recorder(scope: str, target_id: uuid.UUID, payload: RecordingAssignment, user: AdminUser, db: DbSession):
    model = {"classroom": Classroom, "session": Class}.get(scope)
    target = db.get(model, target_id, with_for_update=True) if model else None
    if target is None or (scope == "session" and target.status not in (ClassStatus.scheduled, ClassStatus.live)):
        raise HTTPException(404, "Classroom or open session not found")
    if payload.provider_id:
        if scope == "session" and target.classroom_id and not db.get(Classroom, target.classroom_id).recording_provider_id:
            raise HTTPException(422, "Link a cloud recording profile to the classroom before overriding a session")
        provider = db.get(LiveKitProvider, payload.provider_id)
        if not provider or not provider.recording_only or not provider.enabled:
            raise HTTPException(422, "Choose an enabled recording-only profile")
    target.recording_provider_id = payload.provider_id
    audit(db, "livekit.recording_profile_assigned", actor_id=user.id,
          class_id=target_id if scope == "session" else None,
          scope=scope, target_id=str(target_id), provider_id=str(payload.provider_id) if payload.provider_id else None)
    db.commit()
