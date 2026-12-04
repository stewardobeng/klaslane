"""WebAuthn ceremonies scoped to Klaslane's public origin."""
from urllib.parse import urlsplit

from webauthn import generate_authentication_options, generate_registration_options, verify_authentication_response, verify_registration_response
from webauthn.helpers import parse_authentication_credential_json
from webauthn.helpers.exceptions import InvalidAuthenticationResponse
from webauthn.helpers.structs import (
    AuthenticatorSelectionCriteria,
    PublicKeyCredentialDescriptor,
    ResidentKeyRequirement,
    UserVerificationRequirement,
)

from .config import settings
from .models import User


def _rp_id() -> str:
    return urlsplit(settings.public_origin).hostname or ""


def registration_options(user: User):
    return generate_registration_options(
        rp_id=_rp_id(),
        rp_name="Klaslane",
        user_id=user.id.bytes,
        user_name=user.email,
        user_display_name=user.name,
        timeout=120_000,
        authenticator_selection=AuthenticatorSelectionCriteria(
            resident_key=ResidentKeyRequirement.REQUIRED,
            user_verification=UserVerificationRequirement.REQUIRED,
        ),
    )


def verify_registration(credential: dict, challenge: bytes):
    return verify_registration_response(
        credential=credential,
        expected_challenge=challenge,
        expected_rp_id=_rp_id(),
        expected_origin=settings.public_origin.rstrip("/"),
        require_user_verification=True,
    )


def authentication_options(user: User):
    return generate_authentication_options(
        rp_id=_rp_id(),
        allow_credentials=[PublicKeyCredentialDescriptor(id=user.passkey_credential_id)],
        user_verification=UserVerificationRequirement.REQUIRED,
        timeout=120_000,
    )


def verify_authentication(user: User, credential: dict, challenge: bytes) -> int:
    assertion = parse_authentication_credential_json(credential)
    if assertion.raw_id != user.passkey_credential_id:
        raise InvalidAuthenticationResponse("Credential does not belong to the account")
    handle = assertion.response.user_handle
    if handle is not None and handle != user.id.bytes:
        raise InvalidAuthenticationResponse("Credential account does not match")
    result = verify_authentication_response(
        credential=assertion,
        expected_challenge=challenge,
        expected_rp_id=_rp_id(),
        expected_origin=settings.public_origin.rstrip("/"),
        credential_public_key=user.passkey_public_key,
        credential_current_sign_count=user.passkey_sign_count or 0,
        require_user_verification=True,
    )
    return result.new_sign_count
