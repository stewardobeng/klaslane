"""Authenticator codes and single-use recovery codes."""
from __future__ import annotations

import base64
import hashlib
import hmac
import os
import re
import secrets
from functools import lru_cache
from io import BytesIO
from pathlib import Path
from tempfile import NamedTemporaryFile

import pyotp
import qrcode
from cryptography.fernet import Fernet

from .config import settings
from .models import User, utcnow

ISSUER = "Chalkline"


@lru_cache
def _cipher() -> Fernet:
    # Keep the key in the private uploads volume so rotating session signing keys
    # or replacing the API container does not affect authenticator enrolment.
    path = Path(settings.uploads_dir) / ".authenticator-key"
    if not path.exists():
        with NamedTemporaryFile(dir=path.parent, prefix=".authenticator-key-") as temporary:
            temporary.write(Fernet.generate_key())
            temporary.flush()
            os.fsync(temporary.fileno())
            try:
                os.link(temporary.name, path)
            except FileExistsError:
                pass
    return Fernet(path.read_bytes())


def encrypt_secret(secret: str) -> str:
    return _cipher().encrypt(secret.encode()).decode()


def decrypt_secret(secret: str) -> str:
    return _cipher().decrypt(secret.encode()).decode()


def new_authenticator(email: str) -> tuple[str, str]:
    secret = pyotp.random_base32()
    uri = pyotp.TOTP(secret).provisioning_uri(name=email, issuer_name=ISSUER)
    output = BytesIO()
    qrcode.make(uri).save(output, format="PNG")
    return secret, "data:image/png;base64," + base64.b64encode(output.getvalue()).decode()


def matching_step(secret: str, value: str, last_step: int | None = None) -> int | None:
    code = value.strip()
    if not re.fullmatch(r"[0-9]{6}", code):
        return None
    totp = pyotp.TOTP(secret)
    now_step = int(utcnow().timestamp()) // totp.interval
    for step in (now_step + 1, now_step, now_step - 1):
        if (last_step is None or step > last_step) and hmac.compare_digest(
            totp.at(step * totp.interval), code
        ):
            return step
    return None


def _recovery_hash(code: str) -> str:
    return hashlib.sha256(("chalkline-recovery-v1:" + code).encode()).hexdigest()


def issue_recovery_codes(user: User) -> list[str]:
    raw = [secrets.token_hex(10).upper() for _ in range(10)]
    user.recovery_hashes = [_recovery_hash(code) for code in raw]
    return ["-".join(code[i : i + 5] for i in range(0, len(code), 5)) for code in raw]


def consume_factor(user: User, code: str, method: str | None = None) -> bool:
    """The caller holds the account row lock and commits consumption with the action."""
    if not user.two_factor_enabled:
        return False
    if method != "recovery" and re.fullmatch(r"[0-9]{6}", code.strip()):
        if not user.totp_secret:
            return False
        step = matching_step(decrypt_secret(user.totp_secret), code, user.totp_last_step)
        if step is None:
            return False
        user.totp_last_step = step
        return True
    if method == "authenticator":
        return False
    normalized = re.sub(r"[-\s]", "", code).upper()
    if not re.fullmatch(r"[0-9A-F]{20}", normalized):
        return False
    digest = _recovery_hash(normalized)
    previous = user.recovery_hashes or []
    remaining = [value for value in previous if not hmac.compare_digest(value, digest)]
    if len(remaining) == len(previous):
        return False
    user.recovery_hashes = remaining
    return True
