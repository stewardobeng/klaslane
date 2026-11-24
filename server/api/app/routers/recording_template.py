"""Serve the private recording view on the Docker network."""
from __future__ import annotations

import logging
from pathlib import Path

from fastapi import APIRouter, HTTPException
from fastapi.responses import FileResponse

router = APIRouter(prefix="/internal/recording", include_in_schema=False)
public_router = APIRouter(prefix="/recording-template", include_in_schema=False)
TEMPLATE = Path(__file__).resolve().parents[1] / "recording_template"
HEADERS = {"Referrer-Policy": "no-referrer", "Cache-Control": "no-store"}


class _HideRecorderQuery(logging.Filter):
    def filter(self, record: logging.LogRecord) -> bool:
        # The initial page URL contains a short-lived recorder access token.
        args = record.args
        return not (
            isinstance(args, tuple)
            and len(args) == 5
            and str(args[2]).startswith(("/internal/recording", "/api/v1/recording-template"))
        )


logging.getLogger("uvicorn.access").addFilter(_HideRecorderQuery())


@router.get("/")
@public_router.get("/")
def view():
    return FileResponse(TEMPLATE / "index.html", headers=HEADERS)


@router.get("/{asset}")
@public_router.get("/{asset}")
def asset(asset: str):
    if asset not in {"recording.css", "recording.js", "livekit-client.umd.js"}:
        raise HTTPException(status_code=404)
    return FileResponse(TEMPLATE / asset, headers=HEADERS)
