"""Validate uploaded profile photos and store only resized images."""
from __future__ import annotations

import uuid
from io import BytesIO
from pathlib import Path

from fastapi import HTTPException, Response, UploadFile
from PIL import Image, ImageOps, UnidentifiedImageError

from .config import settings

MAX_BYTES = 5 * 1024 * 1024
MAX_PIXELS = 24_000_000
AVATAR_SIZE = (384, 384)


def avatar_path(user_id: uuid.UUID, version: uuid.UUID) -> Path:
    return Path(settings.uploads_dir) / "avatars" / user_id.hex / f"{version.hex}.webp"


def avatar_response(user_id: uuid.UUID, version: uuid.UUID) -> Response:
    try:
        content = avatar_path(user_id, version).read_bytes()
    except FileNotFoundError:
        raise HTTPException(status_code=404, detail="Photo not found.") from None
    return Response(content, media_type="image/webp", headers={"Cache-Control": "no-store"})


def normalize_avatar(photo: UploadFile) -> bytes:
    raw = photo.file.read(MAX_BYTES + 1)
    if len(raw) > MAX_BYTES:
        raise HTTPException(status_code=413, detail="Choose a photo smaller than 5 MB.")
    try:
        with Image.open(BytesIO(raw), formats=("JPEG", "PNG", "WEBP")) as source:
            if source.width * source.height > MAX_PIXELS:
                raise HTTPException(status_code=413, detail="Choose a photo under 24 megapixels.")
            if source.format == "JPEG":
                source.draft("RGB", (768, 768))
            image = ImageOps.exif_transpose(source)
            mode = "RGBA" if image.has_transparency_data else "RGB"
            square = ImageOps.fit(image.convert(mode), AVATAR_SIZE, Image.Resampling.LANCZOS)
            output = BytesIO()
            square.save(output, format="WEBP", quality=86, exif=b"", icc_profile=b"", xmp=b"")
            return output.getvalue()
    except (UnidentifiedImageError, OSError, ValueError, Image.DecompressionBombError) as exc:
        raise HTTPException(status_code=422, detail="Choose a valid JPEG, PNG, or WebP photo.") from exc
