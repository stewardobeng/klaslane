"""Auth endpoints: register, login, refresh, logout, profile."""
from __future__ import annotations

import secrets
from datetime import timedelta

from fastapi import APIRouter, HTTPException, Request, Response, status
from sqlalchemy import delete, select

from .. import whatsapp_factor
from ..config import settings
from ..deps import CurrentUser, DbSession, audit
from ..models import LoginChallenge, RefreshToken, User, UserRole, utcnow
from ..schemas import AuthOut, LoginChallengeIn, LoginChallengeOut, LoginCodeIn, LoginIn, RegisterIn, UserOut, WhatsappSentOut
from ..security import (
    client_ip,
    constant_time_eq,
    create_access_token,
    csrf_token,
    factor_limiter,
    hash_password,
    hash_refresh,
    login_limiter,
    new_refresh_token,
    register_limiter,
    verify_password,
)
from ..two_factor import consume_factor

router = APIRouter(prefix="/auth", tags=["auth"])


def _set_auth_cookies(response: Response, access: str, refresh: str, csrf: str) -> None:
    secure = settings.cookie_secure
    response.set_cookie("gr_at", access, max_age=settings.access_token_minutes * 60, httponly=True, secure=secure, samesite="lax", path="/")
    response.set_cookie("gr_rt", refresh, max_age=settings.refresh_token_days * 86400, httponly=True, secure=secure, samesite="lax", path="/")
    response.set_cookie("gr_csrf", csrf, max_age=settings.refresh_token_days * 86400, httponly=False, secure=secure, samesite="lax", path="/")


def _clear_auth_cookies(response: Response) -> None:
    for name in ("gr_at", "gr_rt", "gr_csrf"):
        response.delete_cookie(
            name, path="/", secure=settings.cookie_secure, samesite="lax", httponly=name != "gr_csrf"
        )


def _session_csrf(request: Request) -> str:
    cookie = request.cookies.get("gr_csrf", "")
    header = request.headers.get("X-CSRF-Token", "")
    if not cookie or not header or not constant_time_eq(cookie, header):
        raise HTTPException(status_code=403, detail="CSRF token missing or invalid")
    return cookie


def _session_auth(response: Response, user: User, session: RefreshToken, raw: str, csrf: str) -> AuthOut:
    access = create_access_token(str(user.id), user.role.value, {"sid": str(session.id)})
    _set_auth_cookies(response, access, raw, csrf)
    return AuthOut(user=UserOut.model_validate(user), access_token=access, csrf_token=csrf)


def _start_session(db: DbSession, response: Response, user: User) -> AuthOut:
    raw, digest, expires = new_refresh_token()
    session = RefreshToken(user_id=user.id, token_hash=digest, expires_at=expires)
    db.add(session)
    db.commit()
    return _session_auth(response, user, session, raw, csrf_token())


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

    audit(db, "user.register", actor_id=user.id, email=user.email, role=user.role.value)
    return _start_session(db, response, user)


@router.post("/login", response_model=AuthOut | LoginChallengeOut)
def login(payload: LoginIn, request: Request, response: Response, db: DbSession) -> AuthOut | LoginChallengeOut:
    ip = client_ip(request)
    login_limiter.check(f"login:{ip}")
    user = db.scalar(select(User).where(User.email == payload.email.lower()).with_for_update())
    if not user or not verify_password(payload.password, user.password_hash):
        login_limiter.check(f"login-fail:{ip}")
        raise HTTPException(status_code=401, detail="Incorrect email or password")
    if not user.is_active:
        raise HTTPException(status_code=403, detail="Account disabled")
    if user.two_factor_enabled:
        now = utcnow()
        challenge = secrets.token_urlsafe(32)
        db.execute(delete(LoginChallenge).where(LoginChallenge.expires_at <= now))
        db.add(LoginChallenge(
            user_id=user.id, token_hash=hash_refresh(challenge), expires_at=now + timedelta(minutes=5),
        ))
        db.commit()
        methods = []
        if user.authenticator_enabled:
            methods.append("authenticator")
        if user.whatsapp_phone:
            methods.append("whatsapp")
        if user.recovery_hashes:
            methods.append("recovery")
        return LoginChallengeOut(
            challenge=challenge, methods=methods, whatsapp_phone_hint=user.whatsapp_phone_hint,
        )

    audit(db, "user.login", actor_id=user.id, email=user.email, role=user.role.value)
    return _start_session(db, response, user)


