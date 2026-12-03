"""Submit completed recordings and collect transcripts outside request handlers."""
from __future__ import annotations

from datetime import datetime, timedelta
import json
import logging
from pathlib import Path
import subprocess
import tempfile
from threading import Event
from urllib.error import HTTPError
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener

from sqlalchemy import select, text

from .config import settings
from .db import SessionLocal, engine
from .livekit_connection import recording_connection, encrypt_credentials, _cipher, _recording_storage_client
from .models import Class, FirefliesJob, FirefliesKey, Recording, RecordingStatus, utcnow

API = "https://api.fireflies.ai/graphql"
log = logging.getLogger(__name__)
MAX_AUDIO = 400_000_000


class Rejected(Exception):
    def __init__(self, reason: str, wait: int = 60):
        self.reason = reason
        self.wait = wait


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


http = build_opener(NoRedirect())


def graphql(key: str, query: str, variables: dict | None = None):
    request = Request(API, data=json.dumps({"query": query, "variables": variables or {}}).encode(),
                      headers={"Authorization": f"Bearer {key}", "Content-Type": "application/json"})
    try:
        with http.open(request, timeout=25) as response:
            body = json.load(response)
    except HTTPError as exc:
        if exc.code == 429:
            retry = exc.headers.get("Retry-After", "")
            raise Rejected("rate", int(retry) if retry.isdigit() else 60) from None
        if exc.code in (401, 403):
            raise Rejected("access") from None
        raise Rejected("service") from None
    errors = body.get("errors", [])
    if errors:
        codes = {str(error.get("extensions", {}).get("code", "")).lower() for error in errors}
        if codes & {"too_many_requests", "rate_limit_exceeded", "resource_exhausted"}:
            retry = errors[0].get("extensions", {}).get("metadata", {}).get("retryAfter", 60)
            raise Rejected("rate", int(retry) if str(retry).isdigit() else 60)
        if codes & {"unauthenticated", "unauthorized", "forbidden", "invalid_token", "invalid_api_key", "feature_disabled", "paid_plan_required"}:
            raise Rejected("access")
        if "object_not_found" in codes:
            raise Rejected("pending")
        if "service_unavailable" in codes:
            raise Rejected("service")
        if "invalid_arguments" in codes and any("already confirmed" in error.get("message", "").lower() for error in errors):
            return {"confirmUpload": {"success": True}}
        raise Rejected("request")
    return body.get("data") or {}


def unlock(value: str) -> dict:
    return json.loads(_cipher().decrypt(value.encode()))


