"""Shared FastAPI dependencies: current user, permission checks, audit."""
from __future__ import annotations

import uuid
from typing import Annotated

from fastapi import Cookie, Depends, Header, HTTPException, Request, status
from sqlalchemy import select
from sqlalchemy.orm import Session

from .config import settings
from .db import get_db
from .models import AuditEvent, Class, ClassParticipant, ParticipantRole, ParticipantStatus, User, UserRole, utcnow
from .security import constant_time_eq, decode_token

DbSession = Annotated[Session, Depends(get_db)]


def _user_from_token(db: Session, token: str) -> User:
    payload = decode_token(token)
    if payload.get("typ") != "access":
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid token type")
    try:
        user_id = uuid.UUID(str(payload["sub"]))
    except (KeyError, ValueError):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid token subject")
    user = db.get(User, user_id)
    if not user or not user.is_active:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="User not found")
    return user


def get_current_user(
    request: Request,
    db: DbSession,
    authorization: Annotated[str | None, Header()] = None,
    access_token: Annotated[str | None, Cookie(alias="gr_at")] = None,
    csrf_cookie: Annotated[str | None, Cookie(alias="gr_csrf")] = None,
    csrf_header: Annotated[str | None, Header(alias="X-CSRF-Token")] = None,
) -> User:
    if authorization and authorization.lower().startswith("bearer "):
        return _user_from_token(db, authorization.split(" ", 1)[1].strip())
    if access_token:
        if request.method not in ("GET", "HEAD", "OPTIONS"):
            if not csrf_cookie or not csrf_header or not constant_time_eq(csrf_cookie, csrf_header):
                raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="CSRF token missing or invalid")
        return _user_from_token(db, access_token)
    raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Not authenticated")


CurrentUser = Annotated[User, Depends(get_current_user)]


def get_optional_user(
    request: Request,
    db: DbSession,
    authorization: Annotated[str | None, Header()] = None,
    access_token: Annotated[str | None, Cookie(alias="gr_at")] = None,
) -> User | None:
    """Like get_current_user but returns None instead of raising.

    Invitation links are opened by people with no account, so class metadata has to be
    readable without a session. Callers must still pass the invite token to prove access.
    """
    token = None
    if authorization and authorization.lower().startswith("bearer "):
        token = authorization.split(" ", 1)[1].strip()
    elif access_token:
        token = access_token
    if not token:
        return None
    try:
        return _user_from_token(db, token)
    except HTTPException:
        return None


OptionalUser = Annotated[User | None, Depends(get_optional_user)]


def require_admin(user: CurrentUser) -> User:
    if user.role != UserRole.admin:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Admin only")
    return user


AdminUser = Annotated[User, Depends(require_admin)]


def can_manage(user: User, klass: Class) -> bool:
    return user.role == UserRole.admin or klass.host_id == user.id


def get_class_for_read(db: Session, class_id: uuid.UUID, user: User | None, invite_token: str | None = None) -> Class:
    klass = db.get(Class, class_id)
    if not klass:
        raise HTTPException(status_code=404, detail="Class not found")
    if user and can_manage(user, klass):
        return klass
    if invite_token:
        from .models import Invitation

        inv = db.scalar(select(Invitation).where(Invitation.token == invite_token, Invitation.class_id == class_id))
        if inv:
            return klass
    if user:
        member = db.scalar(
            select(ClassParticipant).where(
                ClassParticipant.class_id == class_id,
                ClassParticipant.user_id == user.id,
                ClassParticipant.status.in_([ParticipantStatus.admitted, ParticipantStatus.waiting]),
            )
        )
        if member:
            return klass
    raise HTTPException(status_code=403, detail="No access to this class")


def get_managed_class(db: Session, class_id: uuid.UUID, user: User) -> Class:
    klass = db.get(Class, class_id)
    if not klass:
        raise HTTPException(status_code=404, detail="Class not found")
    if not can_manage(user, klass):
        raise HTTPException(status_code=403, detail="Only the host or an admin can do this")
    return klass


def host_participant_role(user: User) -> ParticipantRole:
    if user.role == UserRole.admin:
        return ParticipantRole.host
    if user.role == UserRole.instructor:
        return ParticipantRole.instructor
    return ParticipantRole.student


def require_host_grants(role: ParticipantRole) -> bool:
    return role in (ParticipantRole.host, ParticipantRole.instructor)


def audit(db: Session, action: str, actor_id: uuid.UUID | None = None, class_id: uuid.UUID | None = None, **detail) -> None:
    db.add(AuditEvent(actor_id=actor_id, class_id=class_id, action=action, detail=detail, created_at=utcnow()))
