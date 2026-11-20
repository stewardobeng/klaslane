"""Idempotent seed: admin account, optional demo data."""
from __future__ import annotations

import logging
import secrets
from datetime import timedelta

from sqlalchemy import select

from .config import settings
from .db import SessionLocal
from .models import Class, ClassParticipant, ClassStatus, ParticipantRole, ParticipantStatus, Task, TaskKind, User, UserRole, utcnow
from .security import hash_password

log = logging.getLogger("gradroom.seed")


def seed_initial() -> None:
    db = SessionLocal()
    try:
        admin = db.scalar(select(User).where(User.role == UserRole.admin))
        if not admin and settings.admin_password:
            admin = User(
                email=settings.admin_email.lower(),
                name="Platform Admin",
                role=UserRole.admin,
                password_hash=hash_password(settings.admin_password),
            )
            db.add(admin)
            db.commit()
            log.info("seeded admin account %s", admin.email)

        if settings.seed_demo:
            _seed_demo(db)
    finally:
        db.close()


def _seed_demo(db) -> None:
    if db.scalar(select(User).where(User.email == "instructor@gradroom.app")):
        return
    instructor = User(
        email="instructor@gradroom.app",
        name="Dr. Kwame Asante",
        role=UserRole.instructor,
        password_hash=hash_password("Instructor123!"),
    )
    student = User(
        email="student@gradroom.app",
        name="Efua Owusu",
        role=UserRole.student,
        password_hash=hash_password("Student123!"),
    )
    db.add_all([instructor, student])
    db.flush()

    now = utcnow()
    classes = [
        Class(
            title="Linear Algebra: Eigenvectors in Practice",
            subject="Mathematics",
            description="Geometric intuition for eigenvalues, worked examples, and a short quiz.",
            host_id=instructor.id,
            start_at=now + timedelta(hours=2),
            duration_min=60,
            join_code="lin-alg-101",
            status=ClassStatus.scheduled,
            waiting_room=True,
        ),
        Class(
            title="Organic Chemistry: Reaction Mechanisms",
            subject="Chemistry",
            description="SN1 versus SN2, nucleophiles and leaving groups.",
            host_id=instructor.id,
            start_at=now + timedelta(days=1),
            duration_min=90,
            join_code="org-chm-204",
            status=ClassStatus.scheduled,
            waiting_room=False,
        ),
        Class(
            title="Calculus II: Series Convergence",
            subject="Mathematics",
            description="Ratio, root and comparison tests.",
            host_id=instructor.id,
            start_at=now - timedelta(days=3),
            duration_min=75,
            join_code="cal-two-150",
            status=ClassStatus.ended,
            ended_at=now - timedelta(days=3) + timedelta(minutes=75),
        ),
    ]
    db.add_all(classes)
    db.flush()

    db.add_all(
        [
            ClassParticipant(
                class_id=classes[0].id,
                user_id=student.id,
                display_name=student.name,
                role=ParticipantRole.student,
                status=ParticipantStatus.admitted,
                identity=f"u-{student.id}",
                joined_at=now,
            ),
            Task(
                class_id=classes[0].id,
                kind=TaskKind.poll,
                title="Which topic should we review first?",
                options=["Eigenvalues by hand", "Diagonalisation", "Applications"],
                is_open=True,
            ),
        ]
    )
    db.commit()
    log.info("seeded demo instructor and student accounts")
