"""Class CRUD, join flow, lobby, moderation and LiveKit token minting."""
from __future__ import annotations

import json
import secrets
import uuid
from datetime import timedelta
from typing import Literal

from fastapi import APIRouter, Header, HTTPException, Query, Request, Response, status
from livekit.api import TrackSource, TwirpError
from sqlalchemy import func, or_, select

from .attendance import freeze_roster, start_tracking
from .meeting_requests import claim, finish_permission

from .. import livekit_pool, livekit_svc, screen_sharing
from ..avatars import avatar_response
from ..recording_publication import finish_room_capture
from ..config import settings
from ..email_delivery import classroom_started
from ..livekit_connection import class_connection
from ..deps import (
    CurrentUser,
    DbSession,
    OptionalUser,
    audit,
    can_manage,
    classroom_status,
    get_class_for_read,
    get_managed_class,
    require_school_for_session,
    valid_invitation,
)
from ..models import (
    Class,
    ClassParticipant,
    ClassStatus,
    ClassroomMembership,
    Invitation,
    MeetingRequest,
    ParticipantRole,
    ParticipantStatus,
    User,
    UserRole,
    utcnow,
)
from ..schemas import (
    ClassCreateIn,
    InviteJoinIn,
    ClassOut,
    ClassUpdateIn,
    GuestJoinIn,
    JoinIn,
    JoinOut,
    LiveKitTokenOut,
    MeetingCreateIn,
    ParticipantNameIn,
    ParticipantOut,
)
from ..security import client_ip, join_limiter
from ..tokens import PARTICIPANT_TTL_HOURS, ParticipantContext, create_participant_token, resolve_participant
from ..ws import hub

router = APIRouter(prefix="/classes", tags=["classes"])

HOST_ROLES = (ParticipantRole.host, ParticipantRole.instructor)


def _new_join_code(db) -> str:
    for _ in range(10):
        code = "-".join(secrets.token_hex(2) for _ in range(2))
        if not db.scalar(select(Class).where(Class.join_code == code)):
            return code
    return secrets.token_hex(6)


def _to_out(db, klass: Class, user: User | None) -> ClassOut:
    hosts = db.get(User, klass.host_id) if klass.host_id else None
    count = db.scalar(
        select(func.count(ClassParticipant.id)).where(
            ClassParticipant.class_id == klass.id,
            ClassParticipant.status == ParticipantStatus.admitted,
        )
    )
    out = ClassOut.model_validate(klass)
    out.host_name = hosts.name if hosts else None
    out.participant_count = int(count or 0)
    out.is_host = bool(user and can_manage(user, klass))
    if klass.classroom_id:
        out.join_code = ""
    return out


@router.get("", response_model=list[ClassOut])
def list_classes(user: CurrentUser, db: DbSession, scope: str = Query("mine", pattern="^(mine|upcoming|past|all|joined)$")):
    q = select(Class)
    if scope == "all" and user.role == UserRole.admin:
        pass
    elif scope == "joined":
        q = q.join(ClassParticipant, ClassParticipant.class_id == Class.id).where(
            ClassParticipant.user_id == user.id, ClassParticipant.status == ParticipantStatus.admitted
        )
    elif user.role in (UserRole.admin,) and scope in ("upcoming", "past"):
        pass
    else:
        attended = select(ClassParticipant.id).where(
            ClassParticipant.class_id == Class.id,
            ClassParticipant.user_id == user.id,
            ClassParticipant.status.in_([ParticipantStatus.admitted, ParticipantStatus.waiting, ParticipantStatus.left]),
        ).exists()
        q = q.where(or_(Class.host_id == user.id, attended))

    if user.role != UserRole.admin:
        approved = select(ClassroomMembership.classroom_id).where(
            ClassroomMembership.user_id == user.id, ClassroomMembership.status == "approved"
        )
        q = q.where(or_(Class.classroom_id.is_(None), Class.host_id == user.id, Class.classroom_id.in_(approved)))
    if scope == "upcoming":
        q = q.where(Class.status.in_([ClassStatus.scheduled, ClassStatus.live]))
    elif scope == "past":
        q = q.where(Class.status.in_([ClassStatus.ended, ClassStatus.cancelled]))
    q = q.order_by(Class.start_at.desc() if scope == "past" else Class.start_at.asc()).limit(200)
    rows = db.scalars(q).all()
    return [_to_out(db, c, user) for c in rows]


