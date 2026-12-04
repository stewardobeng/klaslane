"""Private account profile and security settings."""
from __future__ import annotations

import logging
import uuid
from datetime import timedelta
from pathlib import Path

from fastapi import APIRouter, HTTPException, Request, Response, UploadFile
from sqlalchemy import delete, update
from sqlalchemy.exc import IntegrityError
from webauthn.helpers import options_to_json_dict
from webauthn.helpers.exceptions import WebAuthnException

from .. import passkeys, whatsapp_factor
from ..avatars import avatar_path, avatar_response, normalize_avatar
from ..deps import CurrentUser, DbSession, audit, request_session_id
from ..models import LoginChallenge, PasskeySetup, RefreshToken, User, UserRole, WhatsAppCode, utcnow
from ..schemas import (
    ChangePasswordIn,
    AuthenticatorSetupIn,
    ManageTwoFactorIn,
    PasskeyResponseIn,
    RecoveryCodesOut,
    TwoFactorCodeIn,
    TwoFactorSetupOut,
    UpdateProfileIn,
    UserOut,
    WhatsappConfirmIn,
    WhatsappSentOut,
    WhatsappSetupIn,
)
from ..security import account_security_limiter, client_ip, hash_password, verify_password
from ..two_factor import consume_factor, decrypt_secret, encrypt_secret, issue_recovery_codes, matching_step, new_authenticator

router = APIRouter(prefix="/auth", tags=["profile"])
log = logging.getLogger("gradroom.profile")


def _lock_account(db: DbSession, user: User, request: Request) -> tuple[User, uuid.UUID]:
    current = db.get(User, user.id, with_for_update=True, populate_existing=True)
    session_id = request_session_id(request)
    session = db.get(RefreshToken, session_id, populate_existing=True)
    if (not current or not current.is_active or not session or session.user_id != current.id
            or session.revoked or session.expires_at <= utcnow()):
        raise HTTPException(status_code=401, detail="Session ended")
    return current, session_id


def _revoke_other_sessions(db: DbSession, user: User, session_id: uuid.UUID) -> None:
    db.execute(update(RefreshToken).where(
        RefreshToken.user_id == user.id, RefreshToken.id != session_id, RefreshToken.revoked.is_(False),
    ).values(revoked=True))
    db.execute(delete(LoginChallenge).where(LoginChallenge.user_id == user.id))
    db.flush()
    db.execute(delete(WhatsAppCode).where(WhatsAppCode.user_id == user.id))
    db.execute(delete(PasskeySetup).where(PasskeySetup.user_id == user.id))


def _check_password(user: User, password: str) -> None:
    account_security_limiter.check(str(user.id))
    if not verify_password(password, user.password_hash):
        raise HTTPException(status_code=400, detail="Your current password is incorrect.")


def _check_factor(user: User, code: str) -> None:
    if not consume_factor(user, code):
        raise HTTPException(status_code=400, detail="That code is incorrect or was already used. Try a fresh code.")


def _remove_obsolete(path: Path | None) -> None:
    if path:
        try:
            path.unlink(missing_ok=True)
        except OSError:
            log.warning("Could not remove an obsolete profile photo")


@router.patch("/me", response_model=UserOut)
def update_me(payload: UpdateProfileIn, user: CurrentUser, request: Request, db: DbSession) -> UserOut:
    if payload.name is not None:
        user, _ = _lock_account(db, user, request)
        user.name = payload.name
        db.commit()
    return UserOut.model_validate(user)


@router.post("/me/avatar", response_model=UserOut)
def upload_avatar(photo: UploadFile, user: CurrentUser, request: Request, db: DbSession) -> UserOut:
    normalized = normalize_avatar(photo)
    user, _ = _lock_account(db, user, request)
    previous = avatar_path(user.id, user.avatar_key) if user.avatar_key else None
    version = uuid.uuid4()
    path = avatar_path(user.id, version)
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(normalized)
        user.avatar_key = version
        db.commit()
    except Exception:
        _remove_obsolete(path)
        raise
    _remove_obsolete(previous)
    return UserOut.model_validate(user)


