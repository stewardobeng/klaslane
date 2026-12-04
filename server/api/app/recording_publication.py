"""Publish one downloadable recording from private LiveKit capture parts."""
from __future__ import annotations

import asyncio
import logging
import os
import re
import shutil
import subprocess
import tempfile
from pathlib import Path

from sqlalchemy import exists, or_, select
from sqlalchemy.orm import aliased
from sqlalchemy.dialects.postgresql import insert

from .config import settings
from .db import SessionLocal
from .livekit_connection import LOCAL_ID, Connection, _recording_storage_client, recording_connection
from .models import Class, Recording, RecordingStatus, utcnow
from .ws import hub

logger = logging.getLogger(__name__)
IN_PROGRESS = (RecordingStatus.starting, RecordingStatus.active, RecordingStatus.processing)


def queue_publication(db, part: Recording) -> None:
    group = part.capture_group
    if not group or db.get(Recording, group):
        return
    first = db.scalar(
        select(Recording).where(Recording.capture_group == group).order_by(Recording.started_at, Recording.id).limit(1)
    ) or part
    db.execute(insert(Recording).values(
        id=group,
        class_id=first.class_id,
        status=RecordingStatus.processing,
        started_by=first.started_by,
        started_at=first.started_at,
        recording_provider_id=first.recording_provider_id,
        object_key=f"chalkline/recordings/{first.class_id}/{group}.mp4" if first.object_key else None,
    ).on_conflict_do_nothing(index_elements=["id"]))


def finish_room_capture(db, klass: Class) -> list[tuple[str, Connection]]:
    parts = list(db.scalars(select(Recording).where(
        Recording.class_id == klass.id,
        (Recording.status.in_((RecordingStatus.starting, RecordingStatus.active))) | Recording.paused_at.is_not(None),
    )))
    captures = []
    for part in parts:
        part.paused_at = None
        if part.status in (RecordingStatus.starting, RecordingStatus.active) and part.egress_id:
            captures.append((part.egress_id, recording_connection(db, part, klass)))
        queue_publication(db, part)
    klass.recording_enabled = False
    return captures


def _delete_part_files(part: Recording, root: Path, storage, client) -> None:
    if part.object_key and part.object_key.endswith(".m3u8") and client:
        prefix = part.object_key.rsplit("/", 1)[0] + "/"
        for page in client.get_paginator("list_objects_v2").paginate(Bucket=storage["bucket"], Prefix=prefix):
            objects = [{"Key": item["Key"]} for item in page.get("Contents", [])]
            if objects:
                result = client.delete_objects(Bucket=storage["bucket"], Delete={"Objects": objects})
                if result.get("Errors"):
                    raise RuntimeError("Could not remove temporary recording segments")
    elif part.object_key and client:
        client.delete_object(Bucket=storage["bucket"], Key=part.object_key)
    elif part.file_name:
        (root / Path(part.file_name).name).unlink(missing_ok=True)
    if part.egress_id and not part.object_key:
        (root / f"{Path(part.egress_id).name}.json").unlink(missing_ok=True)


def _download_cloud_part(part: Recording, destination: Path, directory: Path, storage, client) -> None:
    prefix, playlist_name = part.object_key.rsplit("/", 1)
    bucket = storage["bucket"]
    with tempfile.TemporaryDirectory(dir=directory, prefix="hls-") as work:
        playlist = Path(work) / playlist_name
        client.download_file(bucket, part.object_key, str(playlist))
        segments = set()
        for line in playlist.read_text(encoding="utf-8").splitlines():
            line = line.strip()
            if line.startswith("#"):
                if "URI=" in line.upper() or line.startswith("#EXT-X-STREAM-INF"):
                    raise ValueError("Unexpected HLS playlist directive")
            elif line:
                if not re.fullmatch(r"[A-Za-z0-9_.-]+\.ts", line):
                    raise ValueError("Unexpected HLS segment path")
                segments.add(line)
        if not segments:
            raise ValueError("No recording segments found")
        for name in segments:
            client.download_file(bucket, f"{prefix}/{name}", str(playlist.parent / name))
        subprocess.run(
            ["ffmpeg", "-nostdin", "-v", "error", "-protocol_whitelist", "file", "-i", str(playlist),
             "-map", "0:v:0", "-map", "0:a:0", "-c", "copy", str(destination)],
            check=True, timeout=3600, capture_output=True,
        )


