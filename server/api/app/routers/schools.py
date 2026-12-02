"""School workspaces, roster provisioning and scoped audit exports."""
import csv
import io
import uuid
from typing import Literal

from fastapi import APIRouter, HTTPException
from fastapi.responses import Response
from pydantic import BaseModel, EmailStr, Field, TypeAdapter, ValidationError
from sqlalchemy import or_, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.exc import IntegrityError

from ..deps import AdminUser, CurrentUser, DbSession, audit
from ..models import AuditEvent, Class, Classroom, ClassroomMembership, School, SchoolMember, User, UserRole
from ..security import hash_password

router = APIRouter(prefix="/schools", tags=["schools"])
email_address = TypeAdapter(EmailStr)


class SchoolCreate(BaseModel):
    name: str = Field(min_length=2, max_length=160)
    slug: str = Field(pattern=r"^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$")


class RetentionIn(BaseModel):
    recording_retention_days: int | None = Field(ge=30, le=3650)


class RosterIn(BaseModel):
    csv: str = Field(min_length=3, max_length=100_000)
    classroom_id: uuid.UUID | None = None


class MemberIn(BaseModel):
    role: Literal["admin", "member"]


def school_access(db: DbSession, user: User, school_id: uuid.UUID, *, manage: bool = False):
    school = db.get(School, school_id)
    if user.role == UserRole.admin and school:
        return school, True
    member = db.get(SchoolMember, (school_id, user.id)) if school else None
    if not school or not member or (manage and member.role != "admin"):
        raise HTTPException(404, "School workspace not found")
    return school, member.role == "admin"


def school_out(school: School, manages: bool):
    return {
        "id": school.id, "name": school.name, "slug": school.slug, "manages": manages,
        "recording_retention_days": school.recording_retention_days if manages else None,
        "sso_provider": school.sso_provider, "sso_directory": school.sso_directory if manages else None,
        "sso_client_id": school.sso_client_id if manages else None,
    }


@router.get("")
def schools(user: CurrentUser, db: DbSession):
    if user.role == UserRole.admin:
        return [school_out(row, True) for row in db.scalars(select(School).order_by(School.name))]
    rows = db.execute(select(School, SchoolMember.role).join(SchoolMember).where(
        SchoolMember.user_id == user.id,
    ).order_by(School.name))
    return [school_out(row, role == "admin") for row, role in rows]


@router.post("", status_code=201)
def create_school(payload: SchoolCreate, user: AdminUser, db: DbSession):
    name = payload.name.strip()
    if len(name) < 2:
        raise HTTPException(422, "Enter a school name")
    school = School(name=name, slug=payload.slug)
    db.add(school)
    try:
        db.flush()
    except IntegrityError:
        raise HTTPException(409, "That school address is already in use") from None
    audit(db, "school.created", actor_id=user.id, school_id=str(school.id))
    db.commit()
    return school_out(school, True)


@router.get("/{school_id}")
def workspace(school_id: uuid.UUID, user: CurrentUser, db: DbSession):
    school, manages = school_access(db, user, school_id)
    classrooms = select(Classroom).where(Classroom.school_id == school.id).order_by(Classroom.title)
    if not manages:
        classrooms = classrooms.where(or_(
            Classroom.host_id == user.id,
            Classroom.id.in_(select(ClassroomMembership.classroom_id).where(
                ClassroomMembership.user_id == user.id, ClassroomMembership.status == "approved",
            )),
        ))
    members = []
    if manages:
        members = [
            {"id": person.id, "name": person.name, "email": person.email, "role": member.role}
            for member, person in db.execute(select(SchoolMember, User).join(User)
                .where(SchoolMember.school_id == school.id).order_by(User.name))
        ]
    own_member = db.get(SchoolMember, (school.id, user.id))
    approved = set(db.scalars(select(ClassroomMembership.classroom_id).where(
        ClassroomMembership.user_id == user.id, ClassroomMembership.status == "approved",
    )))
    return {
        **school_out(school, manages), "members": members,
        "classrooms": [
            {"id": room.id, "title": room.title,
             "can_open": user.role == UserRole.admin or room.host_id == user.id or room.id in approved}
            for room in db.scalars(classrooms)
        ],
        "can_link_sso": bool(own_member and school.sso_provider and not own_member.sso_subject and user.role != UserRole.admin),
    }