def extract_audio(db, rec: Recording, klass: Class, directory: Path) -> Path:
    if rec.object_key:
        storage = recording_connection(db, rec, klass).storage
        if not storage:
            raise ValueError("Recording storage is unavailable")
        source = directory / "source"
        _recording_storage_client(storage).download_file(storage["bucket"], rec.object_key, str(source))
    else:
        if not rec.file_name:
            raise ValueError("Recording file is unavailable")
        source = Path(settings.recordings_dir) / Path(rec.file_name).name
    audio = directory / "meeting.mp3"
    subprocess.run(["ffmpeg", "-nostdin", "-v", "error", "-threads", "1", "-i", str(source),
                    "-map", "0:a:0", "-vn", "-ac", "1", "-ar", "24000", "-b:a", "64k", str(audio)],
                   check=True, timeout=600, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    if not 0 < audio.stat().st_size <= MAX_AUDIO:
        raise ValueError("Audio exceeds the supported upload size")
    return audio


def select_upload(db, job: FirefliesJob, audio: Path, title: str):
    now = utcnow()
    keys = db.scalars(select(FirefliesKey).where(FirefliesKey.enabled, FirefliesKey.ready_at <= now)
                      .order_by(FirefliesKey.used_at.asc().nullsfirst(), FirefliesKey.id).with_for_update()).all()
    for provider in keys:
        key = unlock(provider.secret)["key"]
        try:
            data = graphql(key, """
                mutation NewUpload($input: CreateUploadUrlInput!) {
                    createUploadUrl(input: $input) { upload_url meeting_id expires_at }
                }""", {"input": {"content_type": "audio/mpeg", "file_size": audio.stat().st_size,
                                "title": title[:256], "upload_method": "PUT"}})["createUploadUrl"]
        except Rejected as exc:
            if exc.reason not in ("rate", "access"):
                raise
            provider.ready_at = now + timedelta(seconds=max(30, exc.wait) if exc.reason == "rate" else 3600)
            db.commit()
            continue
        provider.used_at = now
        job.key_id = provider.id
        job.meeting_id = data["meeting_id"]
        job.upload = encrypt_credentials({"url": data["upload_url"], "expires_at": data["expires_at"]})
        job.state = "uploading"
        db.commit()
        return key
    return None


def put_audio(job: FirefliesJob, audio: Path):
    url = unlock(job.upload)["url"]
    parsed = urlsplit(url)
    if parsed.scheme != "https" or not parsed.hostname or parsed.username or parsed.password:
        raise Rejected("request")
    with audio.open("rb") as stream:
        request = Request(url, data=stream, method="PUT", headers={
            "Content-Type": "audio/mpeg", "Content-Length": str(audio.stat().st_size)})
        with http.open(request, timeout=120):
            pass


def process(db, job: FirefliesJob):
    rec = db.get(Recording, job.recording_id)
    if not rec or rec.status != RecordingStatus.completed:
        raise ValueError("Recording is unavailable")
    if job.created_at <= utcnow() - timedelta(days=1):
        raise ValueError("Transcription timed out")
    if job.state == "uploading" and datetime.fromisoformat(unlock(job.upload)["expires_at"]) <= utcnow():
        job.key_id = None
        job.meeting_id = None
        job.upload = None
        job.state = "queued"
        db.commit()
    provider = db.get(FirefliesKey, job.key_id) if job.key_id else None
    key = unlock(provider.secret)["key"] if provider else None
    if job.state in ("queued", "uploading"):
        klass = db.get(Class, rec.class_id)
        with tempfile.TemporaryDirectory(prefix="chalkline-fireflies-") as path:
            audio = extract_audio(db, rec, klass, Path(path))
            if job.state == "queued":
                key = select_upload(db, job, audio, klass.title)
                if key is None:
                    job.error = "Waiting for an available Fireflies key."
                    job.next_at = utcnow() + timedelta(minutes=1)
                    return
            put_audio(job, audio)
        job.upload = None
        job.state = "confirming"
        db.commit()
    if job.state == "confirming":
        result = graphql(key, """
            mutation Confirm($input: ConfirmUploadInput!) {
                confirmUpload(input: $input) { success }
            }""", {"input": {"meeting_id": job.meeting_id}})["confirmUpload"]
        if not result["success"]:
            raise Rejected("request")
        job.state = "processing"
        job.error = None
    else:
        result = graphql(key, """
            query Transcript($id: String!) {
                transcript(id: $id) {
                    sentences { speaker_name text start_time end_time }
                    summary { overview action_items }
                }
            }""", {"id": job.meeting_id}).get("transcript")
        if result and result.get("sentences"):
            job.result = result
            job.state = "completed"
            job.error = None
            return
    job.attempts = 0
    job.next_at = utcnow() + timedelta(seconds=45)


def run_one():
    with engine.connect() as lock:
        if not lock.scalar(text("SELECT pg_try_advisory_lock(78146024)")):
            return
        lock.commit()
        try:
            with SessionLocal() as db:
                job = db.scalar(select(FirefliesJob).where(
                    FirefliesJob.state.in_(("queued", "uploading", "confirming", "processing")),
                    FirefliesJob.next_at <= utcnow()
                ).order_by(FirefliesJob.next_at).limit(1))
                if job is None:
                    return
                try:
                    process(db, job)
                except Rejected as exc:
                    if exc.reason == "pending" and job.state == "processing":
                        job.next_at = utcnow() + timedelta(seconds=45)
                    elif exc.reason in ("access", "request"):
                        job.state = "failed"
                        job.error = "Fireflies rejected transcription. Check the workspace key and upload permissions."
                    else:
                        retry(job, exc.wait)
                except (ValueError, subprocess.SubprocessError):
                    job.state = "failed"
                    job.error = "Could not process the recording audio or the transcription timed out."
                except Exception as exc:
                    log.warning("Fireflies job %s failed with %s", job.recording_id, type(exc).__name__)
                    retry(job, 60)
                db.commit()
        finally:
            lock.execute(text("SELECT pg_advisory_unlock(78146024)"))
            lock.commit()


def retry(job: FirefliesJob, seconds: int):
    job.attempts += 1
    if job.attempts >= 6:
        job.state = "failed"
        job.error = "Fireflies could not finish the request after several attempts."
    else:
        job.next_at = utcnow() + timedelta(seconds=max(30, seconds))
        job.error = "Fireflies is temporarily unavailable. Retrying."


def worker(stop: Event):
    while not stop.is_set():
        try:
            run_one()
        except Exception as exc:
            log.warning("Fireflies worker: %s", type(exc).__name__)
        stop.wait(5)
