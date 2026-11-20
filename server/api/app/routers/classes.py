"""Class CRUD, join flow, lobby, moderation and LiveKit token minting."""
from __future__ import annotations

import secrets
import uuid
from datetime import datetime, timezone

from fastapi import APIRouter, HTTPException, Query, Request, status
from sqlalchemy import func, select

from .. import livekit_svc
from ..config import settings
from ..deps import (
    CurrentUser,
    DbSession,
    OptionalUser,
    audit,
    can_manage,
    get_class_for_read,
    get_managed_class,
    host_participant_role,
)
from ..models import (
    Class,
    ClassParticipant,
    ClassStatus,
    Invitation,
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
    ParticipantOut,
)
from ..security import create_access_token, client_ip, join_limiter
from ..tokens import ParticipantContext, create_participant_token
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
    elif user.role == UserRole.instructor:
        q = q.where(Class.host_id == user.id)
    else:
        q = q.join(ClassParticipant, ClassParticipant.class_id == Class.id).where(
            ClassParticipant.user_id == user.id,
            ClassParticipant.status.in_([ParticipantStatus.admitted, ParticipantStatus.waiting]),
        )

    now = utcnow()
    if scope == "upcoming":
        q = q.where(Class.status.in_([ClassStatus.scheduled, ClassStatus.live]))
    elif scope == "past":
        q = q.where(Class.status.in_([ClassStatus.ended, ClassStatus.cancelled]))
    q = q.order_by(Class.start_at.desc() if scope == "past" else Class.start_at.asc()).limit(200)
    rows = db.scalars(q).all()
    return [_to_out(db, c, user) for c in rows]


@router.post("", response_model=ClassOut, status_code=status.HTTP_201_CREATED)
def create_class(payload: ClassCreateIn, user: CurrentUser, db: DbSession) -> ClassOut:
    if user.role == UserRole.student:
        raise HTTPException(status_code=403, detail="Only instructors and admins can create classes")
    klass = Class(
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


@router.get("/{class_id}", response_model=ClassOut)
def get_class(class_id: uuid.UUID, user: OptionalUser, db: DbSession, invite: str | None = None) -> ClassOut:
    """Class metadata. Anonymous callers must supply the `invite` token from their link."""
    klass = get_class_for_read(db, class_id, user, invite)
    return _to_out(db, klass, user)


@router.patch("/{class_id}", response_model=ClassOut)
def update_class(class_id: uuid.UUID, payload: ClassUpdateIn, user: CurrentUser, db: DbSession) -> ClassOut:
    klass = get_managed_class(db, class_id, user)
    data = payload.model_dump(exclude_unset=True)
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
    audit(db, "class.deleted", actor_id=user.id, class_id=klass.id, title=klass.title)
    db.delete(klass)
    db.commit()


@router.post("/{class_id}/invitations")
def create_invitation(class_id: uuid.UUID, user: CurrentUser, db: DbSession, email: str | None = None):
    klass = get_managed_class(db, class_id, user)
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
    needs_admit = klass.waiting_room and role not in HOST_ROLES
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
        identity=identity,
        status=ParticipantStatus.waiting if needs_admit else ParticipantStatus.admitted,
    )
    if participant.status == ParticipantStatus.admitted:
        participant.joined_at = utcnow()
    db.add(participant)
    db.commit()
    return participant


def _join_payload(participant: ClassParticipant, klass: Class, is_host: bool) -> JoinOut:
    admitted = participant.status == ParticipantStatus.admitted
    token = create_participant_token(participant, klass.id)
    lk_token = None
    lk_url = None
    if admitted:
        can_publish = is_host or klass.status == ClassStatus.live
        lk_token = livekit_svc.build_token(
            identity=participant.identity,
            name=participant.display_name,
            room=livekit_svc.room_name(str(klass.id)),
            can_publish=can_publish,
            can_subscribe=True,
            room_admin=is_host,
            metadata=f'{{"role":"{participant.role.value}","participant_id":"{participant.id}"}}',
        )
        lk_url = settings.livekit_public_url
    return JoinOut(
        participant=ParticipantOut.model_validate(participant),
        class_id=klass.id,
        status=participant.status.value,
        livekit_url=lk_url,
        livekit_token=lk_token,
        is_host=is_host,
        can_draw=participant.can_draw or is_host,
        waiting_room=klass.waiting_room,
    ).model_copy(update={"participant": ParticipantOut.model_validate(participant)})


