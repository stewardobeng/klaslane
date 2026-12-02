"""Administrator controls for instructor enrollment and encrypted SMTP settings."""
import secrets
from datetime import timedelta
from typing import Literal

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, EmailStr, Field, SecretStr
from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert

from ..deps import AdminUser, DbSession, audit
from ..email_delivery import deliver
from ..models import InstructorAuthorization, SmtpSettings, User, utcnow
from ..security import hash_refresh
from ..two_factor import encrypt_secret

router = APIRouter(prefix="/admin", tags=["admin"])


class TeacherEmail(BaseModel):
    email: EmailStr


class SmtpInput(BaseModel):
    host: str = Field(min_length=1, max_length=253, pattern=r"^[a-zA-Z0-9.:-]+$")
    port: int = Field(ge=1, le=65535)
    security: Literal["tls", "starttls"]
    username: str = Field(default="", max_length=320)
    password: SecretStr | None = Field(default=None, max_length=1000)
    from_email: EmailStr
    from_name: str = Field(default="Chalkline", max_length=120, pattern=r"^[^\r\n]*$")


@router.get("/instructor-codes")
def instructor_codes(user: AdminUser, db: DbSession):
    return [
        {"email": row.email, "expires_at": row.expires_at, "used_at": row.used_at}
        for row in db.scalars(select(InstructorAuthorization).order_by(InstructorAuthorization.expires_at.desc()))
    ]


@router.post("/instructor-codes", status_code=201)
def issue_code(payload: TeacherEmail, user: AdminUser, db: DbSession):
    email = payload.email.lower()
    if db.scalar(select(User.id).where(User.email == email)):
        raise HTTPException(409, "An account already uses this email.")
    code = secrets.token_urlsafe(24)
    expires = utcnow() + timedelta(days=14)
    write = insert(InstructorAuthorization).values(email=email, token_hash=hash_refresh(code), expires_at=expires)
    updated = db.execute(write.on_conflict_do_update(
        index_elements=["email"], set_={"token_hash": write.excluded.token_hash, "expires_at": expires},
        where=InstructorAuthorization.used_at.is_(None),
    ).returning(InstructorAuthorization.email)).scalar()
    if not updated:
        raise HTTPException(409, "This instructor has already used their authorization.")
    audit(db, "instructor.authorization_issued", actor_id=user.id, email=email)
    db.commit()
    return {"email": email, "code": code, "expires_at": expires}


def _smtp_public(row):
    if not row:
        return None
    return {key: getattr(row, key) for key in ("host", "port", "security", "username", "from_email", "from_name")} | {
        "has_password": bool(row.password_ciphertext),
    }


@router.get("/smtp")
def get_smtp(user: AdminUser, db: DbSession):
    return _smtp_public(db.get(SmtpSettings, 1))


@router.put("/smtp")
def save_smtp(payload: SmtpInput, user: AdminUser, db: DbSession):
    row = db.get(SmtpSettings, 1, with_for_update=True)
    if not row:
        row = SmtpSettings(id=1)
        db.add(row)
    for name, value in payload.model_dump(exclude={"password"}).items():
        setattr(row, name, value)
    if payload.password is not None:
        value = payload.password.get_secret_value()
        row.password_ciphertext = encrypt_secret(value) if value else None
    audit(db, "smtp.updated", actor_id=user.id)
    db.commit()
    return _smtp_public(row)


@router.post("/smtp/test", status_code=204)
def test_smtp(user: AdminUser, db: DbSession):
    row = db.get(SmtpSettings, 1)
    if not row:
        raise HTTPException(409, "Save your SMTP settings first.")
    try:
        deliver(row, user.email, "Chalkline SMTP test", "Chalkline can send email using this SMTP configuration.")
    except Exception:
        raise HTTPException(502, "The SMTP test failed. Check the server, port, encryption and credentials.") from None
