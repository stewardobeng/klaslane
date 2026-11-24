# LiveKit recording capture pilot

Capture subscribes to the room with a dedicated room-scoped LiveKit token. It stores
encoded RTP and RTCP sender reports. It does not capture a browser, decode video, mix
audio, or encode the final MP4.

Build with `docker build -t chalkline-capture:pilot .`. Supply
`CAPTURE_DIRECTORY`, `LIVEKIT_URL`, and `LIVEKIT_TOKEN` to the container.
The output directory must be private, writable by the container user, and backed by
persistent storage. Each recorder must have its own directory and identity. Use an
expiring subscriber-only token with a hidden identity for pilot sessions.

Publish the initial `control.json` file before launching. Use atomic replacement for
commands. The document has a `state` of `recording`, `paused`, or `stopped`, and a
nonnegative integer `revision`. Increment the revision for each state change.
`status.json` acknowledges the command. A paused acknowledgement follows the last
committed chunk. A stopped acknowledgement confirms capture closed its last chunk.
`reconnecting` signals that the room or inbound media is unavailable. A capture restarted
with the same directory reads the persisted command and leaves committed chunks intact.
Timestamped `*.event.json` files preserve observed control and connection transitions.

Committed `*.rtp` files contain the ASCII marker `CLRTP1\n`, the big-endian 32-bit
length of the UTF-8 JSON track header, and the header. Each record has a big-endian
uint64 Unix receive time in nanoseconds, a big-endian uint32 length with the high bit
set for RTCP sender reports, then packet bytes. The track header includes the
publication SID, participant identity, source, codec parameters and SSRC. Incomplete
files use a dot-prefixed temporary name and must not be treated as committed chunks.

`upload.py` uses boto3 and standard AWS credentials to copy committed chunks and timeline events to a
private S3-compatible bucket. Run it periodically with one capture directory and its
recording UUID. The uploader records an acknowledgement only after verifying the remote
size and SHA-256 metadata. It retains local chunks. Off-host recovery depends on an
external bucket and upload supervision.

The pilot does not replace production Egress. Classroom buttons, abandoned room
finalization, and a worker that reconstructs and exports the recording must be
integrated before rollout.

## Offline preview

After capture stops, run `capture unpack CAPTURE_DIRECTORY OUTPUT_DIRECTORY` on
the committed chunks. The unpacker recovers VP8 and Opus as separate WebM tracks.
It leaves the capture spool intact, including tracks the preview does not support.
Use `python compose.py OUTPUT_DIRECTORY preview.mp4 --capture CAPTURE_DIRECTORY` with
FFmpeg to render the pilot 1080p preview. The preview uses a presentation over a
camera and mixes the captured audio tracks. It uses packet arrival time to align
tracks. Production export still needs sender-report-based alignment, the classroom
recording lifecycle, background job supervision, and off-host recovery testing.
