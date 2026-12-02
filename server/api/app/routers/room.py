"""In-room resources: chat, whiteboard, tasks and shared documents."""
from __future__ import annotations

import mimetypes
import os
import secrets
import uuid
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen
from pathlib import Path
from threading import Lock
from typing import Literal

from fastapi import APIRouter, File, HTTPException, Path as PathParam, UploadFile, status
from fastapi.responses import FileResponse, Response
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert

from ..config import settings
from ..deps import CurrentUser, DbSession, audit, get_class_for_read, get_classroom, get_managed_class
from ..models import (
    ChatMessage,
    Class,
    ClassBoard,
    ClassParticipant,
    ClassStatus,
    ParticipantStatus,
    PrivateNote,
    Document,
    ParticipantRole,
    Task,
    TaskKind,
    TaskResponse,
    WhiteboardPage,
    utcnow,
)
from ..schemas import (
    ChatMessageOut,
    ChatSendIn,
    DocumentOut,
    TaskCreateIn,
    TaskOut,
    TaskRespondIn,
    TaskResultsOut,
    WhiteboardPageOut,
    WhiteboardSaveIn,
    WhiteboardStrokeIn,
)
from ..tokens import ParticipantContext
from ..ws import hub

router = APIRouter(tags=["room"])

HOST_ROLES = (ParticipantRole.host, ParticipantRole.instructor)
ALLOWED_UPLOAD = {
    "application/pdf": ".pdf",
    "image/png": ".png",
    "image/jpeg": ".jpg",
    "image/webp": ".webp",
}


class NoteBody(BaseModel):
    body: str = Field(max_length=16000)


def _note_scope(db, user, scope, scope_id):
    if scope == "classrooms":
        return get_classroom(db, scope_id, user).id
    klass = get_class_for_read(db, scope_id, user)
    return klass.classroom_id or klass.id


@router.get("/{scope}/{scope_id}/my-notes", response_model=NoteBody)
def read_my_notes(scope: Literal["classrooms", "classes"], scope_id: uuid.UUID, user: CurrentUser, db: DbSession):
    note_id = _note_scope(db, user, scope, scope_id)
    note = db.get(PrivateNote, (user.id, note_id))
    return NoteBody(body=note.body if note else "")


@router.put("/{scope}/{scope_id}/my-notes", response_model=NoteBody)
def save_my_notes(scope: Literal["classrooms", "classes"], scope_id: uuid.UUID, payload: NoteBody, user: CurrentUser, db: DbSession):
    note_id = _note_scope(db, user, scope, scope_id)
    write = insert(PrivateNote).values(user_id=user.id, scope_id=note_id, body=payload.body)
    db.execute(write.on_conflict_do_update(index_elements=["user_id", "scope_id"], set_={"body": write.excluded.body}))
    db.commit()
    return payload


class BoardBody(BaseModel):
    scene: str = Field(max_length=24_000_000)


def _active_board_class(db, class_id, user):
    klass = get_managed_class(db, class_id, user)
    if klass.host_id != user.id:
        raise HTTPException(403, "Only the room host can edit the board")
    if klass.status != ClassStatus.live:
        raise HTTPException(409, "The board is available while the session is live")
    return klass


@router.get("/classes/{class_id}/board", response_model=BoardBody)
def read_board(class_id: uuid.UUID, user: CurrentUser, db: DbSession):
    _active_board_class(db, class_id, user)
    board = db.get(ClassBoard, class_id)
    return BoardBody(scene=board.scene if board else "")


@router.put("/classes/{class_id}/board", status_code=204)
def save_board(class_id: uuid.UUID, payload: BoardBody, user: CurrentUser, db: DbSession):
    _active_board_class(db, class_id, user)
    write = insert(ClassBoard).values(class_id=class_id, scene=payload.scene)
    db.execute(write.on_conflict_do_update(index_elements=["class_id"], set_={"scene": write.excluded.scene}))
    db.commit()
    return Response(status_code=204)