@router.post("/join-guest", response_model=JoinOut)
def guest_join(payload: GuestJoinIn, db: DbSession, request: Request) -> JoinOut:
    """Join by class code without an account.

    Registered on a static path: `/classes/guest/join` collides with `/{class_id}/join`,
    which then tries to parse "guest" as a UUID and answers 422.
    """
    join_limiter.check(f"guest:{client_ip(request)}")
    klass = db.scalar(select(Class).where(Class.join_code == payload.code.strip()))
    if not klass:
        raise HTTPException(status_code=404, detail="No class matches that join code")
    if klass.status == ClassStatus.ended:
        raise HTTPException(status_code=409, detail="This class has ended")
    if klass.room_locked:
        raise HTTPException(status_code=403, detail="The host has locked this room")
    participant = _upsert_participant(db, klass, None, payload.display_name.strip(), ParticipantRole.guest)
    audit(db, "class.guest_join", class_id=klass.id, status=participant.status.value)
    out = _join_payload(participant, klass, False)
    out.participant_token = create_participant_token(participant, klass.id)  # type: ignore[attr-defined]
    return out


@router.post("/join-invite", response_model=JoinOut)
def join_by_invite(payload: InviteJoinIn, db: DbSession, request: Request) -> JoinOut:
    """Accept an invitation link as a guest, without an account.

    The invite link is what hosts hand out, so it must work for people who have never
    signed up. Signed-in visitors use POST /{class_id}/join with the same token instead.
    """
    join_limiter.check(f"invite:{client_ip(request)}")
    invite = db.scalar(select(Invitation).where(Invitation.token == payload.invite_token.strip()))
    if not invite:
        raise HTTPException(status_code=404, detail="This invitation link is not valid")
    klass = db.get(Class, invite.class_id)
    if not klass:
        raise HTTPException(status_code=404, detail="Class not found")
    if klass.status == ClassStatus.ended:
        raise HTTPException(status_code=409, detail="This class has already ended")
    if klass.room_locked:
        raise HTTPException(status_code=403, detail="The host has locked this room")
    if invite.expires_at and invite.expires_at < utcnow():
        raise HTTPException(status_code=410, detail="This invitation link has expired")

    participant = _upsert_participant(db, klass, None, payload.display_name.strip(), ParticipantRole.guest)
    invite.accepted_at = utcnow()
    audit(db, "class.invite_join", class_id=klass.id, status=participant.status.value)
    db.commit()
    out = _join_payload(participant, klass, False)
    out.participant_token = create_participant_token(participant, klass.id)  # type: ignore[attr-defined]
    return out


@router.post("/{class_id}/join", response_model=JoinOut)
async def join_class(class_id: uuid.UUID, payload: JoinIn, user: CurrentUser, db: DbSession, request: Request) -> JoinOut:
    join_limiter.check(f"join:{client_ip(request)}")
    klass = db.get(Class, class_id)
    if not klass:
        raise HTTPException(status_code=404, detail="Class not found")
    if klass.status == ClassStatus.ended:
        raise HTTPException(status_code=409, detail="This class has ended")
    if klass.room_locked and not can_manage(user, klass):
        raise HTTPException(status_code=403, detail="The host has locked this room")

    role = host_participant_role(user) if can_manage(user, klass) else (
        ParticipantRole.instructor if user.role == UserRole.instructor else ParticipantRole.student
    )
    if payload.invite_token:
        inv = db.scalar(select(Invitation).where(Invitation.token == payload.invite_token, Invitation.class_id == klass.id))
        if not inv:
            raise HTTPException(status_code=403, detail="Invitation link is invalid for this class")
        inv.accepted_at = utcnow()

    participant = _upsert_participant(db, klass, user, payload.display_name.strip(), role)
    is_host = can_manage(user, klass)
    if is_host and klass.status == ClassStatus.scheduled:
        klass.status = ClassStatus.live
        klass.started_at = utcnow()
        db.commit()
    if is_host:
        await livekit_svc.ensure_room(livekit_svc.room_name(str(klass.id)))
    audit(db, "class.join", actor_id=user.id, class_id=klass.id, status=participant.status.value)
    out = _join_payload(participant, klass, is_host)
    out.participant_token = create_participant_token(participant, klass.id)  # type: ignore[attr-defined]
    return out


