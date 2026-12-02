"""School-managed OIDC with explicit account linking and existing second factors."""
import base64
import hashlib
import json
import re
import secrets
import uuid
from datetime import timedelta
from typing import Literal
from urllib.parse import urlencode
from urllib.error import URLError
from urllib.request import Request as OutboundRequest, urlopen

import jwt
from fastapi import APIRouter, HTTPException, Request, Response
from fastapi.responses import RedirectResponse
from pydantic import BaseModel, Field, SecretStr
from sqlalchemy import select, update
from sqlalchemy.exc import IntegrityError

from ..config import settings
from ..deps import CurrentUser, DbSession, OptionalUser, audit
from ..models import LoginChallenge, School, SchoolMember, User, UserRole, utcnow
from ..schemas import LoginChallengeOut
from ..security import SlidingWindowLimiter, client_ip, constant_time_eq, hash_refresh
from ..student_enrollment import enrollment_blocked
from ..two_factor import decrypt_secret, encrypt_secret
from .auth import _create_login_challenge, _start_session
from .schools import school_access, school_out

router = APIRouter(tags=["school single sign-on"])
SSO_PATH = "/api/v1/auth/sso"
SSO_ROUTE = "/auth/sso"
STATE_COOKIE = "gr_school_oidc"
FACTOR_COOKIE = "gr_school_factor"
sso_limiter = SlidingWindowLimiter(limit=20, window_seconds=300)


class SsoSettings(BaseModel):
    provider: Literal["google", "microsoft"] | None
    directory: str = Field(default="", max_length=253)
    client_id: str = Field(default="", max_length=260)
    client_secret: SecretStr | None = None


@router.put("/schools/{school_id}/sso")
def configure(school_id: uuid.UUID, payload: SsoSettings, user: CurrentUser, db: DbSession):
    school, _ = school_access(db, user, school_id, manage=True)
    directory = payload.directory.lower().strip()
    if payload.provider == "microsoft":
        try:
            directory = str(uuid.UUID(directory))
        except ValueError:
            raise HTTPException(422, "Enter the Microsoft Entra tenant ID") from None
    if payload.provider == "google" and not re.fullmatch(r"[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?\.[a-z]{2,63}", directory):
        raise HTTPException(422, "Enter the Google Workspace domain")
    client_id = payload.client_id.strip()
    secret = payload.client_secret.get_secret_value() if payload.client_secret else ""
    changed = (school.sso_provider, school.sso_directory, school.sso_client_id) != (payload.provider, directory, client_id)
    if payload.provider and (not client_id or (not secret and (changed or not school.sso_secret))):
        raise HTTPException(422, "Enter the client ID and client secret")
    if len(secret) > 1024:
        raise HTTPException(422, "Client secret is too long")
    if changed:
        db.execute(update(SchoolMember).where(SchoolMember.school_id == school.id).values(sso_subject=None))
    school.sso_provider = payload.provider
    school.sso_directory = directory if payload.provider else None
    school.sso_client_id = client_id if payload.provider else None
    school.sso_secret = (encrypt_secret(secret) if secret else school.sso_secret) if payload.provider else None
    audit(db, "school.sso_configured", actor_id=user.id, school_id=str(school.id), provider=payload.provider)
    db.commit()
    return school_out(school, True)


def endpoints(school: School) -> tuple[str, str, str, str]:
    if school.sso_provider == "google":
        return (
            "https://accounts.google.com/o/oauth2/v2/auth", "https://oauth2.googleapis.com/token",
            "https://www.googleapis.com/oauth2/v3/certs", "https://accounts.google.com",
        )
    issuer = f"https://login.microsoftonline.com/{school.sso_directory}"
    return (
        issuer + "/oauth2/v2.0/authorize", issuer + "/oauth2/v2.0/token",
        issuer + "/discovery/v2.0/keys", issuer + "/v2.0",
    )


def callback_url() -> str:
    return settings.public_origin.rstrip("/") + SSO_PATH + "/callback"


def begin(school: School, response: Response, link_user: User | None = None) -> str:
    verifier = secrets.token_urlsafe(48)
    challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).decode().rstrip("=")
    state, nonce = secrets.token_urlsafe(32), secrets.token_urlsafe(32)
    cookie = jwt.encode({
        "typ": "school_oidc", "school": str(school.id), "provider": school.sso_provider,
        "client": school.sso_client_id, "directory": school.sso_directory, "state": state,
        "nonce": nonce, "verifier": verifier, "link_user": str(link_user.id) if link_user else None,
        "exp": utcnow() + timedelta(minutes=8),
    }, settings.jwt_secret, algorithm=settings.jwt_algorithm)
    response.set_cookie(STATE_COOKIE, cookie, max_age=480, path=SSO_PATH, httponly=True,
                        secure=settings.cookie_secure, samesite="lax")
    response.headers["Cache-Control"] = "no-store"
    authorize, _, _, _ = endpoints(school)
    values = {
        "client_id": school.sso_client_id, "response_type": "code", "redirect_uri": callback_url(),
        "scope": "openid profile email", "state": state, "nonce": nonce, "code_challenge": challenge,
        "code_challenge_method": "S256", "prompt": "select_account",
    }
    if school.sso_provider == "google":
        values["hd"] = school.sso_directory
    return authorize + "?" + urlencode(values)


@router.get(SSO_ROUTE + "/start")
def sso_start(school: str, request: Request, db: DbSession):
    sso_limiter.check(f"start:{client_ip(request)}")
    config = db.scalar(select(School).where(School.slug == school.strip().lower()))
    if not config or not config.sso_provider:
        return RedirectResponse("/login?sso=unavailable", status_code=303)
    response = RedirectResponse("/login", status_code=303)
    response.headers["Location"] = begin(config, response)
    return response