@router.delete("/me/avatar", response_model=UserOut)
def remove_avatar(user: CurrentUser, request: Request, db: DbSession) -> UserOut:
    user, _ = _lock_account(db, user, request)
    if user.avatar_key:
        previous = avatar_path(user.id, user.avatar_key)
        user.avatar_key = None
        db.commit()
        _remove_obsolete(previous)
    return UserOut.model_validate(user)


@router.get("/avatars/{account_id}/{version}", response_class=Response)
def show_avatar(account_id: uuid.UUID, version: uuid.UUID, user: CurrentUser, db: DbSession) -> Response:
    if user.id != account_id and user.role != UserRole.admin:
        raise HTTPException(status_code=404, detail="Photo not found.")
    account = user if user.id == account_id else db.get(User, account_id)
    if not account or account.avatar_key != version:
        raise HTTPException(status_code=404, detail="Photo not found.")
    return avatar_response(account_id, version)


@router.post("/me/password", status_code=204)
def change_password(payload: ChangePasswordIn, user: CurrentUser, request: Request, db: DbSession) -> Response:
    user, session_id = _lock_account(db, user, request)
    _check_password(user, payload.current_password.get_secret_value())
    password = payload.new_password.get_secret_value()
    if password == payload.current_password.get_secret_value():
        raise HTTPException(status_code=400, detail="Choose a different password.")
    if user.two_factor_enabled:
        if not payload.code:
            raise HTTPException(status_code=400, detail="Enter an authenticator or recovery code.")
        _check_factor(user, payload.code.get_secret_value())
    user.password_hash = hash_password(password)
    user.totp_pending = None
    user.totp_pending_until = None
    _revoke_other_sessions(db, user, session_id)
    audit(db, "user.password.changed", actor_id=user.id)
    db.commit()
    return Response(status_code=204)


@router.post("/me/two-factor/setup", response_model=TwoFactorSetupOut)
def setup_factor(payload: AuthenticatorSetupIn, user: CurrentUser, request: Request, db: DbSession) -> TwoFactorSetupOut:
    user, _ = _lock_account(db, user, request)
    _check_password(user, payload.current_password.get_secret_value())
    if user.totp_secret:
        raise HTTPException(status_code=409, detail="Authenticator verification is already enabled.")
    if user.two_factor_enabled:
        if not payload.code:
            raise HTTPException(status_code=400, detail="Enter a recovery code to add an authenticator.")
        _check_factor(user, payload.code.get_secret_value())
    secret, qr_image = new_authenticator(user.email)
    expires = utcnow() + timedelta(minutes=10)
    user.totp_pending = encrypt_secret(secret)
    user.totp_pending_until = expires
    db.commit()
    return TwoFactorSetupOut(secret=secret, qr_image=qr_image, expires_at=expires)


@router.post("/me/two-factor/enable", response_model=RecoveryCodesOut)
def enable_factor(payload: TwoFactorCodeIn, user: CurrentUser, request: Request, db: DbSession) -> RecoveryCodesOut:
    user, session_id = _lock_account(db, user, request)
    account_security_limiter.check(str(user.id))
    if user.totp_secret:
        raise HTTPException(status_code=409, detail="Two-factor authentication is already enabled.")
    if not user.totp_pending or not user.totp_pending_until or user.totp_pending_until <= utcnow():
        raise HTTPException(status_code=410, detail="Setup expired. Start authenticator setup again.")
    step = matching_step(decrypt_secret(user.totp_pending), payload.code.get_secret_value())
    if step is None:
        raise HTTPException(status_code=400, detail="That code does not match. Check your authenticator and try again.")
    user.totp_secret = user.totp_pending
    user.totp_pending = None
    user.totp_pending_until = None
    user.totp_last_step = step
    codes = issue_recovery_codes(user) if not (user.whatsapp_phone or user.passkey_enabled) else []
    _revoke_other_sessions(db, user, session_id)
    audit(db, "user.two_factor.enabled", actor_id=user.id)
    db.commit()
    return RecoveryCodesOut(user=UserOut.model_validate(user), recovery_codes=codes)


