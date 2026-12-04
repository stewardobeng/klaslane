"""Validate and optimize recordings before making them available."""
from __future__ import annotations

import asyncio
import json
import logging
import os
import re
import shutil
import signal
import subprocess
import tempfile
import time
from pathlib import Path

import psycopg
from sqlalchemy import select, text

from .config import settings
from .db import SessionLocal, engine
from .livekit_connection import _recording_storage_client, delete_recording_object, recording_connection
from .models import Class, ClassStatus, Recording, RecordingStatus, utcnow

log = logging.getLogger(__name__)
DISK_RESERVE = 512 * 1024 * 1024
WORKER_LOCK = 42651096
MAX_SIZE_RATIO = 0.90
MIN_MEAN_SSIM = 0.98
MIN_FRAME_SSIM = 0.95
SSIM_SCORE = re.compile(r"\bAll:(\d+(?:\.\d+)?)")


def _live_class() -> bool:
    if not settings.recording_compression_idle_only:
        return False
    with SessionLocal() as db:
        return db.scalar(select(Class.id).where(Class.status == ClassStatus.live).limit(1)) is not None


def _probe(path: Path) -> dict:
    result = subprocess.run(
        ["ffprobe", "-v", "error", "-show_entries",
         "format=duration:stream=codec_type,codec_name,width,height,r_frame_rate,nb_frames,bit_rate,sample_rate,channels,channel_layout",
         "-of", "json", str(path)],
        capture_output=True, check=True, timeout=60,
    )
    return json.loads(result.stdout)


def _run_ffmpeg(args: list[str], work: Path, *, max_output: tuple[Path, int] | None = None) -> bool:
    with (work / "ffmpeg.log").open("wb") as error_log:
        process = subprocess.Popen(
            ["ffmpeg", "-nostdin", "-hide_banner", "-loglevel", "error", "-xerror", *args],
            cwd=work, stdout=subprocess.DEVNULL, stderr=error_log,
        )
        paused = False
        try:
            while process.poll() is None:
                if shutil.disk_usage(work).free < DISK_RESERVE:
                    raise OSError("Insufficient scratch space for recording compression")
                if max_output:
                    path, limit = max_output
                    if path.exists() and path.stat().st_size > limit:
                        log.info("Compression candidate exceeded the 90% size limit during encoding")
                        return False
                if _live_class() != paused:
                    paused = not paused
                    process.send_signal(signal.SIGSTOP if paused else signal.SIGCONT)
                try:
                    process.wait(timeout=2)
                except subprocess.TimeoutExpired:
                    pass
        finally:
            if process.poll() is None:
                process.kill()
                process.wait()
    if process.returncode:
        with (work / "ffmpeg.log").open("rb") as errors:
            errors.seek(max(0, os.fstat(errors.fileno()).st_size - 2000))
            detail = errors.read().decode(errors="replace").strip()
        log.info("FFmpeg exited with code %s during recording optimization: %s", process.returncode, detail)
    return process.returncode == 0


def _valid_output(source: Path, original: dict, output: Path) -> bool:
    if not output.is_file() or output.stat().st_size > source.stat().st_size * MAX_SIZE_RATIO:
        log.info("Compression candidate did not meet the minimum 10% savings")
        return False
    compact = _probe(output)
    if abs(float(original["format"]["duration"]) - float(compact["format"]["duration"])) > 0.25:
        log.info("Compression candidate changed the recording duration")
        return False
    for kind in ("audio", "video"):
        original_streams = [stream for stream in original["streams"] if stream["codec_type"] == kind]
        compact_streams = [stream for stream in compact["streams"] if stream["codec_type"] == kind]
        ignored = {"bit_rate", "codec_name"} if kind == "video" else {"bit_rate"}
        original_metadata = [{key: value for key, value in stream.items() if key not in ignored} for stream in original_streams]
        compact_metadata = [{key: value for key, value in stream.items() if key not in ignored} for stream in compact_streams]
        if original_metadata != compact_metadata:
            log.info("Compression candidate changed %s metadata from %s to %s", kind, original_metadata, compact_metadata)
            return False

    if not _run_ffmpeg(
        ["-filter_complex_threads", "2", "-threads", "1", "-i", str(source),
         "-threads", "1", "-i", str(output), "-filter_complex",
         "[0:v]settb=AVTB,setpts=PTS-STARTPTS,format=yuv420p[reference];"
         "[1:v]settb=AVTB,setpts=PTS-STARTPTS,format=yuv420p[candidate];"
         "[reference][candidate]ssim=stats_file=quality.log:shortest=1",
         "-an", "-f", "null", "-"],
        output.parent,
    ):
        return False

    scores = 0.0
    frames = 0
    with (output.parent / "quality.log").open() as results:
        for line in results:
            match = SSIM_SCORE.search(line)
            if not match or (score := float(match[1])) < MIN_FRAME_SSIM:
                log.info("Compression candidate failed the similarity check at frame %s (SSIM %s)", frames + 1, match[1] if match else "missing")
                return False
            scores += score
            frames += 1
    mean = scores / frames if frames else 0.0
    if mean < MIN_MEAN_SSIM:
        log.info("Compression candidate failed the mean similarity check (SSIM %.5f)", mean)
        return False
    return True