@router.post("", response_model=ClassOut, status_code=status.HTTP_201_CREATED)
def create_class(payload: ClassCreateIn, user: CurrentUser, db: DbSession) -> ClassOut:
    if user.role != UserRole.admin:
        raise HTTPException(403, "Create class sessions from a classroom assigned to your school")
    klass = Class(
        mediasoup_enabled=settings.mediasoup_default_enabled,
        title=payload.title.strip(),
        subject=payload.subject.strip() or "General",
        description=payload.description.strip(),
        host_id=user.id,
        start_at=payload.start_at,
        duration_min=payload.duration_min,
        join_code=_new_join_code(db),
        waiting_room=payload.waiting_room,
        status=ClassStatus.scheduled,
    )
    db.add(klass)
    db.flush()
    audit(db, "class.created", actor_id=user.id, class_id=klass.id, title=klass.title)
    db.commit()
    return _to_out(db, klass, user)


@router.post("/meetings", response_model=ClassOut, status_code=201)
def create_meeting(payload: MeetingCreateIn, user: CurrentUser, db: DbSession) -> ClassOut:
    grant = claim(db, user)
    meeting = Class(
        mediasoup_enabled=settings.mediasoup_default_enabled,
        title=payload.title.strip() or "Meeting",
        subject="Meeting room",
        host_id=user.id,
        start_at=utcnow(),
        join_code=_new_join_code(db),
        waiting_room=False,
        is_meeting=True,
        allow_guests=True,
        duration_min=grant.duration_min if grant else 60,
    )
    db.add(meeting)
    if grant:
        db.flush()
        grant.meeting_id = meeting.id
        grant.state = "used"
        grant.expires_at = utcnow() + timedelta(minutes=grant.duration_min)
    db.commit()
    return _to_out(db, meeting, user)


@router.post("/{class_id}/restart", response_model=ClassOut, status_code=201)
def restart_meeting(class_id: uuid.UUID, user: CurrentUser, db: DbSession) -> ClassOut:
    previous = get_managed_class(db, class_id, user)
    if user.role == UserRole.student or previous.status != ClassStatus.ended or not (previous.is_meeting or previous.classroom_id):
        raise HTTPException(409, "Only an instructor or administrator can restart an ended session or meeting")
    require_school_for_session(db, previous)
    meeting = Class(
        title=previous.title, subject=previous.subject, description=previous.description,
        host_id=previous.host_id if previous.classroom_id else user.id,
        classroom_id=previous.classroom_id,
        start_at=utcnow(), duration_min=previous.duration_min,
        join_code=_new_join_code(db), waiting_room=previous.waiting_room,
        is_meeting=previous.is_meeting, allow_guests=previous.allow_guests,
        mediasoup_enabled=settings.mediasoup_default_enabled if previous.classroom_id else False,
        status=ClassStatus.scheduled,
    )
    db.add(meeting)
    db.flush()
    audit(db, "class.restarted" if previous.classroom_id else "meeting.restarted", actor_id=user.id, class_id=meeting.id, previous_id=str(previous.id))
    db.commit()
    return _to_out(db, meeting, user)


@router.get("/{class_id}", response_model=ClassOut)
def get_class(
    class_id: uuid.UUID, user: OptionalUser, db: DbSession, invite: str | None = None,
    participant_token: str | None = Header(default=None, alias="X-Participant-Token"),
) -> ClassOut:
    if participant_token:
        _, klass = resolve_participant(db, participant_token)
        if klass.id != class_id:
            raise HTTPException(status_code=403, detail="Participant session belongs to a different room")
    else:
        klass = get_class_for_read(db, class_id, user, invite)
    return _to_out(db, klass, user)


@router.patch("/{class_id}", response_model=ClassOut)
def update_class(class_id: uuid.UUID, payload: ClassUpdateIn, user: CurrentUser, db: DbSession) -> ClassOut:
    klass = get_managed_class(db, class_id, user)
    db.refresh(klass, with_for_update=True)
    data = payload.model_dump(exclude_unset=True)
    if data.get("title") is not None:
        data["title"] = data["title"].strip()
        if len(data["title"]) < 3:
            raise HTTPException(422, "Enter a session title of at least three characters")
    if klass.classroom_id and data.get("start_at") and klass.status != ClassStatus.scheduled:
        raise HTTPException(409, "Only a scheduled session can be rescheduled")
    if "start_at" in data and data["start_at"] and klass.status == ClassStatus.ended:
        raise HTTPException(status_code=409, detail="Cannot reschedule a finished class")
    for field, value in data.items():
        if value is not None:
            setattr(klass, field, value)
    audit(db, "class.updated", actor_id=user.id, class_id=klass.id, fields=list(data.keys()))
    db.commit()
    return _to_out(db, klass, user)


@router.delete("/{class_id}", status_code=204)
def delete_class(class_id: uuid.UUID, user: CurrentUser, db: DbSession):
    klass = get_managed_class(db, class_id, user)
    if klass.classroom_id:
        from .recordings import delete_recording, ensure_recording_deletable
        from ..models import Recording

        db.refresh(klass, with_for_update=True)
        if klass.status == ClassStatus.live:
            raise HTTPException(409, "End the live session before deleting it")
        recordings = list(db.scalars(select(Recording).where(
            Recording.class_id == klass.id,
        ).with_for_update()))
        for recording in recordings:
            ensure_recording_deletable(db, recording)
        for recording in recordings:
            if not recording.capture_group:
                delete_recording(db, recording.id, user, commit=False)
    audit(db, "class.deleted", actor_id=user.id, class_id=klass.id, title=klass.title)
    db.delete(klass)
    db.commit()


