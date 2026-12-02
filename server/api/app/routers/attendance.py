"""Record LiveKit classroom presence and calculate attendance."""
from __future__ import annotations

import csv
from datetime import datetime, timedelta
import io
from typing import Literal
import uuid

from fastapi import APIRouter, HTTPException
from fastapi.responses import Response
from livekit import api
from pydantic import BaseModel, Field
from sqlalchemy import select, update
from sqlalchemy.dialects.postgresql import insert

from .. import livekit_svc
from ..deps import CurrentUser, DbSession, get_classroom, get_managed_class
from ..livekit_connection import class_connection
from ..models import AttendancePresence, AttendanceSettings, Class, ClassParticipant, Classroom, ClassroomMembership, ClassStatus, User, UserRole, utcnow

router = APIRouter(tags=["attendance"])


class Rules(BaseModel):
    mode: Literal["all", "any"] = "all"
    minimum_minutes: int = Field(default=0, ge=0, le=720)
    join_before_last: int = Field(default=0, ge=0, le=720)
    stay_until_last: int = Field(default=0, ge=0, le=720)


def settings(db, class_id):
    db.execute(insert(AttendanceSettings).values(class_id=class_id, rules={})
               .on_conflict_do_nothing(index_elements=["class_id"]))
    return db.get(AttendanceSettings, class_id, with_for_update=True)


def roster(db, klass):
    users = db.scalars(select(User).join(ClassroomMembership, ClassroomMembership.user_id == User.id)
                       .where(ClassroomMembership.classroom_id == klass.classroom_id,
                              ClassroomMembership.status == "approved", User.role == UserRole.student)
                       .order_by(User.name, User.id))
    return [{"id": str(user.id), "name": user.name} for user in users]


def start_tracking(db, klass):
    if klass.classroom_id:
        row = settings(db, klass.id)
        if row.tracking_started_at is None:
            row.tracking_started_at = utcnow()


def freeze_roster(db, klass):
    if not klass.classroom_id:
        return
    row = settings(db, klass.id)
    if row.roster is None:
        row.roster = roster(db, klass)


def track_presence(db, klass, participant, connection_id, at, joined):
    if not klass.classroom_id or not participant.user_id or not connection_id:
        return
    user = db.get(User, participant.user_id)
    if not user or user.role != UserRole.student:
        return
    if joined and klass.status == ClassStatus.live:
        db.execute(insert(AttendancePresence).values(
            class_id=klass.id, student_id=user.id, connection_id=connection_id, joined_at=at
        ).on_conflict_do_nothing())
    elif not joined:
        db.execute(update(AttendancePresence).where(
            AttendancePresence.class_id == klass.id, AttendancePresence.connection_id == connection_id,
            AttendancePresence.left_at.is_(None), AttendancePresence.joined_at <= at
        ).values(left_at=at))


def merge_intervals(intervals):
    merged = []
    for start, end in sorted(intervals):
        if end <= start:
            continue
        if merged and start <= merged[-1][1]:
            merged[-1] = (merged[-1][0], max(merged[-1][1], end))
        else:
            merged.append((start, end))
    return merged


def classroom_rules(classroom: Classroom) -> Rules:
    return Rules.model_validate(classroom.attendance_rules or {})


def report(db, klass, rules: Rules | None = None):
    row = db.get(AttendanceSettings, klass.id)
    if rules is None:
        rules = classroom_rules(db.get(Classroom, klass.classroom_id))
    students = row.roster if row and row.roster is not None else roster(db, klass)
    now = utcnow()
    end = klass.ended_at or now
    start = klass.started_at or min(klass.start_at, end)
    intervals = {}
    for item in db.scalars(select(AttendancePresence).where(AttendancePresence.class_id == klass.id)):
        intervals.setdefault(str(item.student_id), []).append((max(start, item.joined_at), min(end, item.left_at or end)))
    expected_end = klass.ended_at or start + timedelta(minutes=klass.duration_min)
    snapshot = set(row.snapshot) if row and row.snapshot is not None else None
    tracked = bool(row and row.tracking_started_at) or bool(intervals)
    rows = []
    for student in students:
        spans = merge_intervals(intervals.get(student["id"], []))
        seconds = sum((b-a).total_seconds() for a,b in spans)
        first, last = (spans[0][0], spans[-1][1]) if spans else (None, None)
        checks = []
        if rules.minimum_minutes:
            checks.append(seconds >= rules.minimum_minutes * 60)
        if rules.join_before_last:
            checks.append(bool(first and first <= expected_end - timedelta(minutes=rules.join_before_last)))
        if rules.stay_until_last:
            checks.append(bool(last and last >= expected_end - timedelta(minutes=rules.stay_until_last)))
        present = bool(spans) and (all(checks) if rules.mode == "all" else any(checks) if checks else True)
        rows.append(dict(**student, minutes=round(seconds / 60, 2), first_join=first, last_seen=last,
                         automatic=present if tracked else None, snapshot=None if snapshot is None else student["id"] in snapshot))
    return dict(rules=rules, tracked=tracked, snapshot_at=row.snapshot_at if row else None, rows=rows)


