"""Auth endpoints: register, login, refresh, logout, profile."""
from __future__ import annotations

import secrets
from datetime import timedelta

from fastapi import APIRouter, HTTPException, Request, Response, status
from sqlalchemy import delete, select, update
from sqlalchemy.exc import IntegrityError
from webauthn.helpers import options_to_json_dict
from webauthn.helpers.exceptions import WebAuthnException

from .. import passkeys, whatsapp_factor
from ..config import settings
from ..deps import CurrentUser, DbSession, OptionalUser, audit
from ..models import InstructorAuthorization, LoginChallenge, PasskeySetup, PasswordReset, RefreshToken, SchoolMember, SmtpSettings, User, UserRole, WhatsAppCode, utcnow
from ..email_delivery import enqueue
from ..student_enrollment import ENROLLMENT_REQUIRED, enrollment_blocked, enrollment_classroom, request_enrollment
from ..schemas import ForgotPasswordIn, ResetPasswordIn, AuthOut, LoginChallengeIn, LoginChallengeOut, LoginCodeIn, LoginIn, LoginPasskeyIn, RegisterIn, UserOut, WhatsappSentOut
from ..security import (
    SlidingWindowLimiter,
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
reset_limiter = SlidingWindowLimiter(limit=12, window_seconds=600)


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


def _create_login_challenge(db: DbSession, user: User) -> LoginChallengeOut:
    now = utcnow()
    challenge = secrets.token_urlsafe(32)
    db.execute(delete(LoginChallenge).where(LoginChallenge.expires_at <= now))
    db.add(LoginChallenge(
        user_id=user.id, token_hash=hash_refresh(challenge), expires_at=now + timedelta(minutes=5),
    ))
    db.commit()
    return _login_challenge_out(user, challenge)


def _login_challenge_out(user: User, challenge: str) -> LoginChallengeOut:
    methods = []
    if user.passkey_enabled:
        methods.append("passkey")
    if user.authenticator_enabled:
        methods.append("authenticator")
    if user.whatsapp_phone:
        methods.append("whatsapp")
    if user.recovery_hashes:
        methods.append("recovery")
    return LoginChallengeOut(challenge=challenge, methods=methods, whatsapp_phone_hint=user.whatsapp_phone_hint)


@router.post("/register", response_model=AuthOut, status_code=status.HTTP_201_CREATED)
def register(payload: RegisterIn, request: Request, response: Response, db: DbSession) -> AuthOut:
    register_limiter.check(f"register:{client_ip(request)}")
    existing = db.scalar(select(User).where(User.email == payload.email.lower()))
    if existing:
        raise HTTPException(status_code=409, detail="An account with that email already exists")
    role = UserRole.instructor if payload.role == "instructor" else UserRole.student
    classroom = None
    authorization = None
    if role == UserRole.instructor:
        code = payload.instructor_code.get_secret_value().strip() if payload.instructor_code else ""
        authorization = db.scalar(select(InstructorAuthorization).where(
            InstructorAuthorization.email == payload.email.lower(),
            InstructorAuthorization.token_hash == hash_refresh(code),
        ).with_for_update())
        if not authorization or authorization.used_at or authorization.expires_at <= utcnow():
            raise HTTPException(403, "Enter a valid instructor authorization code from your school administrator.")
        authorization.used_at = utcnow()
    else:
        classroom = enrollment_classroom(db, payload.classroom_code)
    user = User(
        email=payload.email.lower(),
        name=payload.name.strip(),
        role=role,
        password_hash=hash_password(payload.password),
        classroom_enrollment_deadline=utcnow() + timedelta(days=30) if classroom else None,
    )
    db.add(user)
    try:
        db.flush()
        if classroom:
            request_enrollment(db, user, classroom, allow_school_request=True)
        if authorization:
            db.add(SchoolMember(school_id=authorization.school_id, user_id=user.id, role="member"))
            audit(db, "school.instructor_registered", actor_id=user.id, school_id=str(authorization.school_id))
    except IntegrityError:
        db.rollback()
        raise HTTPException(409, "An account with that email already exists") from None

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
    if user.passkey_enabled and " ".join((payload.name or "").split()).casefold() != " ".join(user.name.split()).casefold():
        raise HTTPException(400, "Enter the name shown on your Klaslane profile to sign in with your passkey.")
    if enrollment_blocked(db, user):
        if payload.classroom_code:
            classroom = enrollment_classroom(db, payload.classroom_code)
            request_enrollment(db, user, classroom)
            db.commit()
            raise HTTPException(403, "Classroom approval required. Your instructor can review your enrollment request.")
        raise HTTPException(403, ENROLLMENT_REQUIRED)
    if user.two_factor_enabled:
        return _create_login_challenge(db, user)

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
    if enrollment_blocked(db, user):
        raise HTTPException(403, ENROLLMENT_REQUIRED)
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
        _reject_login_factor(db, challenge, "That code is incorrect or was already used. Try a fresh code.")
    return _complete_login_factor(db, response, user, challenge)


def _reject_login_factor(db: DbSession, challenge: LoginChallenge, message: str) -> None:
    challenge.attempts += 1
    exhausted = challenge.attempts >= 5
    if exhausted:
        db.delete(challenge)
    db.commit()
    if exhausted:
        raise HTTPException(429, "Too many verification attempts. Enter your password again.")
    raise HTTPException(401, message)


def _complete_login_factor(db: DbSession, response: Response, user: User, challenge: LoginChallenge) -> AuthOut:
    db.delete(challenge)
    audit(db, "user.login", actor_id=user.id, email=user.email, role=user.role.value)
    return _start_session(db, response, user)


@router.post("/login/passkey/options")
def login_passkey_options(payload: LoginChallengeIn, request: Request, db: DbSession):
    factor_limiter.check(f"passkey-options:{client_ip(request)}", limit=30)
    user, challenge = _login_factor_context(db, payload.challenge.get_secret_value())
    if not user.passkey_enabled:
        raise HTTPException(409, "Passkey verification is unavailable for this account.")
    options = passkeys.authentication_options(user)
    challenge.passkey_challenge = options.challenge
    db.commit()
    return options_to_json_dict(options)


@router.post("/login/passkey/verify", response_model=AuthOut)
def login_passkey_verify(payload: LoginPasskeyIn, request: Request, response: Response, db: DbSession) -> AuthOut:
    factor_limiter.check(f"ip:{client_ip(request)}", limit=30)
    user, challenge = _login_factor_context(db, payload.challenge.get_secret_value())
    factor_limiter.check(f"user:{user.id}")
    expected = challenge.passkey_challenge
    if not user.passkey_enabled or expected is None:
        raise HTTPException(409, "Start passkey verification again.")
    challenge.passkey_challenge = None
    try:
        user.passkey_sign_count = passkeys.verify_authentication(user, payload.credential, expected)
    except (WebAuthnException, ValueError, TypeError, KeyError):
        _reject_login_factor(db, challenge, "The passkey could not be verified. Try again or choose another method.")
    return _complete_login_factor(db, response, user, challenge)


def _refresh_session(db: DbSession, raw: str, *, lock: bool = False) -> tuple[RefreshToken, User]:
    query = select(RefreshToken).where(RefreshToken.token_hash == hash_refresh(raw))
    session = db.scalar(query.with_for_update() if lock else query)
    if not session or session.revoked or session.expires_at <= utcnow():
        raise HTTPException(status_code=401, detail="Browser session ended")
    user = db.get(User, session.user_id)
    if not user or not user.is_active:
        raise HTTPException(status_code=401, detail="User unavailable")

    if enrollment_blocked(db, user):
        raise HTTPException(401, ENROLLMENT_REQUIRED)
    return session, user


@router.head("/browser-session", status_code=204)
def browser_session(request: Request, user: OptionalUser, db: DbSession):
    if not user:
        raw = request.cookies.get("gr_rt")
        if not raw or not request.cookies.get("gr_csrf"):
            raise HTTPException(status_code=401, detail="No browser session")
        _refresh_session(db, raw)
    return Response(status_code=204)


@router.post("/refresh", response_model=AuthOut)
def refresh(request: Request, response: Response, db: DbSession) -> AuthOut:
    raw = request.cookies.get("gr_rt")
    if not raw:
        raise HTTPException(status_code=401, detail="No browser session")
    csrf = _session_csrf(request)
    session, user = _refresh_session(db, raw, lock=True)

    # A stable browser session lets multiple tabs renew access without invalidating each other.
    session.expires_at = utcnow() + timedelta(days=settings.refresh_token_days)
    db.commit()
    return _session_auth(response, user, session, raw, csrf)


@router.post("/forgot-password", status_code=204)
def forgot_password(payload: ForgotPasswordIn, request: Request, db: DbSession):
    email = payload.email.lower()
    reset_limiter.check(f"forgot-ip:{client_ip(request)}")
    reset_limiter.check(f"forgot-email:{email}", limit=3)
    user = db.scalar(select(User).where(User.email == email).with_for_update())
    if user and user.is_active and db.get(SmtpSettings, 1):
        now = utcnow()
        existing = db.get(PasswordReset, user.id)
        if existing and existing.expires_at > now + timedelta(minutes=29):
            return Response(status_code=204)
        raw = secrets.token_urlsafe(32)
        expires = now + timedelta(minutes=30)
        if existing:
            existing.token_hash = hash_refresh(raw)
            existing.expires_at = expires
        else:
            db.add(PasswordReset(user_id=user.id, token_hash=hash_refresh(raw), expires_at=expires))
        url = f"{settings.public_origin.rstrip('/')}/reset-password#token={raw}"
        enqueue(db, f"reset:{hash_refresh(raw)}", user.email, "Reset your Klaslane password",
                f"Reset your password using this link. It expires in 30 minutes.\n\n{url}\n\nIf you did not request a reset, you can ignore this email.",
                expires)
        db.commit()
    return Response(status_code=204)


@router.post("/reset-password", status_code=204)
def reset_password(payload: ResetPasswordIn, request: Request, response: Response, db: DbSession):
    reset_limiter.check(f"reset-ip:{client_ip(request)}")
    digest = hash_refresh(payload.token.get_secret_value())
    user_id = db.scalar(select(PasswordReset.user_id).where(PasswordReset.token_hash == digest))
    user = db.get(User, user_id, with_for_update=True) if user_id else None
    reset = db.get(PasswordReset, user_id, populate_existing=True) if user else None
    if not reset or not user.is_active or reset.token_hash != digest or reset.expires_at <= utcnow():
        raise HTTPException(400, "This password reset link is invalid or has expired.")
    user.password_hash = hash_password(payload.password.get_secret_value())
    db.delete(reset)
    db.execute(update(RefreshToken).where(RefreshToken.user_id == user.id).values(revoked=True))
    db.execute(delete(LoginChallenge).where(LoginChallenge.user_id == user.id))
    db.execute(delete(WhatsAppCode).where(WhatsAppCode.user_id == user.id))
    db.execute(delete(PasskeySetup).where(PasskeySetup.user_id == user.id))
    user.totp_pending = None
    user.totp_pending_until = None
    audit(db, "user.password_reset", actor_id=user.id)
    db.commit()
    _clear_auth_cookies(response)
    response.status_code = 204
    return response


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
