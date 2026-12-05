import { CameraBackgroundField } from "@/components/app/CameraBackgroundField";
import { withRoomCamera, type CameraBackground } from "@/lib/camera-background";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { Track, TrackEvent, type Room } from "livekit-client";
import { Mic, Settings, UserRound, Video, VideoOff, Volume2 } from "lucide-react";
import { MicrophoneLevel } from "@/components/app/MicrophoneLevel";
import {
  roomLayouts,
  VideoSurface,
  type RoomLayout,
  type RoomTile,
} from "@/components/app/RoomStage";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { api } from "@/lib/api";
import {
  microphoneCapture,
  microphoneMode,
  switchRoomMicrophone,
  type MicrophoneMode,
} from "@/lib/call-audio";
import { readCallPreferences, rememberCallPreferences } from "@/lib/call-preferences";
import { screenShareMode, screenShareModes, type ScreenShareMode } from "@/lib/call-video";
import {
  loadRoomSession,
  roomPreferenceOwner,
  saveConnectedRoomMedia,
  saveRoomSession,
} from "@/lib/session";
import { supportsSpeakerSelection, switchSpeaker, useSpeakerTest } from "@/lib/speaker";

type SettingsProps = {
  classId: string;
  room: Room | null;
  local: RoomTile | undefined;
  connected: boolean;
  audioBlocked: boolean;
  layout: RoomLayout;
  onLayoutChange: (layout: RoomLayout) => void;
  background: CameraBackground;
  onBackgroundChange: (value: CameraBackground) => Promise<void>;
  shareMode: ScreenShareMode;
  onShareModeChange: (mode: ScreenShareMode) => void;
  sharingScreen: boolean;
  onEndSession?: () => void;
};

const labels = { audioinput: "Microphone", audiooutput: "Speaker", videoinput: "Camera" };
const selectClass =
  "h-10 w-full min-w-0 rounded-lg border border-input bg-card px-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:bg-muted disabled:text-muted-foreground";
const tabClass = "justify-center gap-2 sm:w-full sm:justify-start sm:px-3";

