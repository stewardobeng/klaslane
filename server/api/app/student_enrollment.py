"""Enrollment access policy for public student registrations."""
from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert

from .models import Classroom, ClassroomMembership, SchoolMember, UserRole, utcnow


ENROLLMENT_REQUIRED = "Classroom approval required. Submit an enrollment code or ask your instructor to approve your request."


def enrollment_blocked(db, user) -> bool:
    deadline = user.classroom_enrollment_deadline
    if user.role != UserRole.student or not deadline or deadline > utcnow():
        return False
    return not db.scalar(select(ClassroomMembership.classroom_id).where(
        ClassroomMembership.user_id == user.id,
        ClassroomMembership.status == "approved",
    ).limit(1))


def enrollment_classroom(db, code):
    classroom = db.scalar(select(Classroom).where(Classroom.enrollment_code == (code or "").strip().lower()))
    if not classroom:
        raise HTTPException(422, "Enter a valid classroom enrollment code.")
    return classroom


def request_enrollment(db, user, classroom, *, allow_school_request=False):
    if (not allow_school_request and classroom.school_id and user.role != UserRole.admin
            and not db.get(SchoolMember, (classroom.school_id, user.id))):
        raise HTTPException(403, "Ask your school administrator to add your account before enrolling.")
    db.execute(insert(ClassroomMembership).values(
        classroom_id=classroom.id, user_id=user.id, status="pending",
    ).on_conflict_do_nothing())