# ---------------- chat ----------------
@router.get("/classes/{class_id}/chat", response_model=list[ChatMessageOut])
def list_chat(class_id: uuid.UUID, user: CurrentUser, db: DbSession, limit: int = 200):
    klass = get_class_for_read(db, class_id, user)
    rows = db.scalars(
        select(ChatMessage)
        .where(ChatMessage.class_id == klass.id, ChatMessage.deleted_at.is_(None))
        .order_by(ChatMessage.created_at.asc())
        .limit(min(limit, 500))
    ).all()
    return [ChatMessageOut.model_validate(m) for m in rows]


@router.post("/classes/{class_id}/chat", response_model=ChatMessageOut)
async def send_chat(class_id: uuid.UUID, payload: ChatSendIn, ctx: ParticipantContext, db: DbSession):
    participant, klass = ctx
    if klass.status.value == "ended":
        raise HTTPException(status_code=409, detail="This class has ended")
    msg = ChatMessage(
        class_id=klass.id,
        user_id=participant.user_id,
        participant_id=participant.id,
        display_name=participant.display_name,
        text=payload.text.strip(),
    )
    db.add(msg)
    db.commit()
    out = ChatMessageOut.model_validate(msg)
    await hub.broadcast(
        str(klass.id), {"type": "chat", "message": out.model_dump(mode="json")}, skip=None
    )
    return out


@router.delete("/classes/{class_id}/chat/{message_id}", status_code=204)
async def delete_chat(class_id: uuid.UUID, message_id: uuid.UUID, ctx: ParticipantContext, db: DbSession):
    participant, klass = ctx
    msg = db.get(ChatMessage, message_id)
    if not msg or msg.class_id != klass.id:
        raise HTTPException(status_code=404, detail="Message not found")
    own = msg.participant_id == participant.id
    host = participant.role in HOST_ROLES
    if not (own or host):
        raise HTTPException(status_code=403, detail="You can only delete your own messages")
    msg.deleted_at = utcnow()
    db.commit()
    await hub.broadcast(str(klass.id), {"type": "chat_deleted", "message_id": str(msg.id)})


# ---------------- whiteboard ----------------
@router.get("/classes/{class_id}/whiteboard", response_model=list[WhiteboardPageOut])
def get_whiteboard(class_id: uuid.UUID, ctx: ParticipantContext, db: DbSession):
    _, klass = ctx
    pages = db.scalars(
        select(WhiteboardPage).where(WhiteboardPage.class_id == klass.id).order_by(WhiteboardPage.page_index)
    ).all()
    return [WhiteboardPageOut.model_validate(p) for p in pages]


@router.put("/classes/{class_id}/whiteboard", response_model=WhiteboardPageOut)
async def save_whiteboard(class_id: uuid.UUID, payload: WhiteboardSaveIn, ctx: ParticipantContext, db: DbSession):
    participant, klass = ctx
    if participant.role not in HOST_ROLES and not participant.can_draw:
        raise HTTPException(status_code=403, detail="The host has not granted you drawing permission")
    page = db.scalar(
        select(WhiteboardPage).where(
            WhiteboardPage.class_id == klass.id, WhiteboardPage.page_index == payload.page_index
        )
    )
    if not page:
        page = WhiteboardPage(class_id=klass.id, page_index=payload.page_index, strokes=[])
        db.add(page)
    page.strokes = payload.strokes
    page.updated_at = utcnow()
    db.commit()
    await hub.broadcast(
        str(klass.id),
        {"type": "whiteboard", "page_index": payload.page_index, "strokes": payload.strokes, "by": str(participant.id)},
        skip=str(participant.id),
    )
    return WhiteboardPageOut.model_validate(page)