def _assemble(db, publication: Recording, parts: list[Recording]) -> None:
    complete = [part for part in parts if part.status == RecordingStatus.completed and part.file_name]
    if not complete:
        raise ValueError("No capture part could be recovered")
    root = Path(settings.recordings_dir)
    storage = recording_connection(db, publication).storage if publication.object_key else None
    if publication.object_key and not storage:
        raise ValueError("Recording storage is unavailable")
    client = _recording_storage_client(storage) if storage else None
    filename = f"{publication.id}.mp4"
    with tempfile.TemporaryDirectory(dir=root, prefix=".assemble-") as work:
        directory = Path(work)
        manifest = directory / "parts.txt"
        names = []
        for index, part in enumerate(complete):
            destination = directory / f"part-{index}.mp4"
            if client and part.object_key and part.object_key.endswith(".m3u8"):
                _download_cloud_part(part, destination, directory, storage, client)
            elif client and part.object_key:
                client.download_file(storage["bucket"], part.object_key, str(destination))
            else:
                destination.symlink_to((root / Path(part.file_name).name).resolve(strict=True))
            names.append(destination.name)
        output = directory / filename
        if len(names) == 1 and publication.recording_provider_id not in (None, LOCAL_ID):
            subprocess.run(
                ["ffmpeg", "-nostdin", "-v", "error", "-i", names[0], "-map", "0", "-c", "copy",
                 "-movflags", "+faststart", str(output)],
                cwd=directory, check=True, timeout=1800, capture_output=True,
            )
        elif len(names) == 1:
            shutil.copyfile(directory / names[0], output)
        else:
            manifest.write_text("".join(f"file '{name}'\n" for name in names))
            subprocess.run(
                ["ffmpeg", "-nostdin", "-v", "error", "-f", "concat", "-safe", "1", "-i", str(manifest),
                 "-map", "0", "-c", "copy", "-movflags", "+faststart", str(output)],
                check=True, timeout=1800, capture_output=True,
            )
        duration = subprocess.run(
            ["ffprobe", "-v", "error", "-show_entries", "format=duration",
             "-of", "default=noprint_wrappers=1:nokey=1", str(output)],
            check=True, timeout=60, capture_output=True, text=True,
        )
        publication.size_bytes = output.stat().st_size
        publication.duration_sec = round(float(duration.stdout))
        if client:
            client.upload_file(str(output), storage["bucket"], publication.object_key, ExtraArgs={"ContentType": "video/mp4"})
        else:
            os.replace(output, root / filename)
    publication.file_name = filename
    publication.compression_pending = settings.recording_compression_enabled
    if not publication.compression_pending:
        publication.status = RecordingStatus.completed
    publication.ended_at = utcnow()
    db.commit()

    for part in parts:
        try:
            _delete_part_files(part, root, storage, client)
        except Exception:
            logger.warning("Could not remove private capture part %s", part.id)
            continue
        db.delete(part)
    db.commit()


def _publish_one(*, cloud_only: bool):
    part = aliased(Recording)
    provider = Recording.recording_provider_id
    queue = provider != LOCAL_ID if cloud_only else True
    if not cloud_only and settings.recording_publication_local_only:
        queue = or_(provider.is_(None), provider == LOCAL_ID)
    with SessionLocal() as db:
        publication = db.scalar(
            select(Recording).where(
                Recording.status == RecordingStatus.processing,
                Recording.file_name.is_(None),
                queue,
                exists(select(part.id).where(part.capture_group == Recording.id)),
                ~exists(select(part.id).where(part.capture_group == Recording.id, part.status.in_(IN_PROGRESS))),
            ).order_by(Recording.started_at).limit(1).with_for_update(skip_locked=True)
        )
        if not publication:
            return None
        parts = list(db.scalars(select(Recording).where(
            Recording.capture_group == publication.id
        ).order_by(Recording.started_at, Recording.id)))
        room_id, recording_id = str(publication.class_id), str(publication.id)
        try:
            _assemble(db, publication, parts)
            return room_id, recording_id, "processing" if publication.compression_pending else "ready"
        except Exception:
            db.rollback()
            logger.exception("Could not publish recording %s", recording_id)
            publication = db.get(Recording, publication.id)
            if publication and publication.status == RecordingStatus.processing:
                publication.status = RecordingStatus.failed
                publication.error = "Could not assemble the recording. The captured parts were retained."
                publication.ended_at = utcnow()
                db.commit()
            return room_id, recording_id, "failed"


async def publication_worker(*, cloud_only: bool = False) -> None:
    Path(settings.recordings_dir).mkdir(parents=True, exist_ok=True)
    while True:
        try:
            result = await asyncio.to_thread(_publish_one, cloud_only=cloud_only)
            if result:
                room_id, recording_id, event = result
                await hub.broadcast(room_id, {
                    "type": "recording", "event": event, "recording_id": recording_id,
                })
                continue
        except Exception:
            logger.exception("Recording publication worker failed")
        await asyncio.sleep(2)


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO)
    asyncio.run(publication_worker(cloud_only=True))
