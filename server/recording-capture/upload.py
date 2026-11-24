"""Copy committed capture chunks to a private S3 bucket and acknowledge each upload."""
import argparse
import hashlib
import os
from pathlib import Path
import tempfile
import uuid

import boto3
from botocore.exceptions import ClientError


def upload_chunk(client, bucket: str, key: str, path: Path, digest: str) -> None:
    try:
        with path.open("rb") as stream:
            client.put_object(
                Bucket=bucket,
                Key=key,
                Body=stream,
                ContentLength=path.stat().st_size,
                ContentType="application/octet-stream",
                Metadata={"sha256": digest},
                IfNoneMatch="*",
            )
    except ClientError as error:
        if error.response.get("ResponseMetadata", {}).get("HTTPStatusCode") != 412:
            raise

    saved = client.head_object(Bucket=bucket, Key=key)
    if saved["ContentLength"] != path.stat().st_size or saved["Metadata"].get("sha256") != digest:
        raise ValueError(f"Remote chunk does not match the local file: {path.name}")


def sync(directory: Path, bucket: str, recording: uuid.UUID, endpoint: str | None) -> None:
    client = boto3.client("s3", endpoint_url=endpoint)
    for chunk in sorted([*directory.glob("*.rtp"), *directory.glob("*.event.json")]):
        with chunk.open("rb") as stream:
            digest = hashlib.file_digest(stream, "sha256").hexdigest()
        receipt = chunk.with_suffix(".uploaded")
        if receipt.exists() and receipt.read_text().strip() == digest:
            continue

        upload_chunk(client, bucket, f"recordings/{recording}/capture/{chunk.name}", chunk, digest)
        with tempfile.NamedTemporaryFile(mode="w", dir=directory, delete=False) as marker:
            temporary = Path(marker.name)
            try:
                marker.write(digest + "\n")
                marker.flush()
                os.fsync(marker.fileno())
                temporary.replace(receipt)
            finally:
                temporary.unlink(missing_ok=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path)
    parser.add_argument("recording", type=uuid.UUID)
    parser.add_argument("--bucket", required=True)
    parser.add_argument("--endpoint")
    args = parser.parse_args()
    sync(args.directory, args.bucket, args.recording, args.endpoint)
