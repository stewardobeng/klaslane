import { presentationResolution } from "@/lib/presentation-quality";

export type MediaPresentation = {
  name: string;
  kind: "video" | "audio";
  track: MediaStreamTrack;
  audioTrack: MediaStreamTrack;
  media: HTMLMediaElement;
  play: () => Promise<void>;
  close: () => void;
};

function loadMedia(media: HTMLMediaElement, url: string, signal: AbortSignal) {
  signal.throwIfAborted();
  return new Promise<void>((resolve, reject) => {
    const listeners = new AbortController();
    const options = { once: true, signal: listeners.signal };
    const timeout = window.setTimeout(
      () => finish(new Error("This media file took too long to open.")),
      15000,
    );

    function finish(error?: unknown) {
      listeners.abort();
      window.clearTimeout(timeout);
      if (error) reject(error);
      else resolve();
    }

    media.addEventListener("loadeddata", () => finish(), options);
    media.addEventListener(
      "error",
      () => finish(new Error("This browser could not play the selected file.")),
      options,
    );
    signal.addEventListener("abort", () => finish(signal.reason), options);
    media.src = url;
    media.load();
  });
}

export async function openMediaPresentation(
  file: File,
  kind: MediaPresentation["kind"],
  signal: AbortSignal,
): Promise<MediaPresentation> {
  if (!file.size) throw new Error("Choose a media file that isn't empty.");
  const canvas = Object.assign(document.createElement("canvas"), { width: 1280, height: 720 });
  const context = canvas.getContext("2d");
  if (!context || typeof canvas.captureStream !== "function" || !window.AudioContext) {
    throw new Error("This browser does not support sharing media files in the room.");
  }
  const video = kind === "video" ? document.createElement("video") : null;
  const media = video ?? document.createElement("audio");
  if (video) video.playsInline = true;
  media.preload = "auto";

  const url = URL.createObjectURL(file);
  let audioContext: AudioContext | undefined;
  let videoStream: MediaStream | undefined;
  let audioStream: MediaStream | undefined;
  let frameTimer: number | undefined;
  let pausedTimer: number | undefined;

  function close() {
    window.clearInterval(frameTimer);
    window.clearInterval(pausedTimer);
    media.pause();
    media.removeAttribute("src");
    media.load();
    URL.revokeObjectURL(url);
    videoStream?.getTracks().forEach((track) => track.stop());
    audioStream?.getTracks().forEach((track) => track.stop());
    void audioContext?.close().catch(() => undefined);
  }

  try {
    await loadMedia(media, url, signal);
    signal.throwIfAborted();
    if (video && video.videoWidth > 0 && video.videoHeight > 0) {
      const portrait = video.videoHeight > video.videoWidth;
      const horizontalLimit = portrait
        ? presentationResolution.height
        : presentationResolution.width;
      const verticalLimit = portrait ? presentationResolution.width : presentationResolution.height;
      const scale = Math.min(
        1,
        horizontalLimit / video.videoWidth,
        verticalLimit / video.videoHeight,
      );
      canvas.width = Math.max(2, Math.floor((video.videoWidth * scale) / 2) * 2);
      canvas.height = Math.max(2, Math.floor((video.videoHeight * scale) / 2) * 2);
    }
    const { width, height } = canvas;
    const audio = new AudioContext();
    audioContext = audio;
    const source = audio.createMediaElementSource(media);
    const destination = audio.createMediaStreamDestination();
    source.connect(destination);
    source.connect(audio.destination);

    const draw = () => {
      // Keep the last decoded frame while the media element seeks or buffers.
      if (video && (video.seeking || video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA)) return;
      context.fillStyle = "#121815";
      context.fillRect(0, 0, width, height);
      if (video && video.videoWidth) {
        const scale = Math.min(width / video.videoWidth, height / video.videoHeight);
        const w = video.videoWidth * scale;
        const h = video.videoHeight * scale;
        context.drawImage(video, (width - w) / 2, (height - h) / 2, w, h);
      } else if (!video) {
        context.fillStyle = "#88d6a8";
        context.textAlign = "center";
        context.font = "600 30px system-ui";
        context.fillText("Shared audio", width / 2, height / 2 - 20);
        context.fillStyle = "#edf6f0";
        context.font = "36px system-ui";
        context.fillText(file.name, width / 2, height / 2 + 40, width - 120);
      }
    };
    draw();
    videoStream = canvas.captureStream(video ? 30 : 5);
    audioStream = destination.stream;
    const [track] = videoStream.getVideoTracks();
    const [audioTrack] = audioStream.getAudioTracks();
    if (!track || !audioTrack) throw new Error("Could not create a media presentation stream.");
    track.contentHint = video ? "motion" : "detail";
    audioTrack.contentHint = "music";

    if (video) {
      frameTimer = window.setInterval(() => {
        if (!video.paused && !video.ended) draw();
      }, 1000 / 30);
      media.addEventListener("seeked", draw);
    }
    pausedTimer = window.setInterval(draw, 750);
    return {
      name: file.name,
      kind,
      track,
      audioTrack,
      media,
      play: async () => {
        await Promise.all([audio.resume(), media.play()]);
      },
      close: () => {
        media.removeEventListener("seeked", draw);
        close();
      },
    };
  } catch (error) {
    close();
    throw error;
  }
}
