"""Gradroom API application entrypoint."""
from __future__ import annotations

import logging
import os
import time

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from sqlalchemy import text

from .config import settings
from .db import Base, engine
from .routers import admin, auth, classes, recordings, room, webhooks, ws_router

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
for r in (auth.router, classes.router, room.router, recordings.router, webhooks.router, ws_router.router, admin.router):
    app.include_router(r, prefix=API)


@app.middleware("http")
async def security_headers(request: Request, call_next):
    start = time.time()
    response = await call_next(request)
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["X-Frame-Options"] = "DENY"
    response.headers["Referrer-Policy"] = "strict-origin-when-cross-origin"
    response.headers["Permissions-Policy"] = "camera=(self), microphone=(self), display-capture=(self)"
    response.headers["X-Process-Time"] = f"{time.time() - start:.3f}"
    if settings.cookie_secure:
        response.headers["Strict-Transport-Security"] = "max-age=31536000; includeSubDomains"
    return response


@app.exception_handler(Exception)
async def unhandled(request: Request, exc: Exception):
    log.exception("unhandled error on %s", request.url.path)
    return JSONResponse(status_code=500, content={"error": "Internal server error", "code": "internal_error"})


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
    Base.metadata.create_all(bind=engine)
    log.info("schema ensured")
    from .seed import seed_initial

    seed_initial()
