"""Gradroom API application entrypoint."""
from __future__ import annotations

import asyncio
import logging
import os
import time
from threading import Event, Thread

from .fireflies import worker as fireflies_worker

from fastapi import FastAPI, Request
from fastapi.exception_handlers import request_validation_exception_handler
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from sqlalchemy import text

from .config import settings
from .db import Base, engine
from .routers import admin, assignments, attendance, auth, classes, classrooms, fireflies, livekit_admin, meeting_requests, profile, recording_template, recordings, room, webhooks, ws_router

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s")
log = logging.getLogger("gradroom")

app = FastAPI(title="Gradroom API", version="1.0.0", docs_url="/api/v1/docs", openapi_url="/api/v1/openapi.json")

app.add_middleware(
    CORSMiddleware,
    allow_origins=[settings.public_origin, "http://localhost:3000", "http://127.0.0.1:3100"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

API = "/api/v1"
for r in (auth.router, profile.router, classes.router, classrooms.router, room.router, recordings.router, webhooks.router, ws_router.router, admin.router, livekit_admin.router, fireflies.router, attendance.router, meeting_requests.router, assignments.router):
    app.include_router(r, prefix=API)
app.include_router(recording_template.router)
app.include_router(recording_template.public_router, prefix=API)


@app.middleware("http")
async def security_headers(request: Request, call_next):
    start = time.time()
    response = await call_next(request)
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["X-Frame-Options"] = "DENY"
    response.headers.setdefault("Referrer-Policy", "strict-origin-when-cross-origin")
    response.headers["Permissions-Policy"] = "camera=(self), microphone=(self), display-capture=(self)"
    response.headers["X-Process-Time"] = f"{time.time() - start:.3f}"
    if request.url.path.startswith("/api/v1/auth/"):
        response.headers["Cache-Control"] = "no-store"
    if settings.cookie_secure:
        response.headers["Strict-Transport-Security"] = "max-age=31536000; includeSubDomains"
    return response


@app.exception_handler(Exception)
async def unhandled(request: Request, exc: Exception):
    log.exception("unhandled error on %s", request.url.path)
    return JSONResponse(status_code=500, content={"error": "Internal server error", "code": "internal_error"})


@app.exception_handler(RequestValidationError)
async def validation_error(request: Request, exc: RequestValidationError):
    if request.url.path.startswith(("/api/v1/auth/", "/api/v1/admin/fireflies/")):
        return JSONResponse(status_code=422, content={"detail": "Check the information you entered."})
    return await request_validation_exception_handler(request, exc)


@app.on_event("startup")
def on_startup() -> None:
    os.makedirs(settings.recordings_dir, exist_ok=True)
    os.makedirs(settings.uploads_dir, exist_ok=True)
    for attempt in range(30):
        try:
            with engine.connect() as conn:
                conn.execute(text("select 1"))
            break
        except Exception:
            log.warning("database not ready (%s/30)", attempt + 1)
            time.sleep(2)
    with engine.begin() as connection:
        connection.execute(text("SELECT pg_advisory_xact_lock(78146021)"))
        Base.metadata.create_all(bind=connection)
        connection.execute(text(
            "ALTER TABLE users ADD COLUMN IF NOT EXISTS avatar_key uuid, "
            "ADD COLUMN IF NOT EXISTS totp_secret text, ADD COLUMN IF NOT EXISTS totp_pending text, "
            "ADD COLUMN IF NOT EXISTS totp_pending_until timestamptz, "
            "ADD COLUMN IF NOT EXISTS totp_last_step bigint, ADD COLUMN IF NOT EXISTS recovery_hashes jsonb, "
            "ADD COLUMN IF NOT EXISTS whatsapp_phone varchar(16)"
        ))
        connection.execute(text(
            "ALTER TABLE classes ADD COLUMN IF NOT EXISTS classroom_id uuid "
            "REFERENCES classrooms(id) ON DELETE CASCADE, "
            "ADD COLUMN IF NOT EXISTS is_meeting boolean NOT NULL DEFAULT false, "
            "ADD COLUMN IF NOT EXISTS allow_guests boolean NOT NULL DEFAULT false, "
            "ADD COLUMN IF NOT EXISTS mediasoup_enabled boolean NOT NULL DEFAULT false"
        ))
        connection.execute(text("CREATE INDEX IF NOT EXISTS ix_classes_classroom_id ON classes (classroom_id)"))
        connection.execute(text(
            "ALTER TABLE classes ADD COLUMN IF NOT EXISTS livekit_provider_id uuid REFERENCES livekit_providers(id), "
            "ADD COLUMN IF NOT EXISTS livekit_seats integer, ADD COLUMN IF NOT EXISTS livekit_assigned_at timestamptz"
        ))
        connection.execute(text("CREATE INDEX IF NOT EXISTS ix_classes_livekit_provider_id ON classes (livekit_provider_id)"))
        connection.execute(text("ALTER TABLE recordings ADD COLUMN IF NOT EXISTS object_key varchar(500)"))
        connection.execute(text("CREATE UNIQUE INDEX IF NOT EXISTS ix_users_whatsapp_phone ON users (whatsapp_phone) WHERE whatsapp_phone IS NOT NULL"))
        connection.execute(text(
            "INSERT INTO livekit_providers (id, name, capacity, room_limit, enabled) "
            "VALUES ('00000000-0000-0000-0000-000000000001', 'On this server', 60, 30, true) "
            "ON CONFLICT (id) DO NOTHING"
        ))
        connection.execute(text(
            "ALTER TABLE class_participants "
            "ADD COLUMN IF NOT EXISTS screen_share_status varchar(12) NOT NULL DEFAULT 'idle', "
            "ADD COLUMN IF NOT EXISTS screen_share_track_sid varchar(80)"
        ))
    log.info("schema ensured")
    from .seed import seed_initial

    seed_initial()
    app.state.fireflies_stop = Event()
    Thread(target=fireflies_worker, args=(app.state.fireflies_stop,), daemon=True, name="fireflies").start()


@app.on_event("shutdown")
def stop_fireflies() -> None:
    app.state.fireflies_stop.set()


@app.on_event("startup")
async def start_meeting_expiry() -> None:
    app.state.meeting_expiry = asyncio.create_task(meeting_requests.expiry_worker())


@app.on_event("shutdown")
async def stop_meeting_expiry() -> None:
    app.state.meeting_expiry.cancel()
