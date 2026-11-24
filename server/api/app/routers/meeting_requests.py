"""One-use student meeting permissions."""
from __future__ import annotations

from datetime import timedelta
import asyncio
import uuid

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import or_, select

from ..db import SessionLocal
from ..deps import CurrentUser, DbSession, audit, classroom_status
from ..models import Class, Classroom, ClassStatus, MeetingRequest, User, UserRole, utcnow

router = APIRouter(prefix="/meeting-requests", tags=["meeting requests"])


class RequestIn(BaseModel):
    duration_min: int = Field(ge=5, le=720)
    classroom_id: uuid.UUID | None = None


def can_review(db, row, user):
    if user.role == UserRole.admin:
        return True
    classroom = db.get(Classroom, row.classroom_id) if row.classroom_id else None
    return bool(user.role == UserRole.instructor and classroom and classroom.host_id == user.id)


def view(db, row, user):
    student = db.get(User, row.student_id)
    classroom = db.get(Classroom, row.classroom_id) if row.classroom_id else None
    return dict(id=row.id, student=student.name, classroom=classroom.title if classroom else None,
                duration_min=row.duration_min, state=row.state, expires_at=row.expires_at,
                can_review=can_review(db, row, user))


@router.get("")
def list_requests(user: CurrentUser, db: DbSession):
    query = select(MeetingRequest)
    if user.role != UserRole.admin:
        owned = select(Classroom.id).where(Classroom.host_id == user.id)
        query = query.where(or_(MeetingRequest.student_id == user.id, MeetingRequest.classroom_id.in_(owned)))
    return [view(db, row, user) for row in db.scalars(query.order_by(MeetingRequest.requested_at.desc()).limit(100))]


@router.post("", status_code=201)
def request_meeting(payload: RequestIn, user: CurrentUser, db: DbSession):
    if user.role != UserRole.student:
        raise HTTPException(403, "Only students need meeting approval")
    db.get(User, user.id, with_for_update=True)
    active = db.scalar(select(MeetingRequest).where(MeetingRequest.student_id == user.id,
                         MeetingRequest.state.in_(("pending", "approved", "used"))).limit(1))
    if active:
        raise HTTPException(409, "You already have a pending or active meeting request")
    if payload.classroom_id and classroom_status(db, payload.classroom_id, user.id) != "approved":
        raise HTTPException(403, "Choose an approved classroom")
    row = MeetingRequest(student_id=user.id, classroom_id=payload.classroom_id, duration_min=payload.duration_min)
    db.add(row)
    db.commit()
    return view(db, row, user)


def claim(db, user):
    if user.role != UserRole.student:
        return None
    row = db.scalar(select(MeetingRequest).where(MeetingRequest.student_id == user.id,
                        MeetingRequest.state == "approved").with_for_update())
    if not row:
        raise HTTPException(403, "Request meeting permission before starting a meeting")
    return row


def finish_permission(db, class_id):
    row = db.scalar(select(MeetingRequest).where(MeetingRequest.meeting_id == class_id,
                        MeetingRequest.state == "used").with_for_update())
    if row:
        row.state = "expired"


async def terminate(db, row, state):
    from .classes import close_class

    row.state = state
    klass = db.get(Class, row.meeting_id, with_for_update=True) if row.meeting_id else None
    if klass and klass.status in (ClassStatus.live, ClassStatus.scheduled):
        await close_class(db, klass)
    else:
        db.commit()


@router.post("/{request_id}/{action}")
async def decide(request_id: uuid.UUID, action: str, user: CurrentUser, db: DbSession):
    row = db.get(MeetingRequest, request_id, with_for_update=True)
    if not row or not can_review(db, row, user):
        raise HTTPException(403, "Only the assigned instructor or an administrator can review this")
    if action in ("approve", "decline") and row.state == "pending":
        row.state = "approved" if action == "approve" else "declined"
        audit(db, f"meeting_request.{action}", actor_id=user.id, request_id=str(row.id))
        db.commit()
    elif action == "revoke" and row.state in ("approved", "used"):
        audit(db, "meeting_request.revoked", actor_id=user.id, request_id=str(row.id))
        await terminate(db, row, "revoked")
    else:
        raise HTTPException(409, "This request no longer allows that action")
    return view(db, row, user)


async def expiry_worker():
    while True:
        try:
            with SessionLocal() as db:
                ids = db.scalars(select(MeetingRequest.id).where(
                    MeetingRequest.state == "used", MeetingRequest.expires_at <= utcnow())).all()
                for request_id in ids:
                    row = db.get(MeetingRequest, request_id, with_for_update=True)
                    if row and row.state == "used" and row.expires_at <= utcnow():
                        await terminate(db, row, "expired")
        except Exception:
            import logging
            logging.getLogger(__name__).exception("Could not expire student meeting")
        await asyncio.sleep(5)
