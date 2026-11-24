"""WhatsApp verification for a locally bound account/security challenge."""
from __future__ import annotations

import json
import re
from datetime import datetime, timedelta
from urllib.error import HTTPError, URLError
from urllib.request import HTTPRedirectHandler, Request, build_opener

from fastapi import HTTPException
from sqlalchemy import select, text
from sqlalchemy.orm import Session

from .config import settings
from .models import User, WhatsAppCode, utcnow
from .security import SlidingWindowLimiter

send_limiter = SlidingWindowLimiter(limit=5, window_seconds=600)


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, request, fp, code, message, headers, newurl):
        return None


def normalize_phone(value: str) -> str:
    phone = re.sub(r"[ ()-]", "", value.strip())
    if not re.fullmatch(r"\+[1-9][0-9]{7,14}", phone):
        raise HTTPException(status_code=422, detail="Enter an international phone number such as +233245911820.")
    return phone


def _call(action: str, body: dict) -> tuple[int, dict]:
    base = settings.whatsapp_webhook_base.rstrip("/")
    if not base.startswith("https://"):
        raise HTTPException(status_code=503, detail="WhatsApp verification is unavailable.")
    headers = {"Content-Type": "application/json", "Accept": "application/json"}
    if settings.whatsapp_webhook_token:
        headers["Authorization"] = f"Bearer {settings.whatsapp_webhook_token}"
    request = Request(f"{base}/wa-2fa-{action}", data=json.dumps(body).encode(), headers=headers, method="POST")
    try:
        try:
            response = build_opener(NoRedirect()).open(request, timeout=7)
        except HTTPError as error:
            response = error
        with response:
            status = response.code
            if status == 429:
                return status, {}
            if status >= 500 or 300 <= status < 400:
                raise ValueError("Unexpected webhook status")
            data = json.loads(response.read(8192))
            if not isinstance(data, dict):
                raise ValueError("Unexpected webhook response")
            return status, data
    except (URLError, OSError, ValueError):
        raise HTTPException(status_code=503, detail="WhatsApp verification is temporarily unavailable.") from None


def _lock_phone(db: Session, phone: str) -> WhatsAppCode | None:
    db.execute(text("SELECT pg_advisory_xact_lock(hashtextextended(:phone, 84220))"), {"phone": phone})
    return db.get(WhatsAppCode, phone, populate_existing=True)


def send_code(
    db: Session, user: User, phone: str, purpose: str, binding: str, deadline: datetime | None = None,
) -> int:
    now = utcnow()
    pending = _lock_phone(db, phone)
    if purpose == "enrollment" and db.scalar(select(User.id).where(User.whatsapp_phone == phone, User.id != user.id)):
        raise HTTPException(status_code=409, detail="This number is unavailable for WhatsApp verification.")
    if pending and (
        pending.sent_at > now - timedelta(seconds=60)
        or pending.expires_at > now and (pending.user_id != user.id or pending.purpose != purpose)
    ):
        raise HTTPException(status_code=429, detail="A code was sent recently. Wait before requesting another.")
    send_limiter.check(f"phone:{phone}")
    status, data = _call("send", {
        "phone": phone, "purpose": purpose, "user_name": user.name, "provider": "evolution",
    })
    if status == 429:
        raise HTTPException(status_code=429, detail="Wait before requesting another WhatsApp code.")
    if status == 400:
        raise HTTPException(status_code=422, detail="The WhatsApp service could not send a code to this number.")
    request_id = data.get("request_id")
    if status >= 300 or data.get("success") is not True or not isinstance(request_id, str) or not 1 <= len(request_id) <= 128:
        raise HTTPException(status_code=503, detail="Could not send a WhatsApp code.")
    try:
        duration = max(1, min(300, int(data.get("expires_in", 300))))
    except (TypeError, ValueError, OverflowError):
        duration = 300
    now = utcnow()
    expires = now + timedelta(seconds=duration)
    if deadline:
        expires = min(expires, deadline)
    if expires <= now:
        raise HTTPException(status_code=410, detail="This request expired. Start again.")
    if pending is None:
        pending = WhatsAppCode(phone=phone)
        db.add(pending)
    pending.user_id = user.id
    pending.purpose = purpose
    pending.binding = binding
    pending.request_id = request_id
    pending.sent_at = now
    pending.expires_at = expires
    pending.attempts = 0
    return max(1, int((expires - now).total_seconds()))


def verify_code(db: Session, user: User, phone: str, purpose: str, binding: str, code: str) -> bool:
    if not re.fullmatch(r"[0-9]{6}", code):
        raise HTTPException(status_code=422, detail="Enter the six-digit WhatsApp code.")
    pending = _lock_phone(db, phone)
    if not pending or pending.user_id != user.id or pending.purpose != purpose or pending.binding != binding:
        raise HTTPException(status_code=409, detail="Request a WhatsApp code first.")
    if pending.expires_at <= utcnow():
        raise HTTPException(status_code=410, detail="The WhatsApp code expired. Request a new one.")
    if pending.attempts >= 5:
        raise HTTPException(status_code=429, detail="Too many incorrect codes. Request a fresh WhatsApp code.")
    status, data = _call("verify", {"phone": phone, "code": code})
    if pending.expires_at <= utcnow():
        raise HTTPException(status_code=410, detail="The WhatsApp code expired. Request a new one.")
    if status == 429:
        raise HTTPException(status_code=429, detail="Too many requests. Wait and request a fresh code.")
    if status < 300 and data.get("verified") is True and (
        "request_id" not in data or data["request_id"] == pending.request_id
    ):
        db.delete(pending)
        return True
    pending.attempts += 1
    return False