export function RoomSettings({
  classId,
  room,
  local,
  connected,
  audioBlocked,
  layout,
  onLayoutChange,
  background,
  onBackgroundChange,
  shareMode,
  onShareModeChange,
  sharingScreen,
  onEndSession,
}: SettingsProps) {
  const [open, setOpen] = useState(false);
  const [micUnavailable, setMicUnavailable] = useState(false);
  const [micTrack, setMicTrack] = useState<MediaStreamTrack | null>(null);
  const [inputMode, setInputMode] = useState<MicrophoneMode>("standard");
  const microphone = room?.localParticipant.getTrackPublication(
    Track.Source.Microphone,
  )?.audioTrack;
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [selected, setSelected] = useState<Record<MediaDeviceKind, string>>({
    audioinput: "",
    audiooutput: "",
    videoinput: "",
  });
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [name, setName] = useState("");
  const [nameLocked, setNameLocked] = useState(false);
  const { testing, play, stop: stopTest } = useSpeakerTest();
  const mediaDevices = typeof navigator !== "undefined" ? navigator.mediaDevices : undefined;
  const chooseOutput = (
    mediaDevices as
      | (MediaDevices & {
          selectAudioOutput?: () => Promise<MediaDeviceInfo>;
        })
      | undefined
  )?.selectAudioOutput;
  const canChooseSpeaker = supportsSpeakerSelection();

  const deviceRead = useRef(0);
  const refresh = useCallback(async () => {
    if (!mediaDevices) return;
    const ticket = ++deviceRead.current;
    const listed = await mediaDevices.enumerateDevices();
    if (ticket === deviceRead.current) setDevices(listed.filter(({ deviceId }) => deviceId));
  }, [mediaDevices]);

  useEffect(() => {
    if (!open) return;
    let timer: number | undefined;
    let active = true;
    const listDevices = () => {
      void refresh().catch(() => {
        if (active) setError("Could not list devices. Check browser permissions.");
      });
    };
    const queueRefresh = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(listDevices, 300);
    };
    listDevices();
    mediaDevices?.addEventListener("devicechange", queueRefresh);
    window.addEventListener("focus", queueRefresh);
    return () => {
      active = false;
      deviceRead.current++;
      window.clearTimeout(timer);
      mediaDevices?.removeEventListener("devicechange", queueRefresh);
      window.removeEventListener("focus", queueRefresh);
      stopTest();
    };
  }, [open, mediaDevices, refresh, stopTest]);

  useEffect(() => {
    if (!open || !microphone) {
      setMicTrack(null);
      setMicUnavailable(false);
      return;
    }
    let watched: MediaStreamTrack | undefined;
    const updateState = () => {
      const track = microphone.mediaStreamTrack;
      const unavailable = track.readyState !== "live" || track.muted;
      setMicUnavailable(track.readyState !== "live" || (!microphone.isMuted && track.muted));
      setMicTrack(microphone.isMuted || unavailable ? null : track);
    };
    const stopWatching = () => {
      watched?.removeEventListener("mute", updateState);
      watched?.removeEventListener("unmute", updateState);
      watched?.removeEventListener("ended", updateState);
    };
    const refreshTrack = () => {
      stopWatching();
      watched = microphone.mediaStreamTrack;
      watched.addEventListener("mute", updateState);
      watched.addEventListener("unmute", updateState);
      watched.addEventListener("ended", updateState);
      updateState();
    };
    refreshTrack();
    microphone.on(TrackEvent.Restarted, refreshTrack);
    microphone.on(TrackEvent.Muted, updateState);
    microphone.on(TrackEvent.Unmuted, updateState);
    return () => {
      stopWatching();
      microphone.off(TrackEvent.Restarted, refreshTrack);
      microphone.off(TrackEvent.Muted, updateState);
      microphone.off(TrackEvent.Unmuted, updateState);
    };
  }, [open, microphone]);

  async function changeMicrophoneMode(mode: MicrophoneMode) {
    if (!room || !microphone || microphone.isMuted) return;
    const settings = microphoneCapture(mode);
    await microphone.applyConstraints(settings);
    Object.assign((room.options.audioCaptureDefaults ??= {}), settings);
    rememberCallPreferences(roomPreferenceOwner(loadRoomSession(classId)), {
      microphoneMode: mode,
    });
    setInputMode(mode);
  }

  function changeOpen(next: boolean) {
    if (next) {
      const saved = loadRoomSession(classId);
      setNameLocked(Boolean(saved?.display_name_locked));
      setName(
        (saved?.display_name_locked ? saved.participant.display_name : local?.name) ??
          saved?.participant.display_name ??
          "",
      );
      const capture = room?.options.audioCaptureDefaults;
      setInputMode(
        capture
          ? capture.echoCancellation === false
            ? "virtual-mixer"
            : capture.noiseSuppression === false
              ? "less-filtering"
              : "standard"
          : microphoneMode(readCallPreferences(roomPreferenceOwner(saved)).microphoneMode),
      );
      setSelected({
        audioinput: saved?.media?.microphoneId ?? "",
        videoinput: saved?.media?.cameraId ?? "",
        audiooutput: room?.options.audioOutput?.deviceId ?? "",
      });
      setError("");
      setNotice("");
    }
    setOpen(next);
  }

  async function changeDevice(kind: MediaDeviceKind, deviceId: string) {
    if (!room) return;
    const initial = loadRoomSession(classId);
    if (kind === "audiooutput") {
      stopTest();
      await switchSpeaker(room, deviceId);
    } else if (kind === "audioinput") {
      await switchRoomMicrophone(room, deviceId);
    } else {
      const success = await withRoomCamera(room, () =>
        room.switchActiveDevice(kind, deviceId || "default", Boolean(deviceId)),
      );
      if (deviceId && !success) throw new Error("Device could not be selected");
    }
    const saved = loadRoomSession(classId);
    if (saved && initial?.participant_token === saved.participant_token) {
      const field =
        kind === "audiooutput" ? "speakerId" : kind === "audioinput" ? "microphoneId" : "cameraId";
      rememberCallPreferences(roomPreferenceOwner(saved), { [field]: deviceId });
      saveConnectedRoomMedia(classId, saved, {
        ...saved.media,
        camera: room.localParticipant.isCameraEnabled,
        microphone: room.localParticipant.isMicrophoneEnabled,
        [field]: deviceId,
      });
    }
    setSelected((current) => ({ ...current, [kind]: deviceId }));
  }

  async function run(action: () => Promise<void>, failure: string) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await action();
    } catch (err) {
      if (!(err instanceof DOMException && err.name === "AbortError")) setError(failure);
    } finally {
      setBusy(false);
    }
  }

  async function testSpeaker() {
    setError("");
    setNotice("");
    try {
      await play(selected.audiooutput);
    } catch {
      setError("Could not play the test sound. Try the system default speaker.");
    }
  }

  function deviceField(kind: MediaDeviceKind) {
    const options = devices.filter(
      (device) => device.kind === kind && device.deviceId !== "default",
    );
    return (
      <div className="grid min-w-0 gap-2">
        <Label htmlFor={`room-${kind}`}>{labels[kind]}</Label>
        <select
          id={`room-${kind}`}
          className={selectClass}
          value={selected[kind]}
          disabled={!connected || busy || (kind === "audiooutput" && !canChooseSpeaker)}
          onChange={(event) => {
            const deviceId = event.currentTarget.value;
            void run(
              () => changeDevice(kind, deviceId),
              kind === "audioinput"
                ? "Could not open that microphone. Check that it is available in your computer’s sound inputs."
                : `Could not change the ${labels[kind].toLowerCase()}. Check the device and browser permissions.`,
            );
          }}
        >
          <option value="">System default</option>
          {selected[kind] && !options.some((device) => device.deviceId === selected[kind]) && (
            <option value={selected[kind]} disabled>
              Selected device unavailable
            </option>
          )}
          {options.map((device, index) => (
            <option key={device.deviceId} value={device.deviceId}>
              {device.label || `${labels[kind]} ${index + 1}`}
            </option>
          ))}
        </select>
        {kind === "audioinput" && mediaDevices && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="justify-self-start"
            disabled={busy}
            onClick={() =>
              void run(refresh, "Could not refresh microphones. Check browser permissions.")
            }
          >
            Refresh microphones
          </Button>
        )}
        {kind !== "audiooutput" && mediaDevices && !options.some((device) => device.label) && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="justify-self-start"
            disabled={!connected || busy}
            onClick={() =>
              void run(async () => {
                const stream = await mediaDevices.getUserMedia(
                  kind === "audioinput" ? { audio: true } : { video: true },
                );
                stream.getTracks().forEach((track) => track.stop());
                await refresh();
              }, `Could not access the ${labels[kind].toLowerCase()}. Check browser permissions.`)
            }
          >
            Allow {labels[kind].toLowerCase()} access
          </Button>
        )}
      </div>
    );
  }

  function saveName(event: FormEvent) {
    event.preventDefault();
    const nextName = name.trim();
    const saved = loadRoomSession(classId);
    const token = saved?.participant_token;
    if (!token || saved.display_name_locked || !nextName) return;
    void run(async () => {
      const participant = await api.changeDisplayName(classId, token, nextName);
      const current = loadRoomSession(classId);
      if (current?.participant_token === token) {
        saveRoomSession(classId, { ...current, participant });
        rememberCallPreferences(roomPreferenceOwner(current), {
          displayName: participant.display_name,
        });
      }
      setName(participant.display_name);
      setNotice("Display name updated.");
    }, "Could not update your display name. Try again.");
  }

  return (
    <Dialog open={open} onOpenChange={changeOpen}>
      <DialogTrigger asChild>
        <button
          type="button"
          title="Settings"
          aria-label="Settings"
          className="grid size-10 shrink-0 place-items-center rounded-lg border border-input bg-card hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring min-[380px]:size-11 sm:size-12"
        >
          <Settings className="size-5" />
        </button>
      </DialogTrigger>
      <DialogContent className="max-w-[39rem] gap-0 rounded-2xl p-0 sm:p-0">
        <div className="border-b px-5 py-4 pr-12 sm:px-6">
          <DialogTitle className="text-xl">Settings</DialogTitle>
          <DialogDescription className="mt-1.5">
            Manage your devices and how you appear in this session.
          </DialogDescription>
        </div>
        <Tabs
          defaultValue="audio"
          className="flex min-w-0 flex-col sm:flex-row"
          onValueChange={() => {
            setError("");
            setNotice("");
          }}
        >
          <TabsList
            aria-label="Settings categories"
            className="grid h-auto shrink-0 grid-cols-3 gap-1 rounded-none border-b bg-muted p-2 sm:w-36 sm:grid-cols-1 sm:content-start sm:items-start sm:border-r sm:border-b-0 sm:p-3"
          >
            <TabsTrigger value="audio" className={tabClass}>
              <Mic className="size-4" /> Audio
            </TabsTrigger>
            <TabsTrigger value="video" className={tabClass}>
              <Video className="size-4" /> Video
            </TabsTrigger>
            <TabsTrigger value="profile" className={tabClass}>
              <UserRound className="size-4" /> Profile
            </TabsTrigger>
          </TabsList>
          <div className="min-w-0 flex-1 px-5 py-4 sm:px-6 sm:py-5">
            {!connected && (
              <p className="mb-4 text-sm text-muted-foreground">
                Device and profile controls are available once you connect.
              </p>
            )}
            <TabsContent value="audio" className="mt-0 space-y-4">
              {deviceField("audioinput")}
              <section className="space-y-3 rounded-lg border p-3">
                <MicrophoneLevel track={micTrack} />
                <p className="text-xs text-muted-foreground">
                  {micTrack
                    ? `Active input: ${micTrack.label || "Microphone"}. Speak normally to check the level.`
                    : micUnavailable
                      ? "The browser lost your microphone input. Reconnect it or select another microphone."
                      : "Unmute your microphone in the call to check the input level."}
                </p>
                <div className="grid gap-2">
                  <Label htmlFor="room-microphone-mode">Microphone processing</Label>
                  <select
                    id="room-microphone-mode"
                    className={selectClass}
                    value={inputMode}
                    disabled={!micTrack || busy}
                    onChange={(event) => {
                      const mode = microphoneMode(event.currentTarget.value);
                      void run(
                        () => changeMicrophoneMode(mode),
                        "Could not change microphone processing.",
                      );
                    }}
                  >
                    <option value="standard">Standard</option>
                    <option value="less-filtering">Less filtering</option>
                    <option value="virtual-mixer">Virtual mixer</option>
                  </select>
                  {inputMode === "virtual-mixer" && (
                    <p className="text-xs text-muted-foreground">
                      Browser echo cancellation and filtering are off. Send your mic through the
                      mixer and keep Klaslane’s speaker audio off that output.
                    </p>
                  )}
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={!connected || !microphone || microphone.isMuted || busy}
                  onClick={() =>
                    void run(async () => {
                      await changeDevice("audioinput", selected.audioinput);
                      setNotice("Microphone reconnected.");
                    }, "Could not reconnect the microphone. Try another input.")
                  }
                >
                  Reconnect microphone
                </Button>
              </section>
              {deviceField("audiooutput")}
              {!canChooseSpeaker && (
                <p className="text-xs text-muted-foreground">
                  This browser uses your system’s audio output.
                </p>
              )}
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={busy || testing}
                  onClick={() => void testSpeaker()}
                >
                  <Volume2 className="size-4" /> {testing ? "Playing test…" : "Test speaker"}
                </Button>
                {canChooseSpeaker && chooseOutput && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={!connected || busy}
                    onClick={() =>
                      void run(async () => {
                        const device = await chooseOutput.call(mediaDevices);
                        await changeDevice(
                          "audiooutput",
                          device.deviceId === "default" ? "" : device.deviceId,
                        );
                        await refresh();
                      }, "Could not select that speaker. Check browser permissions.")
                    }
                  >
                    Find another speaker
                  </Button>
                )}
                {audioBlocked && connected && (
                  <Button
                    type="button"
                    size="sm"
                    disabled={busy}
                    onClick={() =>
                      void run(async () => {
                        await room?.startAudio();
                      }, "Could not enable sound. Check your browser’s playback permissions.")
                    }
                  >
                    Enable call audio
                  </Button>
                )}
              </div>
            </TabsContent>
            <TabsContent value="video" className="mt-0 space-y-4">
              {deviceField("videoinput")}
              <CameraBackgroundField
                value={background}
                disabled={!connected || busy}
                onChange={onBackgroundChange}
              />
              <div
                className="relative flex aspect-video max-h-44 items-center justify-center overflow-hidden rounded-lg border bg-muted"
                aria-label="Camera preview"
              >
                {local?.video && local.camEnabled ? (
                  <VideoSurface track={local.video} mirror />
                ) : (
                  <p className="flex items-center gap-2 text-sm text-muted-foreground">
                    <VideoOff className="size-4" /> Camera is off
                  </p>
                )}
              </div>
              <div className="grid gap-2">
                <Label htmlFor="room-layout">Call layout</Label>
                <select
                  id="room-layout"
                  className={selectClass}
                  value={layout}
                  onChange={(e) => onLayoutChange(e.target.value as RoomLayout)}
                >
                  {Object.entries(roomLayouts).map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </select>
              </div>
              <div className="grid gap-2">
                <Label htmlFor="share-mode">Screen sharing</Label>
                <select
                  id="share-mode"
                  className={selectClass}
                  value={shareMode}
                  aria-describedby="share-mode-description"
                  onChange={(event) =>
                    onShareModeChange(screenShareMode(event.currentTarget.value))
                  }
                >
                  {Object.entries(screenShareModes).map(([mode, { label }]) => (
                    <option key={mode} value={mode}>
                      {label}
                    </option>
                  ))}
                </select>
                <p id="share-mode-description" className="text-xs text-muted-foreground">
                  {sharingScreen
                    ? "Applies the next time you start sharing."
                    : screenShareModes[shareMode].description}
                </p>
              </div>
            </TabsContent>
            <TabsContent value="profile" className="mt-0">
              <form className="space-y-4" onSubmit={saveName}>
                <div className="grid gap-2">
                  <Label htmlFor="room-display-name">Display name</Label>
                  <Input
                    id="room-display-name"
                    value={name}
                    readOnly={nameLocked}
                    onChange={(e) => setName(e.target.value)}
                    maxLength={120}
                    required
                    aria-describedby="room-name-hint"
                  />
                  <p id="room-name-hint" className="text-xs text-muted-foreground">
                    {nameLocked
                      ? "This session uses your profile name."
                      : "Everyone in this session sees this name."}
                  </p>
                </div>
                {!nameLocked && (
                  <Button type="submit" size="sm" disabled={!connected || busy || !name.trim()}>
                    Save name
                  </Button>
                )}
              </form>
            </TabsContent>
            {error && (
              <p role="alert" className="mt-3 text-sm text-destructive">
                {error}
              </p>
            )}
            {notice && (
              <p role="status" className="mt-3 text-sm text-primary">
                {notice}
              </p>
            )}
          </div>
        </Tabs>
        <div className="flex flex-wrap justify-end gap-2 border-t px-5 py-3 sm:px-6">
          {onEndSession && (
            <Button
              type="button"
              variant="destructive"
              size="sm"
              disabled={!connected}
              onClick={onEndSession}
            >
              End session for everyone
            </Button>
          )}
          <DialogClose asChild>
            <Button type="button" variant="outline" size="sm">
              Done
            </Button>
          </DialogClose>
        </div>
      </DialogContent>
    </Dialog>
  );
}