def _encode(source: Path, original: dict, output: Path) -> bool:
    original_bytes = source.stat().st_size
    if float(original["format"]["duration"]) <= 0:
        return False

    # Quality-based encoding avoids forcing busy frames into a fixed size budget.
    if output.suffix == ".webm":
        video = ["-c:v", "libvpx-vp9", "-deadline", "good", "-cpu-used", "5", "-crf", "20", "-b:v", "0"]
        container = []
    else:
        video = ["-c:v", "libx264", "-preset", "fast", "-crf", "17"]
        container = ["-movflags", "+faststart"]
    if not _run_ffmpeg(
        ["-copyts", "-start_at_zero", "-threads", "1", "-i", str(source), "-map", "0:v:0", "-map", "0:a?",
         *video, "-threads", "2", "-pix_fmt", "yuv420p", "-fps_mode", "passthrough",
         "-enc_time_base:v", "demux", "-c:a", "copy", *container, str(output)],
        output.parent, max_output=(output, int(original_bytes * MAX_SIZE_RATIO)),
    ):
        return False
    try:
        return _valid_output(source, original, output)
    except (subprocess.SubprocessError, ValueError, KeyError):
        log.warning("The compressed recording could not be validated")
        return False


def delete_compression_source(recording: Recording, storage) -> None:
    if original_key := recording.original_media_key:
        if not storage:
            raise RuntimeError("Recording storage is unavailable")
        delete_recording_object(storage, original_key)
    else:
        (Path(settings.recordings_dir) / recording.original_media_name).unlink(missing_ok=True)


def _mark_ready(db, recording: Recording) -> None:
    recording.compression_pending = False
    recording.status = RecordingStatus.completed
    db.execute(text("SELECT pg_notify('recording_ready', :payload)"), {
        "payload": json.dumps({"room_id": str(recording.class_id), "recording_id": str(recording.id)}),
    })


def _expire_sources() -> None:
    with SessionLocal() as db:
        query = select(Recording).where(Recording.compression_source_expires_at <= utcnow())
        if settings.recording_compression_cloud_only:
            query = query.where(Recording.object_key.is_not(None))
        expired = list(db.scalars(query.order_by(Recording.compression_source_expires_at).limit(10).with_for_update(skip_locked=True)))
        for recording in expired:
            try:
                storage = recording_connection(db, recording).storage if recording.object_key else None
                if recording.object_key:
                    if not storage:
                        raise RuntimeError("Recording storage is unavailable")
                    size = _recording_storage_client(storage).head_object(
                        Bucket=storage["bucket"], Key=recording.object_key,
                    )["ContentLength"]
                else:
                    size = (Path(settings.recordings_dir) / recording.file_name).stat().st_size
                if size != recording.size_bytes:
                    raise OSError("The verified recording replacement is missing or incomplete")
                delete_compression_source(recording, storage)
            except Exception:
                log.exception("Could not remove the recording source %s", recording.id)
                continue
            recording.compression_source_expires_at = None
            if recording.compression_pending:
                _mark_ready(db, recording)
        db.commit()


def _next_recording(retry_after: dict):
    with SessionLocal() as db:
        query = select(Recording).where(
            Recording.compression_pending, Recording.capture_group.is_(None),
            Recording.status.in_((RecordingStatus.processing, RecordingStatus.completed)),
            Recording.file_name.is_not(None), Recording.compression_source_expires_at.is_(None),
        )
        if retry_after:
            query = query.where(Recording.id.not_in(retry_after))
        if settings.recording_compression_cloud_only:
            query = query.where(Recording.object_key.is_not(None))
        recording = db.scalar(query.order_by(Recording.ended_at.asc().nulls_last(), Recording.started_at).limit(1))
        return recording