@router.post("/{class_id}/invitations")
def create_invitation(class_id: uuid.UUID, user: CurrentUser, db: DbSession, email: str | None = None):
    klass = get_managed_class(db, class_id, user)
    if klass.classroom_id and not klass.allow_guests:
        raise HTTPException(status_code=403, detail="Guest access is off for this session")
    token = secrets.token_urlsafe(24)
    inv = Invitation(class_id=klass.id, email=email, token=token, role=ParticipantRole.student, created_by=user.id)
    db.add(inv)
    audit(db, "class.invited", actor_id=user.id, class_id=klass.id, email=email)
    db.commit()
    return {
        "token": token,
        "join_url": f"{settings.public_origin}/join/{klass.id}?invite={token}",
        "email": email,
    }


@router.get("/{class_id}/invitations")
def list_invitations(class_id: uuid.UUID, user: CurrentUser, db: DbSession):
    klass = get_managed_class(db, class_id, user)
    rows = db.scalars(select(Invitation).where(Invitation.class_id == klass.id)).all()
    return [
        {"id": str(i.id), "email": i.email, "role": i.role.value, "expires_at": i.expires_at, "accepted_at": i.accepted_at}
        for i in rows
    ]


def _upsert_participant(db, klass: Class, user: User | None, display_name: str, role: ParticipantRole) -> ClassParticipant:
    identity = f"u-{user.id}" if user else f"g-{secrets.token_hex(6)}"
    existing = db.scalar(
        select(ClassParticipant).where(ClassParticipant.class_id == klass.id, ClassParticipant.identity == identity)
    )
    needs_admit = klass.waiting_room and role not in HOST_ROLES and (
        not klass.classroom_id or role == ParticipantRole.guest
    )
    if existing:
        existing.display_name = display_name
        existing.role = role
        if existing.status in (ParticipantStatus.left, ParticipantStatus.denied, ParticipantStatus.removed):
            existing.status = ParticipantStatus.waiting if needs_admit else ParticipantStatus.admitted
        existing.last_seen_at = utcnow()
        if existing.status == ParticipantStatus.admitted and not existing.joined_at:
            existing.joined_at = utcnow()
        db.commit()
        return existing

    participant = ClassParticipant(
        class_id=klass.id,
        user_id=user.id if user else None,
        display_name=display_name,
        role=role,
        mic_locked=role in (ParticipantRole.student, ParticipantRole.guest) and klass.mic_locked,
        camera_locked=role in (ParticipantRole.student, ParticipantRole.guest) and klass.camera_locked,
        identity=identity,
        status=ParticipantStatus.waiting if needs_admit else ParticipantStatus.admitted,
    )
    if participant.status == ParticipantStatus.admitted:
        participant.joined_at = utcnow()
    db.add(participant)
    db.commit()
    return participant


def _classroom_profile_name(klass: Class, account: User | None) -> str | None:
    if klass.classroom_id and account and account.role == UserRole.student:
        return account.name
    return None


def _sync_profile_name(db: DbSession, klass: Class, participant: ClassParticipant, account: User | None) -> bool:
    name = _classroom_profile_name(klass, account)
    if name is None:
        return False
    if participant.display_name != name:
        participant.display_name = name
        db.commit()
    return True


def _participant_metadata(participant: ClassParticipant, account: User | None) -> str:
    metadata = {"role": participant.role.value, "participant_id": str(participant.id)}
    if account and account.is_active and account.avatar_key:
        metadata["avatar_version"] = str(account.avatar_key)
    return json.dumps(metadata)


def _join_payload(db: DbSession, participant: ClassParticipant, klass: Class, is_host: bool) -> JoinOut:
    account = db.get(User, participant.user_id) if participant.user_id else None
    name_locked = _sync_profile_name(db, klass, participant, account)
    admitted = participant.status == ParticipantStatus.admitted
    lk_token = None
    lk_url = None
    if admitted and not klass.mediasoup_enabled:
        connection = class_connection(klass)
        sources = None if participant.user_id == klass.host_id else screen_sharing.publish_sources(
            participant, participant.screen_share_status == "approved",
        )
        can_publish = (is_host or klass.status == ClassStatus.live) and (sources is None or bool(sources))
        lk_token = livekit_svc.build_token(
            identity=participant.identity,
            name=participant.display_name,
            room=livekit_svc.room_name(str(klass.id)),
            can_publish=can_publish,
            can_subscribe=True,
            room_admin=is_host,
            can_publish_sources=sources,
            metadata=_participant_metadata(participant, account),
            connection=connection,
        )
        lk_url = connection.public_url
    return JoinOut(
        participant=ParticipantOut.model_validate(participant),
        display_name_locked=name_locked,
        class_id=klass.id,
        status=participant.status.value,
        livekit_url=lk_url,
        livekit_token=lk_token,
        mediasoup_enabled=klass.mediasoup_enabled,
        is_host=is_host,
        can_draw=participant.can_draw or is_host,
        waiting_room=klass.waiting_room,
        participant_token=create_participant_token(participant, klass.id),
    )


