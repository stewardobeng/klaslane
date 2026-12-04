"""Resolve a room's assigned LiveKit endpoint and its server-side credentials."""
from __future__ import annotations

import base64
import hashlib
import json
import uuid
from dataclasses import dataclass, field
from urllib.parse import urlsplit, urlunsplit

import boto3
from botocore.config import Config
from cryptography.fernet import Fernet

from .config import settings
from .models import Class, LiveKitProvider, Recording

LOCAL_ID = uuid.UUID("00000000-0000-0000-0000-000000000001")


@dataclass(frozen=True)
class Connection:
    api_url: str
    public_url: str
    api_key: str = field(repr=False)
    api_secret: str = field(repr=False)
    storage: dict | None = field(default=None, repr=False)


def _cipher() -> Fernet:
    material = b"chalkline-livekit-pool-v1\x00" + settings.jwt_secret.encode()
    return Fernet(base64.urlsafe_b64encode(hashlib.sha256(material).digest()))


def encrypt_credentials(data: dict) -> str:
    return _cipher().encrypt(json.dumps(data).encode()).decode()


def read_credentials(provider: LiveKitProvider) -> dict:
    return json.loads(_cipher().decrypt(provider.credentials.encode()))


def secure_origin(value: str, *, media: bool = False) -> str:
    try:
        url = urlsplit(value.strip())
        if (
            url.scheme not in (("https", "wss") if media else ("https",))
            or not url.hostname or url.username is not None or url.password is not None
            or url.path not in ("", "/") or url.query or url.fragment
            or any(c.isspace() for c in value.strip()) or "\\" in url.netloc
        ):
            raise ValueError
        port = url.port
    except ValueError:
        raise ValueError("Enter a secure server origin with no path or credentials") from None
    host = f"[{url.hostname}]" if ":" in url.hostname else url.hostname
    authority = f"{host}:{port}" if port and port != 443 else host
    return urlunsplit(("wss" if media else "https", authority, "", "", ""))


def connection_for(provider: LiveKitProvider | None = None) -> Connection:
    if provider is None or provider.id == LOCAL_ID:
        return Connection(settings.livekit_url, settings.livekit_public_url, settings.livekit_api_key, settings.livekit_api_secret)
    keys = read_credentials(provider)
    return Connection("https://" + provider.url.removeprefix("wss://"), provider.url, keys["api_key"], keys["api_secret"], keys.get("storage"))


def class_connection(klass: Class) -> Connection:
    return connection_for(klass.livekit_provider)


def recording_connection(db, recording: Recording, klass: Class | None = None) -> Connection:
    if recording.recording_provider_id:
        return connection_for(db.get(LiveKitProvider, recording.recording_provider_id))
    return class_connection(klass if klass is not None else db.get(Class, recording.class_id))


def _recording_storage_client(storage: dict):
    return boto3.client(
        "s3",
        region_name=storage["region"],
        endpoint_url=storage.get("endpoint"),
        aws_access_key_id=storage["access_key"],
        aws_secret_access_key=storage["secret"],
        config=Config(signature_version="s3v4", s3={"addressing_style": "path" if storage.get("endpoint") else "auto"}),
    )


def recording_file_url(storage: dict, key: str, filename: str, *, inline: bool = False) -> str:
    disposition = "inline" if inline else "attachment"
    return _recording_storage_client(storage).generate_presigned_url(
        "get_object",
        Params={
            "Bucket": storage["bucket"], "Key": key,
            "ResponseContentDisposition": f'{disposition}; filename="{filename}"',
            "ResponseContentType": "video/mp4",
            "ResponseCacheControl": "private, no-store",
        },
        # A player may seek or resume later using the resolved object URL.
        ExpiresIn=4 * 3600 if inline else 300,
    )


def delete_recording_object(storage: dict, key: str) -> None:
    _recording_storage_client(storage).delete_object(Bucket=storage["bucket"], Key=key)