def _publish(recording: Recording, storage, client, output: Path | None) -> None:
    with SessionLocal() as db:
        current = db.get(Recording, recording.id, with_for_update=True)
        if not current or not current.compression_pending or current.file_name != recording.file_name:
            return
        if output is None:
            _mark_ready(db, current)
        else:
            size = output.stat().st_size
            if current.object_key:
                key = f"{current.object_key.removesuffix('.mp4')}-compact.mp4"
                client.upload_file(str(output), storage["bucket"], key, ExtraArgs={"ContentType": "video/mp4"})
                if client.head_object(Bucket=storage["bucket"], Key=key)["ContentLength"] != size:
                    raise OSError("Compressed recording upload has the wrong size")
                current.object_key = key
            else:
                with output.open("rb") as media:
                    os.fsync(media.fileno())
                directory = Path(settings.recordings_dir)
                os.replace(output, directory / current.compact_media_name)
                descriptor = os.open(directory, os.O_RDONLY | os.O_DIRECTORY)
                try:
                    os.fsync(descriptor)
                finally:
                    os.close(descriptor)
            current.file_name = current.compact_media_name
            current.size_bytes = size
            # Commit the replacement and cleanup marker before deleting the only original.
            current.compression_source_expires_at = utcnow()
        db.commit()


def _compress(recording: Recording) -> None:
    storage = None
    if recording.object_key:
        with SessionLocal() as db:
            storage = recording_connection(db, recording).storage
        if not storage:
            raise RuntimeError("Recording storage is unavailable")
    client = _recording_storage_client(storage) if storage else None
    root = Path(settings.recordings_dir).resolve()
    scratch = root / ".compression"
    scratch.mkdir(mode=0o700, exist_ok=True)
    needed = DISK_RESERVE + ((recording.size_bytes or 0) if client else 0)
    if shutil.disk_usage(scratch).free <= needed:
        raise OSError("Insufficient scratch space for recording compression")

    with tempfile.TemporaryDirectory(prefix=f"{recording.id}-", dir=scratch) as directory:
        source = root / recording.original_media_name
        if client:
            source = Path(directory) / recording.original_media_name
            client.download_file(storage["bucket"], recording.object_key, str(source))
        original = _probe(source)
        output = Path(directory) / recording.compact_media_name
        log.info("Optimizing recording %s", recording.id)
        if _encode(source, original, output):
            savings = 100 * (1 - output.stat().st_size / source.stat().st_size)
            _publish(recording, storage, client, output)
            log.info("Optimized recording %s with %.1f%% savings", recording.id, savings)
        else:
            _publish(recording, storage, client, None)
            log.info("Recording %s kept its original after compression checks", recording.id)


def _work_once(retry_after: dict) -> bool:
    with engine.connect() as lock:
        acquired = lock.scalar(text("SELECT pg_try_advisory_lock(:key)"), {"key": WORKER_LOCK})
        lock.commit()
        if not acquired:
            return False
        try:
            _expire_sources()
            if _live_class():
                return False
            job = _next_recording(retry_after)
            if job is None:
                return False
            try:
                _compress(job)
            except Exception:
                retry_after[job.id] = time.monotonic() + 60
                log.exception("Recording compression will retry %s", job.id)
            _expire_sources()
            return True
        finally:
            lock.execute(text("SELECT pg_advisory_unlock(:key)"), {"key": WORKER_LOCK})
            lock.commit()


async def broadcast_ready_recordings() -> None:
    from .ws import hub

    dsn = engine.url.set(drivername="postgresql").render_as_string(hide_password=False)
    while True:
        try:
            async with await psycopg.AsyncConnection.connect(dsn, autocommit=True) as connection:
                await connection.execute("LISTEN recording_ready")
                async for message in connection.notifies():
                    event = json.loads(message.payload)
                    await hub.broadcast(event["room_id"], {
                        "type": "recording", "event": "ready", "recording_id": event["recording_id"],
                    })
        except Exception:
            log.exception("Recording readiness listener disconnected")
            await asyncio.sleep(5)


def _shutdown(_signal, _frame):
    raise SystemExit(0)


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO)
    signal.signal(signal.SIGTERM, _shutdown)
    os.nice(15)
    retry_after = {}
    while True:
        try:
            now = time.monotonic()
            retry_after = {job: deadline for job, deadline in retry_after.items() if deadline > now}
            if _work_once(retry_after):
                continue
        except Exception:
            log.exception("Recording compression worker failed")
        time.sleep(5)
