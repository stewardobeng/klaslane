"""Participant (in-room) tokens: a narrow JWT for admitted attendees and guests."""
from __future__ import annotations

import uuid
from datetime import datetime, timedelta, timezone
from typing import Annotated

import jwt
from fastapi import Depends, Header, HTTPException, Query, Request, status
from sqlalchemy.orm import Session

from .config import settings
from .student_enrollment import enrollment_blocked
from .db import get_db
from .deps import can_manage, classroom_status
from .models import Class, ClassParticipant, ClassStatus, ParticipantRole, ParticipantStatus, User

PARTICIPANT_TTL_HOURS = 12


def create_participant_token(participant: ClassParticipant, class_id: uuid.UUID) -> str:
    now = datetime.now(timezone.utc)
    payload = {
        "sub": str(participant.id),
        "typ": "participant",
        "class_id": str(class_id),
        "role": participant.role.value,
        "name": participant.display_name,
        "iat": int(now.timestamp()),
        "exp": int((now + timedelta(hours=PARTICIPANT_TTL_HOURS)).timestamp()),
    }
    return jwt.encode(payload, settings.jwt_secret, algorithm=settings.jwt_algorithm)


def decode_participant_token(token: str) -> dict:
    try:
        payload = jwt.decode(token, settings.jwt_secret, algorithms=[settings.jwt_algorithm])
    except jwt.ExpiredSignatureError:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Session expired, rejoin the class")
    except jwt.PyJWTError:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid participant token")
    if payload.get("typ") != "participant":
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Wrong token type")
    return payload


def resolve_participant(db: Session, token: str) -> tuple[ClassParticipant, Class]:
    payload = decode_participant_token(token)
    try:
        pid = uuid.UUID(payload["sub"])
        cid = uuid.UUID(payload["class_id"])
    except (KeyError, ValueError):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Malformed participant token")
    participant = db.get(ClassParticipant, pid)
    klass = db.get(Class, cid)
    if not participant or not klass or participant.class_id != klass.id:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Participant not found")
    if participant.status not in (ParticipantStatus.admitted, ParticipantStatus.waiting):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="You are not admitted to this class")
    if (klass.classroom_id or klass.is_meeting) and klass.status != ClassStatus.live:
        raise HTTPException(status_code=403, detail="This room is no longer live")
    user = db.get(User, participant.user_id) if participant.user_id else None
    if participant.user_id and (not user or not user.is_active or enrollment_blocked(db, user)):
        raise HTTPException(403, "Account access is restricted")
    if klass.classroom_id:
        if participant.role == ParticipantRole.guest:
            allowed = klass.allow_guests
        else:
            allowed = user and user.is_active and (
                can_manage(user, klass) or classroom_status(db, klass.classroom_id, user.id) == "approved"
            )
        if not allowed:
            raise HTTPException(status_code=403, detail="No access to this classroom session")
    return participant, klass


def get_participant(
    request: Request,
    db: Annotated[Session, Depends(get_db)],
    x_participant_token: Annotated[str | None, Header(alias="X-Participant-Token")] = None,
    pt: Annotated[str | None, Query()] = None,
) -> tuple[ClassParticipant, Class]:
    token = x_participant_token or pt
    if not token:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Participant token required")
    participant, klass = resolve_participant(db, token)
    path_class = request.path_params.get("class_id")
    if path_class and str(path_class).lower() != str(klass.id):
        raise HTTPException(status_code=403, detail="Participant session belongs to a different room")
    return participant, klass


ParticipantContext = Annotated[tuple[ClassParticipant, Class], Depends(get_participant)]
