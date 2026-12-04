"""Classroom assignments, private submissions, and in-app notifications."""
from __future__ import annotations

from contextlib import contextmanager
from datetime import datetime, timezone
import logging
from pathlib import Path
from typing import Annotated
import uuid

from fastapi import APIRouter, File, Form, HTTPException, UploadFile
from fastapi.responses import FileResponse, Response
from pydantic import BaseModel, Field, HttpUrl, TypeAdapter, ValidationError
from sqlalchemy import func, select, update

from ..config import settings
from ..deps import CurrentUser, DbSession, audit, classroom_status, get_classroom, school_access
from ..models import Assignment, AssignmentFile, AssignmentNotice, AssignmentSubmission, Classroom, ClassroomMembership, User, UserRole, utcnow

router = APIRouter(tags=["assignments"])
WEB_URL = TypeAdapter(HttpUrl)
log = logging.getLogger(__name__)


class Grade(BaseModel):
    score: int = Field(ge=0, le=10000)
    feedback: str = Field(default="", max_length=16000)


def storage_path(file_id):
    return Path(settings.uploads_dir) / "assignments" / file_id.hex


@contextmanager
def save_uploads(db, assignment_id, submission_id, uploads):
    uploads = uploads or []
    if len(uploads) > 5:
        raise HTTPException(422, "Upload up to five files")
    written = []
    total = 0
    limit = settings.upload_max_mb * 1024 * 1024
    try:
        for upload in uploads:
            file_id = uuid.uuid4()
            path = storage_path(file_id)
            path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
            name = Path((upload.filename or "attachment").replace("\\", "/")).name[:255]
            name = "".join(c for c in name if c.isprintable()).strip() or "attachment"
            size = 0
            with path.open("xb") as target:
                written.append(path)
                while block := upload.file.read(256 * 1024):
                    size += len(block)
                    total += len(block)
                    if total > limit:
                        raise HTTPException(413, f"Attachments exceed {settings.upload_max_mb} MB total")
                    target.write(block)
            if not size:
                raise HTTPException(422, "Attachments cannot be empty")
            db.add(AssignmentFile(id=file_id, assignment_id=assignment_id, submission_id=submission_id,
                                  name=name, size_bytes=size))
        yield
        db.commit()
    except Exception:
        db.rollback()
        for path in written:
            path.unlink(missing_ok=True)
        raise


def assignment_in(db, room_id, assignment_id):
    assignment = db.get(Assignment, assignment_id)
    if not assignment or assignment.classroom_id != room_id:
        raise HTTPException(404, "Assignment not found")
    return assignment


def attachment_view(row):
    return {"id": row.id, "name": row.name, "size_bytes": row.size_bytes}


def submission_view(row, student_name, files, assignment):
    return dict(id=row.id, student_name=student_name, answer=row.answer, link=row.link,
                submitted_at=row.submitted_at, score=row.score, feedback=row.feedback, graded_at=row.graded_at,
                late=bool(assignment.due_at and row.submitted_at > assignment.due_at),
                files=[attachment_view(item) for item in files])


@router.get("/classrooms/{room_id}/assignments")
def list_assignments(room_id: uuid.UUID, user: CurrentUser, db: DbSession):
    room = get_classroom(db, room_id, user)
    manages = room.host_id == user.id or user.role == UserRole.admin
    assignments = db.scalars(select(Assignment).where(Assignment.classroom_id == room_id)
                             .order_by(Assignment.created_at.desc())).all()
    ids = [item.id for item in assignments]
    pending_counts = {}
    mine = {}
    if manages:
        pending_counts = dict(db.execute(select(AssignmentSubmission.assignment_id, func.count())
                             .where(AssignmentSubmission.assignment_id.in_(ids), AssignmentSubmission.graded_at.is_(None))
                             .group_by(AssignmentSubmission.assignment_id)).all())
    else:
        mine = {item.assignment_id: item for item in db.scalars(select(AssignmentSubmission).where(
            AssignmentSubmission.assignment_id.in_(ids), AssignmentSubmission.student_id == user.id))}
    files = {}
    for item in db.scalars(select(AssignmentFile).where(AssignmentFile.assignment_id.in_(ids),
                            (AssignmentFile.submission_id.is_(None) |
                             AssignmentFile.submission_id.in_([row.id for row in mine.values()])))):
        files.setdefault(item.submission_id or item.assignment_id, []).append(item)
    return {"manages": manages, "items": [
        dict(id=item.id, title=item.title, instructions=item.instructions, due_at=item.due_at,
             points=item.points, allow_text=item.allow_text, allow_link=item.allow_link,
             allow_files=item.allow_files, created_at=item.created_at, pending=pending_counts.get(item.id, 0),
             files=[attachment_view(row) for row in files.get(item.id, [])],
             submission=submission_view(mine[item.id], user.name, files.get(mine[item.id].id, []), item)
             if item.id in mine else None)
        for item in assignments
    ]}