def _check_joinable(klass: Class, is_host: bool = False) -> None:
    label = "Meeting" if klass.is_meeting else "Session"
    if klass.status in (ClassStatus.ended, ClassStatus.cancelled):
        raise HTTPException(status_code=409, detail=f"{label} has ended")
    if not is_host and (klass.classroom_id or klass.is_meeting) and klass.status != ClassStatus.live:
        raise HTTPException(status_code=409, detail=f"{label} has not started yet")
    if not is_host and klass.room_locked:
        raise HTTPException(status_code=403, detail="The host has locked this room")


def _guest_cookie_name(class_id: uuid.UUID, user: User | None) -> str:
    owner = user.id.hex if user else "guest"
    return f"gr_visit_{class_id.hex}_{owner}"


def _previous_guest(
    db: DbSession, class_id: uuid.UUID, user: User | None, request: Request, *, enforce_admission: bool = False,
) -> ClassParticipant | None:
    token = request.cookies.get(_guest_cookie_name(class_id, user))
    if not token:
        return None
    try:
        participant, klass = resolve_participant(db, token)
    except HTTPException as exc:
        if enforce_admission and exc.status_code == 403:
            raise
        return None
    if klass.id == class_id and participant.role == ParticipantRole.guest:
        return participant
    return None


async def _guest_participant(
    db: DbSession, klass: Class, name: str, user: User | None, request: Request, response: Response,
    invitation: Invitation | None = None,
) -> JoinOut:
    _check_joinable(klass)
    if klass.status == ClassStatus.scheduled:
        require_school_for_session(db, klass)
    participant = _previous_guest(db, klass.id, user, request, enforce_admission=True)
    if not klass.waiting_room and not klass.mediasoup_enabled:
        await livekit_pool.assign_room(db, klass)
    profile_name = _classroom_profile_name(klass, user)
    if profile_name is not None:
        participant = _upsert_participant(db, klass, user, profile_name, ParticipantRole.guest)
    elif participant:
        participant.display_name = name.strip() or participant.display_name
        participant.last_seen_at = utcnow()
    else:
        participant = _upsert_participant(db, klass, None, name.strip(), ParticipantRole.guest)
    if invitation:
        invitation.accepted_at = utcnow()
    audit(db, "class.guest_join", class_id=klass.id, status=participant.status.value)
    db.commit()
    joined = _join_payload(db, participant, klass, False)
    if joined.participant_token:
        response.set_cookie(
            _guest_cookie_name(klass.id, user), joined.participant_token,
            max_age=PARTICIPANT_TTL_HOURS * 3600, path="/api/v1/classes",
            secure=settings.cookie_secure, httponly=True, samesite="lax",
        )
    return joined


@router.post("/join-guest", response_model=JoinOut)
async def guest_join(payload: GuestJoinIn, user: OptionalUser, db: DbSession, request: Request, response: Response) -> JoinOut:
    """Open meetings and rooms created before classrooms shipped can use a code."""
    ip = client_ip(request)
    klass = db.scalar(select(Class).where(Class.join_code == payload.code.strip().lower(), Class.classroom_id.is_(None)))
    if not klass:
        join_limiter.check(f"guest:{ip}")
        raise HTTPException(status_code=404, detail="No meeting matches that code")
    join_limiter.check(f"guest:{klass.id}:{ip}", limit=max(20, 2 * (klass.livekit_seats or 30)))
    if user and klass.is_meeting:
        return await join_class(klass.id, JoinIn(display_name=payload.display_name), user, db, request, response)
    return await _guest_participant(db, klass, payload.display_name, user, request, response)


@router.post("/join-invite", response_model=JoinOut)
async def join_by_invite(payload: InviteJoinIn, user: OptionalUser, db: DbSession, request: Request, response: Response) -> JoinOut:
    ip = client_ip(request)
    token = payload.invite_token.strip()
    klass = db.scalar(select(Class).join(Invitation, Invitation.class_id == Class.id).where(Invitation.token == token))
    invitation = valid_invitation(db, klass, token) if klass else None
    if not klass or not invitation:
        join_limiter.check(f"invite:{ip}")
        raise HTTPException(status_code=403, detail="This guest link is unavailable or expired")
    join_limiter.check(f"invite:{klass.id}:{ip}", limit=max(20, 2 * (klass.livekit_seats or 30)))
    if _classroom_profile_name(klass, user) is not None:
        return await join_class(
            klass.id, JoinIn(display_name=payload.display_name, invite_token=token), user, db, request, response,
        )
    return await _guest_participant(db, klass, payload.display_name, user, request, response, invitation)


