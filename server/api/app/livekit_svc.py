"""LiveKit integration: token minting, room administration and egress recording."""
from __future__ import annotations

import logging
from datetime import datetime, timedelta, timezone
from urllib.parse import urlencode

from aiohttp import ClientTimeout
from livekit import api

from .config import settings
from .livekit_connection import Connection, connection_for

log = logging.getLogger("gradroom.livekit")


def _client(connection: Connection | None = None, *, timeout_seconds: int = 6) -> api.LiveKitAPI:
    endpoint = connection or connection_for()
    return api.LiveKitAPI(
        url=endpoint.api_url, api_key=endpoint.api_key, api_secret=endpoint.api_secret,
        timeout=ClientTimeout(total=timeout_seconds),
    )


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
    connection: Connection | None = None,
) -> str:
    endpoint = connection or connection_for()
    grants = api.VideoGrants(
        room_join=True,
        room=room,
        can_publish=can_publish,
        can_subscribe=can_subscribe,
        can_publish_data=True,
        room_admin=room_admin,
        can_publish_sources=(
            can_publish_sources if can_publish_sources is not None
            else (["camera", "microphone", "screen_share", "screen_share_audio"] if can_publish else [])
        ),
    )
    token = (
        api.AccessToken(endpoint.api_key, endpoint.api_secret)
        .with_identity(identity)
        .with_name(name)
        .with_grants(grants)
        .with_ttl(timedelta(hours=6) if room_admin else timedelta(minutes=10))
    )
    if metadata:
        token = token.with_metadata(metadata)
    return token.to_jwt()


async def ensure_room(room: str, connection: Connection | None = None, *, seats: int = 30) -> None:
    """Create the room if missing. Safe to call repeatedly."""
    client = _client(connection)
    try:
        await client.room.create_room(api.CreateRoomRequest(name=room, empty_timeout=300, max_participants=seats))
        log.info("created room %s", room)
    finally:
        await client.aclose()


async def delete_room(room: str, connection: Connection | None = None) -> None:
    client = _client(connection)
    try:
        await client.room.delete_room(api.DeleteRoomRequest(room=room))
    except Exception as exc:
        log.warning("delete_room %s failed: %s", room, exc)
    finally:
        await client.aclose()


async def list_rooms(connection: Connection | None = None) -> list[dict]:
    client = _client(connection)
    try:
        res = await client.room.list_rooms(api.ListRoomsRequest())
        return [
            {
                "name": r.name,
                "participants": r.num_participants,
                "max_participants": r.max_participants,
                "created_at": r.creation_time,
                "active_recording": r.active_recording,
            }
            for r in res.rooms
        ]
    finally:
        await client.aclose()


async def remove_participant(room: str, identity: str, connection: Connection | None = None) -> None:
    client = _client(connection)
    try:
        await client.room.remove_participant(api.RoomParticipantIdentity(room=room, identity=identity))
    finally:
        await client.aclose()


async def rename_participant(room: str, identity: str, name: str, connection: Connection | None = None) -> None:
    client = _client(connection)
    try:
        await client.room.update_participant(
            api.UpdateParticipantRequest(room=room, identity=identity, name=name)
        )
    finally:
        await client.aclose()


async def turn_off_media(room: str, identity: str, source: api.TrackSource, connection: Connection | None = None) -> None:
    client = _client(connection)
    try:
        participant = await client.room.get_participant(api.RoomParticipantIdentity(room=room, identity=identity))
        for track in participant.tracks:
            if track.source == source and not track.muted:
                await client.room.mute_published_track(
                    api.MuteRoomTrackRequest(room=room, identity=identity, track_sid=track.sid, muted=True)
                )
    finally:
        await client.aclose()


async def set_publish_sources(room: str, identity: str, sources: list, connection: Connection | None = None) -> None:
    client = _client(connection)
    try:
        participant = await client.room.get_participant(api.RoomParticipantIdentity(room=room, identity=identity))
        permission = api.ParticipantPermission()
        permission.CopyFrom(participant.permission)
        permission.can_publish = bool(sources)
        permission.can_publish_sources[:] = sources
        await client.room.update_participant(
            api.UpdateParticipantRequest(room=room, identity=identity, permission=permission)
        )
    finally:
        await client.aclose()