@router.post("/me/two-factor/disable", response_model=UserOut)
def disable_factor(payload: ManageTwoFactorIn, user: CurrentUser, request: Request, db: DbSession) -> UserOut:
    user, session_id = _lock_account(db, user, request)
    _check_password(user, payload.current_password.get_secret_value())
    if not user.totp_secret:
        raise HTTPException(status_code=409, detail="Two-factor authentication is already off.")
    _check_factor(user, payload.code.get_secret_value())
    user.totp_secret = None
    user.totp_last_step = None
    if not user.two_factor_enabled:
        user.recovery_hashes = None
    _revoke_other_sessions(db, user, session_id)
    audit(db, "user.two_factor.disabled", actor_id=user.id)
    db.commit()
    return UserOut.model_validate(user)


@router.post("/me/two-factor/recovery-codes", response_model=RecoveryCodesOut)
def replace_codes(payload: ManageTwoFactorIn, user: CurrentUser, request: Request, db: DbSession) -> RecoveryCodesOut:
    user, _ = _lock_account(db, user, request)
    _check_password(user, payload.current_password.get_secret_value())
    if not user.two_factor_enabled:
        raise HTTPException(status_code=409, detail="Enable two-factor authentication first.")
    _check_factor(user, payload.code.get_secret_value())
    codes = issue_recovery_codes(user)
    audit(db, "user.two_factor.recovery_codes_replaced", actor_id=user.id)
    db.commit()
    return RecoveryCodesOut(user=UserOut.model_validate(user), recovery_codes=codes)



@router.post("/me/two-factor/whatsapp/send", response_model=WhatsappSentOut)
def send_whatsapp_setup(payload: WhatsappSetupIn, user: CurrentUser, request: Request, db: DbSession) -> WhatsappSentOut:
    whatsapp_factor.send_limiter.check(f"ip:{client_ip(request)}", limit=12)
    user, session_id = _lock_account(db, user, request)
    _check_password(user, payload.current_password.get_secret_value())
    whatsapp_factor.send_limiter.check(f"user:{user.id}")
    if user.whatsapp_phone:
        raise HTTPException(status_code=409, detail="Remove the current WhatsApp number before adding another.")
    if user.two_factor_enabled:
        if not payload.code:
            raise HTTPException(status_code=400, detail="Enter an authenticator or recovery code.")
        _check_factor(user, payload.code.get_secret_value())
    phone = whatsapp_factor.normalize_phone(payload.phone)
    expires = whatsapp_factor.send_code(db, user, phone, "enrollment", str(session_id))
    db.commit()
    return WhatsappSentOut(expires_in=expires)


@router.post("/me/two-factor/whatsapp/enable", response_model=RecoveryCodesOut)
def enable_whatsapp(payload: WhatsappConfirmIn, user: CurrentUser, request: Request, db: DbSession) -> RecoveryCodesOut:
    user, session_id = _lock_account(db, user, request)
    account_security_limiter.check(str(user.id))
    if user.whatsapp_phone:
        raise HTTPException(status_code=409, detail="WhatsApp verification is already enabled.")
    phone = whatsapp_factor.normalize_phone(payload.phone)
    if not whatsapp_factor.verify_code(db, user, phone, "enrollment", str(session_id), payload.code.get_secret_value()):
        db.commit()
        raise HTTPException(status_code=400, detail="That WhatsApp code is incorrect or was already used.")
    codes = issue_recovery_codes(user) if not user.two_factor_enabled else []
    user.whatsapp_phone = phone
    user.totp_pending = None
    user.totp_pending_until = None
    _revoke_other_sessions(db, user, session_id)
    audit(db, "user.whatsapp.enabled", actor_id=user.id)
    db.commit()
    return RecoveryCodesOut(user=UserOut.model_validate(user), recovery_codes=codes)