@router.post("/{class_id}/join", response_model=JoinOut)
async def join_class(
    class_id: uuid.UUID, payload: JoinIn, user: CurrentUser, db: DbSession, request: Request, response: Response,
) -> JoinOut:
    join_limiter.check(f"join:{user.id}")
    klass = db.scalar(select(Class).where(Class.id == class_id).with_for_update())
    if not klass:
        raise HTTPException(status_code=404, detail="Class not found")
    is_host = can_manage(user, klass)
    if klass.classroom_id and not is_host and classroom_status(db, klass.classroom_id, user.id) != "approved":
        invitation = valid_invitation(db, klass, payload.invite_token)
        if invitation:
            return await _guest_participant(db, klass, payload.display_name, user, request, response, invitation)
        raise HTTPException(status_code=403, detail="Only approved classroom members can join this session")
    _check_joinable(klass, is_host)
    if klass.status == ClassStatus.scheduled:
        require_school_for_session(db, klass)
    grant = db.scalar(select(MeetingRequest).where(MeetingRequest.meeting_id == class_id))
    if grant and (grant.state != "used" or grant.expires_at <= utcnow()):
        raise HTTPException(409, "Meeting permission has ended")
    if klass.is_meeting and klass.status == ClassStatus.scheduled and not grant:
        owner = db.get(User, klass.host_id)
        if owner and owner.role == UserRole.student:
            raise HTTPException(403, "Student meetings require a new approved request")
    if payload.invite_token and not klass.classroom_id:
        invitation = valid_invitation(db, klass, payload.invite_token)
        if not invitation:
            raise HTTPException(status_code=403, detail="This guest link is unavailable or expired")
        invitation.accepted_at = utcnow()

    if not klass.mediasoup_enabled and (is_host or not klass.waiting_room):
        await livekit_pool.assign_room(db, klass)
    role = ParticipantRole.host if is_host else ParticipantRole.student
    if is_host and klass.status == ClassStatus.scheduled:
        klass.status = ClassStatus.live
        klass.started_at = utcnow()
        classroom_started(db, klass)
    if is_host and klass.status == ClassStatus.live:
        start_tracking(db, klass)
    name = _classroom_profile_name(klass, user) or payload.display_name.strip()
    participant = _upsert_participant(db, klass, user, name, role)
    audit(db, "class.join", actor_id=user.id, class_id=klass.id, status=participant.status.value)
    db.commit()
    return _join_payload(db, participant, klass, is_host)


@router.get("/{class_id}/me", response_model=JoinOut)
def my_state(class_id: uuid.UUID, ctx: ParticipantContext, db: DbSession):
    participant, klass = ctx
    return _join_payload(db, participant, klass, participant.role in HOST_ROLES)


@router.get("/{class_id}/resume", response_model=JoinOut | None)
def resume_class(
    class_id: uuid.UUID, user: OptionalUser, db: DbSession, request: Request, response: Response,
    guest: bool = False,
):
    response.headers["Cache-Control"] = "no-store"
    klass = db.get(Class, class_id)
    if not klass or klass.status != ClassStatus.live:
        return None
    is_host = bool(user and not guest and can_manage(user, klass))
    if klass.room_locked and not is_host:
        return None
    if guest:
        participant = _previous_guest(db, class_id, user, request)
    elif user and (
        is_host or not klass.classroom_id or classroom_status(db, klass.classroom_id, user.id) == "approved"
    ):
        participant = db.scalar(select(ClassParticipant).where(
            ClassParticipant.class_id == class_id, ClassParticipant.user_id == user.id,
        ))
    else:
        return None
    if not participant or participant.status != ParticipantStatus.admitted:
        return None
    return _join_payload(db, participant, klass, is_host)


@router.patch("/{class_id}/me", response_model=ParticipantOut)
async def change_display_name(class_id: uuid.UUID, payload: ParticipantNameIn, ctx: ParticipantContext, db: DbSession):
    participant, klass = ctx
    account = db.get(User, participant.user_id) if participant.user_id else None
    if _classroom_profile_name(klass, account) is not None:
        raise HTTPException(status_code=403, detail="Classroom sessions use your profile name")
    name = payload.display_name.strip()
    if not name:
        raise HTTPException(status_code=422, detail="Enter a display name")
    if participant.status != ParticipantStatus.admitted or klass.status != ClassStatus.live:
        raise HTTPException(status_code=409, detail="Join the live session before changing your name")
    if not klass.mediasoup_enabled:
        try:
            await livekit_svc.rename_participant(livekit_svc.room_name(str(klass.id)), participant.identity, name, class_connection(klass))
        except TwirpError as exc:
            raise HTTPException(status_code=502, detail="Could not update the name in the live session") from exc
    participant.display_name = name
    db.commit()
    await hub.rename_peer(str(class_id), str(participant.id), name)
    return ParticipantOut.model_validate(participant)