@router.post("/classes/{class_id}/whiteboard/{page_index}/strokes", response_model=WhiteboardPageOut)
async def append_whiteboard_stroke(
    class_id: uuid.UUID, payload: WhiteboardStrokeIn, ctx: ParticipantContext, db: DbSession,
    page_index: int = PathParam(ge=0, le=50),
):
    participant, klass = ctx
    if klass.status != ClassStatus.live or participant.status != ParticipantStatus.admitted:
        raise HTTPException(status_code=403, detail="Join the class before drawing")
    if participant.role not in HOST_ROLES and not participant.can_draw:
        raise HTTPException(status_code=403, detail="The host has not granted you drawing permission")
    db.execute(select(Class.id).where(Class.id == class_id).with_for_update())
    page = db.scalar(select(WhiteboardPage).where(
        WhiteboardPage.class_id == class_id, WhiteboardPage.page_index == page_index,
    ))
    if not page:
        page = WhiteboardPage(class_id=class_id, page_index=page_index, strokes=[])
        db.add(page)
    previous = page.strokes or []
    if any(isinstance(stroke, dict) and stroke.get("id") == str(payload.id) for stroke in previous):
        return WhiteboardPageOut.model_validate(page)
    if len(previous) >= 5000:
        raise HTTPException(status_code=409, detail="This page is full. Continue on another page.")
    stroke = payload.model_dump(mode="json")
    page.strokes = [*previous, stroke]
    page.updated_at = utcnow()
    db.commit()
    await hub.broadcast(str(class_id), {
        "type": "wb_stroke", "page_index": page_index, "stroke": stroke, "by": str(participant.id),
    })
    return WhiteboardPageOut.model_validate(page)


# ---------------- tasks ----------------
@router.get("/classes/{class_id}/tasks", response_model=list[TaskOut])
def list_tasks(class_id: uuid.UUID, ctx: ParticipantContext, db: DbSession):
    participant, klass = ctx
    rows = db.scalars(select(Task).where(Task.class_id == klass.id).order_by(Task.created_at)).all()
    answered = set(db.scalars(
        select(TaskResponse.task_id).join(Task, Task.id == TaskResponse.task_id).where(
            Task.class_id == klass.id, TaskResponse.participant_id == participant.id,
        )
    ))
    return [
        TaskOut.model_validate(task).model_copy(update={
            "answered": task.id in answered,
            "correct_index": task.correct_index if participant.role in HOST_ROLES or not task.is_open else None,
        })
        for task in rows
    ]


@router.post("/classes/{class_id}/tasks", response_model=TaskOut, status_code=201)
async def create_task(class_id: uuid.UUID, payload: TaskCreateIn, user: CurrentUser, db: DbSession):
    klass = get_managed_class(db, class_id, user)
    choices = [option.strip() for option in payload.options]
    if payload.kind in ("poll", "quiz") and (
        len(choices) < 2 or len(set(choices)) != len(choices) or any(not option or len(option) > 200 for option in choices)
    ):
        raise HTTPException(status_code=422, detail="Enter at least two distinct answer choices, up to 200 characters each")
    if payload.kind == "quiz" and (payload.correct_index is None or payload.correct_index >= len(choices)):
        raise HTTPException(status_code=422, detail="Choose the correct quiz answer")
    task = Task(
        class_id=klass.id,
        kind=TaskKind(payload.kind),
        title=payload.title.strip(),
        options=choices,
        correct_index=payload.correct_index,
        is_open=True,
    )
    db.add(task)
    audit(db, "task.created", actor_id=user.id, class_id=klass.id, kind=payload.kind)
    db.commit()
    out = TaskOut.model_validate(task)
    await hub.broadcast(str(klass.id), {"type": "task", "task": out.model_copy(update={"correct_index": None}).model_dump(mode="json")})
    return out


@router.post("/classes/{class_id}/tasks/{task_id}/close", response_model=TaskOut)
async def close_task(class_id: uuid.UUID, task_id: uuid.UUID, user: CurrentUser, db: DbSession):
    klass = get_managed_class(db, class_id, user)
    task = db.get(Task, task_id)
    if not task or task.class_id != klass.id:
        raise HTTPException(status_code=404, detail="Task not found")
    task.is_open = False
    task.closed_at = utcnow()
    db.commit()
    out = TaskOut.model_validate(task)
    await hub.broadcast(str(klass.id), {"type": "task_closed", "task_id": str(task.id)})
    return out


