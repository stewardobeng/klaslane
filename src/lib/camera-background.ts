import { LocalVideoTrack, Track, type Room } from "livekit-client";

export const backgroundPresets = {
  slate: { label: "Slate", colors: ["#334155", "#0f172a"] },
  forest: { label: "Forest", colors: ["#225c47", "#102a2a"] },
} as const;

export type CameraBackground =
  "none" | "blur" | keyof typeof backgroundPresets | `data:image/jpeg;base64,${string}`;

export function cameraBackground(value?: string): CameraBackground {
  if (value === "blur" || value === "slate" || value === "forest") return value;
  if (value?.startsWith("data:image/jpeg;base64,")) return value as CameraBackground;
  return "none";
}

export async function readBackgroundImage(file: File): Promise<CameraBackground> {
  if (!["image/jpeg", "image/png", "image/webp"].includes(file.type) || file.size > 10_000_000) {
    throw new Error("Choose a JPG, PNG, or WebP image under 10 MB.");
  }
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const canvas = document.createElement("canvas");
    const scale = Math.min(1, 1280 / Math.max(image.naturalWidth, image.naturalHeight));
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Image processing is unavailable.");
    context.fillStyle = "#18212b";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    return cameraBackground(canvas.toDataURL("image/jpeg", 0.85));
  } catch {
    throw new Error("That image could not be opened. Try another JPG, PNG, or WebP.");
  } finally {
    URL.revokeObjectURL(url);
  }
}

function presetImage(preset: keyof typeof backgroundPresets) {
  const canvas = document.createElement("canvas");
  canvas.width = 640;
  canvas.height = 360;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Image processing is unavailable.");
  const gradient = context.createLinearGradient(0, 0, canvas.width, canvas.height);
  const [start, end] = backgroundPresets[preset].colors;
  gradient.addColorStop(0, start);
  gradient.addColorStop(1, end);
  context.fillStyle = gradient;
  context.fillRect(0, 0, canvas.width, canvas.height);
  return canvas.toDataURL("image/jpeg");
}

export class CameraBackgroundError extends Error {
  constructor() {
    super("Could not apply the camera background. Choose None or try another browser.");
  }
}

export async function applyCameraBackground(
  track: LocalVideoTrack,
  background: CameraBackground,
  waitForFirstFrame = false,
) {
  if (background === "none" && !track.getProcessor()) return;
  try {
    const { BackgroundProcessor, supportsBackgroundProcessors } =
      await import("@livekit/track-processors");
    if (!supportsBackgroundProcessors()) throw new Error("Background effects unavailable");
    const options =
      background === "none"
        ? ({ mode: "disabled" } as const)
        : background === "blur"
          ? ({ mode: "background-blur", blurRadius: 16 } as const)
          : ({
              mode: "virtual-background",
              imagePath:
                background === "slate" || background === "forest"
                  ? presetImage(background)
                  : background,
            } as const);
    const active = track.getProcessor();
    if (active && "switchTo" in active && typeof active.switchTo === "function") {
      await active.switchTo(options);
      return;
    }
    // LiveKit sends an unprocessed warm-up frame. Wait for segmentation before exposing
    // a camera that starts with an effect already selected.
    let markReady: (() => void) | undefined;
    const ready = new Promise<void>((resolve) => {
      markReady = resolve;
    });
    const processor = BackgroundProcessor({
      ...options,
      maskBlending: "binary",
      onFrameProcessed: () => {
        markReady?.();
        markReady = undefined;
      },
      assetPaths: {
        modelAssetPath:
          "https://storage.googleapis.com/mediapipe-models/image_segmenter/selfie_segmenter/float16/1/selfie_segmenter.tflite",
      },
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    let warmup: HTMLVideoElement | undefined;
    try {
      await track.setProcessor(processor);
      if (waitForFirstFrame && background !== "none") {
        const output = processor.processedTrack;
        if (!output) throw new CameraBackgroundError();
        if (options.mode === "virtual-background") await processor.switchTo(options);
        // A generator can stall until the first frame is consumed. Drain it off-screen.
        warmup = document.createElement("video");
        warmup.muted = true;
        warmup.playsInline = true;
        warmup.srcObject = new MediaStream([output]);
        void warmup.play().catch(() => undefined);
        await Promise.race([
          ready,
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new CameraBackgroundError()), 10_000);
          }),
        ]);
      }
    } catch (error) {
      if (track.getProcessor() !== processor) await processor.destroy().catch(() => undefined);
      throw error;
    } finally {
      clearTimeout(timer);
      if (warmup) {
        warmup.pause();
        warmup.srcObject = null;
      }
    }
  } catch {
    throw new CameraBackgroundError();
  }
}

const cameraOperations = new WeakMap<Room, Promise<unknown>>();

export function withRoomCamera<T>(room: Room, operation: () => Promise<T>): Promise<T> {
  const pending = cameraOperations.get(room) ?? Promise.resolve();
  const next = pending.catch(() => undefined).then(operation);
  cameraOperations.set(room, next);
  return next;
}

export async function enableRoomCamera(
  room: Room,
  background: CameraBackground,
  canPublish: () => boolean,
) {
  if (!canPublish()) return;
  const local = room.localParticipant;
  const existing = local.getTrackPublication(Track.Source.Camera)?.videoTrack;
  if (existing || background === "none") {
    return local.setCameraEnabled(true);
  }

  const [track] = await local.createTracks({ video: true });
  if (!(track instanceof LocalVideoTrack)) {
    track?.stop();
    throw new Error("Could not open the camera.");
  }
  try {
    await applyCameraBackground(track, background, true);
    if (!canPublish()) {
      track.stop();
      return;
    }
    return await local.publishTrack(track);
  } catch (error) {
    track.stop();
    throw error;
  }
}