@router.get("/{class_id}/screen-share")
def screen_share_state(class_id: uuid.UUID, ctx: ParticipantContext, db: DbSession):
    participant, klass = ctx
    owner = participant.user_id == klass.host_id
    queue = []
    if owner:
        rows = db.scalars(
            select(ClassParticipant).where(
                ClassParticipant.class_id == klass.id,
                ClassParticipant.status == ParticipantStatus.admitted,
                ClassParticipant.screen_share_status != "idle",
            ).order_by(ClassParticipant.last_seen_at)
        )
        queue = [
            {
                "id": row.id,
                "identity": row.identity,
                "name": row.display_name,
                "status": row.screen_share_status,
            }
            for row in rows
        ]
    return {"status": participant.screen_share_status, "queue": queue, "is_owner": owner}


@router.post("/{class_id}/screen-share/{action}")
async def change_own_screen_share(
    class_id: uuid.UUID, action: Literal["request", "release"], ctx: ParticipantContext, db: DbSession,
    track_sid: str | None = None,
):
    participant, klass = ctx
    async with screen_sharing.participant_lock(participant.id):
        db.refresh(participant)
        if participant.status != ParticipantStatus.admitted or klass.status != ClassStatus.live:
            raise HTTPException(status_code=409, detail="Join the live session before sharing")
        if participant.user_id == klass.host_id:
            return {"status": "idle"}
        if track_sid and action == "release" and participant.screen_share_track_sid != track_sid:
            return {"status": participant.screen_share_status}
        if action == "request":
            if participant.screen_share_status != "idle":
                return {"status": participant.screen_share_status}
            participant.screen_share_status = "requested"
            participant.last_seen_at = utcnow()
        elif participant.screen_share_status == "approved":
            await screen_sharing.revoke(participant)
        else:
            participant.screen_share_status = "idle"
        db.commit()
        await screen_sharing.notify(participant)
        return {"status": participant.screen_share_status}


@router.post("/{class_id}/participants/{participant_id}/screen-share/{action}")
async def decide_screen_share(
    class_id: uuid.UUID, participant_id: uuid.UUID, action: Literal["approve", "deny", "revoke"],
    user: CurrentUser, db: DbSession,
):
    klass = get_managed_class(db, class_id, user)
    if klass.host_id != user.id:
        raise HTTPException(status_code=403, detail="Only the room host can grant screen sharing")
    participant = db.get(ClassParticipant, participant_id)
    if not participant or participant.class_id != klass.id or participant.user_id == klass.host_id:
        raise HTTPException(status_code=404, detail="Participant not found")
    async with screen_sharing.participant_lock(participant.id):
        db.refresh(participant)
        if participant.status != ParticipantStatus.admitted or klass.status != ClassStatus.live:
            raise HTTPException(status_code=409, detail="The participant is no longer in the live session")
        expected = "approved" if action == "revoke" else "requested"
        if participant.screen_share_status != expected:
            raise HTTPException(status_code=409, detail="This screen-share request has already changed")
        try:
            if action == "approve":
                await screen_sharing.apply_publish_permissions(participant, True)
                participant.screen_share_status = "approved"
            elif action == "revoke":
                await screen_sharing.revoke(participant)
            else:
                participant.screen_share_status = "idle"
        except TwirpError as exc:
            if exc.code == "not_found":
                participant.screen_share_status = "idle"
                db.commit()
                await screen_sharing.notify(participant)
                raise HTTPException(status_code=409, detail="The participant has left the call") from exc
            raise HTTPException(status_code=502, detail="Could not update screen sharing") from exc
        db.commit()
        await screen_sharing.notify(participant, action)
        return {"status": participant.screen_share_status}


@router.get("/{class_id}/participants", response_model=list[ParticipantOut])
def list_participants(class_id: uuid.UUID, user: CurrentUser, db: DbSession):
    klass = get_class_for_read(db, class_id, user)
    rows = db.scalars(
        select(ClassParticipant)
        .where(ClassParticipant.class_id == klass.id, ClassParticipant.status != ParticipantStatus.left)
        .order_by(ClassParticipant.joined_at.asc().nulls_last())
    ).all()
    return [ParticipantOut.model_validate(p) for p in rows]


