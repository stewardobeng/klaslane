"""Classroom membership, reusable lesson spaces, and resources."""
from __future__ import annotations

import secrets
import uuid
from datetime import datetime
from pathlib import Path
from typing import Annotated, Literal

from fastapi import APIRouter, File, Form, HTTPException, Request, UploadFile
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field, HttpUrl, StringConstraints, TypeAdapter, ValidationError
from sqlalchemy import select

from ..config import settings
from ..deps import CurrentUser, DbSession, classroom_status, get_classroom
from ..models import Classroom, ClassroomMembership, ClassroomResource, Class, ClassStatus, School, SchoolMember, User, UserRole, utcnow
from ..student_enrollment import request_enrollment
from ..schemas import ClassOut, ORMModel
from ..security import client_ip, join_limiter
from .classes import _new_join_code, _to_out

router = APIRouter(prefix="/classrooms", tags=["classrooms"])
Title = Annotated[str, StringConstraints(strip_whitespace=True, min_length=3, max_length=200)]
WEB_URL = TypeAdapter(HttpUrl)


class ClassroomIn(BaseModel):
    title: Title
    subject: str = Field(default="General", max_length=120)
    description: str = Field(default="", max_length=4000)
    school_id: uuid.UUID | None = None


class ClassroomOut(ORMModel):
    id: uuid.UUID
    title: str
    subject: str
    description: str
    teacher: str
    membership: Literal["host", "pending", "approved", "declined"]
    enrollment_code: str | None = None
    has_live_session: bool = False
    can_edit: bool = False
    school_id: uuid.UUID | None = None


class EnrollmentIn(BaseModel):
    code: str = Field(min_length=3, max_length=24)


class MemberDecision(BaseModel):
    status: Literal["approved", "declined"]


class MemberOut(BaseModel):
    user_id: uuid.UUID
    name: str
    email: str
    status: str
    requested_at: datetime


class ClassroomSessionIn(BaseModel):
    title: Title | None = None
    start_at: datetime | None = None
    duration_min: int = Field(default=60, ge=5, le=480)
    allow_guests: bool = False


class ResourceOut(ORMModel):
    id: uuid.UUID
    title: str
    url: str | None
    file_name: str | None
    size_bytes: int | None
    created_at: datetime


class ClassroomDetail(BaseModel):
    classroom: ClassroomOut
    sessions: list[ClassOut]
    resources: list[ResourceOut]
    members: list[MemberOut]


def _live_session_exists(classroom_id):
    return select(Class.id).where(
        Class.classroom_id == classroom_id, Class.status == ClassStatus.live,
    ).exists()


def summarize(
    classroom: Classroom, teacher: str, membership: str, *, has_live_session: bool = False, can_edit: bool = False,
) -> ClassroomOut:
    can_open = membership in ("host", "approved")
    return ClassroomOut(
        id=classroom.id,
        title=classroom.title,
        subject=classroom.subject,
        description=classroom.description if can_open else "",
        teacher=teacher,
        membership=membership,
        enrollment_code=classroom.enrollment_code if membership == "host" else None,
        has_live_session=can_open and has_live_session,
        can_edit=can_edit,
        school_id=classroom.school_id,
    )


@router.get("", response_model=list[ClassroomOut])
def list_classrooms(user: CurrentUser, db: DbSession):
    rows = db.execute(
        select(Classroom, User.name, ClassroomMembership.status, _live_session_exists(Classroom.id))
        .join(User, User.id == Classroom.host_id)
        .outerjoin(
            ClassroomMembership,
            (ClassroomMembership.classroom_id == Classroom.id) & (ClassroomMembership.user_id == user.id),
        )
        .where((Classroom.host_id == user.id) | ClassroomMembership.user_id.is_not(None))
        .order_by(Classroom.created_at.desc())
    ).all()
    return [
        summarize(room, teacher, membership or "host", has_live_session=is_live)
        for room, teacher, membership, is_live in rows
    ]


