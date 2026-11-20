"""LiveKit integration: token minting, room administration and egress recording."""
from __future__ import annotations

import logging
import os
from datetime import datetime, timedelta, timezone

from livekit import api

from .config import settings

log = logging.getLogger("gradroom.livekit")


def _client() -> api.LiveKitAPI:
    return api.LiveKitAPI(url=settings.livekit_url, api_key=settings.livekit_api_key, api_secret=settings.livekit_api_secret)


def room_name(class_id: str) -> str:
    return f"class-{class_id}"


def build_token(
    *,
    identity: str,
    name: str,
    room: str,
    can_publish: bool,
    can_subscribe: bool,
    room_admin: bool,
    can_publish_sources: list[str] | None = None,
    metadata: str | None = None,
) -> str:
    grants = api.VideoGrants(
        room_join=True,
        room=room,
        can_publish=can_publish,
        can_subscribe=can_subscribe,
        can_publish_data=True,
        room_admin=room_admin,
        can_publish_sources=can_publish_sources or (["camera", "microphone", "screen_share"] if can_publish else []),
    )
    token = (
        api.AccessToken(settings.livekit_api_key, settings.livekit_api_secret)
        .with_identity(identity)
        .with_name(name)
        .with_grants(grants)
        .with_ttl(timedelta(hours=6))
    )
    if metadata:
        token = token.with_metadata(metadata)
    return token.to_jwt()


async def ensure_room(room: str) -> None:
    """Create the room if missing. Safe to call repeatedly."""
    client = _client()
    try:
        await client.room.create_room(api.CreateRoomRequest(name=room, empty_timeout=300, max_participants=30))
        log.info("created room %s", room)
    except Exception as exc:  # already exists / transient
        log.debug("create_room %s: %s", room, exc)
    finally:
        await client.aclose()


async def delete_room(room: str) -> None:
    client = _client()
    try:
        await client.room.delete_room(api.DeleteRoomRequest(room=room))
    except Exception as exc:
        log.warning("delete_room %s failed: %s", room, exc)
    finally:
        await client.aclose()


async def list_rooms() -> list[dict]:
    client = _client()
    try:
        res = await client.room.list_rooms(api.ListRoomsRequest())
        return [
            {
                "name": r.name,
                "participants": r.num_participants,
                "created_at": r.creation_time,
                "active_recording": r.active_recording,
            }
            for r in res.rooms
        ]
    finally:
        await client.aclose()


async def remove_participant(room: str, identity: str) -> None:
    client = _client()
    try:
        await client.room.remove_participant(api.RoomParticipantIdentity(room=room, identity=identity))
    finally:
        await client.aclose()


async def mute_all(room: str) -> None:
    client = _client()
    try:
        res = await client.room.list_participants(api.ListParticipantsRequest(room=room))
        for p in res.participants:
            for track in p.tracks:
                if track.type == api.TrackType.AUDIO:
                    await client.room.mute_published_track(
                        api.MuteRoomTrackRequest(room=room, identity=p.identity, track_sid=track.sid, muted=True)
                    )
    finally:
        await client.aclose()


async def count_participants(room: str) -> int:
    client = _client()
    try:
        res = await client.room.list_participants(api.ListParticipantsRequest(room=room))
        return len(res.participants)
    except Exception:
        return 0
    finally:
        await client.aclose()


async def start_recording(room: str, class_id: str) -> str:
    """Start a room-composite MP4 recording, return the egress id."""
    client = _client()
    try:
        stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
        filename = f"{class_id}-{stamp}.mp4"
        req = api.RoomCompositeEgressRequest(
            room_name=room,
            layout="grid",
            audio_only=False,
            video_only=False,
            file_outputs=[
                api.EncodedFileOutput(
                    file_type=api.EncodedFileType.MP4,
                    filepath=f"/out/videos/{filename}",
                    disable_manifest=False,
                )
            ],
            advanced=api.EncodingOptions(width=1280, height=720, framerate=15),
        )
        info = await client.egress.start_room_composite_egress(req)
        log.info("egress started %s -> %s", info.egress_id, filename)
        return info.egress_id
    finally:
        await client.aclose()


async def stop_recording(egress_id: str) -> None:
    client = _client()
    try:
        await client.egress.stop_egress(api.StopEgressRequest(egress_id=egress_id))
    except Exception as exc:
        log.warning("stop_egress %s failed: %s", egress_id, exc)
    finally:
        await client.aclose()
