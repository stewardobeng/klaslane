"""Classroom membership, reusable lesson spaces, and resources."""
from __future__ import annotations

import re
import secrets
import uuid
from datetime import datetime
from pathlib import Path
from typing import Annotated, Literal
from urllib.parse import quote

from fastapi import APIRouter, File, Form, HTTPException, Request, Response, UploadFile
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field, HttpUrl, StringConstraints, TypeAdapter, ValidationError
from sqlalchemy import select

from ..classroom_link_preview import FETCH_ERRORS, IMAGE_TYPES, fetch_preview, image_type, link_preview
from ..config import settings
from ..deps import CurrentUser, DbSession, classroom_needs_school, classroom_status, get_classroom, school_access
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
    requires_school: bool = False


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
    has_text: bool = False
    created_at: datetime


class ResourceTextOut(BaseModel):
    text: str


class LinkPreviewOut(BaseModel):
    title: str | None
    description: str | None
    site_name: str | None
    has_image: bool


class FilePreviewOut(BaseModel):
    kind: Literal["image", "pdf", "audio", "video", "text", "unavailable"]
    text: str | None = None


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
    requires_school: bool = False,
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
        requires_school=requires_school,
    )


@router.get("", response_model=list[ClassroomOut])
def list_classrooms(user: CurrentUser, db: DbSession, school_id: uuid.UUID | None = None):
    query = (
        select(Classroom, User.name, ClassroomMembership.status, _live_session_exists(Classroom.id))
        .join(User, User.id == Classroom.host_id)
        .outerjoin(
            ClassroomMembership,
            (ClassroomMembership.classroom_id == Classroom.id) & (ClassroomMembership.user_id == user.id),
        )
        .where((Classroom.host_id == user.id) | ClassroomMembership.user_id.is_not(None))
        .order_by(Classroom.created_at.desc())
    )
    if school_id is not None:
        school_access(db, user, school_id)
        query = query.where(Classroom.school_id == school_id)
    return [
        summarize(room, teacher, membership or "host", has_live_session=is_live)
        for room, teacher, membership, is_live in db.execute(query)
    ]


@router.post("", response_model=ClassroomOut, status_code=201)
def create_classroom(payload: ClassroomIn, user: CurrentUser, db: DbSession):
    if user.role not in (UserRole.instructor, UserRole.admin):
        raise HTTPException(status_code=403, detail="Only instructors can create classrooms")
    if user.role == UserRole.instructor and not payload.school_id:
        raise HTTPException(422, "Choose a school for this classroom")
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
    resources = db.execute(
        select(ClassroomResource, ClassroomResource.text_content.is_not(None))
        .where(ClassroomResource.classroom_id == room.id)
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
            requires_school=manages and classroom_needs_school(db, room, teacher),
        ),
        sessions=[_to_out(db, session, user) for session in sessions],
        resources=[
            ResourceOut.model_validate(resource).model_copy(update={"has_text": has_text})
            for resource, has_text in resources
        ],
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
    if classroom_needs_school(db, room, db.get(User, room.host_id)):
        raise HTTPException(409, "Assign this classroom to a school before creating sessions")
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
    text_content: Annotated[str | None, Form(max_length=100_000)] = None,
):
    room = get_classroom(db, room_id, user, manage=True)
    if sum((bool(url), file is not None, text_content is not None)) != 1:
        raise HTTPException(status_code=422, detail="Provide one link, one file, or one text snippet")
    if text_content is not None and (not text_content.strip() or "\x00" in text_content):
        raise HTTPException(status_code=422, detail="Paste non-empty plain text")
    resource = ClassroomResource(id=uuid.uuid4(), classroom_id=room.id, title=title)
    if text_content is not None:
        resource.text_content = text_content
        resource.size_bytes = len(text_content.encode("utf-8"))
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
    return ResourceOut.model_validate(resource).model_copy(update={"has_text": text_content is not None})


def get_resource(room_id: uuid.UUID, resource_id: uuid.UUID, user: CurrentUser, db: DbSession) -> ClassroomResource:
    room = get_classroom(db, room_id, user)
    resource = db.get(ClassroomResource, resource_id)
    if not resource or resource.classroom_id != room.id:
        raise HTTPException(status_code=404, detail="Classroom resource not found")
    return resource


@router.get("/{room_id}/resources/{resource_id}/text", response_model=ResourceTextOut)
def read_resource_text(room_id: uuid.UUID, resource_id: uuid.UUID, user: CurrentUser, db: DbSession, response: Response):
    resource = get_resource(room_id, resource_id, user, db)
    if resource.text_content is None:
        raise HTTPException(status_code=404, detail="Text snippet not found")
    response.headers["Cache-Control"] = "private, no-store"
    return ResourceTextOut(text=resource.text_content)


def preview_link_url(room_id: uuid.UUID, resource_id: uuid.UUID, user: CurrentUser, db: DbSession) -> str:
    url = get_resource(room_id, resource_id, user, db).url
    if not url:
        raise HTTPException(404, "Website link not found")
    db.rollback()
    return url