@router.post("", response_model=ClassroomOut, status_code=201)
def create_classroom(payload: ClassroomIn, user: CurrentUser, db: DbSession):
    if user.role not in (UserRole.instructor, UserRole.admin):
        raise HTTPException(status_code=403, detail="Only instructors can create classrooms")
    if payload.school_id and (
        not db.get(School, payload.school_id)
        or (user.role != UserRole.admin and not db.get(SchoolMember, (payload.school_id, user.id)))
    ):
        raise HTTPException(403, "Your account is not part of this school")
    room = Classroom(
        title=payload.title,
        subject=payload.subject.strip() or "General",
        description=payload.description.strip(),
        host_id=user.id,
        school_id=payload.school_id,
        enrollment_code=secrets.token_hex(5),
    )
    db.add(room)
    db.commit()
    return summarize(room, user.name, "host", can_edit=True)


@router.post("/enroll", response_model=ClassroomOut)
def request_membership(payload: EnrollmentIn, request: Request, user: CurrentUser, db: DbSession):
    join_limiter.check(f"classroom:{user.id}:{client_ip(request)}")
    row = db.execute(
        select(Classroom, User.name, _live_session_exists(Classroom.id))
        .join(User, User.id == Classroom.host_id)
        .where(Classroom.enrollment_code == payload.code.strip().lower())
    ).first()
    if not row:
        raise HTTPException(status_code=404, detail="No classroom matches that enrollment code")
    room, teacher, is_live = row
    if room.host_id == user.id or user.role == UserRole.admin:
        return summarize(room, teacher, "host", has_live_session=is_live)
    request_enrollment(db, user, room)
    db.commit()
    return summarize(
        room, teacher, classroom_status(db, room.id, user.id) or "pending", has_live_session=is_live,
    )


@router.get("/{room_id}", response_model=ClassroomDetail)
def get_detail(room_id: uuid.UUID, user: CurrentUser, db: DbSession):
    room = get_classroom(db, room_id, user)
    manages = room.host_id == user.id or user.role == UserRole.admin
    teacher = db.get(User, room.host_id)
    sessions = db.scalars(
        select(Class).where(Class.classroom_id == room.id).order_by(Class.start_at.desc()).limit(150)
    ).all()
    resources = db.scalars(
        select(ClassroomResource).where(ClassroomResource.classroom_id == room.id)
        .order_by(ClassroomResource.created_at.desc())
    ).all()
    members = []
    if manages:
        rows = db.execute(
            select(ClassroomMembership, User)
            .join(User, User.id == ClassroomMembership.user_id)
            .where(ClassroomMembership.classroom_id == room.id)
            .order_by(ClassroomMembership.requested_at)
        ).all()
        members = [
            MemberOut(
                user_id=member_user.id, name=member_user.name, email=member_user.email,
                status=membership.status, requested_at=membership.requested_at,
            )
            for membership, member_user in rows
        ]
    return ClassroomDetail(
        classroom=summarize(
            room, teacher.name, "host" if manages else "approved",
            has_live_session=bool(db.scalar(select(_live_session_exists(room.id)))),
            can_edit=room.host_id == user.id,
        ),
        sessions=[_to_out(db, session, user) for session in sessions],
        resources=[ResourceOut.model_validate(resource) for resource in resources],
        members=members,
    )


@router.put("/{room_id}", response_model=ClassroomOut)
def update_classroom(room_id: uuid.UUID, payload: ClassroomIn, user: CurrentUser, db: DbSession):
    room = get_classroom(db, room_id, user, manage=True)
    if room.host_id != user.id:
        raise HTTPException(status_code=403, detail="Only the classroom creator can edit its details")
    room.title = payload.title
    room.subject = payload.subject.strip() or "General"
    room.description = payload.description.strip()
    db.commit()
    return summarize(
        room, user.name, "host",
        has_live_session=bool(db.scalar(select(_live_session_exists(room.id)))),
        can_edit=True,
    )


