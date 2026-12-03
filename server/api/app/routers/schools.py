"""School workspaces, roster provisioning and scoped audit exports."""
import csv
import io
import re
import secrets
import unicodedata
import uuid
from datetime import timedelta
from typing import Literal

from fastapi import APIRouter, HTTPException
from fastapi.responses import Response
from pydantic import BaseModel, EmailStr, Field, TypeAdapter, ValidationError
from sqlalchemy import and_, literal, or_, select
from sqlalchemy.dialects.postgresql import insert

from ..deps import AdminUser, CurrentUser, DbSession, audit
from ..models import AuditEvent, Class, Classroom, ClassroomMembership, ClassStatus, InstructorAuthorization, School, SchoolMember, User, UserRole, utcnow
from ..security import hash_refresh

router = APIRouter(prefix="/schools", tags=["schools"])
email_address = TypeAdapter(EmailStr)


class SchoolCreate(BaseModel):
    name: str = Field(min_length=2, max_length=160)
    slug: str | None = Field(default=None, pattern=r"^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$")


class RetentionIn(BaseModel):
    recording_retention_days: int | None = Field(ge=30, le=3650)


class RosterIn(BaseModel):
    csv: str = Field(min_length=3, max_length=100_000)
    classroom_id: uuid.UUID | None = None


class MemberIn(BaseModel):
    role: Literal["admin", "member"]


class AddMemberIn(MemberIn):
    email: EmailStr


class AttachClassroomIn(BaseModel):
    classroom_id: uuid.UUID


class InstructorEmail(BaseModel):
    email: EmailStr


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


@router.get("/{school_id}/instructor-codes")
def instructor_codes(school_id: uuid.UUID, user: CurrentUser, db: DbSession):
    school_access(db, user, school_id, manage=True)
    rows = db.scalars(select(InstructorAuthorization).where(InstructorAuthorization.school_id == school_id)
                      .order_by(InstructorAuthorization.expires_at.desc()))
    return [{"email": row.email, "expires_at": row.expires_at, "used_at": row.used_at} for row in rows]


@router.post("/{school_id}/instructor-codes", status_code=201)
def issue_instructor_code(school_id: uuid.UUID, payload: InstructorEmail, user: CurrentUser, db: DbSession):
    school_access(db, user, school_id, manage=True)
    email = payload.email.lower()
    if db.scalar(select(User.id).where(User.email == email)):
        raise HTTPException(409, "This email already has an account. Add it under Roster and school roles.")
    code = secrets.token_urlsafe(24)
    expires = utcnow() + timedelta(days=14)
    write = insert(InstructorAuthorization).values(
        school_id=school_id, email=email, token_hash=hash_refresh(code), expires_at=expires,
    )
    issued = db.scalar(write.on_conflict_do_update(
        index_elements=[InstructorAuthorization.school_id, InstructorAuthorization.email],
        set_={"token_hash": write.excluded.token_hash, "expires_at": expires},
        where=InstructorAuthorization.used_at.is_(None),
    ).returning(InstructorAuthorization.email))
    if not issued:
        raise HTTPException(409, "This instructor has already used their authorization.")
    audit(db, "instructor.authorization_issued", actor_id=user.id, school_id=str(school_id), email=email)
    db.commit()
    return {"email": email, "code": code, "expires_at": expires}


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
    ascii_name = unicodedata.normalize("NFKD", name).encode("ascii", "ignore").decode().lower()
    base = re.sub(r"[^a-z0-9]+", "-", ascii_name)[:55].strip("-")
    base = base if len(base) >= 3 else "school"
    slug = payload.slug or base
    while True:
        school = db.scalar(insert(School).values(name=name, slug=slug)
                           .on_conflict_do_nothing(index_elements=[School.slug]).returning(School))
        if school:
            break
        if payload.slug:
            raise HTTPException(409, "That school sign-in code is already in use")
        slug = f"{base}-{uuid.uuid4().hex[:6]}"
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