@router.post("/me/two-factor/whatsapp/disable", response_model=UserOut)
def disable_whatsapp(payload: ManageTwoFactorIn, user: CurrentUser, request: Request, db: DbSession) -> UserOut:
    user, session_id = _lock_account(db, user, request)
    _check_password(user, payload.current_password.get_secret_value())
    if not user.whatsapp_phone:
        raise HTTPException(status_code=409, detail="WhatsApp verification is already off.")
    _check_factor(user, payload.code.get_secret_value())
    user.whatsapp_phone = None
    if not user.two_factor_enabled:
        user.recovery_hashes = None
    _revoke_other_sessions(db, user, session_id)
    audit(db, "user.whatsapp.disabled", actor_id=user.id)
    db.commit()
    return UserOut.model_validate(user)


@router.post("/me/two-factor/passkey/options")
def setup_passkey(payload: AuthenticatorSetupIn, user: CurrentUser, request: Request, db: DbSession):
    user, session_id = _lock_account(db, user, request)
    _check_password(user, payload.current_password.get_secret_value())
    if user.passkey_enabled:
        raise HTTPException(409, "Remove your current passkey before adding a new one.")
    if user.two_factor_enabled:
        if not payload.code:
            raise HTTPException(400, "Enter an authenticator or recovery code.")
        _check_factor(user, payload.code.get_secret_value())
    options = passkeys.registration_options(user)
    db.merge(PasskeySetup(
        user_id=user.id, session_id=session_id, challenge=options.challenge,
        expires_at=utcnow() + timedelta(minutes=5),
    ))
    db.commit()
    return options_to_json_dict(options)


@router.post("/me/two-factor/passkey/enable", response_model=RecoveryCodesOut)
def enable_passkey(payload: PasskeyResponseIn, user: CurrentUser, request: Request, db: DbSession) -> RecoveryCodesOut:
    user, session_id = _lock_account(db, user, request)
    account_security_limiter.check(str(user.id))
    setup = db.get(PasskeySetup, user.id)
    if user.passkey_enabled or not setup or setup.session_id != session_id or setup.expires_at <= utcnow():
        raise HTTPException(409, "Start passkey setup again.")
    try:
        credential = passkeys.verify_registration(payload.credential, setup.challenge)
    except (WebAuthnException, ValueError, TypeError, KeyError):
        db.delete(setup)
        db.commit()
        raise HTTPException(400, "The passkey could not be verified. Start setup again.") from None
    codes = issue_recovery_codes(user) if not user.two_factor_enabled else []
    user.passkey_credential_id = credential.credential_id
    user.passkey_public_key = credential.credential_public_key
    user.passkey_sign_count = credential.sign_count
    user.totp_pending = None
    user.totp_pending_until = None
    try:
        _revoke_other_sessions(db, user, session_id)
        audit(db, "user.passkey.enabled", actor_id=user.id)
        db.commit()
    except IntegrityError:
        db.rollback()
        raise HTTPException(409, "This passkey could not be added. Start setup again with a new passkey.") from None
    return RecoveryCodesOut(user=UserOut.model_validate(user), recovery_codes=codes)


@router.post("/me/two-factor/passkey/disable", response_model=UserOut)
def disable_passkey(payload: ManageTwoFactorIn, user: CurrentUser, request: Request, db: DbSession) -> UserOut:
    user, session_id = _lock_account(db, user, request)
    _check_password(user, payload.current_password.get_secret_value())
    if not user.passkey_enabled:
        raise HTTPException(409, "Passkey verification is already off.")
    _check_factor(user, payload.code.get_secret_value())
    user.passkey_credential_id = None
    user.passkey_public_key = None
    user.passkey_sign_count = None
    if not user.two_factor_enabled:
        user.recovery_hashes = None
    _revoke_other_sessions(db, user, session_id)
    audit(db, "user.passkey.disabled", actor_id=user.id)
    db.commit()
    return UserOut.model_validate(user)
