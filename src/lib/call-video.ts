import {
  Track,
  VideoPreset,
  VideoPresets,
  type LocalParticipant,
  type TrackPublishDefaults,
  type VideoResolution,
} from "livekit-client";

import { presentationResolution } from "@/lib/presentation-quality";

export { presentationResolution };

export const cameraResolution = VideoPresets.h720.resolution;

const presentationEncoding = new VideoPreset(
  presentationResolution.width,
  presentationResolution.height,
  12_000_000,
  30,
  "high",
).encoding;

export const screenShareModes = {
  slides: {
    label: "Slides and documents",
    description: "Sharper text, spreadsheets, and code",
    resolution: { ...presentationResolution, frameRate: 24 },
    contentHint: "text",
  },
  motion: {
    label: "Video and motion",
    description: "Smoother playback and scrolling",
    resolution: { ...presentationResolution, frameRate: 30 },
    contentHint: "motion",
  },
} as const;

export type ScreenShareMode = keyof typeof screenShareModes;

export function screenShareMode(value: string | undefined): ScreenShareMode {
  return value === "motion" ? "motion" : "slides";
}

const screenShareLow = new VideoPreset(960, 540, 1_500_000, 18, "medium");
const screenShareMid = [
  new VideoPreset(1920, 1080, 5_500_000, 30, "medium"),
  new VideoPreset(1280, 720, 2_800_000, 27, "medium"),
];

export const callVideoEncodings = {
  videoEncoding: { ...VideoPresets.h720.encoding, maxBitrate: 1_500_000 },
  videoSimulcastLayers: [VideoPresets.h180, VideoPresets.h360],
} satisfies TrackPublishDefaults;

async function limitScreenCapture(track: MediaStreamTrack, target: VideoResolution) {
  const { width, height, frameRate } = track.getSettings();
  const fps = target.frameRate ?? 30;
  if (width && height) {
    const portrait = height > width;
    const maxWidth = portrait ? target.height : target.width;
    const maxHeight = portrait ? target.width : target.height;
    const scale = Math.min(1, maxWidth / width, maxHeight / height);
    if (scale < 1) {
      // Bound the selected surface after capture, using its original proportions.
      try {
        const constraints: MediaTrackConstraints & { resizeMode: string } = {
          width: { ideal: Math.floor(width * scale), max: maxWidth },
          height: { ideal: Math.floor(height * scale), max: maxHeight },
          frameRate: { max: fps },
          resizeMode: "crop-and-scale",
        };
        await track.applyConstraints(constraints);
        return;
      } catch {
        // Some browsers support a frame-rate limit but cannot resize a shared surface.
      }
    }
  }
  if (frameRate === undefined || frameRate > fps) {
    await track.applyConstraints({ frameRate: { max: fps } }).catch(() => undefined);
  }
}

export async function shareVideoTrack(
  participant: LocalParticipant,
  capture: MediaStreamTrack,
  mode: ScreenShareMode,
) {
  const existing = participant.getTrackPublication(Track.Source.ScreenShare)?.videoTrack;
  const degradationPreference = mode === "slides" ? "maintain-resolution" : "maintain-framerate";
  if (existing) {
    const previous = existing.mediaStreamTrack;
    await existing.replaceTrack(capture, false);
    if (previous !== capture) previous.stop();
    await existing.setDegradationPreference(degradationPreference).catch(() => undefined);
  } else {
    const { width, height } = capture.getSettings();
    const shortEdge = Math.min(
      width ?? presentationResolution.width,
      height ?? presentationResolution.height,
    );
    const mid = screenShareMid.find((layer) => layer.height < shortEdge * 0.9);
    await participant.publishTrack(capture, {
      source: Track.Source.ScreenShare,
      videoCodec: "vp8",
      degradationPreference,
      // A replacement track keeps the publication and its initial encoding limits.
      screenShareEncoding: presentationEncoding,
      screenShareSimulcastLayers: [
        ...(screenShareLow.height < shortEdge * 0.9 ? [screenShareLow] : []),
        ...(mid ? [mid] : []),
      ],
    });
  }
  const oldAudio = participant.getTrackPublication(Track.Source.ScreenShareAudio)?.audioTrack;
  if (oldAudio) await participant.unpublishTrack(oldAudio).catch(() => oldAudio.stop());
}

export async function startScreenShare(
  participant: LocalParticipant,
  audio: boolean,
  mode: ScreenShareMode,
) {
  const { resolution, contentHint } = screenShareModes[mode];
  const tracks = await participant.createScreenTracks({
    audio,
    resolution,
    contentHint,
    selfBrowserSurface: "exclude",
    systemAudio: "exclude",
  });
  const video = tracks.find((track) => track.source === Track.Source.ScreenShare);
  if (!video) {
    tracks.forEach((track) => track.stop());
    throw new Error("No screen or window was selected.");
  }

  try {
    await limitScreenCapture(video.mediaStreamTrack, resolution);
    await shareVideoTrack(participant, video.mediaStreamTrack, mode);
  } catch (error) {
    tracks.forEach((track) => track.stop());
    throw error;
  }
  // Full-display and window audio can contain the meeting's playback.
  const isBrowserTab = video.mediaStreamTrack.getSettings().displaySurface === "browser";
  for (const track of tracks) {
    if (track === video) continue;
    if (isBrowserTab) await participant.publishTrack(track).catch(() => track.stop());
    else track.stop();
  }
}
