"""Auth endpoints: register, login, refresh, logout, profile."""
from __future__ import annotations

from datetime import datetime, timezone

from fastapi import APIRouter, HTTPException, Request, Response, status
from sqlalchemy import select

from ..config import settings
from ..deps import CurrentUser, DbSession, audit
from ..models import RefreshToken, User, UserRole, utcnow
from ..schemas import AuthOut, LoginIn, RegisterIn, UpdateProfileIn, UserOut
from ..security import (
    client_ip,
    create_access_token,
    csrf_token,
    hash_password,
    hash_refresh,
    login_limiter,
    new_refresh_token,
    register_limiter,
    verify_password,
)

router = APIRouter(prefix="/auth", tags=["auth"])


def _set_auth_cookies(response: Response, access: str, refresh: str, csrf: str) -> None:
    secure = settings.cookie_secure
    response.set_cookie("gr_at", access, max_age=settings.access_token_minutes * 60, httponly=True, secure=secure, samesite="lax", path="/")
    response.set_cookie("gr_rt", refresh, max_age=settings.refresh_token_days * 86400, httponly=True, secure=secure, samesite="lax", path="/")
    response.set_cookie("gr_csrf", csrf, max_age=settings.refresh_token_days * 86400, httponly=False, secure=secure, samesite="lax", path="/")


def _clear_auth_cookies(response: Response) -> None:
    for name in ("gr_at", "gr_rt", "gr_csrf"):
        response.delete_cookie(name, path="/")


@router.post("/register", response_model=AuthOut, status_code=status.HTTP_201_CREATED)
def register(payload: RegisterIn, request: Request, response: Response, db: DbSession) -> AuthOut:
    register_limiter.check(f"register:{client_ip(request)}")
    existing = db.scalar(select(User).where(User.email == payload.email.lower()))
    if existing:
        raise HTTPException(status_code=409, detail="An account with that email already exists")
    role = UserRole.instructor if payload.role == "instructor" else UserRole.student
    user = User(
        email=payload.email.lower(),
        name=payload.name.strip(),
        role=role,
        password_hash=hash_password(payload.password),
    )
    db.add(user)
    db.flush()

    access = create_access_token(str(user.id), user.role.value)
    raw, digest, expires = new_refresh_token()
    db.add(RefreshToken(user_id=user.id, token_hash=digest, expires_at=expires))
    audit(db, "user.register", actor_id=user.id, email=user.email, role=user.role.value)
    db.commit()

    csrf = csrf_token()
    _set_auth_cookies(response, access, raw, csrf)
    return AuthOut(user=UserOut.model_validate(user), access_token=access, csrf_token=csrf)


@router.post("/login", response_model=AuthOut)
def login(payload: LoginIn, request: Request, response: Response, db: DbSession) -> AuthOut:
    ip = client_ip(request)
    login_limiter.check(f"login:{ip}")
    user = db.scalar(select(User).where(User.email == payload.email.lower()))
    if not user or not verify_password(payload.password, user.password_hash):
        login_limiter.check(f"login-fail:{ip}")
        raise HTTPException(status_code=401, detail="Incorrect email or password")
    if not user.is_active:
        raise HTTPException(status_code=403, detail="Account disabled")

    access = create_access_token(str(user.id), user.role.value)
    raw, digest, expires = new_refresh_token()
    db.add(RefreshToken(user_id=user.id, token_hash=digest, expires_at=expires))
    audit(db, "user.login", actor_id=user.id, ip=ip)
    db.commit()

    csrf = csrf_token()
    _set_auth_cookies(response, access, raw, csrf)
    return AuthOut(user=UserOut.model_validate(user), access_token=access, csrf_token=csrf)


@router.post("/refresh", response_model=AuthOut)
def refresh(request: Request, response: Response, db: DbSession) -> AuthOut:
    raw = request.cookies.get("gr_rt")
    if not raw:
        raise HTTPException(status_code=401, detail="No refresh token")
    row = db.scalar(select(RefreshToken).where(RefreshToken.token_hash == hash_refresh(raw)))
    if not row or row.revoked or row.expires_at < datetime.now(timezone.utc):
        _clear_auth_cookies(response)
        raise HTTPException(status_code=401, detail="Refresh token invalid or expired")
    user = db.get(User, row.user_id)
    if not user or not user.is_active:
        raise HTTPException(status_code=401, detail="User unavailable")

    row.revoked = True  # rotate
    access = create_access_token(str(user.id), user.role.value)
    new_raw, digest, expires = new_refresh_token()
    db.add(RefreshToken(user_id=user.id, token_hash=digest, expires_at=expires))
    db.commit()

    csrf = csrf_token()
    _set_auth_cookies(response, access, new_raw, csrf)
    return AuthOut(user=UserOut.model_validate(user), access_token=access, csrf_token=csrf)


@router.post("/logout", status_code=204)
def logout(request: Request, response: Response, db: DbSession) -> Response:
    raw = request.cookies.get("gr_rt")
    if raw:
        row = db.scalar(select(RefreshToken).where(RefreshToken.token_hash == hash_refresh(raw)))
        if row:
            row.revoked = True
            db.commit()
    _clear_auth_cookies(response)
    return Response(status_code=204)


@router.get("/me", response_model=UserOut)
def me(user: CurrentUser) -> UserOut:
    return UserOut.model_validate(user)


@router.patch("/me", response_model=UserOut)
def update_me(payload: UpdateProfileIn, user: CurrentUser, db: DbSession) -> UserOut:
    if payload.name:
        user.name = payload.name.strip()
        db.add(user)
        db.commit()
    return UserOut.model_validate(user)