@router.get("/{room_id}/resources/{resource_id}/link-preview", response_model=LinkPreviewOut)
async def read_link_preview(room_id: uuid.UUID, resource_id: uuid.UUID, user: CurrentUser, db: DbSession, response: Response):
    result = await link_preview(preview_link_url(room_id, resource_id, user, db))
    response.headers["Cache-Control"] = "private, no-store"
    return LinkPreviewOut(title=result.title, description=result.description, site_name=result.site_name,
                          has_image=result.image is not None)


@router.get("/{room_id}/resources/{resource_id}/link-preview/image")
async def link_preview_image(room_id: uuid.UUID, resource_id: uuid.UUID, user: CurrentUser, db: DbSession):
    result = await link_preview(preview_link_url(room_id, resource_id, user, db))
    if result.image:
        try:
            data, mime, _, _ = await fetch_preview(result.image, IMAGE_TYPES, 2 * 1024 * 1024)
            if mime == image_type(data[:16]):
                return Response(data, media_type=mime, headers={"Cache-Control": "private, no-store"})
        except FETCH_ERRORS:
            pass
    raise HTTPException(404, "Website image unavailable")


TEXT_EXTENSIONS = {".txt", ".md", ".csv", ".tsv", ".json", ".jsonl", ".yaml", ".yml", ".log",
                   ".py", ".js", ".ts", ".css", ".xml", ".sql", ".sh", ".ini"}


def preview_file(room_id: uuid.UUID, resource_id: uuid.UUID, user: CurrentUser, db: DbSession):
    resource = get_resource(room_id, resource_id, user, db)
    if not resource.file_name:
        raise HTTPException(404, "Classroom file not found")
    path = resource_path(resource.id)
    if not path.is_file():
        raise HTTPException(410, "File is no longer available")
    return resource.file_name, path


def file_preview_mime(name: str, header: bytes) -> str | None:
    extension = Path(name).suffix.lower()
    if image := image_type(header):
        return image
    if header.startswith(b"%PDF-"):
        return "application/pdf"
    if header[4:8] == b"ftyp":
        return {".mp4": "video/mp4", ".m4v": "video/mp4", ".m4a": "audio/mp4"}.get(extension)
    if header.startswith(b"\x1a\x45\xdf\xa3") and extension == ".webm":
        return "video/webm"
    if header.startswith(b"RIFF") and header[8:12] == b"WAVE":
        return "audio/wav"
    if extension == ".mp3" and (header.startswith(b"ID3") or
                               (len(header) >= 2 and header[0] == 255 and header[1] & 0xe0 == 0xe0)):
        return "audio/mpeg"
    if header.startswith(b"OggS"):
        return {".ogg": "audio/ogg", ".oga": "audio/ogg", ".opus": "audio/ogg", ".ogv": "video/ogg"}.get(extension)
    return None


@router.get("/{room_id}/resources/{resource_id}/file-preview", response_model=FilePreviewOut)
def read_file_preview(room_id: uuid.UUID, resource_id: uuid.UUID, user: CurrentUser, db: DbSession, response: Response):
    name, path = preview_file(room_id, resource_id, user, db)
    response.headers["Cache-Control"] = "private, no-store"
    with path.open("rb") as file:
        mime = file_preview_mime(name, file.read(16))
        if mime:
            return FilePreviewOut(kind="pdf" if mime == "application/pdf" else mime.split("/")[0])
        if Path(name).suffix.lower() in TEXT_EXTENSIONS:
            file.seek(0)
            limit = 256 * 1024
            data = file.read(limit + 1)
            if len(data) <= limit and b"\x00" not in data:
                try:
                    return FilePreviewOut(kind="text", text=data.decode("utf-8-sig"))
                except UnicodeDecodeError:
                    pass
    return FilePreviewOut(kind="unavailable")


@router.get("/{room_id}/resources/{resource_id}/file-preview/content")
def file_preview_content(room_id: uuid.UUID, resource_id: uuid.UUID, user: CurrentUser, db: DbSession):
    name, path = preview_file(room_id, resource_id, user, db)
    with path.open("rb") as file:
        mime = file_preview_mime(name, file.read(16))
    if not mime:
        raise HTTPException(404, "Inline preview is unavailable")
    return FileResponse(
        path, media_type=mime, filename=name, content_disposition_type="inline",
        headers={"Cache-Control": "private, no-store", "Content-Security-Policy": "sandbox; default-src 'none'"},
    )


@router.get("/{room_id}/resources/{resource_id}/file")
def download_resource(room_id: uuid.UUID, resource_id: uuid.UUID, user: CurrentUser, db: DbSession):
    resource = get_resource(room_id, resource_id, user, db)
    if resource.text_content is not None:
        name = re.sub(r'[\\/:*?"<>|\x00-\x1f\x7f]', "-", resource.title).strip(" .")[:120]
        filename = quote(f"{name.removesuffix('.txt') or 'classroom-text'}.txt", safe="")
        return Response(resource.text_content, media_type="text/plain", headers={
            "Content-Disposition": f"attachment; filename=\"classroom-text.txt\"; filename*=UTF-8''{filename}",
            "Cache-Control": "private, no-store",
        })
    if not resource.file_name:
        raise HTTPException(status_code=404, detail="Classroom file not found")
    path = resource_path(resource.id)
    if not path.is_file():
        raise HTTPException(status_code=410, detail="File is no longer available")
    return FileResponse(
        path, filename=resource.file_name, media_type="application/octet-stream",
        headers={"Cache-Control": "private, no-store"},
    )