@router.post("/{school_id}/members", status_code=201)
def add_member(school_id: uuid.UUID, payload: AddMemberIn, user: CurrentUser, db: DbSession):
    school, _ = school_access(db, user, school_id, manage=True)
    person = db.scalar(select(User).where(User.email == payload.email.lower(), User.is_active, User.role != UserRole.admin))
    if not person:
        raise HTTPException(404, "Enter the email of an active Klaslane account")
    if person.id == user.id:
        raise HTTPException(409, "Ask another administrator to change your school role")
    member = insert(SchoolMember).values(school_id=school.id, user_id=person.id, role=payload.role)
    # Adding someone to the roster must not demote an existing administrator.
    if payload.role == "admin":
        member = member.on_conflict_do_update(
            index_elements=[SchoolMember.school_id, SchoolMember.user_id], set_={"role": "admin"},
        )
    else:
        member = member.on_conflict_do_nothing()
    db.execute(member)
    audit(db, "school.member_added", actor_id=user.id, school_id=str(school.id),
          target_id=str(person.id), role=payload.role)
    db.commit()
    return {"id": person.id, "email": person.email}


@router.get("/{school_id}/available-classrooms")
def available_classrooms(school_id: uuid.UUID, user: AdminUser, db: DbSession):
    school_access(db, user, school_id, manage=True)
    rows = db.execute(select(Classroom.id, Classroom.title, User.name).join(User, User.id == Classroom.host_id)
                      .where(Classroom.school_id.is_(None)).order_by(Classroom.title, Classroom.id))
    return [{"id": room_id, "title": title, "host": host} for room_id, title, host in rows]


@router.post("/{school_id}/classrooms", status_code=204)
def attach_classroom(school_id: uuid.UUID, payload: AttachClassroomIn, user: AdminUser, db: DbSession):
    school, _ = school_access(db, user, school_id, manage=True)
    classroom = db.get(Classroom, payload.classroom_id, with_for_update=True)
    if not classroom:
        raise HTTPException(404, "Classroom not found")
    if classroom.school_id and classroom.school_id != school.id:
        raise HTTPException(409, "This classroom already belongs to another school")
    classroom.school_id = school.id
    people = select(User.id).where(
        User.role != UserRole.admin,
        or_(User.id == classroom.host_id, User.id.in_(select(ClassroomMembership.user_id).where(
            ClassroomMembership.classroom_id == classroom.id, ClassroomMembership.status == "approved",
        ))),
    )
    db.execute(insert(SchoolMember).from_select(
        ["school_id", "user_id", "role"],
        select(literal(school.id), people.subquery().c.id, literal("member")),
    ).on_conflict_do_nothing())
    audit(db, "school.classroom_attached", actor_id=user.id, school_id=str(school.id), classroom_id=str(classroom.id))
    db.commit()


@router.delete("/{school_id}/classrooms/{classroom_id}", status_code=204)
def detach_classroom(school_id: uuid.UUID, classroom_id: uuid.UUID, user: AdminUser, db: DbSession):
    school, _ = school_access(db, user, school_id, manage=True)
    classroom = db.get(Classroom, classroom_id, with_for_update=True)
    if not classroom or classroom.school_id != school.id:
        raise HTTPException(404, "Classroom not found in this school")
    if db.scalar(select(Class.id).where(
        Class.classroom_id == classroom.id, or_(
            Class.status == ClassStatus.live,
            and_(Class.status == ClassStatus.scheduled, Class.livekit_assigned_at > utcnow() - timedelta(minutes=2)),
        ),
    ).limit(1)):
        raise HTTPException(409, "End the live session before removing this classroom from the school")
    classroom.school_id = None
    audit(db, "school.classroom_detached", actor_id=user.id, school_id=str(school.id), classroom_id=str(classroom.id))
    db.commit()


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
