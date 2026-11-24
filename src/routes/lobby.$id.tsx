import { microphoneCapture } from "@/lib/call-audio";
import { ThemeToggle } from "@/components/app/ThemeToggle";
import { useIsMobile } from "@/hooks/use-mobile";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowRight, Mic, MicOff, Video, VideoOff, Volume2 } from "lucide-react";
import { ParticipantAvatar } from "@/components/app/RoomStage";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { api, type Klass } from "@/lib/api";
import {
  readCallPreferences,
  rememberCallPreferences,
  useCallDisplayName,
} from "@/lib/call-preferences";
import {
  loadRoomSession,
  loadSession,
  readRoomResume,
  saveRoomSession,
  useSession,
} from "@/lib/session";
import { checkSpeaker, supportsSpeakerSelection, useSpeakerTest } from "@/lib/speaker";

export const Route = createFileRoute("/lobby/$id")({
  head: () => ({ meta: [{ title: "Pre-join — Chalkline" }] }),
  component: Lobby,
});

function microphoneConstraints(deviceId?: string): MediaStreamConstraints {
  return {
    audio: {
      ...microphoneCapture,
      ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
    },
  };
}

async function captureDevice(kind: "camera" | "microphone", deviceId: string, fallback: boolean) {
  const capture = (id: string) =>
    navigator.mediaDevices.getUserMedia(
      kind === "camera"
        ? { video: id ? { deviceId: { exact: id } } : true }
        : microphoneConstraints(id),
    );
  try {
    return { input: await capture(deviceId), deviceId };
  } catch (error) {
    if (
      !deviceId ||
      !fallback ||
      !(error instanceof DOMException) ||
      !["NotFoundError", "OverconstrainedError", "NotReadableError"].includes(error.name)
    )
      throw error;
    return { input: await capture(""), deviceId: "" };
  }
}

function setMeterLevel(meter: HTMLDivElement | null, level: number) {
  const percent = Math.round(level);
  meter?.style.setProperty("--mic-level", `${percent}%`);
  meter?.setAttribute("aria-valuenow", String(percent));
}

function microphoneLevel(analyser: AnalyserNode, samples: Float32Array<ArrayBuffer>) {
  analyser.getFloatTimeDomainData(samples);
  const power = samples.reduce((sum, sample) => sum + sample * sample, 0) / samples.length;
  const decibels = 10 * Math.log10(power);
  return Math.max(0, Math.min(100, ((decibels + 54) / 54) * 100));
}