@router.get("/{class_id}/participants/{participant_id}/avatar/{version}", response_class=Response)
def participant_avatar(
    class_id: uuid.UUID, participant_id: uuid.UUID, version: uuid.UUID, ctx: ParticipantContext, db: DbSession,
) -> Response:
    viewer, klass = ctx
    if viewer.status != ParticipantStatus.admitted or klass.status != ClassStatus.live:
        raise HTTPException(status_code=403, detail="Join the live session to see participant photos.")
    account = db.scalar(
        select(User).join(ClassParticipant, ClassParticipant.user_id == User.id).where(
            ClassParticipant.id == participant_id,
            ClassParticipant.class_id == class_id,
            ClassParticipant.status == ParticipantStatus.admitted,
            User.avatar_key == version,
            User.is_active.is_(True),
        )
    )
    if not account:
        raise HTTPException(status_code=404, detail="Photo not found.")
    return avatar_response(account.id, version)


@router.post("/{class_id}/participants/{participant_id}/{action}", response_model=JoinOut | dict)
async def moderate_participant(
    class_id: uuid.UUID, participant_id: uuid.UUID, action: str, user: CurrentUser, db: DbSession
):
    klass = get_managed_class(db, class_id, user)
    participant = db.get(ClassParticipant, participant_id)
    if not participant or participant.class_id != klass.id:
        raise HTTPException(status_code=404, detail="Participant not found")
    room = livekit_svc.room_name(str(klass.id))

    if action in ("mute", "camera-off"):
        if klass.host_id != user.id:
            raise HTTPException(status_code=403, detail="Only the room host can turn off participant media")
        if participant.user_id == user.id or participant.status != ParticipantStatus.admitted or klass.status != ClassStatus.live:
            raise HTTPException(status_code=409, detail="Choose another participant in the live session")
        source = TrackSource.MICROPHONE if action == "mute" else TrackSource.CAMERA
        if not klass.mediasoup_enabled:
            try:
                await livekit_svc.turn_off_media(room, participant.identity, source, class_connection(klass))
            except TwirpError as exc:
                raise HTTPException(status_code=409 if exc.code == "not_found" else 502, detail="Could not turn off the participant’s device") from exc
        await hub.send_to(str(klass.id), str(participant.id), {"type": "media_turned_off", "device": "microphone" if action == "mute" else "camera"})
        audit(db, f"participant.{action}", actor_id=user.id, class_id=klass.id, participant=str(participant.id))
        db.commit()
        return {"ok": True}
    if action == "admit":
        if not klass.mediasoup_enabled:
            await livekit_pool.assign_room(db, klass)
        participant.status = ParticipantStatus.admitted
        participant.joined_at = utcnow()
        db.commit()
        await hub.send_to(str(klass.id), str(participant.id), {"type": "admit", "class_id": str(klass.id)})
        audit(db, "participant.admitted", actor_id=user.id, class_id=klass.id, participant=str(participant.id))
        return {"status": "admitted"}
    if action == "deny":
        participant.status = ParticipantStatus.denied
        db.commit()
        await hub.send_to(str(klass.id), str(participant.id), {"type": "deny"})
        audit(db, "participant.denied", actor_id=user.id, class_id=klass.id, participant=str(participant.id))
        return {"status": "denied"}
    if action == "remove":
        participant.status = ParticipantStatus.removed
        db.commit()
        if not klass.mediasoup_enabled:
            await livekit_svc.remove_participant(room, participant.identity, class_connection(klass))
        await hub.broadcast(str(klass.id), {"type": "removed", "participant_id": str(participant.id)})
        audit(db, "participant.removed", actor_id=user.id, class_id=klass.id, participant=str(participant.id))
        return {"status": "removed"}
    if action == "draw":
        participant.can_draw = not participant.can_draw
        hub.set_can_draw(str(klass.id), str(participant.id), participant.can_draw)
        db.commit()
        await hub.send_to(
            str(klass.id), str(participant.id), {"type": "permission", "can_draw": participant.can_draw}
        )
        return {"can_draw": participant.can_draw}
    raise HTTPException(status_code=400, detail="Unknown action")


def _media_lock_state(klass: Class, participants: list[ClassParticipant]) -> dict:
    return {
        "mic_locked": klass.mic_locked,
        "camera_locked": klass.camera_locked,
        "participants": {
            str(person.id): {"mic_locked": person.mic_locked, "camera_locked": person.camera_locked}
            for person in participants
        },
    }


def _media_lock_targets(klass: Class):
    return select(ClassParticipant).where(
        ClassParticipant.class_id == klass.id,
        ClassParticipant.role.in_((ParticipantRole.student, ParticipantRole.guest)),
    )


@router.get("/{class_id}/media-locks")
def media_locks(class_id: uuid.UUID, user: CurrentUser, db: DbSession):
    klass = get_managed_class(db, class_id, user)
    if klass.host_id != user.id:
        raise HTTPException(403, "Only the host can manage media locks")
    return _media_lock_state(klass, list(db.scalars(_media_lock_targets(klass))))


