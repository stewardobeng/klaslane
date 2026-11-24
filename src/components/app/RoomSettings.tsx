import { useCallback, useEffect, useState, type FormEvent } from "react";
import type { Room } from "livekit-client";
import { Mic, Settings, UserRound, Video, VideoOff, Volume2 } from "lucide-react";
import { roomLayouts, VideoSurface, type RoomLayout, type RoomTile } from "@/components/app/RoomStage";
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
import { rememberCallPreferences } from "@/lib/call-preferences";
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
  shareMode,
  onShareModeChange,
  sharingScreen,
  onEndSession,
}: SettingsProps) {
  const [open, setOpen] = useState(false);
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

  const refresh = useCallback(async () => {
    if (!mediaDevices) return;
    setDevices((await mediaDevices.enumerateDevices()).filter(({ deviceId }) => deviceId));
  }, [mediaDevices]);

  useEffect(() => {
    if (!open) return;
    const listDevices = () => {
      void refresh().catch(() => setError("Could not list devices. Check browser permissions."));
    };
    listDevices();
    mediaDevices?.addEventListener("devicechange", listDevices);
    return () => {
      mediaDevices?.removeEventListener("devicechange", listDevices);
      stopTest();
    };
  }, [open, mediaDevices, refresh, stopTest]);

  function changeOpen(next: boolean) {
    if (next) {
      const saved = loadRoomSession(classId);
      setName(local?.name ?? saved?.participant.display_name ?? "");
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
    } else {
      const success = await room.switchActiveDevice(kind, deviceId || "default", Boolean(deviceId));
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
              `Could not change the ${labels[kind].toLowerCase()}. Check the device and browser permissions.`,
            );
          }}
        >
          <option value="">System default</option>
          {selected[kind] && !options.some((device) => device.deviceId === selected[kind]) && (
            <option value={selected[kind]}>Selected device</option>
          )}
          {options.map((device, index) => (
            <option key={device.deviceId} value={device.deviceId}>
              {device.label || `${labels[kind]} ${index + 1}`}
            </option>
          ))}
        </select>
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
    const token = loadRoomSession(classId)?.participant_token;
    if (!token || !nextName) return;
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
      <DialogContent className="max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-[39rem] gap-0 overflow-y-auto rounded-2xl p-0">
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
                    <option key={value} value={value}>{label}</option>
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
                  onChange={(event) => onShareModeChange(screenShareMode(event.currentTarget.value))}
                >
                  {Object.entries(screenShareModes).map(([mode, { label }]) => (
                    <option key={mode} value={mode}>{label}</option>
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
                    onChange={(e) => setName(e.target.value)}
                    maxLength={120}
                    required
                    aria-describedby="room-name-hint"
                  />
                  <p id="room-name-hint" className="text-xs text-muted-foreground">
                    Everyone in this session sees this name.
                  </p>
                </div>
                <Button type="submit" size="sm" disabled={!connected || busy || !name.trim()}>
                  Save name
                </Button>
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
            <Button type="button" variant="destructive" size="sm" disabled={!connected} onClick={onEndSession}>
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