@router.get("/{class_id}/me", response_model=JoinOut)
def my_state(class_id: uuid.UUID, ctx: ParticipantContext):
    participant, klass = ctx
    is_host = participant.role in HOST_ROLES
    if participant.status == ParticipantStatus.admitted:
        participant.last_seen_at = utcnow()
    out = _join_payload(participant, klass, is_host)
    out.participant_token = create_participant_token(participant, klass.id)  # type: ignore[attr-defined]
    return out


@router.get("/{class_id}/participants", response_model=list[ParticipantOut])
def list_participants(class_id: uuid.UUID, user: CurrentUser, db: DbSession):
    klass = get_class_for_read(db, class_id, user)
    rows = db.scalars(
        select(ClassParticipant)
        .where(ClassParticipant.class_id == klass.id, ClassParticipant.status != ParticipantStatus.left)
        .order_by(ClassParticipant.joined_at.asc().nulls_last())
    ).all()
    return [ParticipantOut.model_validate(p) for p in rows]


@router.post("/{class_id}/participants/{participant_id}/{action}", response_model=JoinOut | dict)
async def moderate_participant(
    class_id: uuid.UUID, participant_id: uuid.UUID, action: str, user: CurrentUser, db: DbSession
):
    klass = get_managed_class(db, class_id, user)
    participant = db.get(ClassParticipant, participant_id)
    if not participant or participant.class_id != klass.id:
        raise HTTPException(status_code=404, detail="Participant not found")
    room = livekit_svc.room_name(str(klass.id))

    if action == "admit":
        participant.status = ParticipantStatus.admitted
        participant.joined_at = utcnow()
        db.commit()
        await livekit_svc.ensure_room(room)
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
        await livekit_svc.remove_participant(room, participant.identity)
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
    await livekit_svc.mute_all(livekit_svc.room_name(str(klass.id)))
    await hub.broadcast(str(klass.id), {"type": "mute_all"})
    audit(db, "class.mute_all", actor_id=user.id, class_id=klass.id)
    return {"ok": True}


@router.post("/{class_id}/end")
async def end_class(class_id: uuid.UUID, user: CurrentUser, db: DbSession):
    klass = get_managed_class(db, class_id, user)
    room = livekit_svc.room_name(str(klass.id))
    klass.status = ClassStatus.ended
    klass.ended_at = utcnow()
    db.commit()
    await hub.broadcast(str(klass.id), {"type": "ended"})
    await livekit_svc.delete_room(room)
    audit(db, "class.ended", actor_id=user.id, class_id=klass.id)
    return {"status": "ended"}


@router.post("/{class_id}/livekit/token", response_model=LiveKitTokenOut)
def refresh_livekit_token(class_id: uuid.UUID, ctx: ParticipantContext):
    participant, klass = ctx
    is_host = participant.role in HOST_ROLES
    token = livekit_svc.build_token(
        identity=participant.identity,
        name=participant.display_name,
        room=livekit_svc.room_name(str(klass.id)),
        can_publish=is_host or klass.status == ClassStatus.live,
        can_subscribe=True,
        room_admin=is_host,
    )
    return LiveKitTokenOut(url=settings.livekit_public_url, token=token, can_publish=True, can_subscribe=True, room_admin=is_host)