@router.put("/{class_id}/media-locks/{device}")
async def set_media_lock(
    class_id: uuid.UUID, device: Literal["mic", "camera"], locked: bool,
    user: CurrentUser, db: DbSession, participant_id: uuid.UUID | None = None,
):
    klass = get_managed_class(db, class_id, user)
    if klass.host_id != user.id:
        raise HTTPException(403, "Only the host can manage media locks")
    if klass.status != ClassStatus.live or klass.mediasoup_enabled:
        raise HTTPException(409, "Media locks are available in live LiveKit sessions")
    query = _media_lock_targets(klass)
    target = query.where(ClassParticipant.id == participant_id) if participant_id else query
    participants = list(db.scalars(target))
    if participant_id and not participants:
        raise HTTPException(404, "Participant not found")
    attr = f"{device}_locked"
    if participant_id is None:
        setattr(klass, attr, locked)
    for person in participants:
        setattr(person, attr, locked)
    audit(db, "class.media_lock", actor_id=user.id, class_id=klass.id, device=device,
          locked=locked, participant=str(participant_id) if participant_id else None)
    db.commit()
    failed = False
    for person in participants:
        if person.status != ParticipantStatus.admitted:
            continue
        async with screen_sharing.participant_lock(person.id):
            db.refresh(person)
            try:
                await screen_sharing.apply_publish_permissions(person, person.screen_share_status == "approved")
            except TwirpError as exc:
                if exc.code != "not_found":
                    failed = True
    if failed:
        raise HTTPException(502, "Media permissions could not be updated for everyone. Try again.")
    return _media_lock_state(klass, list(db.scalars(query)))


@router.post("/{class_id}/lock")
async def lock_room(class_id: uuid.UUID, user: CurrentUser, db: DbSession, locked: bool = True):
    klass = get_managed_class(db, class_id, user)
    klass.room_locked = locked
    audit(db, "class.lock", actor_id=user.id, class_id=klass.id, locked=locked)
    db.commit()
    await hub.broadcast(str(klass.id), {"type": "room_lock", "locked": locked})
    return {"room_locked": locked}


@router.post("/{class_id}/mute-all")
async def mute_all(class_id: uuid.UUID, user: CurrentUser, db: DbSession):
    klass = get_managed_class(db, class_id, user)
    if not klass.mediasoup_enabled:
        await livekit_svc.mute_all(livekit_svc.room_name(str(klass.id)), class_connection(klass))
    await hub.broadcast(str(klass.id), {"type": "mute_all"})
    audit(db, "class.mute_all", actor_id=user.id, class_id=klass.id)
    return {"ok": True}


@router.post("/{class_id}/end")
async def end_class(class_id: uuid.UUID, user: CurrentUser, db: DbSession):
    klass = get_managed_class(db, class_id, user)
    finish_permission(db, klass.id)
    audit(db, "class.ended", actor_id=user.id, class_id=klass.id)
    await close_class(db, klass)
    return {"status": "ended"}


async def close_class(db, klass: Class):
    freeze_roster(db, klass)
    room = livekit_svc.room_name(str(klass.id))
    klass.status = ClassStatus.ended
    klass.ended_at = utcnow()
    captures = finish_room_capture(db, klass)
    db.commit()
    await hub.broadcast(str(klass.id), {"type": "ended"})
    if not klass.mediasoup_enabled:
        connection = class_connection(klass)
        for egress_id, recorder in captures:
            try:
                await livekit_svc.stop_recording(egress_id, recorder)
            except Exception:
                # The provider may already be finalizing this capture.
                pass
        await livekit_svc.delete_room(room, connection)


@router.post("/{class_id}/livekit/token", response_model=LiveKitTokenOut)
def refresh_livekit_token(class_id: uuid.UUID, ctx: ParticipantContext, db: DbSession):
    participant, klass = ctx
    if participant.status != ParticipantStatus.admitted or klass.mediasoup_enabled:
        raise HTTPException(status_code=403, detail="LiveKit access is unavailable for this participant")
    account = db.get(User, participant.user_id) if participant.user_id else None
    _sync_profile_name(db, klass, participant, account)
    is_host = participant.role in HOST_ROLES
    sources = None if participant.user_id == klass.host_id else screen_sharing.publish_sources(
        participant, participant.screen_share_status == "approved",
    )
    can_publish = (is_host or klass.status == ClassStatus.live) and (sources is None or bool(sources))
    connection = class_connection(klass)
    token = livekit_svc.build_token(
        identity=participant.identity,
        name=participant.display_name,
        room=livekit_svc.room_name(str(klass.id)),
        can_publish=can_publish,
        can_subscribe=True,
        room_admin=is_host,
        can_publish_sources=sources,
        metadata=_participant_metadata(participant, account),
        connection=connection,
    )
    return LiveKitTokenOut(url=connection.public_url, token=token, can_publish=can_publish, can_subscribe=True, room_admin=is_host)