@router.post("/classes/{class_id}/tasks/{task_id}/respond")
async def respond_task(class_id: uuid.UUID, task_id: uuid.UUID, payload: TaskRespondIn, ctx: ParticipantContext, db: DbSession):
    participant, klass = ctx
    task = db.get(Task, task_id)
    if not task or task.class_id != klass.id:
        raise HTTPException(status_code=404, detail="Task not found")
    if participant.status != ParticipantStatus.admitted:
        raise HTTPException(status_code=403, detail="Join the class before answering")
    if not task.is_open:
        raise HTTPException(status_code=409, detail="This task is closed")
    if task.kind in (TaskKind.poll, TaskKind.quiz) and (
        payload.answer_index is None or payload.answer_index >= len(task.options)
    ):
        raise HTTPException(status_code=422, detail="Choose a valid answer")
    if task.kind == TaskKind.file and not (payload.text and payload.text.strip() or payload.file_name):
        raise HTTPException(status_code=422, detail="Enter a response")
    existing = db.scalar(
        select(TaskResponse).where(TaskResponse.task_id == task.id, TaskResponse.participant_id == participant.id)
    )
    if existing:
        raise HTTPException(status_code=409, detail="You already answered this task")
    resp = TaskResponse(
        task_id=task.id,
        user_id=participant.user_id,
        participant_id=participant.id,
        display_name=participant.display_name,
        answer_index=payload.answer_index,
        text=payload.text,
        file_name=payload.file_name,
    )
    db.add(resp)
    db.commit()
    counts = _task_counts(db, task)
    await hub.broadcast_to_roles(
        str(klass.id),
        {"type": "task_results", "task_id": str(task.id), "counts": counts, "total": sum(counts)},
        HOST_ROLES,
    )
    return {"ok": True}


def _task_counts(db, task: Task) -> list[int]:
    rows = db.scalars(select(TaskResponse).where(TaskResponse.task_id == task.id)).all()
    counts = [0] * max(len(task.options or []), 1)
    for r in rows:
        if r.answer_index is not None and 0 <= r.answer_index < len(counts):
            counts[r.answer_index] += 1
    if task.kind == TaskKind.file:
        counts = [len(rows)]
    return counts


@router.get("/classes/{class_id}/tasks/{task_id}/results", response_model=TaskResultsOut)
def task_results(class_id: uuid.UUID, task_id: uuid.UUID, user: CurrentUser, db: DbSession):
    klass = get_managed_class(db, class_id, user)
    task = db.get(Task, task_id)
    if not task or task.class_id != klass.id:
        raise HTTPException(status_code=404, detail="Task not found")
    rows = db.scalars(select(TaskResponse).where(TaskResponse.task_id == task.id)).all()
    return TaskResultsOut(
        task=TaskOut.model_validate(task),
        counts=_task_counts(db, task),
        responses=[
            {
                "display_name": r.display_name,
                "answer_index": r.answer_index,
                "text": r.text,
                "file_name": r.file_name,
                "at": r.created_at.isoformat(),
            }
            for r in rows
        ],
    )


_slide_conversion_lock = Lock()


@router.post("/classes/{class_id}/presentation/convert")
def convert_slides(class_id: uuid.UUID, ctx: ParticipantContext, file: UploadFile = File(...)):
    participant, klass = ctx
    if klass.status != ClassStatus.live or participant.status != ParticipantStatus.admitted:
        raise HTTPException(status_code=409, detail="Join the live session before sharing slides")
    if participant.user_id != klass.host_id and participant.screen_share_status != "approved":
        raise HTTPException(status_code=403, detail="Ask the host for presentation access")
    suffix = Path(file.filename or "").suffix.lower().removeprefix(".")
    if suffix not in {"ppt", "pptx", "odp"}:
        raise HTTPException(status_code=415, detail="Choose a PowerPoint or OpenDocument slide deck")
    limit = min(settings.upload_max_mb, 25) * 1024 * 1024
    if file.size is not None and file.size > limit:
        raise HTTPException(status_code=413, detail="Slide decks must be 25 MB or smaller")
    if not _slide_conversion_lock.acquire(blocking=False):
        raise HTTPException(status_code=503, detail="Another slide deck is being converted. Try again shortly.")
    try:
        payload = file.file.read(limit + 1)
        if not payload or len(payload) > limit:
            raise HTTPException(status_code=413, detail="Choose a slide deck between 1 byte and 25 MB")
        if not settings.slide_converter_url:
            raise HTTPException(status_code=503, detail="Slide conversion is unavailable. Share a PDF export instead.")
        request = Request(f"{settings.slide_converter_url}/convert/{suffix}", data=payload)
        try:
            with urlopen(request, timeout=45) as converted:
                pdf = converted.read(60 * 1024 * 1024 + 1)
        except HTTPError as error:
            if error.code == 422:
                raise HTTPException(status_code=422, detail="Could not open this deck. Share a PDF export instead.") from None
            raise HTTPException(status_code=503, detail="Slide conversion is busy or unavailable") from None
        except (TimeoutError, URLError):
            raise HTTPException(status_code=503, detail="Slide conversion is busy or unavailable") from None
        if not pdf.startswith(b"%PDF-") or len(pdf) > 60 * 1024 * 1024:
            raise HTTPException(status_code=422, detail="Could not render this deck. Share a PDF export instead.")
        return Response(pdf, media_type="application/pdf", headers={"Cache-Control": "no-store"})
    finally:
        _slide_conversion_lock.release()