async def mute_all(room: str, connection: Connection | None = None) -> None:
    client = _client(connection)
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


async def count_participants(room: str, connection: Connection | None = None) -> int:
    client = _client(connection)
    try:
        res = await client.room.list_participants(api.ListParticipantsRequest(room=room))
        return len(res.participants)
    except Exception:
        return 0
    finally:
        await client.aclose()


def recording_encoding() -> api.EncodingOptions:
    return api.EncodingOptions(
        width=1920, height=1080, framerate=30,
        video_codec=api.VideoCodec.H264_HIGH, video_bitrate=10000,
        audio_codec=api.AudioCodec.AAC, audio_bitrate=192, audio_frequency=48000,
    )


def recording_upload(storage: dict) -> api.S3Upload:
    return api.S3Upload(
        bucket=storage["bucket"], region=storage["region"],
        access_key=storage["access_key"], secret=storage["secret"],
        endpoint=storage.get("endpoint") or "", force_path_style=bool(storage.get("endpoint")),
    )


async def start_web_recording(
    room: str, class_id: str, part_id: str, media: Connection, recorder: Connection, object_key: str | None,
) -> api.EgressInfo:
    token = (api.AccessToken(media.api_key, media.api_secret)
             .with_identity(f"recorder-{part_id}").with_ttl(timedelta(minutes=10))
             .with_grants(api.VideoGrants(
                 room=room, room_join=True, can_subscribe=True, can_publish=False,
                 can_publish_data=False, can_update_own_metadata=False, hidden=True, recorder=True,
             )).to_jwt())
    fragment = urlencode({"url": media.public_url, "token": token})
    template = (f"{settings.public_origin.rstrip('/')}/api/v1/recording-template/"
                if object_key else settings.recording_template_url)
    request = api.WebEgressRequest(url=f"{template}#{fragment}", await_start_signal=True, advanced=recording_encoding())
    if object_key:
        # Segmented Cloud capture can continue beyond the MP4 job limit.
        request.segment_outputs.append(api.SegmentedFileOutput(
            protocol=api.SegmentedFileProtocol.HLS_PROTOCOL,
            filename_prefix=object_key.removesuffix(".m3u8"), playlist_name=object_key, segment_duration=10,
            s3=recording_upload(recorder.storage),
        ))
    else:
        request.file_outputs.append(api.EncodedFileOutput(
            file_type=api.EncodedFileType.MP4, filepath=f"/out/videos/{class_id}-{part_id}.mp4",
        ))
    client = _client(recorder, timeout_seconds=30)
    try:
        return await client.egress.start_web_egress(request)
    finally:
        await client.aclose()


async def start_recording(room: str, class_id: str, connection: Connection | None = None, *, object_key: str | None = None, part_id: str | None = None) -> api.EgressInfo:
    """Request a room-composite MP4 recording."""
    client = _client(connection, timeout_seconds=30)
    try:
        stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
        filename = f"{class_id}-{part_id or stamp}.mp4"
        output = api.EncodedFileOutput(
            file_type=api.EncodedFileType.MP4, filepath=f"/out/videos/{filename}", disable_manifest=False
        )
        template = settings.recording_template_url
        if object_key:
            storage = connection.storage
            output.filepath = object_key
            output.s3.CopyFrom(recording_upload(storage))
            template = f"{settings.public_origin.rstrip('/')}/api/v1/recording-template/"
        req = api.RoomCompositeEgressRequest(
            room_name=room,
            custom_base_url=template,
            audio_only=False,
            video_only=False,
            file_outputs=[output],
            advanced=recording_encoding(),
        )
        info = await client.egress.start_room_composite_egress(req)
        log.info("egress started %s -> %s", info.egress_id, filename)
        return info
    finally:
        await client.aclose()


async def stop_recording(egress_id: str, connection: Connection | None = None) -> None:
    client = _client(connection, timeout_seconds=30)
    try:
        await client.egress.stop_egress(api.StopEgressRequest(egress_id=egress_id))
    finally:
        await client.aclose()


async def recording_status(egress_id: str, connection: Connection) -> api.EgressInfo | None:
    client = _client(connection)
    try:
        response = await client.egress.list_egress(api.ListEgressRequest(egress_id=egress_id))
        return next(iter(response.items), None)
    finally:
        await client.aclose()