@router.patch("/{school_id}/retention")
def retention(school_id: uuid.UUID, payload: RetentionIn, user: CurrentUser, db: DbSession):
    school, manages = school_access(db, user, school_id, manage=True)
    school.recording_retention_days = payload.recording_retention_days
    audit(db, "school.retention_changed", actor_id=user.id, school_id=str(school.id),
          days=payload.recording_retention_days)
    db.commit()
    return school_out(school, manages)


@router.patch("/{school_id}/members/{user_id}")
def member_role(school_id: uuid.UUID, user_id: uuid.UUID, payload: MemberIn, user: CurrentUser, db: DbSession):
    school, _ = school_access(db, user, school_id, manage=True)
    if user.id == user_id:
        raise HTTPException(409, "Ask another administrator to change your school role")
    member = db.get(SchoolMember, (school.id, user_id))
    if not member:
        raise HTTPException(404, "School member not found")
    member.role = payload.role
    audit(db, "school.role_changed", actor_id=user.id, school_id=str(school.id),
          target_id=str(user_id), role=payload.role)
    db.commit()
    return {"role": member.role}


@router.post("/{school_id}/roster")
def enroll_roster(school_id: uuid.UUID, payload: RosterIn, user: CurrentUser, db: DbSession):
    school, _ = school_access(db, user, school_id, manage=True)
    classroom = db.get(Classroom, payload.classroom_id) if payload.classroom_id else None
    if payload.classroom_id and (not classroom or classroom.school_id != school.id):
        raise HTTPException(404, "Classroom not found in this school")
    reader = csv.DictReader(io.StringIO(payload.csv.removeprefix("\ufeff")))
    if not reader.fieldnames or "email" not in reader.fieldnames:
        raise HTTPException(422, "Use a CSV with an email column header")
    roster = set()
    for index, row in enumerate(reader, 2):
        if index > 501:
            raise HTTPException(422, "Import up to 500 rows at a time")
        try:
            email = email_address.validate_python((row.get("email") or "").strip()).lower()
        except ValidationError:
            raise HTTPException(422, f"Invalid email on row {index}") from None
        roster.add(email)
    if not roster:
        raise HTTPException(422, "Add at least one account to the CSV")
    accounts = {person.email: person for person in db.scalars(select(User).where(User.email.in_(roster)))}
    linked, skipped = 0, 0
    for email in roster:
        person = accounts.get(email)
        if not person or not person.is_active or person.role == UserRole.admin:
            skipped += 1
            continue
        db.execute(insert(SchoolMember).values(
            school_id=school.id, user_id=person.id, role="member",
        ).on_conflict_do_nothing())
        if classroom and person.role == UserRole.student:
            membership = insert(ClassroomMembership).values(
                classroom_id=classroom.id, user_id=person.id, status="approved",
            )
            db.execute(membership.on_conflict_do_update(
                index_elements=[ClassroomMembership.classroom_id, ClassroomMembership.user_id],
                set_={"status": membership.excluded.status},
            ))
        linked += 1
    audit(db, "school.roster_imported", actor_id=user.id, school_id=str(school.id), linked=linked, skipped=skipped)
    db.commit()
    return {"linked": linked, "skipped": skipped}


@router.get("/{school_id}/audit.csv")
def export_audit(school_id: uuid.UUID, user: CurrentUser, db: DbSession):
    school, _ = school_access(db, user, school_id, manage=True)
    class_ids = select(Class.id).join(Classroom, Class.classroom_id == Classroom.id).where(Classroom.school_id == school.id)
    rows = db.scalars(select(AuditEvent).where(or_(
        AuditEvent.class_id.in_(class_ids), AuditEvent.detail["school_id"].as_string() == str(school.id),
    )).order_by(AuditEvent.created_at.desc()).limit(10_000))
    output = io.StringIO()
    writer = csv.writer(output)
    writer.writerow(["Occurred at UTC", "Action", "Actor ID", "Session ID"])
    for row in rows:
        writer.writerow([row.created_at.isoformat(), row.action, row.actor_id, row.class_id])
    return Response(output.getvalue(), media_type="text/csv", headers={
        "Content-Disposition": "attachment; filename=school-audit.csv", "Cache-Control": "no-store",
    })