# ---------------- documents ----------------
@router.get("/classes/{class_id}/documents", response_model=list[DocumentOut])
def list_documents(class_id: uuid.UUID, ctx: ParticipantContext, db: DbSession):
    _, klass = ctx
    rows = db.scalars(
        select(Document).where(Document.class_id == klass.id).order_by(Document.created_at.desc())
    ).all()
    return [DocumentOut.model_validate(d) for d in rows]


@router.post("/classes/{class_id}/documents", response_model=DocumentOut, status_code=201)
async def upload_document(class_id: uuid.UUID, ctx: ParticipantContext, db: DbSession, file: UploadFile = File(...)):
    participant, klass = ctx
    if participant.role not in HOST_ROLES:
        raise HTTPException(status_code=403, detail="Only hosts can share documents")
    mime = (file.content_type or "").lower()
    if mime not in ALLOWED_UPLOAD:
        raise HTTPException(status_code=415, detail="Only PDF, PNG, JPEG or WebP files are allowed")
    ext = ALLOWED_UPLOAD[mime]
    os.makedirs(settings.uploads_dir, exist_ok=True)
    stored = f"{uuid.uuid4().hex}{ext}"
    dest = Path(settings.uploads_dir) / stored
    size = 0
    limit = settings.upload_max_mb * 1024 * 1024
    with dest.open("wb") as fh:
        while chunk := await file.read(1024 * 256):
            size += len(chunk)
            if size > limit:
                fh.close()
                dest.unlink(missing_ok=True)
                raise HTTPException(status_code=413, detail=f"File exceeds {settings.upload_max_mb} MB")
            fh.write(chunk)
    doc = Document(
        class_id=klass.id,
        uploader_id=participant.user_id,
        original_name=file.filename or stored,
        stored_name=stored,
        mime_type=mime,
        size_bytes=size,
        page_count=1,
        current_page=1,
    )
    db.add(doc)
    db.commit()
    out = DocumentOut.model_validate(doc)
    await hub.broadcast(str(klass.id), {"type": "document", "document": out.model_dump(mode="json")})
    return out


@router.get("/documents/{document_id}/file")
def get_document_file(document_id: uuid.UUID, ctx: ParticipantContext, db: DbSession):
    _, klass = ctx
    doc = db.get(Document, document_id)
    if not doc or doc.class_id != klass.id:
        raise HTTPException(status_code=404, detail="Document not found")
    path = Path(settings.uploads_dir) / doc.stored_name
    if not path.exists():
        raise HTTPException(status_code=410, detail="File no longer available")
    return FileResponse(path, media_type=doc.mime_type, filename=doc.original_name)


@router.patch("/classes/{class_id}/documents/{document_id}", response_model=DocumentOut)
async def set_document_page(class_id: uuid.UUID, document_id: uuid.UUID, ctx: ParticipantContext, db: DbSession, page: int = 1):
    participant, klass = ctx
    if participant.role not in HOST_ROLES:
        raise HTTPException(status_code=403, detail="Only hosts can navigate documents")
    doc = db.get(Document, document_id)
    if not doc or doc.class_id != klass.id:
        raise HTTPException(status_code=404, detail="Document not found")
    doc.current_page = max(1, min(page, max(doc.page_count, 1)))
    db.commit()
    out = DocumentOut.model_validate(doc)
    await hub.broadcast(
        str(klass.id),
        {"type": "document_page", "document_id": str(doc.id), "page": doc.current_page},
    )
    return out