@router.patch("/{room_id}/members/{member_id}", response_model=MemberOut)
def decide_membership(room_id: uuid.UUID, member_id: uuid.UUID, decision: MemberDecision, user: CurrentUser, db: DbSession):
    room = get_classroom(db, room_id, user, manage=True)
    membership = db.get(ClassroomMembership, (room.id, member_id), with_for_update=True)
    if not membership:
        raise HTTPException(status_code=404, detail="No membership request found")
    if membership.status == "approved" and decision.status != "approved":
        raise HTTPException(status_code=409, detail="This request was already approved")
    if room.school_id and decision.status == "approved" and not db.get(SchoolMember, (room.school_id, member_id)):
        raise HTTPException(409, "Add this account to the school roster before approving classroom access")
    membership.status = decision.status
    member = db.get(User, member_id)
    db.commit()
    return MemberOut(
        user_id=member.id, name=member.name, email=member.email,
        status=membership.status, requested_at=membership.requested_at,
    )


@router.post("/{room_id}/sessions", response_model=ClassOut, status_code=201)
def create_session(room_id: uuid.UUID, payload: ClassroomSessionIn, user: CurrentUser, db: DbSession):
    room = get_classroom(db, room_id, user, manage=True)
    start = payload.start_at or utcnow()
    session = Class(
        mediasoup_enabled=settings.mediasoup_default_enabled,
        classroom_id=room.id,
        host_id=room.host_id,
        title=payload.title or room.title,
        subject=room.subject,
        start_at=start,
        duration_min=payload.duration_min,
        join_code=_new_join_code(db),
        waiting_room=False,
        allow_guests=payload.allow_guests,
        status=ClassStatus.scheduled,
    )
    db.add(session)
    db.commit()
    return _to_out(db, session, user)


def resource_path(resource_id: uuid.UUID) -> Path:
    return Path(settings.uploads_dir) / "classrooms" / resource_id.hex


@router.post("/{room_id}/resources", response_model=ResourceOut, status_code=201)
def share_resource(
    room_id: uuid.UUID,
    user: CurrentUser,
    db: DbSession,
    title: Annotated[Title, Form()],
    url: Annotated[str | None, Form(max_length=2083)] = None,
    file: Annotated[UploadFile | None, File()] = None,
):
    room = get_classroom(db, room_id, user, manage=True)
    if bool(url) == bool(file):
        raise HTTPException(status_code=422, detail="Provide one link or one file")
    resource = ClassroomResource(id=uuid.uuid4(), classroom_id=room.id, title=title)
    if url:
        try:
            resource.url = str(WEB_URL.validate_python(url))
        except ValidationError as exc:
            raise HTTPException(status_code=422, detail="Enter a valid web link") from exc
    if file:
        resource.file_name = Path((file.filename or "Classroom file").replace("\\", "/")).name[:255]
    dest = resource_path(resource.id) if file else None
    try:
        if file and dest:
            dest.parent.mkdir(parents=True, exist_ok=True)
            limit = settings.upload_max_mb * 1024 * 1024
            size = 0
            with dest.open("xb") as target:
                while block := file.file.read(256 * 1024):
                    size += len(block)
                    if size > limit:
                        raise HTTPException(status_code=413, detail=f"File is larger than {settings.upload_max_mb} MB")
                    target.write(block)
            resource.size_bytes = size
        db.add(resource)
        db.commit()
    except Exception:
        if dest:
            dest.unlink(missing_ok=True)
        raise
    return ResourceOut.model_validate(resource)


@router.get("/{room_id}/resources/{resource_id}/file")
def download_resource(room_id: uuid.UUID, resource_id: uuid.UUID, user: CurrentUser, db: DbSession):
    room = get_classroom(db, room_id, user)
    resource = db.get(ClassroomResource, resource_id)
    if not resource or resource.classroom_id != room.id or not resource.file_name:
        raise HTTPException(status_code=404, detail="Classroom file not found")
    path = resource_path(resource.id)
    if not path.is_file():
        raise HTTPException(status_code=410, detail="File is no longer available")
    return FileResponse(
        path, filename=resource.file_name, media_type="application/octet-stream",
        headers={"Cache-Control": "private, no-store"},
    )