@router.post("/classrooms/{room_id}/assignments", status_code=201)
def publish_assignment(
    room_id: uuid.UUID, user: CurrentUser, db: DbSession,
    title: Annotated[str, Form(min_length=1, max_length=200)],
    instructions: Annotated[str, Form(min_length=1, max_length=16000)],
    points: Annotated[int, Form(ge=1, le=10000)] = 100,
    due_at: Annotated[datetime | None, Form()] = None,
    allow_text: Annotated[bool, Form()] = True,
    allow_link: Annotated[bool, Form()] = True,
    allow_files: Annotated[bool, Form()] = True,
    files: Annotated[list[UploadFile] | None, File()] = None,
):
    get_classroom(db, room_id, user, manage=True)
    if not title.strip() or not instructions.strip() or not (allow_text or allow_link or allow_files):
        raise HTTPException(422, "Enter instructions and allow at least one submission format")
    if due_at and due_at.utcoffset() is None:
        raise HTTPException(422, "The due date must include a timezone")
    assignment = Assignment(classroom_id=room_id, title=title.strip(), instructions=instructions.strip(), points=points,
                            due_at=due_at.astimezone(timezone.utc) if due_at else None,
                            allow_text=allow_text, allow_link=allow_link, allow_files=allow_files)
    db.add(assignment)
    db.flush()
    with save_uploads(db, assignment.id, None, files):
        students = db.scalars(select(ClassroomMembership.user_id).join(User, User.id == ClassroomMembership.user_id)
                              .where(ClassroomMembership.classroom_id == room_id, ClassroomMembership.status == "approved",
                                     User.role == UserRole.student, User.is_active))
        db.add_all([AssignmentNotice(user_id=student_id, assignment_id=assignment.id, kind="assigned", actor_name=user.name)
                    for student_id in students])
        audit(db, "assignment.published", actor_id=user.id, assignment_id=str(assignment.id))
    return {"id": assignment.id}


@router.put("/classrooms/{room_id}/assignments/{assignment_id}/submission")
def submit_assignment(
    room_id: uuid.UUID, assignment_id: uuid.UUID, user: CurrentUser, db: DbSession,
    answer: Annotated[str, Form(max_length=32000)] = "",
    link: Annotated[str, Form(max_length=2083)] = "",
    files: Annotated[list[UploadFile] | None, File()] = None,
):
    room = get_classroom(db, room_id, user)
    if user.role != UserRole.student or classroom_status(db, room_id, user.id) != "approved":
        raise HTTPException(403, "Only approved students can submit this assignment")
    assignment = assignment_in(db, room_id, assignment_id)
    answer, link = answer.strip(), link.strip()
    if (answer and not assignment.allow_text) or (link and not assignment.allow_link) or (files and not assignment.allow_files):
        raise HTTPException(422, "This assignment does not accept that response format")
    if link:
        try:
            link = str(WEB_URL.validate_python(link))
        except ValidationError:
            raise HTTPException(422, "Enter a valid web link") from None
    db.get(User, user.id, with_for_update=True)
    submission = db.scalar(select(AssignmentSubmission).where(
        AssignmentSubmission.assignment_id == assignment_id, AssignmentSubmission.student_id == user.id).with_for_update())
    if submission and submission.graded_at:
        raise HTTPException(409, "This submission has already been graded")
    previous = db.scalars(select(AssignmentFile).where(
        AssignmentFile.submission_id == submission.id)).all() if submission else []
    if not (answer or link or files or previous):
        raise HTTPException(422, "Include an answer, link, or attachment")
    if not submission:
        submission = AssignmentSubmission(assignment_id=assignment_id, student_id=user.id)
        db.add(submission)
        db.flush()
    submission.answer, submission.link, submission.submitted_at = answer, link or None, utcnow()
    with save_uploads(db, assignment_id, submission.id, files):
        if files:
            for item in previous:
                db.delete(item)
        db.add(AssignmentNotice(user_id=room.host_id, assignment_id=assignment_id, kind="submitted", actor_name=user.name))
    if files:
        for item in previous:
            try:
                storage_path(item.id).unlink(missing_ok=True)
            except OSError:
                log.warning("Could not remove replaced assignment attachment %s", item.id)
    return {"id": submission.id}


