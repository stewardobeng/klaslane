"""SMTP delivery and the durable application email queue."""
from datetime import timedelta
from email.message import EmailMessage
from email.headerregistry import Address
import logging
import smtplib
import ssl
from threading import Event

from sqlalchemy import delete, select
from sqlalchemy.dialects.postgresql import insert

from .config import settings
from .db import SessionLocal
from .models import ClassroomMembership, OutgoingEmail, SmtpSettings, User, UserRole, utcnow
from .two_factor import decrypt_secret, encrypt_secret

log = logging.getLogger(__name__)


def deliver(config, recipient, subject, body):
    message = EmailMessage()
    message["From"] = Address(display_name=config.from_name, addr_spec=config.from_email)
    message["To"] = Address(addr_spec=recipient)
    message["Subject"] = subject
    message.set_content(body)
    context = ssl.create_default_context()
    smtp = (
        smtplib.SMTP_SSL(config.host, config.port, timeout=8, context=context)
        if config.security == "tls" else smtplib.SMTP(config.host, config.port, timeout=8)
    )
    with smtp:
        if config.security == "starttls":
            smtp.starttls(context=context)
        if config.username:
            smtp.login(config.username, decrypt_secret(config.password_ciphertext) if config.password_ciphertext else "")
        smtp.send_message(message)


def enqueue(db, key, recipient, subject, body, expires):
    db.execute(insert(OutgoingEmail).values(
        id=key, recipient=recipient, subject=subject, body_ciphertext=encrypt_secret(body),
        expires_at=expires,
    ).on_conflict_do_nothing(index_elements=["id"]))


def classroom_started(db, session):
    if not session.classroom_id:
        return
    recipients = db.execute(select(User.id, User.email).join(
        ClassroomMembership, ClassroomMembership.user_id == User.id,
    ).where(
        ClassroomMembership.classroom_id == session.classroom_id,
        ClassroomMembership.status == "approved",
        User.role == UserRole.student,
        User.is_active.is_(True),
    )).all()
    for user_id, email in recipients:
        enqueue(db, f"live:{session.id}:{user_id}", email, "Your Chalkline class is live",
                f"{session.title} has started.\n\nJoin the session: {settings.public_origin.rstrip('/')}/lobby/{session.id}",
                utcnow() + timedelta(minutes=20))


def _deliver_one():
    with SessionLocal() as db:
        now = utcnow()
        db.execute(delete(OutgoingEmail).where(OutgoingEmail.expires_at < now - timedelta(days=2)))
        config = db.get(SmtpSettings, 1)
        if not config:
            db.commit()
            return False
        item = db.scalar(select(OutgoingEmail).where(
            OutgoingEmail.sent_at.is_(None), OutgoingEmail.expires_at > now, OutgoingEmail.next_attempt <= now,
        ).order_by(OutgoingEmail.next_attempt).limit(1).with_for_update(skip_locked=True))
        if not item:
            db.commit()
            return False
        try:
            deliver(config, item.recipient, item.subject, decrypt_secret(item.body_ciphertext))
            item.sent_at = utcnow()
            item.body_ciphertext = ""
        except Exception as error:
            log.warning("Email delivery failed for %s (%s)", item.id, type(error).__name__)
            item.attempts += 1
            item.next_attempt = now + timedelta(seconds=min(300, 15 * 2 ** min(item.attempts - 1, 5)))
        db.commit()
        return True


def worker(stop: Event):
    while not stop.is_set():
        try:
            if _deliver_one():
                continue
        except Exception:
            log.exception("Email queue could not be processed")
        stop.wait(2)
