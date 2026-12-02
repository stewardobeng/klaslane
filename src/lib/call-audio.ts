import { ConnectionState, Track, TrackEvent, type Room } from "livekit-client";

// Older DOM and LiveKit types only describe the boolean form. Requesting the
// all-playback mode as an ideal lets browsers fall back to regular echo cancellation.
const echoCancellation = { ideal: "all" } as unknown as ConstrainBoolean;

export type MicrophoneMode = "standard" | "less-filtering" | "virtual-mixer";

export function microphoneMode(value: string | undefined): MicrophoneMode {
  return value === "less-filtering" || value === "virtual-mixer" ? value : "standard";
}

export function microphoneCapture(mode: MicrophoneMode = "standard") {
  return {
    echoCancellation:
      mode === "virtual-mixer" ? false : mode === "less-filtering" ? true : echoCancellation,
    noiseSuppression: mode === "standard",
    autoGainControl: mode !== "virtual-mixer",
    channelCount: mode === "virtual-mixer" ? { ideal: 2 } : 1,
  };
}

export function canRetryMicrophoneCapture(error: unknown) {
  return (
    error instanceof Error &&
    ["NotFoundError", "OverconstrainedError", "NotReadableError"].includes(error.name)
  );
}

export async function enableRoomMicrophone(room: Room) {
  const device = room.options.audioCaptureDefaults?.deviceId;
  const requested =
    typeof device === "string" ? device : Array.isArray(device) ? undefined : device?.exact;
  try {
    await room.localParticipant.setMicrophoneEnabled(true);
    return false;
  } catch (error) {
    if (!requested || requested === "default" || !canRetryMicrophoneCapture(error)) throw error;
    await room.switchActiveDevice("audioinput", "default", false);
    await room.localParticipant.setMicrophoneEnabled(true);
    return true;
  }
}

export async function waitForMicrophoneInput(stream: MediaStream) {
  const [track] = stream.getAudioTracks();
  // Virtual drivers can briefly expose a track while replacing their input endpoint.
  await new Promise<void>((resolve) => window.setTimeout(resolve, 350));
  if (!track || track.readyState !== "live" || track.muted) {
    throw new DOMException("The microphone disconnected while opening.", "NotReadableError");
  }
  return track;
}

export async function switchRoomMicrophone(room: Room, deviceId: string) {
  const participant = room.localParticipant;
  const microphone = participant.getTrackPublication(Track.Source.Microphone)?.audioTrack;
  const input = deviceId || "default";
  if (!microphone || microphone.isMuted) {
    await room.switchActiveDevice("audioinput", input, Boolean(deviceId));
    return;
  }

  const previous = microphone.mediaStreamTrack;
  const capture = (room.options.audioCaptureDefaults ??= {});
  const device = deviceId ? { exact: input } : input;
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { ...capture, deviceId: device },
  });
  try {
    const track = await waitForMicrophoneInput(stream);
    if (
      room.state !== ConnectionState.Connected ||
      participant.getTrackPublication(Track.Source.Microphone)?.audioTrack !== microphone ||
      microphone.mediaStreamTrack !== previous ||
      microphone.isMuted
    ) {
      throw new DOMException("The current microphone changed.", "AbortError");
    }
    await microphone.replaceTrack(track, false);
    capture.deviceId = device;
    microphone.emit(TrackEvent.Restarted, microphone);
  } finally {
    for (const opened of stream.getTracks()) {
      if (opened !== microphone.mediaStreamTrack) opened.stop();
    }
  }
}
