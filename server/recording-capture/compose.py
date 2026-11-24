"""Render an offline preview from unpacked Chalkline tracks using FFmpeg."""
import argparse
import json
import os
from pathlib import Path
import subprocess
import tempfile


def paused_intervals(capture: Path | None, first: int, last: int) -> list[tuple[float, float]]:
    if capture is None:
        return []
    pauses = []
    paused_at = None
    for event in sorted(capture.glob("*.event.json")):
        timestamp = int(event.name.split(".")[0])
        command = json.loads(event.read_text())
        if command["state"] == "paused":
            paused_at = timestamp if paused_at is None else paused_at
        elif paused_at is not None:
            start, finish = max(first, paused_at), min(last, timestamp)
            if start < finish:
                pauses.append(((start - first) / 1e9, (finish - first) / 1e9))
            paused_at = None
    if paused_at is not None and max(first, paused_at) < last:
        pauses.append(((max(first, paused_at) - first) / 1e9, (last - first) / 1e9))
    return pauses


def render(directory: Path, output: Path, capture: Path | None = None) -> None:
    tracks = json.loads((directory / "tracks.json").read_text())
    if not tracks:
        raise ValueError("No playable tracks")
    first = min(track["first_unix_ns"] for track in tracks)
    last = max(track["last_unix_ns"] for track in tracks)
    duration = max((last - first) / 1e9, 0.1)
    args = ["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", "-filter_complex_threads", "2"]
    for track in tracks:
        source = Path(track["file"])
        if source.name != track["file"]:
            raise ValueError("Invalid track filename")
        args.extend(["-threads", "1", "-i", str(directory / source)])

    filters = [f"color=c=black:s=1920x1080:r=30:d={duration:.6f}[background]"]
    video = [
        (index, track)
        for index, track in enumerate(tracks)
        if track["track"]["source"] in ("CAMERA", "SCREEN_SHARE")
    ]
    # Cameras sit below presentations. Earlier tracks receive priority when
    # multiple cameras or screens overlap, and ended tracks reveal the layer below.
    video.sort(
        key=lambda item: (
            item[1]["track"]["source"] == "SCREEN_SHARE",
            -item[1]["first_unix_ns"],
        )
    )
    stage = "background"
    for index, track in video:
        start = (track["first_unix_ns"] - first) / 1e9
        filters.append(
            f"[{index}:v]scale=1920:1080:force_original_aspect_ratio=decrease,"
            f"pad=1920:1080:(ow-iw)/2:(oh-ih)/2,setsar=1,"
            f"setpts=PTS-STARTPTS+{start:.6f}/TB[v{index}]"
        )
        filters.append(f"[{stage}][v{index}]overlay=eof_action=pass:repeatlast=0[stage{index}]")
        stage = f"stage{index}"

    audio = []
    for index, track in enumerate(tracks):
        codec = track["track"]["codec"]["MimeType"]
        if not codec.lower().startswith("audio/"):
            continue
        delay_ms = (track["first_unix_ns"] - first) // 1_000_000
        filters.append(
            f"[{index}:a]aresample=48000:async=1:first_pts=0,adelay={delay_ms}:all=1[a{index}]"
        )
        audio.append(f"[a{index}]")
    if audio:
        filters.append(
            f'{"".join(audio)}amix=inputs={len(audio)}:duration=longest:dropout_transition=1,'
            "alimiter=limit=0.8:level=false,apad[mix]"
        )

    pauses = paused_intervals(capture, first, last)
    if pauses:
        excluded = "+".join(f"between(t,{a:.6f},{b:.6f})" for a, b in pauses)
        subtract = "+".join(f"gte(T,{b:.6f})*{b-a:.6f}" for a, b in pauses)
        filters.append(f"[{stage}]select='not({excluded})',setpts='PTS-({subtract})/TB'[video]")
        stage = "video"
        if audio:
            filters.append(f"[mix]aselect='not({excluded})',asetpts='PTS-({subtract})/TB'[sound]")
        duration -= sum(b - a for a, b in pauses)
    args.extend(["-filter_complex", ";".join(filters), "-map", f"[{stage}]"])
    if audio:
        args.extend(["-map", "[sound]" if pauses else "[mix]", "-c:a", "aac", "-b:a", "192k"])
    args.extend([
        "-t", f"{duration:.6f}", "-c:v", "libx264", "-preset", "veryfast",
        "-pix_fmt", "yuv420p", "-crf", "21", "-threads", "2", "-movflags", "+faststart",
    ])
    descriptor, name = tempfile.mkstemp(suffix=".mp4", dir=output.parent)
    os.close(descriptor)
    temporary = Path(name)
    try:
        subprocess.run([*args, str(temporary)], check=True)
        with temporary.open("rb") as file:
            os.fsync(file.fileno())
        os.replace(temporary, output)
    finally:
        temporary.unlink(missing_ok=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("tracks", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--capture", type=Path, help="Read pause boundaries from the capture timeline")
    args = parser.parse_args()
    render(args.tracks, args.output, args.capture)