@router.get("/classrooms/{room_id}/assignments/{assignment_id}/submissions")
def list_submissions(room_id: uuid.UUID, assignment_id: uuid.UUID, user: CurrentUser, db: DbSession):
    get_classroom(db, room_id, user, manage=True)
    assignment = assignment_in(db, room_id, assignment_id)
    rows = db.execute(select(AssignmentSubmission, User.name).join(User, User.id == AssignmentSubmission.student_id)
                      .where(AssignmentSubmission.assignment_id == assignment_id)
                      .order_by(AssignmentSubmission.submitted_at.desc())).all()
    files = {}
    for item in db.scalars(select(AssignmentFile).where(AssignmentFile.assignment_id == assignment_id,
                                                          AssignmentFile.submission_id.is_not(None))):
        files.setdefault(item.submission_id, []).append(item)
    return [submission_view(row, name, files.get(row.id, []), assignment) for row, name in rows]


@router.put("/classrooms/{room_id}/assignments/{assignment_id}/submissions/{submission_id}/grade")
def grade_submission(room_id: uuid.UUID, assignment_id: uuid.UUID, submission_id: uuid.UUID,
                     payload: Grade, user: CurrentUser, db: DbSession):
    get_classroom(db, room_id, user, manage=True)
    assignment = assignment_in(db, room_id, assignment_id)
    submission = db.get(AssignmentSubmission, submission_id, with_for_update=True)
    if not submission or submission.assignment_id != assignment_id:
        raise HTTPException(404, "Submission not found")
    if payload.score > assignment.points:
        raise HTTPException(422, "Score exceeds available points")
    submission.score, submission.feedback, submission.graded_at = payload.score, payload.feedback.strip(), utcnow()
    db.add(AssignmentNotice(user_id=submission.student_id, assignment_id=assignment_id, kind="graded", actor_name=user.name))
    audit(db, "assignment.graded", actor_id=user.id, assignment_id=str(assignment_id), submission_id=str(submission_id))
    db.commit()
    return {"id": submission.id}


@router.get("/classrooms/{room_id}/assignments/{assignment_id}/files/{file_id}")
def download_attachment(room_id: uuid.UUID, assignment_id: uuid.UUID, file_id: uuid.UUID, user: CurrentUser, db: DbSession):
    room = get_classroom(db, room_id, user)
    assignment_in(db, room_id, assignment_id)
    item = db.get(AssignmentFile, file_id)
    if not item or item.assignment_id != assignment_id:
        raise HTTPException(404, "Attachment not found")
    if item.submission_id and room.host_id != user.id and user.role != UserRole.admin:
        sub = db.get(AssignmentSubmission, item.submission_id)
        if not sub or sub.student_id != user.id:
            raise HTTPException(404, "Attachment not found")
    path = storage_path(file_id)
    if not path.is_file():
        raise HTTPException(410, "Attachment is no longer available")
    return FileResponse(path, filename=item.name, media_type="application/octet-stream",
                        headers={"Cache-Control": "private, no-store"})


def visible_notices(user):
    approved = select(ClassroomMembership.classroom_id).where(
        ClassroomMembership.user_id == user.id, ClassroomMembership.status == "approved")
    return select(AssignmentNotice, Assignment).join(Assignment, Assignment.id == AssignmentNotice.assignment_id).where(
        AssignmentNotice.user_id == user.id,
        (AssignmentNotice.kind == "submitted") | Assignment.classroom_id.in_(approved)
    )


@router.get("/assignment-notifications")
def list_notices(user: CurrentUser, db: DbSession, school_id: uuid.UUID | None = None):
    query = visible_notices(user)
    if school_id is not None:
        school_access(db, user, school_id)
        query = query.join(Classroom, Classroom.id == Assignment.classroom_id).where(Classroom.school_id == school_id)
    unread = db.scalar(select(func.count()).select_from(query.where(AssignmentNotice.read_at.is_(None)).subquery()))
    rows = db.execute(query.order_by(AssignmentNotice.created_at.desc()).limit(50))
    return {"unread": unread, "items": [
        dict(id=notice.id, kind=notice.kind, actor_name=notice.actor_name, title=assignment.title,
             assignment_id=assignment.id, classroom_id=assignment.classroom_id,
             created_at=notice.created_at, read=notice.read_at is not None)
        for notice, assignment in rows]}


@router.post("/assignment-notifications/{notice_id}/read", status_code=204)
def read_notice(notice_id: uuid.UUID, user: CurrentUser, db: DbSession):
    db.execute(update(AssignmentNotice).where(AssignmentNotice.id == notice_id,
                                              AssignmentNotice.user_id == user.id,
                                              AssignmentNotice.read_at.is_(None)).values(read_at=utcnow()))
    db.commit()
    return Response(status_code=204)