def managed(db, class_id, user):
    klass = get_managed_class(db, class_id, user)
    if not klass.classroom_id:
        raise HTTPException(409, "Attendance is available for classroom sessions")
    return klass


@router.get("/classes/{class_id}/attendance")
def get_attendance(class_id: uuid.UUID, user: CurrentUser, db: DbSession):
    return report(db, managed(db, class_id, user))


@router.post("/classes/{class_id}/attendance/snapshot")
async def snapshot_attendance(class_id: uuid.UUID, user: CurrentUser, db: DbSession):
    klass = managed(db, class_id, user)
    if klass.status != ClassStatus.live:
        raise HTTPException(409, "Start the classroom session first")
    client = livekit_svc._client(class_connection(klass))
    try:
        result = await client.room.list_participants(api.ListParticipantsRequest(room=livekit_svc.room_name(str(klass.id))))
    except Exception:
        raise HTTPException(502, "Could not read who is connected") from None
    finally:
        await client.aclose()
    identities = [participant.identity for participant in result.participants if participant.state == api.ParticipantInfo.State.ACTIVE]
    participants = db.scalars(select(ClassParticipant).where(
        ClassParticipant.class_id == class_id, ClassParticipant.identity.in_(identities)))
    row = settings(db, class_id)
    allowed = {student["id"] for student in roster(db, klass)}
    row.snapshot = sorted({str(member.user_id) for member in participants if str(member.user_id) in allowed})
    row.snapshot_at = utcnow()
    db.commit()
    return report(db, klass)


def csv_report(db, classes, rules: Rules | None = None):
    output = io.StringIO()
    writer = csv.writer(output)
    writer.writerow(("Session", "Session start", "Student", "Minutes connected", "First joined", "Last seen", "Automatic attendance", "Manual snapshot", "Snapshot time"))
    def cell(value):
        return "'" + value if value.lstrip().startswith(("=", "+", "-", "@")) else value
    for klass in classes:
        data = report(db, klass, rules)
        for row in data["rows"]:
            writer.writerow((cell(klass.title), klass.start_at.isoformat(), cell(row["name"]), row["minutes"],
                             row["first_join"], row["last_seen"], "Unavailable" if row["automatic"] is None else ("Present" if row["automatic"] else "Absent"),
                             "" if row["snapshot"] is None else ("Present" if row["snapshot"] else "Absent"), data["snapshot_at"]))
    return Response("\ufeff" + output.getvalue(), media_type="text/csv",
                    headers={"Content-Disposition": 'attachment; filename="attendance.csv"', "Cache-Control": "no-store"})


@router.get("/classes/{class_id}/attendance.csv")
def session_csv(class_id: uuid.UUID, user: CurrentUser, db: DbSession):
    return csv_report(db, [managed(db, class_id, user)])


def classroom_sessions(db, classroom_id):
    return db.scalars(select(Class).where(Class.classroom_id == classroom_id,
                      Class.status.in_((ClassStatus.live, ClassStatus.ended))).order_by(Class.start_at)).all()


@router.get("/classrooms/{classroom_id}/attendance/rules", response_model=Rules)
def get_classroom_rules(classroom_id: uuid.UUID, user: CurrentUser, db: DbSession):
    return classroom_rules(get_classroom(db, classroom_id, user, manage=True))


@router.put("/classrooms/{classroom_id}/attendance/rules", response_model=Rules)
def set_classroom_rules(classroom_id: uuid.UUID, rules: Rules, user: CurrentUser, db: DbSession):
    classroom = get_classroom(db, classroom_id, user, manage=True)
    classroom.attendance_rules = rules.model_dump()
    db.commit()
    return rules


@router.get("/classrooms/{classroom_id}/attendance")
def classroom_report(classroom_id: uuid.UUID, user: CurrentUser, db: DbSession):
    classroom = get_classroom(db, classroom_id, user, manage=True)
    rules = classroom_rules(classroom)
    return [dict(id=klass.id, title=klass.title, start_at=klass.start_at, **report(db, klass, rules))
            for klass in classroom_sessions(db, classroom_id)]


@router.get("/classrooms/{classroom_id}/attendance.csv")
def classroom_csv(classroom_id: uuid.UUID, user: CurrentUser, db: DbSession):
    classroom = get_classroom(db, classroom_id, user, manage=True)
    return csv_report(db, classroom_sessions(db, classroom_id), classroom_rules(classroom))