def _login_factor_context(db: DbSession, raw: str) -> tuple[User, LoginChallenge]:
    token_hash = hash_refresh(raw)
    candidate = db.get(LoginChallenge, token_hash)
    if not candidate or candidate.expires_at <= utcnow():
        raise HTTPException(status_code=410, detail="This sign-in request expired. Enter your password again.")
    user = db.get(User, candidate.user_id, with_for_update=True, populate_existing=True)
    challenge = db.get(LoginChallenge, token_hash, with_for_update=True, populate_existing=True)
    if not user or not user.is_active or not user.two_factor_enabled or not challenge or challenge.expires_at <= utcnow():
        raise HTTPException(status_code=410, detail="This sign-in request expired. Enter your password again.")
    return user, challenge


@router.post("/login/whatsapp/send", response_model=WhatsappSentOut)
def send_login_whatsapp(payload: LoginChallengeIn, request: Request, db: DbSession) -> WhatsappSentOut:
    whatsapp_factor.send_limiter.check(f"ip:{client_ip(request)}", limit=12)
    user, challenge = _login_factor_context(db, payload.challenge.get_secret_value())
    if not user.whatsapp_phone:
        raise HTTPException(status_code=409, detail="WhatsApp verification is unavailable for this account.")
    whatsapp_factor.send_limiter.check(f"user:{user.id}")
    expires = whatsapp_factor.send_code(
        db, user, user.whatsapp_phone, "login", challenge.token_hash, challenge.expires_at,
    )
    db.commit()
    return WhatsappSentOut(expires_in=expires)


@router.post("/login/verify", response_model=AuthOut)
def verify_login(payload: LoginCodeIn, request: Request, response: Response, db: DbSession) -> AuthOut:
    factor_limiter.check(f"ip:{client_ip(request)}", limit=30)
    user, challenge = _login_factor_context(db, payload.challenge.get_secret_value())
    factor_limiter.check(f"user:{user.id}")
    code = payload.code.get_secret_value().strip()
    if payload.method == "whatsapp":
        if not user.whatsapp_phone:
            raise HTTPException(status_code=409, detail="WhatsApp verification is unavailable for this account.")
        valid = whatsapp_factor.verify_code(db, user, user.whatsapp_phone, "login", challenge.token_hash, code)
    else:
        valid = consume_factor(user, code, payload.method)
    if not valid:
        challenge.attempts += 1
        remaining = challenge.attempts < 5
        if not remaining:
            db.delete(challenge)
        db.commit()
        if not remaining:
            raise HTTPException(status_code=429, detail="Too many incorrect codes. Enter your password again.")
        raise HTTPException(status_code=401, detail="That code is incorrect or was already used. Try a fresh code.")

    db.delete(challenge)
    audit(db, "user.login", actor_id=user.id, email=user.email, role=user.role.value)
    return _start_session(db, response, user)


@router.post("/refresh", response_model=AuthOut)
def refresh(request: Request, response: Response, db: DbSession) -> AuthOut:
    raw = request.cookies.get("gr_rt")
    if not raw:
        raise HTTPException(status_code=401, detail="No browser session")
    csrf = _session_csrf(request)
    session = db.scalar(
        select(RefreshToken).where(RefreshToken.token_hash == hash_refresh(raw)).with_for_update()
    )
    now = utcnow()
    if not session or session.revoked or session.expires_at <= now:
        raise HTTPException(status_code=401, detail="Browser session ended")
    user = db.get(User, session.user_id)
    if not user or not user.is_active:
        raise HTTPException(status_code=401, detail="User unavailable")

    # A stable browser session lets multiple tabs renew access without invalidating each other.
    session.expires_at = now + timedelta(days=settings.refresh_token_days)
    db.commit()
    return _session_auth(response, user, session, raw, csrf)


@router.post("/logout", status_code=204)
def logout(request: Request, response: Response, db: DbSession) -> Response:
    raw = request.cookies.get("gr_rt")
    if raw:
        _session_csrf(request)
        session = db.scalar(
            select(RefreshToken).where(RefreshToken.token_hash == hash_refresh(raw)).with_for_update()
        )
        if session and not session.revoked:
            session.revoked = True
            audit(db, "user.logout", actor_id=session.user_id)
            db.commit()
    _clear_auth_cookies(response)
    response.status_code = 204
    return response


@router.get("/me", response_model=UserOut)
def me(user: CurrentUser) -> UserOut:
    return UserOut.model_validate(user)
