"""Shared FastAPI dependencies: current user, permission checks, audit."""
from __future__ import annotations

import uuid
from typing import Annotated

from fastapi import Cookie, Depends, Header, HTTPException, Request, status
from sqlalchemy import select
from sqlalchemy.orm import Session

from .config import settings
from .db import get_db
from .models import AuditEvent, Class, ClassParticipant, Classroom, ClassroomMembership, ClassStatus, Invitation, ParticipantRole, ParticipantStatus, RefreshToken, School, SchoolMember, User, UserRole, utcnow
from .student_enrollment import ENROLLMENT_REQUIRED, enrollment_blocked
from .security import constant_time_eq, decode_token

DbSession = Annotated[Session, Depends(get_db)]


def _access_session_id(payload: dict) -> uuid.UUID:
    try:
        return uuid.UUID(str(payload["sid"]))
    except (KeyError, ValueError):
        raise HTTPException(status_code=401, detail="Session ended") from None


def request_session_id(request: Request) -> uuid.UUID:
    auth = request.headers.get("authorization", "")
    token = auth[7:].strip() if auth.lower().startswith("bearer ") else request.cookies.get("gr_at", "")
    return _access_session_id(decode_token(token))


def _user_from_token(db: Session, token: str) -> User:
    payload = decode_token(token)
    if payload.get("typ") != "access":
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid token type")
    try:
        user_id = uuid.UUID(str(payload["sub"]))
    except (KeyError, ValueError):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid token subject")
    session = db.get(RefreshToken, _access_session_id(payload))
    if not session or session.user_id != user_id or session.revoked or session.expires_at <= utcnow():
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Session ended")
    user = db.get(User, user_id)
    if not user or not user.is_active:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="User not found")
    if enrollment_blocked(db, user):
        raise HTTPException(401, ENROLLMENT_REQUIRED)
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


def classroom_status(db: Session, classroom_id: uuid.UUID, user_id: uuid.UUID) -> str | None:
    member = db.get(ClassroomMembership, (classroom_id, user_id))
    return member.status if member else None


def classroom_needs_school(db: Session, classroom: Classroom | None, owner: User) -> bool:
    return owner.role == UserRole.instructor and (
        not classroom or not classroom.school_id or not db.get(SchoolMember, (classroom.school_id, owner.id))
    )


def require_school_for_session(db: Session, klass: Class) -> None:
    if klass.is_meeting:
        return
    owner = db.get(User, klass.host_id)
    if owner and owner.role == UserRole.instructor:
        classroom = db.get(Classroom, klass.classroom_id, with_for_update={"read": True}) if klass.classroom_id else None
        if classroom_needs_school(db, classroom, owner):
            raise HTTPException(409, "An administrator must assign this class's classroom to a school before it can run")


def get_classroom(db: Session, classroom_id: uuid.UUID, user: User, *, manage: bool = False) -> Classroom:
    classroom = db.get(Classroom, classroom_id)
    if not classroom:
        raise HTTPException(status_code=404, detail="Classroom not found")
    if classroom.host_id == user.id or user.role == UserRole.admin:
        return classroom
    if not manage and classroom_status(db, classroom.id, user.id) == "approved":
        return classroom
    raise HTTPException(status_code=403, detail="This classroom is available to approved members only")


def valid_invitation(db: Session, klass: Class, token: str | None) -> Invitation | None:
    if not token or (klass.classroom_id and not klass.allow_guests):
        return None
    invitation = db.scalar(select(Invitation).where(Invitation.token == token, Invitation.class_id == klass.id))
    if invitation and (not invitation.expires_at or invitation.expires_at > utcnow()):
        return invitation
    return None


def get_class_for_read(db: Session, class_id: uuid.UUID, user: User | None, invite_token: str | None = None) -> Class:
    klass = db.get(Class, class_id)
    if not klass:
        raise HTTPException(status_code=404, detail="Class not found")
    if user and can_manage(user, klass):
        return klass
    if klass.classroom_id:
        if user and classroom_status(db, klass.classroom_id, user.id) == "approved":
            return klass
        if klass.status in (ClassStatus.scheduled, ClassStatus.live) and valid_invitation(db, klass, invite_token):
            return klass
        if not user:
            raise HTTPException(status_code=401, detail="Sign in to open this classroom session")
        raise HTTPException(status_code=403, detail="This session is available to approved classroom members only")
    if valid_invitation(db, klass, invite_token):
        return klass
    if user:
        member = db.scalar(
            select(ClassParticipant).where(
                ClassParticipant.class_id == class_id,
                ClassParticipant.user_id == user.id,
                ClassParticipant.status.in_([ParticipantStatus.admitted, ParticipantStatus.waiting, ParticipantStatus.left]),
            )
        )
        if member:
            return klass
    if not user:
        raise HTTPException(status_code=401, detail="Sign in to open this session")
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


def school_access(db: DbSession, user: User, school_id: uuid.UUID, *, manage: bool = False):
    school = db.get(School, school_id)
    if user.role == UserRole.admin and school:
        return school, True
    member = db.get(SchoolMember, (school_id, user.id)) if school else None
    if not school or not member or (manage and member.role != "admin"):
        raise HTTPException(404, "School workspace not found")
    return school, member.role == "admin"