@router.post("/schools/{school_id}/sso/link")
def link_account(school_id: uuid.UUID, user: CurrentUser, db: DbSession, response: Response):
    school, _ = school_access(db, user, school_id)
    member = db.get(SchoolMember, (school.id, user.id))
    if not member or not school.sso_provider or member.sso_subject or user.role == UserRole.admin:
        raise HTTPException(409, "School sign-in cannot be linked for this account")
    return {"url": begin(school, response, user)}


def verified_subject(school: School, claims: dict) -> str:
    if school.sso_provider == "google":
        if claims.get("hd") != school.sso_directory or claims.get("email_verified") is not True:
            raise ValueError("Wrong Google Workspace")
        subject = claims["sub"]
    else:
        if claims.get("tid") != school.sso_directory:
            raise ValueError("Wrong Microsoft tenant")
        subject = str(uuid.UUID(claims["oid"]))
    if not isinstance(subject, str) or not 1 <= len(subject) <= 255:
        raise ValueError("Invalid subject")
    return subject


def exchange_code(school: School, flow: dict, code: str) -> dict:
    _, token_url, jwks, issuer = endpoints(school)
    body = urlencode({
        "grant_type": "authorization_code", "code": code, "client_id": school.sso_client_id,
        "client_secret": decrypt_secret(school.sso_secret), "redirect_uri": callback_url(),
        "code_verifier": flow["verifier"],
    }).encode()
    with urlopen(OutboundRequest(token_url, data=body), timeout=8) as response:
        token = json.load(response)["id_token"]
    key = jwt.PyJWKClient(jwks, timeout=8).get_signing_key_from_jwt(token)
    claims = jwt.decode(token, key.key, algorithms=["RS256"], audience=school.sso_client_id, issuer=issuer,
                        options={"require": ["exp", "iat", "iss", "aud", "sub", "nonce"]})
    if claims["nonce"] != flow["nonce"] or claims.get("azp", school.sso_client_id) != school.sso_client_id:
        raise ValueError("Invalid authorization response")
    return claims


@router.get(SSO_ROUTE + "/callback")
def finish(request: Request, user: OptionalUser, db: DbSession, state: str = "", code: str = ""):
    sso_limiter.check(f"finish:{client_ip(request)}")
    response = RedirectResponse("/login?sso=failed", status_code=303)
    response.delete_cookie(STATE_COOKIE, path=SSO_PATH, secure=settings.cookie_secure, httponly=True, samesite="lax")
    response.headers["Cache-Control"] = "no-store"
    response.headers["Referrer-Policy"] = "no-referrer"
    try:
        flow = jwt.decode(request.cookies.get(STATE_COOKIE, ""), settings.jwt_secret,
                          algorithms=[settings.jwt_algorithm], options={"require": ["exp"]})
        if not code or flow["typ"] != "school_oidc" or not constant_time_eq(state, flow["state"]):
            return response
        school = db.get(School, uuid.UUID(flow["school"]))
        if not school or not school.sso_provider or (
            school.sso_provider, school.sso_client_id, school.sso_directory,
        ) != (flow["provider"], flow["client"], flow["directory"]):
            return response
        if flow["link_user"] and (not user or flow["link_user"] != str(user.id)):
            return response
        claims = exchange_code(school, flow, code)
        subject = verified_subject(school, claims)
        if flow["link_user"]:
            member = db.get(SchoolMember, (school.id, user.id), with_for_update=True)
            if not member or member.sso_subject:
                return response
            member.sso_subject = subject
            audit(db, "school.sso_linked", actor_id=user.id, school_id=str(school.id))
            db.commit()
            response.headers["Location"] = "/dashboard?view=schools"
            return response
        account = db.scalar(select(User).join(SchoolMember).where(
            SchoolMember.school_id == school.id, SchoolMember.sso_subject == subject,
        ))
        if not account or account.role == UserRole.admin or not account.is_active or enrollment_blocked(db, account):
            return response
        if account.two_factor_enabled:
            challenge = _create_login_challenge(db, account)
            response.set_cookie(FACTOR_COOKIE, challenge.challenge, max_age=300, path=SSO_PATH,
                                httponly=True, secure=settings.cookie_secure, samesite="lax")
            response.headers["Location"] = "/login?sso=verify"
        else:
            audit(db, "school.sso_login", actor_id=account.id, school_id=str(school.id))
            _start_session(db, response, account)
            response.headers["Location"] = "/dashboard?view=schools"
    except (jwt.PyJWTError, URLError, TimeoutError, ValueError, KeyError, TypeError, IntegrityError):
        db.rollback()
    return response


@router.get(SSO_ROUTE + "/factor", response_model=LoginChallengeOut)
def factor(request: Request, response: Response, db: DbSession):
    raw = request.cookies.get(FACTOR_COOKIE, "")
    challenge = db.get(LoginChallenge, hash_refresh(raw)) if raw else None
    user = db.get(User, challenge.user_id) if challenge and challenge.expires_at > utcnow() else None
    if not user or not user.is_active or not user.two_factor_enabled:
        raise HTTPException(410, "Start school sign-in again")
    response.headers["Cache-Control"] = "no-store"
    methods = [name for name, enabled in (
        ("authenticator", user.authenticator_enabled),
        ("whatsapp", user.whatsapp_phone),
        ("recovery", user.recovery_hashes),
    ) if enabled]
    return LoginChallengeOut(challenge=raw, methods=methods, whatsapp_phone_hint=user.whatsapp_phone_hint)
