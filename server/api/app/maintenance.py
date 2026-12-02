"""Limit operational event history and apply explicitly configured school retention."""
import logging
from datetime import timedelta
from threading import Event

from fastapi import HTTPException
from sqlalchemy import delete, select, text

from .db import SessionLocal
from .models import CallHealthEvent, Class, Classroom, Recording, RecordingStatus, School, User, utcnow
from .routers.recordings import delete_recording

log = logging.getLogger(__name__)


def maintain_data() -> None:
    with SessionLocal() as db:
        if not db.scalar(text("SELECT pg_try_advisory_xact_lock(78146023)")):
            return
        now = utcnow()
        db.execute(delete(CallHealthEvent).where(CallHealthEvent.at < now - timedelta(days=30)))
        schools = db.execute(select(School.id, School.recording_retention_days).where(
            School.recording_retention_days.is_not(None),
        )).all()
        for school_id, days in schools:
            rows = db.execute(select(Recording.id, Class.host_id)
                .join(Class, Recording.class_id == Class.id)
                .join(Classroom, Class.classroom_id == Classroom.id)
                .where(
                    Classroom.school_id == school_id, Recording.capture_group.is_(None),
                    Recording.status == RecordingStatus.completed,
                    Recording.ended_at < now - timedelta(days=days),
                ).order_by(Recording.ended_at).limit(25)).all()
            for recording_id, host_id in rows:
                try:
                    with db.begin_nested():
                        owner = db.get(User, host_id)
                        if owner:
                            delete_recording(db, recording_id, owner, commit=False)
                except HTTPException as exc:
                    log.info("Recording retention deferred for %s (%s)", recording_id, exc.status_code)
        db.commit()


def worker(stop: Event) -> None:
    while not stop.is_set():
        try:
            maintain_data()
        except Exception:
            log.exception("Data maintenance failed")
        stop.wait(3600)