function MicrophoneLevel({ track }: { track: MediaStreamTrack | null }) {
  const leftMeter = useRef<HTMLDivElement>(null);
  const rightMeter = useRef<HTMLDivElement>(null);
  const channelCount = track?.getSettings().channelCount ?? 1;

  useEffect(() => {
    const leftElement = leftMeter.current;
    const rightElement = rightMeter.current;
    setMeterLevel(leftElement, 0);
    setMeterLevel(rightElement, 0);
    if (!track || !window.AudioContext) return;

    const context = new AudioContext();
    const source = context.createMediaStreamSource(new MediaStream([track]));
    const splitter = context.createChannelSplitter(2);
    const left = context.createAnalyser();
    const right = channelCount > 1 ? context.createAnalyser() : left;
    left.fftSize = right.fftSize = 1024;
    source.connect(splitter);
    splitter.connect(left, 0);
    if (right !== left) splitter.connect(right, 1);

    const samples = new Float32Array(left.fftSize);
    let leftLevel = 0;
    let rightLevel = 0;
    const timer = window.setInterval(() => {
      const liveLeft = microphoneLevel(left, samples);
      const liveRight = right === left ? liveLeft : microphoneLevel(right, samples);
      leftLevel = Math.max(liveLeft, leftLevel - 9);
      rightLevel = Math.max(liveRight, rightLevel - 9);
      setMeterLevel(leftElement, leftLevel);
      setMeterLevel(rightElement, rightLevel);
    }, 70);

    const resume = () => {
      if (context.state === "suspended") void context.resume().catch(() => undefined);
    };
    resume();
    window.addEventListener("pointerdown", resume);
    window.addEventListener("keydown", resume);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("pointerdown", resume);
      window.removeEventListener("keydown", resume);
      source.disconnect();
      splitter.disconnect();
      void context.close().catch(() => undefined);
    };
  }, [track, channelCount]);

  const mode = track
    ? channelCount === 1
      ? "Mono"
      : channelCount === 2
        ? "Stereo"
        : `${channelCount} channels`
    : "Mic off";

  return (
    <div className="min-w-0">
      <div className="mb-1.5 flex items-center justify-between gap-2 text-xs">
        <span className="font-medium">Mic level</span>
        <span className="text-muted-foreground">{mode}</span>
      </div>
      <div className="grid grid-cols-[0.8rem_minmax(0,1fr)] items-center gap-x-2 gap-y-1.5">
        {(
          [
            ["L", "Left microphone input level", leftMeter],
            ["R", "Right microphone input level", rightMeter],
          ] as const
        ).map(([label, name, ref]) => (
          <div key={label} className="contents">
            <span
              aria-hidden="true"
              className="font-mono text-[10px] leading-none text-muted-foreground"
            >
              {label}
            </span>
            <div
              ref={ref}
              role="meter"
              aria-label={name}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={0}
              className="mic-level-track h-2.5 min-w-0"
            >
              <span className="mic-level-fill" aria-hidden="true">
                {Array.from({ length: 24 }, (_, index) => (
                  <span key={index} />
                ))}
              </span>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function Lobby() {
  const { id } = Route.useParams();
  const nav = useNavigate();
  const { user, loading } = useSession();
  const owner = loading ? undefined : (user?.id ?? null);
  const attempt = owner === undefined ? null : `${id}:${owner ?? "guest"}`;
  const [preview, setPreview] = useState<string | null>(null);

  useEffect(() => {
    void loadSession();
  }, []);

  useEffect(() => {
    if (owner === undefined || attempt === null) return;
    const previous = readRoomResume(id, owner);
    if (!previous) {
      setPreview(attempt);
      return;
    }
    let active = true;
    void api
      .resumeRoom(id, previous.guest)
      .then((join) => {
        if (!active) return;
        if (join?.status !== "admitted" || join.participant.id !== previous.participantId) {
          setPreview(attempt);
          return;
        }
        saveRoomSession(id, {
          ...join,
          preferenceOwner: owner,
          media: previous.media,
        });
        void nav({ to: "/room/$id", params: { id }, replace: true });
      })
      .catch(() => {
        if (active) setPreview(attempt);
      });
    return () => {
      active = false;
    };
  }, [id, owner, attempt, nav]);

  if (attempt === null || preview !== attempt) {
    return (
      <main className="flex min-h-dvh flex-col">
        <p role="status" className="m-auto p-5 text-sm font-semibold text-muted-foreground">
          Opening session…
        </p>
      </main>
    );
  }

  return <LobbyPreview key={attempt} />;
}

function LobbyPreview() {
  const compact = useIsMobile();
  const [devicesOpen, setDevicesOpen] = useState(false);
  const { id } = Route.useParams();
  const nav = useNavigate();
  const { user, loading } = useSession();
  const owner = loading ? undefined : (user?.id ?? null);
  const stored = loadRoomSession(id);
  const saved =
    stored?.preferenceOwner === undefined || stored.preferenceOwner === owner ? stored : null;
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const [klass, setKlass] = useState<Klass | null>(null);
  const [name, setName] = useCallDisplayName(owner, saved?.participant.display_name);
  const [camOn, setCamOn] = useState(false);
  const [microphone, setMicrophoneTrack] = useState<MediaStreamTrack | null>(null);
  const [previewReady, setPreviewReady] = useState(false);
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [cameraId, setCameraId] = useState("");
  const [microphoneId, setMicrophoneId] = useState("");
  const [speakerId, setSpeakerId] = useState("");
  const [switchingCamera, setSwitchingCamera] = useState(false);
  const [switchingMicrophone, setSwitchingMicrophone] = useState(false);
  const [switchingSpeaker, setSwitchingSpeaker] = useState(false);
  const [mediaError, setMediaError] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const { testing, play: playSpeakerTest, stop: stopSpeakerTest } = useSpeakerTest();
  const canChooseSpeaker = supportsSpeakerSelection();

  useEffect(() => {
    let active = true;
    api
      .klass(id, undefined, saved?.participant_token ?? undefined)
      .then((value) => {
        if (active) setKlass(value);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [id, owner, saved?.participant_token]);

  const refreshDevices = useCallback(async (stream: MediaStream) => {
    const list = await navigator.mediaDevices?.enumerateDevices().catch(() => []);
    if (streamRef.current === stream) setDevices(list ?? []);
  }, []);

  useEffect(() => {
    if (!microphone) return;
    const onEnded = () =>
      setMicrophoneTrack((current) => (current === microphone ? null : current));
    microphone.addEventListener("ended", onEnded);
    return () => microphone.removeEventListener("ended", onEnded);
  }, [microphone]);

  useEffect(() => {
    if (owner === undefined) return;
    const preferences = readCallPreferences(owner);
    const stream = new MediaStream();
    const roomSession = loadRoomSession(id);
    const tabMedia =
      roomSession?.preferenceOwner === undefined || roomSession.preferenceOwner === owner
        ? roomSession?.media
        : undefined;
    const media = tabMedia ?? readRoomResume(id, owner)?.media;
    const preferredCamera = media?.cameraId ?? preferences.cameraId ?? "";
    const preferredMicrophone = media?.microphoneId ?? preferences.microphoneId ?? "";
    const preferredSpeaker = canChooseSpeaker
      ? (media?.speakerId ?? preferences.speakerId ?? "")
      : "";
    streamRef.current = stream;
    if (videoRef.current) videoRef.current.srcObject = stream;
    setPreviewReady(false);
    setCamOn(false);
    setMicrophoneTrack(null);
    setSwitchingCamera(false);
    setSwitchingMicrophone(false);
    setSwitchingSpeaker(false);
    setCameraId(preferredCamera);
    setMicrophoneId(preferredMicrophone);
    setSpeakerId(preferredSpeaker);
    setMediaError("");
    const mediaDevices = navigator.mediaDevices;
    const onDeviceChange = () => void refreshDevices(stream);
    mediaDevices?.addEventListener("devicechange", onDeviceChange);

    async function preview() {
      const [camera, microphone] = await Promise.allSettled([
        media?.camera !== false && mediaDevices
          ? captureDevice("camera", preferredCamera, true)
          : undefined,
        media?.microphone !== false && mediaDevices
          ? captureDevice("microphone", preferredMicrophone, true)
          : undefined,
      ]);
      const openedCamera = camera.status === "fulfilled" ? camera.value : undefined;
      const openedMicrophone = microphone.status === "fulfilled" ? microphone.value : undefined;
      const cameraTrack = openedCamera?.input.getVideoTracks()[0];
      const micTrack = openedMicrophone?.input.getAudioTracks()[0];
      if (streamRef.current !== stream) {
        cameraTrack?.stop();
        micTrack?.stop();
        return;
      }
      if (cameraTrack) stream.addTrack(cameraTrack);
      if (micTrack) stream.addTrack(micTrack);
      setCameraId(openedCamera?.deviceId ?? preferredCamera);
      setMicrophoneId(openedMicrophone?.deviceId ?? preferredMicrophone);
      setCamOn(Boolean(cameraTrack));
      setMicrophoneTrack(micTrack ?? null);
      const speaker = await checkSpeaker(preferredSpeaker).then(
        () => preferredSpeaker,
        () => "",
      );
      if (streamRef.current !== stream) return;
      setSpeakerId(speaker);
      setPreviewReady(true);
      if (camera.status === "rejected" || microphone.status === "rejected") {
        setMediaError("Some devices are unavailable. You can still join the class.");
      } else if (
        speaker !== preferredSpeaker ||
        (openedCamera && openedCamera.deviceId !== preferredCamera) ||
        (openedMicrophone && openedMicrophone.deviceId !== preferredMicrophone)
      ) {
        setMediaError("A saved device is unavailable. The preview is using the system default.");
      }
      await refreshDevices(stream);
    }
    void preview();
    return () => {
      mediaDevices?.removeEventListener("devicechange", onDeviceChange);
      streamRef.current = null;
      stream.getTracks().forEach((track) => track.stop());
    };
  }, [id, owner, canChooseSpeaker, refreshDevices]);

  async function setCamera(enabled: boolean, deviceId = cameraId, remember = false) {
    const stream = streamRef.current;
    if (!stream || switchingCamera || owner === undefined) return;
    setMediaError("");
    if (!enabled) {
      stream.getVideoTracks().forEach((track) => {
        stream.removeTrack(track);
        track.stop();
      });
      setCamOn(false);
      return;
    }
    setSwitchingCamera(true);
    try {
      const selected = await captureDevice("camera", deviceId, !remember);
      const [camera] = selected.input.getVideoTracks();
      if (!camera) throw new Error("No camera track");
      if (streamRef.current !== stream) {
        camera.stop();
        return;
      }
      stream.getVideoTracks().forEach((track) => {
        stream.removeTrack(track);
        track.stop();
      });
      stream.addTrack(camera);
      setCameraId(selected.deviceId);
      if (remember) rememberCallPreferences(owner, { cameraId: selected.deviceId });
      setCamOn(true);
      await refreshDevices(stream);
    } catch {
      if (streamRef.current === stream)
        setMediaError(
          "Could not open that camera. Check your browser permissions or try another camera.",
        );
    } finally {
      if (streamRef.current === stream) setSwitchingCamera(false);
    }
  }

  async function setMicrophone(enabled: boolean, deviceId = microphoneId, remember = false) {
    const stream = streamRef.current;
    if (!stream || switchingMicrophone || owner === undefined) return;
    setMediaError("");
    if (!enabled) {
      stream.getAudioTracks().forEach((track) => {
        stream.removeTrack(track);
        track.stop();
      });
      setMicrophoneTrack(null);
      return;
    }

    setSwitchingMicrophone(true);
    try {
      const selected = await captureDevice("microphone", deviceId, !remember);
      const [track] = selected.input.getAudioTracks();
      if (!track) throw new Error("No microphone track");
      if (streamRef.current !== stream) {
        track.stop();
        return;
      }
      stream.getAudioTracks().forEach((previous) => {
        stream.removeTrack(previous);
        previous.stop();
      });
      stream.addTrack(track);
      setMicrophoneTrack(track);
      setMicrophoneId(selected.deviceId);
      if (remember) rememberCallPreferences(owner, { microphoneId: selected.deviceId });
      await refreshDevices(stream);
    } catch {
      if (streamRef.current === stream)
        setMediaError(
          "Could not open that microphone. Check your browser permissions or choose another microphone.",
        );
    } finally {
      if (streamRef.current === stream) setSwitchingMicrophone(false);
    }
  }

  async function selectSpeaker(deviceId: string) {
    const stream = streamRef.current;
    if (!stream || owner === undefined || switchingSpeaker) return;
    stopSpeakerTest();
    setSwitchingSpeaker(true);
    setMediaError("");
    try {
      await checkSpeaker(deviceId);
      if (streamRef.current !== stream) return;
      setSpeakerId(deviceId);
      rememberCallPreferences(owner, { speakerId: deviceId });
    } catch {
      if (streamRef.current === stream)
        setMediaError(
          "Could not select that speaker. Check the connection or browser permissions.",
        );
    } finally {
      if (streamRef.current === stream) setSwitchingSpeaker(false);
    }
  }

  async function enter(useDevices = true) {
    if (busy || owner === undefined) return;
    setBusy(true);
    setError("");
    try {
      const join =
        saved && (!user || saved.participant.role === "guest")
          ? await api.myState(id, saved.participant_token ?? "")
          : await api.join(id, name.trim() || user?.name || "Guest");
      saveRoomSession(id, {
        ...join,
        preferenceOwner: owner,
        media: {
          camera: useDevices && camOn,
          microphone: useDevices && Boolean(microphone),
          cameraId,
          microphoneId,
          speakerId,
        },
      });
      if (name.trim())
        rememberCallPreferences(owner, { displayName: join.participant.display_name });
      stopSpeakerTest();
      streamRef.current?.getTracks().forEach((track) => track.stop());
      void nav({ to: "/room/$id", params: { id } });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not join the class");
    } finally {
      setBusy(false);
    }
  }

  const savedGuest = saved?.participant.role === "guest";
  const awaitsAdmission =
    klass?.waiting_room && !klass.is_host && (!klass.classroom_id || savedGuest);
  const joinLabel = klass?.is_meeting ? "Join meeting" : "Join class";
  const cameras = devices.filter(
    (device) => device.kind === "videoinput" && device.deviceId && device.deviceId !== "default",
  );
  const microphones = devices.filter(
    (device) => device.kind === "audioinput" && device.deviceId && device.deviceId !== "default",
  );
  const speakers = devices.filter(
    (device) => device.kind === "audiooutput" && device.deviceId && device.deviceId !== "default",
  );

  return (
    <main className="flex min-h-dvh flex-col">
      <div className="mx-auto grid w-full max-w-6xl flex-1 content-center items-center gap-8 px-4 py-8 sm:px-8 sm:py-12 lg:grid-cols-[minmax(0,1.55fr)_minmax(0,1fr)] lg:gap-14">
        <section
          aria-label="Camera preview"
          className="min-w-0 overflow-hidden rounded-xl border bg-card"
        >
          <div className="relative isolate aspect-video overflow-hidden border-b bg-tile">
            <video
              ref={videoRef}
              autoPlay
              playsInline
              muted
              className={`absolute inset-0 h-full w-full -scale-x-100 object-cover ${camOn ? "" : "invisible"}`}
            />
            <span
              aria-hidden="true"
              className="absolute top-3 left-3 z-10 rounded-md bg-status-neutral px-2 py-1 text-xs font-semibold text-white"
            >
              Camera preview
            </span>
            {!camOn && (
              <div className="absolute inset-0 flex flex-col items-center justify-center gap-3">
                <ParticipantAvatar
                  name={name || "Guest"}
                  className="size-14 text-xl sm:size-20 sm:text-3xl"
                />
                <span className="text-xs text-muted-foreground sm:text-sm">
                  {previewReady ? "Camera is off" : "Preparing preview…"}
                </span>
              </div>
            )}
          </div>
          <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 px-3 py-3 sm:gap-5 sm:px-4">
            <MicrophoneLevel track={microphone} />
            <div className="flex gap-2">
              <Button
                type="button"
                size="icon"
                variant={microphone ? "secondary" : "destructive"}
                className="size-10 shadow-none"
                onClick={() => void setMicrophone(!microphone)}
                disabled={!previewReady || switchingMicrophone || busy}
                aria-label={microphone ? "Mute microphone" : "Unmute microphone"}
              >
                {microphone ? <Mic className="size-5" /> : <MicOff className="size-5" />}
              </Button>
              <Button
                type="button"
                size="icon"
                variant={camOn ? "secondary" : "destructive"}
                className="size-10 shadow-none"
                onClick={() => void setCamera(!camOn)}
                disabled={!previewReady || switchingCamera || busy}
                aria-label={camOn ? "Turn camera off" : "Turn camera on"}
              >
                {camOn ? <Video className="size-5" /> : <VideoOff className="size-5" />}
              </Button>
            </div>
          </div>
          <details open={!compact || devicesOpen} className="border-t">
            <summary
              hidden={!compact}
              className="cursor-pointer px-3 py-3 text-sm font-semibold"
              onClick={(event) => {
                event.preventDefault();
                setDevicesOpen(!devicesOpen);
              }}
            >
              Camera, microphone, and speaker
            </summary>
            <div className="grid gap-3 px-3 pb-3 pt-1 sm:px-4 md:pt-3">
            <div className="grid items-center gap-2 min-[385px]:grid-cols-[7rem_minmax(0,1fr)]">
              <Label htmlFor="microphone">Microphone</Label>
              <select
                id="microphone"
                className="h-10 min-w-0 w-full rounded-lg border border-input bg-card px-2.5 text-sm disabled:bg-muted disabled:text-muted-foreground"
                value={microphoneId}
                disabled={!previewReady || switchingMicrophone || busy}
                onChange={(event) => {
                  const deviceId = event.target.value;
                  if (microphone) void setMicrophone(true, deviceId, true);
                  else {
                    setMicrophoneId(deviceId);
                    setMediaError("");
                    if (owner !== undefined)
                      rememberCallPreferences(owner, { microphoneId: deviceId });
                  }
                }}
              >
                <option value="">System default</option>
                {microphoneId &&
                  !microphones.some((device) => device.deviceId === microphoneId) && (
                    <option value={microphoneId}>Previously selected microphone</option>
                  )}
                {microphones.map((device, index) => (
                  <option key={device.deviceId} value={device.deviceId}>
                    {device.label || `Microphone ${index + 1}`}
                  </option>
                ))}
              </select>
            </div>
            <div className="grid items-center gap-2 min-[385px]:grid-cols-[7rem_minmax(0,1fr)]">
              <Label htmlFor="camera">Camera</Label>
              <select
                id="camera"
                className="h-10 min-w-0 w-full rounded-lg border border-input bg-card px-2.5 text-sm disabled:bg-muted disabled:text-muted-foreground"
                value={cameraId}
                disabled={!previewReady || switchingCamera || busy}
                onChange={(event) => {
                  const deviceId = event.target.value;
                  if (camOn) void setCamera(true, deviceId, true);
                  else {
                    setCameraId(deviceId);
                    setMediaError("");
                    if (owner !== undefined) rememberCallPreferences(owner, { cameraId: deviceId });
                  }
                }}
              >
                <option value="">System default</option>
                {cameraId && !cameras.some((device) => device.deviceId === cameraId) && (
                  <option value={cameraId}>Previously selected camera</option>
                )}
                {cameras.map((device, index) => (
                  <option key={device.deviceId} value={device.deviceId}>
                    {device.label || `Camera ${index + 1}`}
                  </option>
                ))}
              </select>
            </div>
            <div className="grid items-center gap-2 min-[385px]:grid-cols-[7rem_minmax(0,1fr)]">
              <Label htmlFor="speaker">Speaker</Label>
              <div className="flex min-w-0 gap-2">
                <select
                  id="speaker"
                  className="h-10 w-full min-w-0 rounded-lg border border-input bg-card px-2.5 text-sm disabled:bg-muted disabled:text-muted-foreground"
                  value={speakerId}
                  disabled={!canChooseSpeaker || !previewReady || switchingSpeaker || busy}
                  onChange={(event) => void selectSpeaker(event.target.value)}
                >
                  <option value="">System default</option>
                  {speakerId && !speakers.some((device) => device.deviceId === speakerId) && (
                    <option value={speakerId}>Previously selected speaker</option>
                  )}
                  {speakers.map((device, index) => (
                    <option key={device.deviceId} value={device.deviceId}>
                      {device.label || `Speaker ${index + 1}`}
                    </option>
                  ))}
                </select>
                <Button
                  type="button"
                  variant="outline"
                  className="h-auto shrink-0"
                  size="sm"
                  aria-label="Test speaker"
                  disabled={!previewReady || switchingSpeaker || testing || busy}
                  onClick={() => {
                    setMediaError("");
                    void playSpeakerTest(speakerId).catch(() =>
                      setMediaError("Could not play the test sound."),
                    );
                  }}
                >
                  <Volume2 className="size-4" /> {testing ? "Playing…" : "Test"}
                </Button>
              </div>
            </div>
            </div>
          </details>
          {mediaError && (
            <p role="status" className="border-t px-3 py-3 text-sm text-warning sm:px-4">
              {mediaError}
            </p>
          )}
        </section>

        <section className="px-1 sm:px-2 lg:pl-0">
          <div className="mb-2 flex items-center justify-between gap-2">
            <p className="text-sm font-semibold text-primary">Before you join</p>
            <ThemeToggle className="size-9" />
          </div>
          <h1 className="text-[clamp(2rem,4vw,3.35rem)] leading-tight font-bold tracking-[-0.045em] wrap-anywhere">
            {klass?.title ?? "Join a live class"}
          </h1>
          {klass?.description && (
            <p className="mt-3 text-sm leading-relaxed text-muted-foreground">
              {klass.description}
            </p>
          )}
          <form
            className="mt-6 space-y-4"
            onSubmit={(event) => {
              event.preventDefault();
              if (previewReady) void enter();
            }}
          >
            <div className="space-y-2">
              <Label htmlFor="display">Display name</Label>
              <Input
                id="display"
                value={name}
                disabled={loading || busy || savedGuest || (!user && Boolean(saved))}
                onChange={(event) => setName(event.target.value)}
              />
            </div>
            {awaitsAdmission && (
              <p className="text-sm text-muted-foreground">
                The host will admit you from the waiting room.
              </p>
            )}
            {error && (
              <p
                role="alert"
                className="rounded-xl bg-destructive p-3 text-sm font-medium text-destructive-foreground"
              >
                {error}
              </p>
            )}
            <Button
              type="submit"
              className="h-11 w-full justify-between px-4 shadow-none"
              size="lg"
              disabled={
                busy || !previewReady || switchingCamera || switchingMicrophone || switchingSpeaker
              }
            >
              {busy ? "Joining…" : awaitsAdmission ? "Request to join" : joinLabel}
              <ArrowRight className="size-4" />
            </Button>
            {!previewReady && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={busy || loading}
                onClick={() => void enter(false)}
              >
                Join without mic or camera
              </Button>
            )}
          </form>
        </section>
      </div>
    </main>
  );
}
