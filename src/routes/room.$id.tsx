import {
  applyCameraBackground,
  cameraBackground,
  CameraBackgroundError,
  enableRoomCamera,
  withRoomCamera,
  type CameraBackground,
} from "@/lib/camera-background";
import { NotificationBadge } from "@/components/app/NotificationBadge";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { enableRoomMicrophone, microphoneCapture, microphoneMode } from "@/lib/call-audio";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  forwardRef,
  useCallback,
  useEffect,
  useRef,
  useState,
  type ComponentPropsWithoutRef,
} from "react";
import {
  AudioPresets,
  ConnectionQuality,
  LocalParticipant,
  RemoteParticipant,
  Room,
  RoomEvent,
  Track,
  type LocalTrackPublication,
  type RemoteTrackPublication,
  type VideoTrack,
} from "livekit-client";
import {
  Circle,
  Pause,
  Play,
  ChevronLeft,
  ChevronRight,
  Music,
  FileText,
  Square,
  ClipboardList,
  Copy,
  BookOpen,
  LayoutGrid,
  PanelRight,
  Scan,
  LoaderCircle,
  Maximize,
  Minimize,
  Hand,
  MessageSquare,
  Mic,
  MicOff,
  MonitorUp,
  MoreHorizontal,
  Pencil,
  PhoneOff,
  Presentation,
  Radio,
  Send,
  Smile,
  Sparkles,
  Users,
  Video as VideoIcon,
  VideoOff,
  Volume2,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import * as HoverCard from "@radix-ui/react-hover-card";
import { PrivateNotes } from "@/components/app/PrivateNotes";
import { AccountAvatar } from "@/components/app/AccountAvatar";
import { ClassEntry } from "@/components/app/ClassEntry";
import { ThemeToggle } from "@/components/app/ThemeToggle";
import { PresentationPlaybackControls } from "@/components/app/PresentationPlaybackControls";
import { RoomSettings } from "@/components/app/RoomSettings";
import { Input } from "@/components/ui/input";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  RoomAudio,
  RoomStage,
  VideoSurface,
  roomLayouts,
  type RoomLayout,
  type RoomTile,
} from "@/components/app/RoomStage";
import {
  api,
  type CallHealthEvent,
  type ChatMessage,
  type Klass,
  type Participant,
  type Recording,
  type ScreenShareState,
  type ShareDecision,
  type MediaLockDevice,
  type Task,
} from "@/lib/api";
import {
  clearRoomSession,
  loadRoomSession,
  roomPreferenceOwner,
  saveConnectedRoomMedia,
  saveRoomSession,
} from "@/lib/session";
import { usePresentationOrientation, useTouchRoom } from "@/hooks/use-presentation-orientation";
import { RoomSocket, type HandEntry, type RealtimeEvent } from "@/lib/realtime";
import { supportsSpeakerSelection, switchSpeaker } from "@/lib/speaker";
import { readCallPreferences, rememberCallPreferences } from "@/lib/call-preferences";
import {
  callVideoEncodings,
  cameraResolution,
  screenShareMode,
  startScreenShare,
  shareVideoTrack,
  type ScreenShareMode,
} from "@/lib/call-video";

import {
  openFilePresentation,
  presentationTypes,
  type FilePresentation,
  type PresentationKind,
} from "@/lib/presentation-file";

const shareChoices = [
  { kind: "screen", label: "Screen", icon: MonitorUp },
  { kind: "slides", label: "Slides", icon: Presentation },
  { kind: "pdf", label: "PDF", icon: FileText },
  { kind: "video", label: "Video", icon: VideoIcon },
  { kind: "audio", label: "Audio", icon: Music },
  { kind: "whiteboard", label: "Board", icon: Pencil },
] as const;

type ToolbarPicker = "reactions" | "layout" | "share" | "recording";

const layoutChoices = [
  { value: "auto", icon: Sparkles, description: "Adapts to the session" },
  { value: "grid", icon: LayoutGrid, description: "Equal-size tiles" },
  { value: "spotlight", icon: Scan, description: "One large tile" },
  { value: "sidebar", icon: PanelRight, description: "Large tile with thumbnails" },
] as const;

const reactionsList = [
  ["👍", "Thumbs up"],
  ["👏", "Applause"],
  ["🎉", "Celebrate"],
  ["❤️", "Heart"],
  ["😂", "Laugh"],
  ["🤔", "Thinking"],
] as const;

export const Route = createFileRoute("/room/$id")({
  head: () => ({ meta: [{ title: "Live class — Klaslane" }] }),
  component: () => {
    const { id } = Route.useParams();
    return <RoomPage key={id} />;
  },
});

function RecordingTimer({ recording }: { recording: Recording }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (recording.paused_at) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [recording.id, recording.paused_at]);
  const end = recording.paused_at ? Date.parse(recording.paused_at) : now;
  const elapsed =
    (recording.elapsed_before_sec ?? 0) +
    Math.max(0, Math.floor((end - Date.parse(recording.started_at)) / 1000));
  const hours = Math.floor(elapsed / 3600);
  const minutes = Math.floor((elapsed % 3600) / 60);
  const seconds = elapsed % 60;
  const clock = [minutes, seconds].map((part) => String(part).padStart(2, "0")).join(":");
  return (
    <span aria-live="off" className="font-mono tabular-nums">
      {hours ? `${hours}:${clock}` : clock}
    </span>
  );
}

function permitsPublishing(local: LocalParticipant, source: Track.Source) {
  const permission = local.permissions;
  const sources = permission?.canPublishSources;
  return (
    !permission ||
    (permission.canPublish && (!sources?.length || sources.includes(Track.sourceToProto(source))))
  );
}

function snapshot(room: Room): RoomTile[] {
  const tiles: RoomTile[] = [];
  const push = (p: LocalParticipant | RemoteParticipant, isLocal: boolean) => {
    let participantId: string | null = null;
    let avatarVersion: string | null = null;
    try {
      const metadata = JSON.parse(p.metadata || "{}");
      if (typeof metadata?.participant_id === "string") participantId = metadata.participant_id;
      if (typeof metadata?.avatar_version === "string") avatarVersion = metadata.avatar_version;
    } catch {
      // Participants without valid Klaslane metadata have no moderation actions.
    }
    let video: VideoTrack | undefined;
    let screen: VideoTrack | undefined;
    const audioTracks: Track[] = [];
    p.trackPublications.forEach((pub: LocalTrackPublication | RemoteTrackPublication) => {
      const track = pub.track ?? undefined;
      if (!track) return;
      if (track.kind === Track.Kind.Video && pub.source === Track.Source.ScreenShare)
        screen = track as VideoTrack;
      else if (track.kind === Track.Kind.Video) video = track as VideoTrack;
      else if (!isLocal && track.kind === Track.Kind.Audio) audioTracks.push(track);
    });
    tiles.push({
      identity: p.identity,
      participantId,
      avatarVersion,
      name: p.name || p.identity,
      isLocal,
      video,
      audioTracks,
      screen,
      micEnabled: p.isMicrophoneEnabled,
      camEnabled: p.isCameraEnabled,
      speaking: p.isSpeaking,
    });
  };
  push(room.localParticipant, true);
  room.remoteParticipants.forEach((p) => push(p, false));
  return tiles;
}

function PeopleIdentity({
  tile,
  roomId,
  token,
}: {
  tile: RoomTile;
  roomId: string;
  token: string;
}) {
  const { participantId, avatarVersion: version, name } = tile;
  const [photo, setPhoto] = useState<string | null>(null);
  useEffect(() => {
    if (!participantId || !version || !token) return;
    const request = new AbortController();
    let url: string | undefined;
    void api
      .participantAvatar(roomId, participantId, version, token, request.signal)
      .then((image) => {
        if (!image || request.signal.aborted) return;
        url = URL.createObjectURL(image);
        setPhoto(url);
      })
      .catch(() => undefined);
    return () => {
      request.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [roomId, participantId, version, token]);

  const camera = tile.camEnabled ? tile.video : undefined;
  return (
    <HoverCard.Root openDelay={0} closeDelay={0}>
      <HoverCard.Trigger asChild>
        <span tabIndex={0} className="flex min-w-0 flex-1 items-center gap-2.5 rounded">
          {camera ? (
            <span className="relative block size-8 shrink-0 overflow-hidden rounded-full">
              <VideoSurface track={camera} mirror={tile.isLocal} />
            </span>
          ) : (
            <AccountAvatar
              user={{ name, avatar_url: photo }}
              className="size-8 rounded-full text-xs"
            />
          )}
          <span className="min-w-0 truncate font-semibold">
            {name}
            {tile.isLocal && <span className="text-xs text-muted-foreground"> (you)</span>}
          </span>
        </span>
      </HoverCard.Trigger>
      <HoverCard.Portal>
        <HoverCard.Content
          side="left"
          sideOffset={10}
          className="pointer-events-none z-[70] overflow-hidden rounded-xl border bg-card shadow-xl"
        >
          {camera ? (
            <div className="relative aspect-video w-48 bg-black">
              <VideoSurface track={camera} mirror={tile.isLocal} />
            </div>
          ) : (
            <div className="grid w-36 place-items-center p-3">
              <AccountAvatar user={{ name, avatar_url: photo }} className="size-24 text-2xl" />
            </div>
          )}
          <p className="max-w-48 truncate px-3 py-2 text-sm font-semibold">{name}</p>
        </HoverCard.Content>
      </HoverCard.Portal>
    </HoverCard.Root>
  );
}

function saveMediaState(id: string, local: LocalParticipant) {
  const saved = loadRoomSession(id);
  if (saved) {
    saveConnectedRoomMedia(id, saved, {
      ...saved.media,
      camera: local.isCameraEnabled,
      microphone: local.isMicrophoneEnabled,
    });
  }
}

function saveDefaultMicrophone(id: string, local: LocalParticipant) {
  const saved = loadRoomSession(id);
  if (saved) {
    rememberCallPreferences(roomPreferenceOwner(saved), { microphoneId: "" });
    saveConnectedRoomMedia(id, saved, {
      ...saved.media,
      microphoneId: "",
      camera: local.isCameraEnabled,
      microphone: local.isMicrophoneEnabled,
    });
  }
  toast.message("Your selected microphone is unavailable. Using the system default.");
}

type CallButtonProps = ComponentPropsWithoutRef<"button"> & {
  label: string;
  icon: typeof Mic;
  tone?: "default" | "active" | "muted" | "danger";
  pressed?: boolean;
  unread?: number;
};

const CallButton = forwardRef<HTMLButtonElement, CallButtonProps>(function CallButton(
  { label, icon: Icon, tone = "default", pressed, unread = 0, ...props },
  ref,
) {
  const colors = {
    default: "border-input bg-card text-foreground hover:bg-muted",
    active: "border-primary bg-primary text-primary-foreground hover:bg-primary-hover",
    muted:
      "border-destructive bg-destructive text-destructive-foreground hover:bg-destructive-hover",
    danger:
      "border-destructive bg-destructive text-destructive-foreground hover:bg-destructive-hover",
  };
  return (
    <button
      type="button"
      {...props}
      ref={ref}
      aria-label={unread ? `${label}, ${unread} unread` : label}
      aria-pressed={pressed}
      title={label}
      className={`relative grid size-10 shrink-0 place-items-center rounded-lg border transition-colors disabled:border-input disabled:bg-muted disabled:text-muted-foreground min-[380px]:size-11 sm:size-12 ${tone === "danger" ? "min-[380px]:w-14 sm:w-[68px]" : ""} ${colors[tone]}`}
    >
      <Icon className="size-5" />
      <NotificationBadge count={unread} className="absolute -top-1 -right-1" />
    </button>
  );
});

type RoomPanel = "chat" | "people" | "tools" | "none";

function RoomPage() {
  const { id } = Route.useParams();
  const nav = useNavigate();
  const cache = useQueryClient();

  const roomRef = useRef<Room | null>(null);
  const [background, setBackground] = useState<CameraBackground>("none");
  const backgroundRef = useRef<CameraBackground>("none");
  const socketRef = useRef<RoomSocket | null>(null);
  const chatRef = useRef<HTMLDivElement>(null);
  const followChat = useRef(true);

  const [join, setJoin] = useState<ReturnType<typeof loadRoomSession>>(null);
  const [klass, setKlass] = useState<Klass | null>(null);
  const [tiles, setTiles] = useState<RoomTile[]>([]);
  const [status, setStatus] = useState<
    "connecting" | "connected" | "reconnecting" | "waiting" | "denied" | "lost" | "ended"
  >("connecting");
  const [roomPanel, setRoomPanel] = useState<RoomPanel>("people");
  const [dismissedPresentation, setDismissedPresentation] = useState<VideoTrack>();
  const [requestedPresentation, setRequestedPresentation] = useState<VideoTrack>();
  const [presentationControls, setPresentationControls] = useState<{
    track: VideoTrack;
    panel: RoomPanel;
  }>();
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const seenChatEvents = useRef(new Set<string>());
  const chatOpen = useRef(false);
  const [unreadChat, setUnreadChat] = useState<string[]>([]);
  const [draft, setDraft] = useState("");
  const [hands, setHands] = useState<HandEntry[]>([]);
  const [presentIds, setPresentIds] = useState<string[]>([]);
  const [waiting, setWaiting] = useState<Participant[]>([]);
  const notifiedWaiting = useRef(new Set<string>());
  const [admissionAction, setAdmissionAction] = useState(false);
  const [reactions, setReactions] = useState<{ id: number; emoji: string; name: string }[]>([]);
  const [toolbarPicker, setToolbarPicker] = useState<ToolbarPicker | null>(null);
  const pickerCloseTimer = useRef<number | undefined>(undefined);
  const reactionPickerOpen = toolbarPicker === "reactions";
  const layoutPickerOpen = toolbarPicker === "layout";
  const sharePickerOpen = toolbarPicker === "share";
  const recordingPickerOpen = toolbarPicker === "recording";
  const [filePresentation, setFilePresentation] = useState<FilePresentation | null>(null);
  const presentationRef = useRef<FilePresentation | null>(null);
  const presentationLoad = useRef<AbortController | null>(null);
  const [presentationPage, setPresentationPage] = useState(1);
  const [changingPage, setChangingPage] = useState(false);
  const presentationInput = useRef<HTMLInputElement>(null);
  const selectedFileKind = useRef<PresentationKind>("slides");
  const [recording, setRecording] = useState<Recording | null>(null);
  const [tasks, setTasks] = useState<Task[]>([]);
  const boardShare = useRef<{ window: Window; close: () => void } | null>(null);
  const [mediaBlocked, setMediaBlocked] = useState({ mic: false, camera: false });
  const [micOn, setMicOn] = useState(false);
  const [camOn, setCamOn] = useState(false);
  const [audioBlocked, setAudioBlocked] = useState(false);
  const [socketOpen, setSocketOpen] = useState(false);
  const [connectionQuality, setConnectionQuality] = useState(ConnectionQuality.Unknown);
  const layoutButton = useRef<HTMLButtonElement>(null);
  const [layout, setLayout] = useState<RoomLayout>("auto");
  const [presentationHeader, setPresentationHeader] = useState<HTMLDivElement | null>(null);
  const [shareMode, setShareMode] = useState<ScreenShareMode>("slides");
  const [pinned, setPinned] = useState<string | null>(null);
  const [changingDevice, setChangingDevice] = useState<"mic" | "camera" | "screen" | null>(null);
  const [changingRecording, setChangingRecording] = useState(false);
  const [moderatingMedia, setModeratingMedia] = useState(false);

  const touchRoom = useTouchRoom();
  const remotePresentation = tiles.find((tile) => !tile.isLocal && tile.screen)?.screen;
  const immersiveTrack =
    touchRoom &&
    status !== "lost" &&
    status !== "ended" &&
    remotePresentation !== dismissedPresentation &&
    (layout === "auto" || remotePresentation === requestedPresentation)
      ? remotePresentation
      : undefined;
  const immersive = Boolean(immersiveTrack);
  const controlsVisible = Boolean(immersiveTrack && presentationControls?.track === immersiveTrack);
  const fullScreen = usePresentationOrientation(immersive);
  const panel = immersive
    ? controlsVisible
      ? (presentationControls?.panel ?? "none")
      : "none"
    : roomPanel;

  useEffect(() => {
    chatOpen.current = panel === "chat";
    if (chatOpen.current) setUnreadChat([]);
  }, [panel]);

  useEffect(() => () => window.clearTimeout(pickerCloseTimer.current), []);

  function enterToolbarPicker(picker: ToolbarPicker, event: React.PointerEvent) {
    if (event.pointerType !== "mouse") return;
    window.clearTimeout(pickerCloseTimer.current);
    setToolbarPicker(picker);
  }

  function leaveToolbarPicker(picker: ToolbarPicker, event: React.PointerEvent) {
    if (event.pointerType !== "mouse") return;
    window.clearTimeout(pickerCloseTimer.current);
    pickerCloseTimer.current = window.setTimeout(() => {
      setToolbarPicker((current) => (current === picker ? null : current));
    }, 250);
  }

  function toggleToolbarPicker(picker: ToolbarPicker) {
    window.clearTimeout(pickerCloseTimer.current);
    setToolbarPicker((current) => (current === picker ? null : picker));
  }

  function closePickerOverOtherControl(event: React.PointerEvent<HTMLElement>) {
    if (event.pointerType !== "mouse" || !(event.target instanceof Element)) return;
    const control = event.target.closest("button");
    if (
      control &&
      event.currentTarget.contains(control) &&
      !control.closest("[data-toolbar-picker]")
    ) {
      window.clearTimeout(pickerCloseTimer.current);
      setToolbarPicker(null);
    }
  }

  const closeBoardShare = useCallback(() => boardShare.current?.close(), []);
  const closeFilePresentation = useCallback(() => {
    presentationRef.current?.close();
    presentationRef.current = null;
    setFilePresentation(null);
  }, []);

  useEffect(
    () => () => {
      presentationLoad.current?.abort();
      presentationRef.current?.close();
      presentationRef.current = null;
    },
    [],
  );

  function setPanel(next: RoomPanel) {
    if (immersiveTrack) setPresentationControls({ track: immersiveTrack, panel: next });
    else setRoomPanel(next);
  }

  function closePresentation() {
    setDismissedPresentation(immersiveTrack);
    setRequestedPresentation(undefined);
    setPresentationControls(undefined);
  }

  const ptoken = join?.participant_token ?? "";
  const isHost = join?.is_host ?? false;
  const ownsRoom = Boolean(isHost && klass && join?.participant.identity === `u-${klass.host_id}`);
  const screenShareKey = ["screen-share", id, ptoken] as const;
  const { data: share } = useQuery({
    queryKey: screenShareKey,
    queryFn: () => api.screenShareState(id, ptoken),
    enabled: status === "connected" && Boolean(ptoken),
    refetchInterval: 5000,
  });
  const shareRequests = share?.queue.filter((person) => person.status === "requested") ?? [];
  const mediaHost =
    share?.is_owner ?? Boolean(klass && join?.participant.identity === `u-${klass.host_id}`);
  const hasScreenPermission =
    roomRef.current?.localParticipant.permissions?.canPublishSources?.includes(
      Track.sourceToProto(Track.Source.ScreenShare),
    );
  const { data: noteOwner } = useQuery({
    queryKey: ["room-note-owner"],
    queryFn: api.me,
    enabled: panel === "tools" && Boolean(join && join.participant.role !== "guest"),
    retry: false,
    staleTime: 0,
  });
  const mediaLocksKey = ["media-locks", id] as const;
  const { data: mediaLocks } = useQuery({
    queryKey: mediaLocksKey,
    queryFn: () => api.mediaLocks(id),
    enabled: mediaHost && panel === "people",
    refetchInterval: 5000,
    retry: false,
  });

  const approvedToShare = share?.status === "approved" && hasScreenPermission;

  /* ---------- boot ---------- */
  useEffect(() => {
    const saved = loadRoomSession(id);
    if (!saved) {
      void nav({ to: "/lobby/$id", params: { id }, replace: true });
      return;
    }
    setJoin(saved);
    setShareMode(screenShareMode(readCallPreferences(roomPreferenceOwner(saved)).screenShareMode));
    api
      .klass(id, undefined, saved.participant_token ?? undefined)
      .then(setKlass)
      .catch(() => undefined);
    if (saved.status === "denied") setStatus("denied");
    else if (saved.status !== "admitted") setStatus("waiting");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  const refreshTiles = useCallback(() => {
    const room = roomRef.current;
    if (room) setTiles(snapshot(room));
    const local = room?.localParticipant;
    if (local) {
      setMicOn(local.isMicrophoneEnabled);
      setCamOn(local.isCameraEnabled);
      setMediaBlocked({
        mic: !permitsPublishing(local, Track.Source.Microphone),
        camera: !permitsPublishing(local, Track.Source.Camera),
      });
    }
  }, []);

  useEffect(() => {
    const chat = chatRef.current;
    if (chat && followChat.current) chat.scrollTop = chat.scrollHeight;
  }, [messages, panel]);

  useEffect(() => {
    if (!isHost || presentIds.length === 0) {
      setWaiting([]);
      return;
    }
    let disposed = false;
    async function refreshWaiting() {
      try {
        const participants = await api.participants(id);
        if (!disposed) {
          setWaiting(participants.filter(
            (person) => person.status === "waiting" && presentIds.includes(person.id),
          ));
        }
      } catch {
        // Keep the last queue while the API or connection recovers.
      }
    }
    void refreshWaiting();
    const timer = window.setInterval(refreshWaiting, 5000);
    return () => {
      disposed = true;
      window.clearInterval(timer);
    };
  }, [id, isHost, presentIds]);

  useEffect(() => {
    if (!ownsRoom) return;
    const arrivals = waiting.filter((person) => !notifiedWaiting.current.has(person.id));
    notifiedWaiting.current = new Set(waiting.map((person) => person.id));
    if (!arrivals.length) {
      if (!waiting.length) toast.dismiss(`waiting-room-${id}`);
      return;
    }
    toast(
      waiting.length === 1 ? `${arrivals[0]?.display_name} is waiting to join` : `${waiting.length} people are waiting to join`,
      {
        id: `waiting-room-${id}`,
        duration: Infinity,
        closeButton: true,
        action: {
          label: "View lobby",
          onClick: () => {
            setRoomPanel("people");
            if (immersiveTrack) setPresentationControls({ track: immersiveTrack, panel: "people" });
          },
        },
      },
    );
  }, [id, ownsRoom, waiting, immersiveTrack]);

  useEffect(() => () => {
    toast.dismiss(`waiting-room-${id}`);
  }, [id]);

  /* ---------- livekit ---------- */
  useEffect(() => {
    if (!join || join.status !== "admitted") return;
    const { livekit_token: token, livekit_url: url, media } = join;
    let disposed = false;
    let reconnectingAt: number | undefined;
    let lastPoorReport = -Infinity;
    const report = (event: CallHealthEvent, since?: number) => {
      if (!join.participant_token) return;
      const elapsed = since === undefined ? undefined : Math.min(600_000, Math.round(performance.now() - since));
      void api.reportCallHealth(id, join.participant_token, event, elapsed).catch(() => undefined);
    };
    const preferences = readCallPreferences(roomPreferenceOwner(join));
    const preferredBackground = cameraBackground(
      join.cameraBackground ?? preferences.cameraBackground,
    );
    backgroundRef.current = preferredBackground;
    setBackground(preferredBackground);
    const microphoneId = media?.microphoneId ?? preferences.microphoneId;
    const cameraId = media?.cameraId ?? preferences.cameraId;
    const room = new Room({
      adaptiveStream: { pauseVideoInBackground: false },
      singlePeerConnection: false,
      dynacast: true,
      videoCaptureDefaults: {
        resolution: cameraResolution,
        ...(cameraId ? { deviceId: { exact: cameraId } } : {}),
      },
      audioCaptureDefaults: {
        // LiveKit reapplies the audio constraints during reacquisition when a device ID is set.
        deviceId: microphoneId && microphoneId !== "default" ? { exact: microphoneId } : "default",
        ...microphoneCapture(microphoneMode(preferences.microphoneMode)),
      },
      publishDefaults: {
        audioPreset: { ...AudioPresets.speech, maxBitrate: 32_000, priority: "high" },
        red: true,
        ...callVideoEncodings,
      },
    });
    roomRef.current = room;

    async function connect(url?: string | null, token?: string | null) {
      const started = performance.now();
      try {
        if (join?.participant_token) {
          const admission = await api.myState(id, join.participant_token);
          if (disposed) return;
          if (!admission.livekit_url || !admission.livekit_token) {
            setStatus("waiting");
            return;
          }
          const current = loadRoomSession(id);
          if (current?.participant_token === join.participant_token) {
            saveRoomSession(id, {
              ...current,
              participant: admission.participant,
              display_name_locked: Boolean(admission.display_name_locked),
            });
          }
          url = admission.livekit_url;
          token = admission.livekit_token;
        }
        if (!url || !token) {
          setStatus("lost");
          return;
        }
        await room.connect(url, token);
        if (disposed) return;
        report("connected", started);
        const speaker =
          media?.speakerId ?? readCallPreferences(roomPreferenceOwner(join)).speakerId;
        if (speaker && supportsSpeakerSelection()) {
          try {
            await switchSpeaker(room, speaker);
          } catch {
            if (!disposed) {
              toast.message("Your saved speaker is unavailable. Using the system default.");
            }
          }
        }
        if (disposed) return;
        const local = room.localParticipant;
        const [camera, microphone] = await Promise.allSettled([
          media?.camera && permitsPublishing(local, Track.Source.Camera)
            ? withRoomCamera(room, () =>
                enableRoomCamera(
                  room,
                  backgroundRef.current,
                  () => !disposed && permitsPublishing(local, Track.Source.Camera),
                ),
              )
            : undefined,
          media?.microphone && permitsPublishing(local, Track.Source.Microphone)
            ? enableRoomMicrophone(room)
            : undefined,
        ]);
        if (disposed) return;
        if (microphone.status === "rejected") {
          report("microphone_failed");
          toast.error("Could not open your microphone. Check Settings → Audio and browser permissions.");
        } else if (microphone.value) {
          saveDefaultMicrophone(id, local);
        }
        if (camera.status === "rejected") {
          toast.error(
            camera.reason instanceof CameraBackgroundError
              ? camera.reason.message
              : "Could not open your selected camera. Choose a camera in Settings → Video.",
          );
        }
        saveMediaState(id, local);
        setStatus("connected");
        setAudioBlocked(!room.canPlaybackAudio);
        refreshTiles();
      } catch (err) {
        if (!disposed) {
          report("connect_failed", started);
          setStatus("lost");
          toast.error(err instanceof Error ? err.message : "Could not connect to the media server");
        }
      }
    }
    void connect(url, token);

    const onUpdate = () => refreshTiles();
    [
      RoomEvent.TrackSubscribed,
      RoomEvent.TrackUnsubscribed,
      RoomEvent.TrackPublished,
      RoomEvent.TrackUnpublished,
      RoomEvent.ParticipantConnected,
      RoomEvent.ParticipantDisconnected,
      RoomEvent.ParticipantMetadataChanged,
      RoomEvent.ParticipantNameChanged,
      RoomEvent.LocalTrackPublished,
      RoomEvent.LocalTrackUnpublished,
      RoomEvent.ActiveSpeakersChanged,
      RoomEvent.TrackMuted,
      RoomEvent.TrackUnmuted,
    ].forEach((ev) => room.on(ev as never, onUpdate as never));
    room.on(RoomEvent.ConnectionQualityChanged, (quality, participant) => {
      if (participant !== room.localParticipant) return;
      setConnectionQuality(quality);
      if (quality === ConnectionQuality.Poor && performance.now() - lastPoorReport >= 60_000) {
        lastPoorReport = performance.now();
        report("poor_connection");
      }
    });
    room.on(RoomEvent.Reconnecting, () => {
      reconnectingAt ??= performance.now();
      setStatus("reconnecting");
    });
    room.on(RoomEvent.Reconnected, () => {
      report("reconnected", reconnectingAt);
      reconnectingAt = undefined;
      saveMediaState(id, room.localParticipant);
      setStatus("connected");
      refreshTiles();
    });
    room.on(RoomEvent.Disconnected, () => {
      setStatus((previous) => (previous === "ended" ? previous : "lost"));
    });
    room.on(RoomEvent.AudioPlaybackStatusChanged, () => setAudioBlocked(!room.canPlaybackAudio));
    room.on(RoomEvent.TrackMuted, (publication, participant) => {
      if (
        participant === room.localParticipant &&
        (publication.source === Track.Source.Microphone ||
          publication.source === Track.Source.Camera)
      ) {
        saveMediaState(id, room.localParticipant);
      }
    });
    room.on(RoomEvent.ParticipantPermissionsChanged, (_, participant) => {
      const local = room.localParticipant;
      if (participant !== local) return;
      if (local.isScreenShareEnabled && !permitsPublishing(local, Track.Source.ScreenShare)) {
        void local.setScreenShareEnabled(false).catch(() => undefined);
      }
      if (local.isMicrophoneEnabled && !permitsPublishing(local, Track.Source.Microphone)) {
        void local.setMicrophoneEnabled(false).catch(() => undefined);
      }
      if (local.isCameraEnabled && !permitsPublishing(local, Track.Source.Camera)) {
        void withRoomCamera(room, () => local.setCameraEnabled(false)).catch(() => undefined);
      }
      refreshTiles();
    });
    room.on(RoomEvent.LocalTrackUnpublished, (publication) => {
      if (publication.source !== Track.Source.ScreenShare || disposed) return;
      presentationLoad.current?.abort();
      closeFilePresentation();
      closeBoardShare();
      if (join.participant_token) {
        void api
          .changeOwnShare(id, join.participant_token, "release", publication.trackSid)
          .then(() => cache.invalidateQueries({ queryKey: ["screen-share", id] }))
          .catch(() => undefined);
      }
    });

    return () => {
      disposed = true;
      room.removeAllListeners();
      presentationLoad.current?.abort();
      closeFilePresentation();
      closeBoardShare();
      void room.disconnect();
      roomRef.current = null;
    };
  }, [id, join, refreshTiles, cache, closeFilePresentation, closeBoardShare]);

  useEffect(() => {
    if (!audioBlocked || status !== "connected") return;
    const enableAudio = () => void roomRef.current?.startAudio().catch(() => undefined);
    window.addEventListener("click", enableAudio);
    window.addEventListener("keydown", enableAudio);
    return () => {
      window.removeEventListener("click", enableAudio);
      window.removeEventListener("keydown", enableAudio);
    };
  }, [audioBlocked, status]);

  /* ---------- realtime socket ---------- */
  useEffect(() => {
    if (!ptoken) return;
    let disposed = false;
    const socket = new RoomSocket(id, ptoken, {
      onEvent: (e: RealtimeEvent) => handleEvent(e),
      onStatus: (status) => {
        if (!disposed) setSocketOpen(status === "open");
      },
    });
    socketRef.current = socket;
    socket.connect();
    api
      .chat(id)
      .then((history) => {
        if (disposed) return;
        setMessages((current) => [
          ...new Map([...history, ...current].map((message) => [message.id, message])).values(),
        ]);
      })
      .catch(() => undefined);
    api
      .tasks(id, ptoken)
      .then(setTasks)
      .catch(() => undefined);
    api
      .currentRecording(id, ptoken)
      .then((current) => {
        if (!disposed) setRecording(current);
      })
      .catch(() => undefined);
    return () => {
      disposed = true;
      socket.close();
      socketRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ptoken, id]);

  function handleEvent(e: RealtimeEvent) {
    switch (e.type) {
      case "chat": {
        const message = e.message;
        if (seenChatEvents.current.has(message.id)) break;
        seenChatEvents.current.add(message.id);
        setMessages((prev) =>
          prev.some((item) => item.id === message.id) ? prev : [...prev, message],
        );
        const own = message.participant_id === join?.participant.id ||
          (message.user_id && join?.participant.identity === `u-${message.user_id}`);
        if (!own && !chatOpen.current) setUnreadChat((current) => [...current, message.id]);
        break;
      }
      case "chat_deleted":
        setMessages((prev) => prev.filter((message) => message.id !== e.message_id));
        setUnreadChat((current) => current.filter((messageId) => messageId !== e.message_id));
        break;
      case "presence":
        if (e.roster) setPresentIds(e.roster.map((person) => person.participant_id));
        break;
      case "state":
        setPresentIds(e.roster.map((person) => person.participant_id));
        setHands(e.hands);
        break;
      case "hands":
        setHands(e.hands);
        break;
      case "reaction": {
        const entry = { id: Date.now() + Math.random(), emoji: e.emoji, name: e.display_name };
        setReactions((prev) => [...prev, entry]);
        window.setTimeout(
          () => setReactions((prev) => prev.filter((r) => r.id !== entry.id)),
          4000,
        );
        break;
      }
      case "admit":
        toast.success("You have been admitted");
        void refreshAdmission();
        break;
      case "hello":
        if (e.status === "admitted" && loadRoomSession(id)?.status === "waiting") {
          void refreshAdmission();
        }
        break;
      case "deny":
        setStatus("denied");
        break;
      case "removed":
        if (e.participant_id !== join?.participant.id) break;
        toast.error("You were removed from the class");
        leave();
        break;
      case "screen_share_changed":
        void cache.invalidateQueries({ queryKey: ["screen-share", id] });
        if (e.outcome === "approve")
          toast.success("The host approved your presentation. Select Share to begin.");
        if (e.outcome === "deny") toast.message("The host declined your screen-share request.");
        if (e.outcome === "revoke") toast.message("The host ended your screen-share access.");
        break;
      case "media_turned_off":
        toast.message(
          e.device === "microphone"
            ? "The host muted your microphone."
            : "The host turned off your camera.",
        );
        break;
      case "task":
        setTasks((prev) => [...prev, e.task as Task]);
        toast.message("New task from the host");
        break;
      case "recording": {
        if (e.event === "started") toast.message("Recording started");
        if (e.event === "failed") toast.error("The recording could not be saved.");
        if (e.event === "ready" && !recording?.paused_at)
          toast.success("A recording is ready to download");
        if (["starting", "started", "paused"].includes(e.event) && e.recording) {
          const incoming = e.recording as Recording;
          setRecording((current) =>
            current?.id === incoming.id &&
            current.status === "active" &&
            !current.paused_at &&
            incoming.status === "starting"
              ? current
              : incoming,
          );
        } else if (e.event === "stopped") {
          setRecording((current) => (current?.id === e.recording_id ? null : current));
        } else {
          void api
            .currentRecording(id, ptoken)
            .then(setRecording)
            .catch(() => undefined);
        }
        break;
      }
      case "ended":
        toast.message("The host ended the class");
        setStatus("ended");
        void roomRef.current?.disconnect();
        break;
      case "room_lock":
        toast.message(e.locked ? "Room locked" : "Room unlocked");
        break;
      default:
        break;
    }
  }

  async function refreshAdmission() {
    try {
      const next = await api.myState(id, ptoken);
      const updated = { ...loadRoomSession(id), ...next };
      saveRoomSession(id, updated);
      setJoin(updated);
      setStatus(updated.status === "admitted" ? "connecting" : "waiting");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not reconnect to the class");
    }
  }

  async function changeBackground(next: CameraBackground) {
    const room = roomRef.current;
    if (!room || !join) return;
    await withRoomCamera(room, async () => {
      if (room !== roomRef.current || next === backgroundRef.current) return;
      const local = room.localParticipant;
      const track = local.getTrackPublication(Track.Source.Camera)?.videoTrack;
      if (track && local.isCameraEnabled) await applyCameraBackground(track, next);
      else if (track) await local.unpublishTrack(track);
      if (room !== roomRef.current) {
        track?.stop();
        return;
      }
      const saved = loadRoomSession(id);
      if (saved && saved.participant_token === join.participant_token) {
        saveRoomSession(id, { ...saved, cameraBackground: next });
      }
      rememberCallPreferences(roomPreferenceOwner(join), { cameraBackground: next });
      backgroundRef.current = next;
      setBackground(next);
    });
  }

  async function changeMedia(device: "mic" | "camera" | "screen", stopShare = false) {
    const room = roomRef.current;
    if (!room || changingDevice) return;
    const local = room.localParticipant;
    if (device !== "screen" && mediaBlocked[device]) return;
    setChangingDevice(device);
    try {
      if (device === "mic") {
        if (local.isMicrophoneEnabled) await local.setMicrophoneEnabled(false);
        else if (await enableRoomMicrophone(room)) saveDefaultMicrophone(id, local);
      }
      if (device === "camera") {
        await withRoomCamera(room, () =>
          local.isCameraEnabled
            ? local.setCameraEnabled(false)
            : enableRoomCamera(
                room,
                backgroundRef.current,
                () => room === roomRef.current && permitsPublishing(local, Track.Source.Camera),
              ),
        );
      }
      if (device === "screen") {
        if (!mediaHost && !local.isScreenShareEnabled && !approvedToShare) {
          const action =
            share?.status === "requested" || share?.status === "approved" ? "release" : "request";
          const result = await api.changeOwnShare(id, ptoken, action);
          cache.setQueryData<ScreenShareState>(screenShareKey, (current) => ({
            queue: current?.queue ?? [],
            is_owner: false,
            status: result.status,
          }));
          if (action === "request" && result.status === "requested")
            toast.success("Screen-share request sent to the host.");
          return;
        }
        if (stopShare) {
          await local.setScreenShareEnabled(false);
          closeFilePresentation();
          closeBoardShare();
        } else {
          if (!navigator.mediaDevices?.getDisplayMedia) {
            toast.error("Screen sharing is unavailable in this browser.");
            return;
          }
          const sources = local.permissions?.canPublishSources ?? [];
          await startScreenShare(
            local,
            sources.length === 0 ||
              sources.includes(Track.sourceToProto(Track.Source.ScreenShareAudio)),
            shareMode,
          );
          closeFilePresentation();
          closeBoardShare();
        }
      } else {
        saveMediaState(id, local);
      }
    } catch (err) {
      if (err instanceof CameraBackgroundError) {
        toast.error(err.message);
        return;
      }
      if (device === "screen" && err instanceof Error && err.name === "NotAllowedError") return;
      if (device === "mic" && ptoken)
        void api.reportCallHealth(id, ptoken, "microphone_failed").catch(() => undefined);
      toast.error(
        device === "screen"
          ? "Could not share your screen."
          : device === "mic"
            ? "Could not turn on the microphone. Check Settings → Audio and browser permissions."
            : "Could not change the device. Check your browser permissions.",
      );
    } finally {
      refreshTiles();
      setChangingDevice(null);
    }
  }

  function choosePresentationFile(kind: PresentationKind) {
    const input = presentationInput.current;
    if (!input || changingDevice) return;
    selectedFileKind.current = kind;
    input.accept = presentationTypes[kind].accept;
    input.value = "";
    input.click();
  }

  async function shareFile(file: File) {
    const room = roomRef.current;
    if (!room || changingDevice || (!mediaHost && !approvedToShare)) return;
    const controller = new AbortController();
    presentationLoad.current = controller;
    setChangingDevice("screen");
    let next: FilePresentation | undefined;
    try {
      next = await openFilePresentation(
        file,
        selectedFileKind.current,
        id,
        ptoken,
        controller.signal,
      );
      if (roomRef.current !== room) return;
      controller.signal.throwIfAborted();
      const local = room.localParticipant;
      await shareVideoTrack(local, next.track, next.kind === "video" ? "motion" : "slides");
      controller.signal.throwIfAborted();
      closeFilePresentation();
      closeBoardShare();
      if ("audioTrack" in next) {
        try {
          await local.publishTrack(next.audioTrack, {
            source: Track.Source.ScreenShareAudio,
            audioPreset: AudioPresets.musicHighQualityStereo,
            forceStereo: true,
            dtx: false,
          });
        } catch {
          toast.error("Could not share the audio for this file.");
          await local.setScreenShareEnabled(false).catch(() => undefined);
          return;
        }
        controller.signal.throwIfAborted();
      }
      presentationRef.current = next;
      setFilePresentation(next);
      setPresentationPage(1);
      next = undefined;
    } catch (error) {
      if (!controller.signal.aborted) {
        toast.error(error instanceof Error ? error.message : "Could not share this file.");
      }
    } finally {
      next?.close();
      if (presentationLoad.current === controller) presentationLoad.current = null;
      refreshTiles();
      setChangingDevice(null);
    }
  }

  async function changePresentationPage(page: number) {
    const source = presentationRef.current;
    if (!source || !("render" in source) || changingPage || page < 1 || page > source.pageCount)
      return;
    setChangingPage(true);
    try {
      await source.render(page);
      if (presentationRef.current === source) setPresentationPage(page);
    } catch {
      if (presentationRef.current === source) toast.error("Could not show this page.");
    } finally {
      setChangingPage(false);
    }
  }

  async function moderateMedia(action: () => Promise<unknown>) {
    if (moderatingMedia) return;
    setModeratingMedia(true);
    try {
      await action();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not update participant media.");
    } finally {
      void cache.invalidateQueries({ queryKey: ["screen-share", id] });
      void cache.invalidateQueries({ queryKey: mediaLocksKey });
      setModeratingMedia(false);
    }
  }

  function setMediaLock(device: MediaLockDevice, locked: boolean, participantId?: string) {
    void moderateMedia(async () => {
      const result = await api.setMediaLock(id, device, locked, participantId);
      cache.setQueryData(mediaLocksKey, result);
    });
  }

  async function changeRecording(action: "start" | "pause" | "resume" | "stop") {
    if (changingRecording) return;
    setChangingRecording(true);
    try {
      const actions = {
        start: api.startRecording,
        pause: api.pauseRecording,
        resume: api.resumeRecording,
        stop: api.stopRecording,
      };
      const next = await actions[action](id);
      setRecording((current) => {
        if (action === "stop") return null;
        return current?.id === next.id && current.status === "active" && next.status === "starting"
          ? current
          : next;
      });
      if (action === "pause") toast.success("Recording paused");
      if (action === "stop")
        toast.success("Recording stopped. Your recording will be ready shortly.");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Recording action failed");
    } finally {
      setChangingRecording(false);
    }
  }

  async function endSession() {
    if (!window.confirm(klass?.is_meeting ? "End this meeting for everyone?" : "End this class for everyone?")) return;
    try {
      await api.end(id);
      leave();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not end the session.");
    }
  }

  async function respondToGuest(participant: Participant, action: "admit" | "deny") {
    if (admissionAction) return;
    setAdmissionAction(true);
    try {
      await api.moderate(id, participant.id, action);
      setWaiting((current) => current.filter((person) => person.id !== participant.id));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not update admission.");
    } finally {
      setAdmissionAction(false);
    }
  }

  function send() {
    const text = draft.trim();
    if (!text || !socketRef.current?.chat(text)) return;
    setDraft("");
  }

  function leave() {
    clearRoomSession(id);
    if (klass?.classroom_id && join?.participant.role !== "guest") {
      void nav({ to: "/classrooms/$id", params: { id: klass.classroom_id }, replace: true });
    } else {
      void nav({ to: join?.participant.role === "guest" ? "/join" : "/dashboard", replace: true });
    }
  }

  function togglePanel(next: "chat" | "people" | "tools") {
    if (next === "chat") followChat.current = true;
    setPanel(panel === next ? "none" : next);
  }

  function togglePin(key: string) {
    setPinned((current) => (current === key ? null : key));
  }

  function changeLayout(next: RoomLayout) {
    setLayout(next);
    setPinned(null);
  }

  function shareWhiteboard() {
    const room = roomRef.current;
    if (!room || !mediaHost || changingDevice) return;
    if (boardShare.current && !boardShare.current.window.closed) {
      boardShare.current.window.focus();
      return;
    }
    const popup = window.open(`/whiteboard?session=${encodeURIComponent(id)}`, "_blank");
    if (!popup) {
      toast.error("Allow pop-ups for Klaslane to open the whiteboard.");
      return;
    }
    const local = room.localParticipant;
    let track: MediaStreamTrack | undefined;
    let preparing = true;
    const close = () => {
      if (boardShare.current?.window !== popup) return;
      boardShare.current = null;
      window.removeEventListener("message", ready);
      window.clearInterval(watch);
      window.clearTimeout(timeout);
      const current = local.getTrackPublication(Track.Source.ScreenShare)?.videoTrack;
      if (track && current?.mediaStreamTrack === track) {
        void local.unpublishTrack(current).catch(() => undefined);
      }
      track?.stop();
      if (!popup.closed) {
        popup.dispatchEvent(new Event("klaslane:save-board"));
        popup.close();
      }
      if (preparing) setChangingDevice(null);
    };
    const ready = async (event: MessageEvent) => {
      if (
        event.source !== popup ||
        event.origin !== window.location.origin ||
        event.data !== "klaslane:whiteboard-ready"
      )
        return;
      window.removeEventListener("message", ready);
      try {
        // Create the capture track in the room window so LiveKit can recognize it as a local track.
        const canvas = document.createElement("canvas");
        canvas.width = 1920;
        canvas.height = 1080;
        const context = canvas.getContext("2d", { alpha: false });
        if (context) {
          context.fillStyle = "#fff";
          context.fillRect(0, 0, canvas.width, canvas.height);
        }
        popup.dispatchEvent(new CustomEvent("klaslane:whiteboard-sink", { detail: canvas }));
        track = canvas.captureStream(24).getVideoTracks()[0];
        if (!track) throw new Error("This browser could not capture the whiteboard.");
        track.contentHint = "detail";
        await shareVideoTrack(local, track, "slides");
        if (boardShare.current?.window !== popup) {
          const publication = local.getTrackPublication(Track.Source.ScreenShare)?.videoTrack;
          if (publication?.mediaStreamTrack === track) await local.unpublishTrack(publication);
          return;
        }
        closeFilePresentation();
        window.clearTimeout(timeout);
        preparing = false;
        setChangingDevice(null);
        refreshTiles();
      } catch (error) {
        if (boardShare.current?.window !== popup) return;
        close();
        toast.error(error instanceof Error ? error.message : "Could not share the whiteboard.");
      }
    };
    const watch = window.setInterval(() => {
      if (popup.closed) close();
    }, 350);
    const timeout = window.setTimeout(() => {
      close();
      toast.error("The whiteboard did not become ready.");
    }, 20000);
    boardShare.current = { window: popup, close };
    setChangingDevice("screen");
    window.addEventListener("message", ready);
  }

  const handRaised = hands.some((hand) => hand.participant_id === join?.participant.id);
  const sharingScreen = tiles.some((tile) => tile.isLocal && tile.screen);
  const shareLabel = sharingScreen
    ? "Change what you share"
    : mediaHost || approvedToShare
      ? "Share"
      : share?.status === "requested"
        ? "Cancel screen-share request"
        : share?.status === "approved"
          ? "Cancel screen-share approval"
          : "Request to share screen";
  const connected = status === "connected";
  const showHeaderVideos =
    layout === "auto" &&
    !immersive &&
    status !== "lost" &&
    status !== "ended" &&
    tiles.some((tile) => tile.screen);
  const headerBadge = showHeaderVideos
    ? "size-7 justify-center p-0 lg:size-auto lg:px-2.5 lg:py-1.5"
    : "px-2.5 py-1.5";
  const statusLabel = {
    connecting: "Connecting",
    connected: "Connected",
    reconnecting: "Reconnecting",
    waiting: "Waiting",
    denied: "Not admitted",
    lost: "Disconnected",
    ended: "Class ended",
  }[status];
  const weakConnection =
    connected && (connectionQuality === ConnectionQuality.Poor || connectionQuality === ConnectionQuality.Lost);

  if (status === "denied" || status === "waiting") {
    const waitingForHost = status === "waiting";
    return (
      <ClassEntry>
        <div className="mx-auto grid w-full max-w-6xl flex-1 content-center px-4 py-10 sm:px-8">
          <section className="mx-auto w-full max-w-lg overflow-hidden rounded-xl border bg-card">
            <div className="border-b bg-muted px-5 py-4 sm:px-8">
              <p className="text-sm font-medium text-primary wrap-anywhere">{klass?.title ?? "Live class"}</p>
            </div>
            <div className="px-5 pt-8 pb-6 sm:px-8 sm:pt-10">
              <h1 className="text-[clamp(2rem,5vw,3.35rem)] leading-tight font-bold tracking-[-0.045em] wrap-anywhere">
                {waitingForHost ? "Waiting to join" : "Entry declined"}
              </h1>
              <p className="mt-4 max-w-[39ch] text-sm leading-relaxed text-muted-foreground">
                {waitingForHost
                  ? "Keep this tab open. You'll enter the classroom when the host admits you."
                  : "The host did not admit you to this session."}
              </p>
              {waitingForHost && (
                <div
                  role="status"
                  className="mt-6 flex items-center gap-2 text-sm font-medium text-primary"
                >
                  <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />
                  Request sent
                </div>
              )}
            </div>
            <div className="flex items-center justify-between gap-3 border-t px-5 py-4 sm:px-8">
              <span className="min-w-0 truncate text-sm text-muted-foreground">
                {join?.participant.display_name}
              </span>
              <Button
                type="button"
                variant="outline"
                className="shrink-0 shadow-none"
                onClick={leave}
              >
                {waitingForHost ? "Leave waiting room" : "Leave class"}
              </Button>
            </div>
          </section>
        </div>
      </ClassEntry>
    );
  }

  const canShare = mediaHost || approvedToShare || sharingScreen;
  const shareControl = canShare ? (
    <>
      <Button
        type="button"
        variant={sharePickerOpen || sharingScreen ? "default" : "outline"}
        size="icon"
        className="shrink-0 min-[380px]:size-11 sm:size-12 [&_svg]:size-5"
        aria-label={shareLabel}
        title={shareLabel}
        data-toolbar-picker=""
        aria-expanded={sharePickerOpen}
        aria-controls={sharePickerOpen ? "room-share-options" : undefined}
        disabled={!connected || Boolean(changingDevice)}
        onPointerEnter={(event) => enterToolbarPicker("share", event)}
        onPointerLeave={(event) => leaveToolbarPicker("share", event)}
        onClick={() => toggleToolbarPicker("share")}
      >
        <MonitorUp aria-hidden="true" />
      </Button>
      {sharePickerOpen && (
        <div
          id="room-share-options"
          role="group"
          aria-label="Choose what to share"
          data-toolbar-picker=""
          onPointerEnter={(event) => enterToolbarPicker("share", event)}
          onPointerLeave={(event) => leaveToolbarPicker("share", event)}
          className="absolute bottom-full left-1/2 mb-2 flex max-w-[calc(100%-1rem)] -translate-x-1/2 gap-0.5 overflow-x-auto rounded-2xl border bg-card p-1 shadow-lg"
        >
          {shareChoices
            .filter(({ kind }) => kind !== "whiteboard" || mediaHost)
            .map(({ kind, label, icon: Icon }) => (
              <Button
                key={kind}
                type="button"
                variant="ghost"
                className="h-auto shrink-0 flex-col gap-1 px-2 py-2 text-xs"
                onClick={() => {
                  setToolbarPicker(null);
                  if (kind === "screen") void changeMedia("screen");
                  else if (kind === "whiteboard") shareWhiteboard();
                  else choosePresentationFile(kind);
                }}
              >
                <Icon aria-hidden="true" />
                {label}
              </Button>
            ))}
          {sharingScreen && (
            <Button
              type="button"
              variant="ghost"
              className="h-auto shrink-0 flex-col gap-1 px-2 py-2 text-xs text-destructive"
              onClick={() => {
                setToolbarPicker(null);
                void changeMedia("screen", true);
              }}
            >
              <Square aria-hidden="true" /> Stop
            </Button>
          )}
        </div>
      )}
    </>
  ) : (
    <CallButton
      label={shareLabel}
      icon={MonitorUp}
      tone={share?.status === "requested" || share?.status === "approved" ? "active" : "default"}
      onClick={() => void changeMedia("screen")}
      disabled={!connected || Boolean(changingDevice) || !ptoken}
    />
  );

  const presenterControls =
    filePresentation &&
    ("media" in filePresentation ? (
      <PresentationPlaybackControls key={filePresentation.track.id} source={filePresentation} />
    ) : (
      <div
        role="group"
        aria-label="Presentation pages"
        className="flex max-w-full min-w-0 items-center gap-1 rounded-lg border bg-card p-1 shadow-md"
      >
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="size-8 shrink-0"
          aria-label="Previous page"
          disabled={changingPage || presentationPage <= 1}
          onClick={() => void changePresentationPage(presentationPage - 1)}
        >
          <ChevronLeft aria-hidden="true" />
        </Button>
        <div className="min-w-0">
          <p className="max-w-44 truncate text-xs font-semibold" title={filePresentation.name}>
            {filePresentation.name}
          </p>
          <p aria-live="polite" className="text-xs text-muted-foreground">
            {filePresentation.kind === "slides" ? "Slide" : "Page"} {presentationPage} of{" "}
            {filePresentation.pageCount}
          </p>
        </div>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="size-8 shrink-0"
          aria-label="Next page"
          disabled={changingPage || presentationPage >= filePresentation.pageCount}
          onClick={() => void changePresentationPage(presentationPage + 1)}
        >
          <ChevronRight aria-hidden="true" />
        </Button>
      </div>
    ));

  const dedicatedControls = (
    <>
      {isHost && (
        <div className="relative" data-toolbar-picker="">
          <Button
            type="button"
            size="icon"
            variant={recordingPickerOpen || recording ? "default" : "outline"}
            className="shrink-0 min-[380px]:size-11 sm:size-12 [&_svg]:size-5"
            disabled={!connected}
            aria-label={recording ? "Active recording controls" : "Recording controls"}
            aria-expanded={recordingPickerOpen}
            aria-controls={recordingPickerOpen ? "room-recording-options" : undefined}
            title={recording?.paused_at ? "Recording paused" : "Recording controls"}
            onPointerEnter={(event) => enterToolbarPicker("recording", event)}
            onPointerLeave={(event) => leaveToolbarPicker("recording", event)}
            onClick={() => {
              window.clearTimeout(pickerCloseTimer.current);
              setToolbarPicker("recording");
            }}
            onKeyDown={(event) => {
              if (event.key === "Escape") setToolbarPicker(null);
            }}
          >
            <Circle
              aria-hidden="true"
              className={recording && !recording.paused_at ? "fill-current" : ""}
            />
          </Button>
          {recordingPickerOpen && (
            <div
              id="room-recording-options"
              role="group"
              aria-label="Recording actions"
              onPointerEnter={(event) => enterToolbarPicker("recording", event)}
              onPointerLeave={(event) => leaveToolbarPicker("recording", event)}
              className="absolute bottom-full left-1/2 mb-2 flex -translate-x-1/2 gap-0.5 rounded-2xl border bg-card p-1 shadow-lg"
            >
              {!recording ? (
                <Button
                  type="button"
                  variant="ghost"
                  disabled={changingRecording}
                  onClick={() => void changeRecording("start")}
                  className="h-auto flex-col gap-1 px-2 py-2 text-xs"
                >
                  <Circle aria-hidden="true" /> Start recording
                </Button>
              ) : (
                <>
                  <Button
                    type="button"
                    variant="ghost"
                    disabled={
                      changingRecording || !!recording.paused_at || recording.status !== "active"
                    }
                    onClick={() => void changeRecording("pause")}
                    className="h-auto flex-col gap-1 px-2 py-2 text-xs"
                  >
                    <Pause aria-hidden="true" /> Pause
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    disabled={changingRecording || !recording.paused_at}
                    onClick={() => void changeRecording("resume")}
                    className="h-auto flex-col gap-1 px-2 py-2 text-xs"
                  >
                    <Play aria-hidden="true" /> Resume
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    disabled={
                      changingRecording || (recording.status === "starting" && !recording.paused_at)
                    }
                    onClick={() => void changeRecording("stop")}
                    className="h-auto flex-col gap-1 px-2 py-2 text-xs text-destructive"
                  >
                    <Square aria-hidden="true" /> Stop
                  </Button>
                </>
              )}
            </div>
          )}
        </div>
      )}
      <Button
        type="button"
        variant={reactionPickerOpen ? "default" : "outline"}
        size="icon"
        className="shrink-0 min-[380px]:size-11 sm:size-12 [&_svg]:size-5"
        aria-label="Reactions"
        data-toolbar-picker=""
        aria-expanded={reactionPickerOpen}
        aria-controls={reactionPickerOpen ? "room-reactions" : undefined}
        disabled={!connected || !socketOpen}
        onPointerEnter={(event) => enterToolbarPicker("reactions", event)}
        onPointerLeave={(event) => leaveToolbarPicker("reactions", event)}
        onClick={() => toggleToolbarPicker("reactions")}
      >
        <Smile aria-hidden="true" />
      </Button>
      {reactionPickerOpen && (
        <div
          id="room-reactions"
          data-toolbar-picker=""
          role="group"
          aria-label="Send a reaction"
          onPointerEnter={(event) => enterToolbarPicker("reactions", event)}
          onPointerLeave={(event) => leaveToolbarPicker("reactions", event)}
          className="absolute bottom-full left-1/2 mb-2 flex -translate-x-1/2 items-center gap-0.5 rounded-full border bg-card p-1 shadow-lg sm:gap-1"
        >
          {reactionsList.map(([emoji, label]) => (
            <Button
              key={emoji}
              type="button"
              variant="ghost"
              size="icon"
              className="size-8 shrink-0 rounded-full text-xl sm:size-10 sm:text-2xl"
              aria-label={label}
              title={label}
              disabled={!connected || !socketOpen}
              onClick={() => socketRef.current?.reaction(emoji)}
            >
              <span aria-hidden="true">{emoji}</span>
            </Button>
          ))}
        </div>
      )}
      <ThemeToggle className="size-10 shrink-0 min-[380px]:size-11 sm:size-12 [&_svg]:size-5" />
    </>
  );

  return (
    <main
      className={`live-room flex flex-col overflow-hidden text-foreground ${immersive ? "room-presentation" : "relative h-dvh bg-background"}`}
    >
      <input
        ref={presentationInput}
        type="file"
        hidden
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          if (file) void shareFile(file);
        }}
      />
      <header hidden={immersive} className="shrink-0 border-b bg-card">
        <div
          className={`h-16 items-center px-3 sm:px-5 compact-landscape:h-12 ${showHeaderVideos ? "grid grid-cols-[minmax(0,1fr)_minmax(0,min(44rem,calc(100vw-12rem)))_minmax(0,1fr)] gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,min(44rem,calc(100vw-18rem)))_minmax(0,1fr)] sm:gap-3 lg:grid-cols-[minmax(0,1fr)_minmax(0,min(44rem,calc(100vw-29rem)))_minmax(0,1fr)]" : "flex gap-3 sm:gap-4"}`}
        >
          <div
            className={`flex min-w-0 flex-1 items-center ${showHeaderVideos ? "gap-2 lg:gap-3" : "gap-3 sm:gap-4"}`}
          >
            <span
              className={`grid shrink-0 place-items-center rounded-lg bg-primary text-primary-foreground ${showHeaderVideos ? "size-7 sm:size-9" : "size-9"}`}
              title="Klaslane"
            >
              <BookOpen
                className="size-[18px]"
                strokeWidth={1.8}
                aria-label="Klaslane"
                role="img"
              />
            </span>
            <div className="min-w-0 flex-1">
              <h1
                className="truncate text-sm font-extrabold tracking-tight sm:text-base"
                title={showHeaderVideos ? (klass?.title ?? "Live class") : undefined}
              >
                {klass?.title ?? "Live class"}
              </h1>
              {klass?.subject && (
                <p className="truncate text-xs text-muted-foreground">{klass.subject}</p>
              )}
            </div>
          </div>
          <div ref={setPresentationHeader} hidden={!showHeaderVideos} className="min-w-0" />
          <div
            className={`flex shrink-0 items-center justify-end ${showHeaderVideos ? "gap-1.5 lg:gap-3" : "gap-3 sm:gap-4"}`}
          >
            {recording?.status === "starting" && !recording.paused_at && (
              <span role="status" title="Starting recording"
                className={`inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-muted text-xs font-semibold text-foreground ${headerBadge}`}>
                <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />
                <span className="sr-only sm:not-sr-only">Starting recording</span>
              </span>
            )}
            {recording && (recording.status === "active" || recording.paused_at) && (
              <span
                role="status"
                title={recording.paused_at ? "Recording paused" : "This class is being recorded"}
                className={`inline-flex shrink-0 items-center gap-1.5 rounded-lg text-xs font-bold ${recording.paused_at ? "bg-muted text-foreground" : "bg-destructive text-destructive-foreground"} ${headerBadge}`}
              >
                <Radio className="size-3.5" aria-hidden="true" />
                <span className={showHeaderVideos ? "sr-only lg:not-sr-only" : "hidden sm:inline"}>
                  {recording.paused_at ? "Recording paused" : "Recording"}
                </span>
                {!showHeaderVideos && (
                  <span className="sm:hidden">{recording.paused_at ? "Paused" : "REC"}</span>
                )}
                <RecordingTimer recording={recording} />
              </span>
            )}
            <span
              role="status"
              title={weakConnection ? "Weak connection" : showHeaderVideos ? statusLabel : undefined}
              className={`inline-flex shrink-0 items-center gap-1.5 rounded-lg text-xs font-semibold ${headerBadge} ${connected && !weakConnection ? "bg-primary text-primary-foreground" : status === "lost" ? "bg-destructive text-destructive-foreground" : status === "ended" ? "bg-status-neutral text-white" : "bg-warning text-white"}`}
            >
              <span className="size-1.5 rounded-full bg-current" aria-hidden="true" />
              <span className={showHeaderVideos ? "sr-only lg:not-sr-only" : undefined}>
                {weakConnection ? "Weak connection" : statusLabel}
              </span>
            </span>
          </div>
        </div>
      </header>

      {tiles.flatMap((tile) =>
        tile.audioTracks.map((track) => (
          <RoomAudio key={track.sid ?? track.mediaStreamTrack.id} track={track} />
        )),
      )}

      <div
        className={`relative flex min-h-0 flex-1 flex-col ${immersive ? "" : "gap-2 p-2 sm:gap-3 sm:p-3 md:flex-row compact-landscape:flex-row"}`}
      >
        <section
          className="relative min-h-0 min-w-0 flex-1"
          aria-label="Class stage"
          onClick={(event) => {
            if (immersive && controlsVisible && event.target instanceof HTMLVideoElement) {
              setPresentationControls(undefined);
            }
          }}
        >
          {tiles.length > 0 && status !== "lost" && status !== "ended" ? (
            <RoomStage
              participants={tiles}
              layout={layout}
              pinned={pinned}
              onPin={togglePin}
              presentationHeader={presentationHeader}
              presenterControls={presenterControls}
              {...(immersiveTrack
                ? {
                    immersiveTrack,
                    immersiveControls: controlsVisible,
                    drawerOpen: panel !== "none",
                  }
                : {})}
            />
          ) : (
            <div className="grid h-full place-items-center rounded-2xl border border-border bg-card p-5 text-center">
              <div className="max-w-sm">
                {status === "connecting" && (
                  <LoaderCircle className="mx-auto mb-4 size-7 animate-spin text-primary" />
                )}
                <h2 className="text-xl font-bold">
                  {status === "lost"
                    ? "Connection lost"
                    : status === "ended"
                      ? "The class has ended"
                      : "Joining the class…"}
                </h2>
                {status === "lost" && (
                  <Button className="mt-4" onClick={() => void refreshAdmission()}>
                    Reconnect
                  </Button>
                )}
              </div>
            </div>
          )}

          <div
            hidden={immersive}
            className="absolute top-2.5 left-2.5 z-10 flex max-w-[calc(100%-4rem)] flex-wrap gap-2 sm:top-4 sm:left-4"
          >
            {waiting.length > 0 && (
              <button
                type="button"
                onClick={() => setPanel("people")}
                className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-2.5 py-1.5 text-xs font-bold text-primary-foreground shadow-sm"
              >
                <Users className="size-4" /> {waiting.length} waiting to join
              </button>
            )}
            {shareRequests.length > 0 && (
              <Button type="button" size="sm" onClick={() => setPanel("people")}>
                <MonitorUp className="size-4" />
                {shareRequests.length} screen-share{" "}
                {shareRequests.length === 1 ? "request" : "requests"}
              </Button>
            )}
            {!mediaHost && share?.status === "requested" && (
              <span
                role="status"
                className="rounded-lg bg-warning px-2.5 py-1.5 text-xs font-semibold text-white"
              >
                Waiting for screen-share approval
              </span>
            )}
            {hands.length > 0 && (
              <button
                type="button"
                onClick={() => setPanel("people")}
                className="inline-flex items-center gap-1.5 rounded-lg bg-warning px-2.5 py-1.5 text-xs font-bold text-white"
              >
                <Hand className="size-4" /> {hands.length} {hands.length === 1 ? "hand" : "hands"}{" "}
                raised
              </button>
            )}
            {audioBlocked && connected && (
              <Button
                type="button"
                size="sm"
                onClick={() =>
                  void roomRef.current
                    ?.startAudio()
                    .catch(() => toast.error("Could not enable audio."))
                }
              >
                <Volume2 className="size-4" /> Enable sound
              </Button>
            )}
          </div>

          <div
            className="pointer-events-none absolute bottom-12 left-3 z-10 flex max-w-[80%] flex-col items-start gap-1.5"
            aria-live="polite"
          >
            {reactions.slice(-4).map((reaction) => (
              <span
                key={reaction.id}
                className="animate-fade-in max-w-full truncate rounded-xl bg-status-neutral px-3 py-1.5 text-sm font-semibold text-white"
              >
                {reaction.emoji} {reaction.name}
              </span>
            ))}
          </div>

          {immersiveTrack && !controlsVisible && (
            <button
              type="button"
              aria-label="Show presentation controls"
              data-room-hover-exempt=""
              className="absolute inset-0 z-20 flex cursor-pointer items-end justify-center pb-4 focus-visible:-outline-offset-4"
              onClick={() => setPresentationControls({ track: immersiveTrack, panel: "none" })}
            >
              <span className="rounded-full bg-status-neutral px-3 py-1.5 text-xs font-semibold text-white">
                Tap for controls
              </span>
            </button>
          )}
        </section>

        {panel !== "none" && (
          <aside
            id="room-panel"
            aria-label={panel === "tools" ? "Notes" : panel === "people" ? "People" : "Class chat"}
            className={`z-30 flex min-h-0 shrink-0 flex-col overflow-hidden border border-border bg-card ${immersive ? "absolute top-0 right-0 bottom-[4.5rem] w-[min(22rem,58%)] rounded-l-xl shadow-lg" : `rounded-2xl md:static md:h-auto md:w-72 lg:w-80 compact-landscape:static compact-landscape:h-auto compact-landscape:w-[38%] ${panel === "people" ? "h-[min(38%,14rem)]" : "absolute inset-x-2 bottom-0 h-[min(78%,26rem)] shadow-lg md:shadow-none compact-landscape:shadow-none"}`}`}
          >
            <div className="flex h-14 shrink-0 items-center gap-2.5 border-b border-border px-4">
              {panel === "chat" && <MessageSquare className="size-4 text-primary" />}
              {panel === "people" && <Users className="size-4 text-primary" />}
              {panel === "tools" && <ClipboardList className="size-4 text-primary" />}
              <h2 className="flex-1 text-sm font-extrabold">
                {panel === "chat"
                  ? "Class chat"
                  : panel === "people"
                    ? `People (${tiles.length})`
                    : "Notes"}
              </h2>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                onClick={() => setPanel("none")}
                aria-label="Close panel"
              >
                <X className="size-4" />
              </Button>
            </div>

            {panel === "chat" && (
              <>
                <div
                  ref={chatRef}
                  role="log"
                  aria-label="Class messages"
                  className="min-h-0 flex-1 space-y-3 overflow-y-auto p-3"
                  onScroll={(event) => {
                    const chat = event.currentTarget;
                    followChat.current =
                      chat.scrollHeight - chat.scrollTop - chat.clientHeight < 40;
                  }}
                >
                  {messages.length === 0 && (
                    <p className="px-2 pt-2 text-sm text-muted-foreground">No messages yet.</p>
                  )}
                  {messages.map((message) => (
                    <div key={message.id} className="rounded-xl bg-muted px-3 py-2.5">
                      <p className="flex items-baseline justify-between gap-2 text-xs">
                        <span className="min-w-0 truncate font-bold">{message.display_name}</span>
                        <time
                          dateTime={message.created_at}
                          className="shrink-0 text-muted-foreground"
                        >
                          {new Date(message.created_at).toLocaleTimeString([], {
                            hour: "2-digit",
                            minute: "2-digit",
                          })}
                        </time>
                      </p>
                      <p className="mt-1 text-sm leading-relaxed wrap-anywhere whitespace-pre-wrap">
                        {message.text}
                      </p>
                    </div>
                  ))}
                </div>
                <form
                  className="flex shrink-0 gap-2 border-t border-border p-3"
                  onSubmit={(event) => {
                    event.preventDefault();
                    send();
                  }}
                >
                  <Input
                    aria-label="Message the class"
                    value={draft}
                    maxLength={2000}
                    onChange={(event) => setDraft(event.target.value)}
                    placeholder="Message the class"
                    className="h-10 rounded-xl bg-muted"
                  />
                  <Button
                    type="submit"
                    size="icon"
                    className="size-10 rounded-xl"
                    disabled={!draft.trim() || !socketOpen || !connected}
                    aria-label="Send message"
                  >
                    <Send className="size-4" />
                  </Button>
                </form>
                {!socketOpen && (
                  <p role="status" className="px-4 pb-3 text-xs text-warning">
                    Reconnecting to chat…
                  </p>
                )}
              </>
            )}

            {panel === "people" && (
              <div className="min-h-0 flex-1 overflow-y-auto p-3">
                {isHost && klass?.join_code && (
                  <Button
                    type="button"
                    variant="secondary"
                    className="mb-3 h-auto min-h-10 w-full flex-wrap justify-between gap-y-1 rounded-xl py-2 whitespace-normal"
                    onClick={async () => {
                      try {
                        await navigator.clipboard.writeText(klass.join_code);
                        toast.success("Room code copied");
                      } catch {
                        toast.error("Could not copy the room code.");
                      }
                    }}
                  >
                    <span className="inline-flex items-center gap-2 text-left">
                      <Copy className="size-4 shrink-0" /> Copy room code
                    </span>
                    <span className="min-w-0 font-mono text-xs wrap-anywhere">{klass.join_code}</span>
                  </Button>
                )}
                {mediaHost && klass && (
                  <Button
                    type="button"
                    variant="secondary"
                    className="mb-3 w-full justify-start rounded-xl"
                    onClick={async () => {
                      try {
                        const url =
                          klass.classroom_id && !klass.allow_guests
                            ? new URL(`/join/${id}`, window.location.origin).href
                            : (await api.invite(id)).join_url;
                        await navigator.clipboard.writeText(url);
                        toast.success("Invite link copied");
                      } catch {
                        toast.error("Could not copy the invite link.");
                      }
                    }}
                  >
                    <Copy className="size-4" /> Copy invite link
                  </Button>
                )}
                {mediaHost && (
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button
                        type="button"
                        variant="outline"
                        disabled={!connected || moderatingMedia}
                        className="mb-3 h-auto min-h-10 w-full justify-start rounded-xl py-2 text-left whitespace-normal"
                      >
                        <MicOff className="size-4" /> Student media controls
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="start">
                      <DropdownMenuItem onSelect={() => setMediaLock("mic", true)}>
                        Lock all microphones
                      </DropdownMenuItem>
                      <DropdownMenuItem onSelect={() => setMediaLock("mic", false)}>
                        Unlock all microphones
                      </DropdownMenuItem>
                      <DropdownMenuItem onSelect={() => setMediaLock("camera", true)}>
                        Lock all cameras
                      </DropdownMenuItem>
                      <DropdownMenuItem onSelect={() => setMediaLock("camera", false)}>
                        Unlock all cameras
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                )}
                {waiting.length > 0 && (
                  <section className="mb-3 rounded-xl border border-primary bg-card p-2.5">
                    <h3 className="px-1 text-xs font-bold text-primary">Waiting room</h3>
                    <ul className="mt-1 space-y-2">
                      {waiting.map((person) => (
                        <li
                          key={person.id}
                          className="flex flex-wrap items-center gap-1.5 px-1 text-sm"
                        >
                          <span className="flex-1 font-semibold wrap-anywhere">
                            {person.display_name}
                          </span>
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            disabled={admissionAction}
                            aria-label={`Deny entry to ${person.display_name}`}
                            onClick={() => void respondToGuest(person, "deny")}
                          >
                            Deny
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            disabled={admissionAction}
                            aria-label={`Admit ${person.display_name}`}
                            onClick={() => void respondToGuest(person, "admit")}
                          >
                            Admit
                          </Button>
                        </li>
                      ))}
                    </ul>
                  </section>
                )}
                {hands.length > 0 && (
                  <section
                    aria-label="Raised hands"
                    className="mb-3 rounded-xl border border-warning bg-card p-2.5"
                  >
                    <h3 className="flex items-center gap-1.5 px-1 text-xs font-bold text-warning">
                      <Hand className="size-4" /> Raised hands
                    </h3>
                    <ol className="mt-1">
                      {hands.map((hand, index) => (
                        <li
                          key={hand.participant_id}
                          className="flex min-h-9 items-center gap-2 px-1 text-sm"
                        >
                          <span className="text-xs tabular-nums text-muted-foreground">
                            {index + 1}.
                          </span>
                          <span className="min-w-0 flex-1 truncate">{hand.display_name}</span>
                          {(isHost || hand.participant_id === join?.participant.id) && (
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              onClick={() => {
                                if (hand.participant_id === join?.participant.id)
                                  socketRef.current?.lowerHand();
                                else socketRef.current?.lowerHandFor(hand.participant_id);
                              }}
                              aria-label={`Lower hand for ${hand.display_name}`}
                            >
                              Lower
                            </Button>
                          )}
                        </li>
                      ))}
                    </ol>
                  </section>
                )}
                {mediaHost && Boolean(share?.queue.length) && (
                  <section
                    className="mb-3 rounded-xl border bg-muted p-3"
                    aria-label="Screen sharing"
                  >
                    <h3 className="text-sm font-semibold">Screen sharing</h3>
                    <ul className="mt-2 space-y-2">
                      {share?.queue.map((person) => {
                        const decide = (decision: ShareDecision) =>
                          void moderateMedia(() => api.decideShare(id, person.id, decision));
                        return (
                          <li
                            key={person.id}
                            className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-card px-2 py-2"
                          >
                            <div className="min-w-0">
                              <p className="text-sm font-medium wrap-anywhere">{person.name}</p>
                              <p className="text-xs text-muted-foreground">
                                {person.status === "requested" ? "Wants to present" : "Can present"}
                              </p>
                            </div>
                            <div className="flex gap-1">
                              {person.status === "requested" ? (
                                <>
                                  <Button
                                    type="button"
                                    size="sm"
                                    variant="outline"
                                    disabled={moderatingMedia}
                                    aria-label={`Decline screen share for ${person.name}`}
                                    onClick={() => decide("deny")}
                                  >
                                    Decline
                                  </Button>
                                  <Button
                                    type="button"
                                    size="sm"
                                    disabled={moderatingMedia}
                                    aria-label={`Allow screen share for ${person.name}`}
                                    onClick={() => decide("approve")}
                                  >
                                    Allow
                                  </Button>
                                </>
                              ) : (
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="outline"
                                  disabled={moderatingMedia}
                                  aria-label={`Revoke screen sharing for ${person.name}`}
                                  onClick={() => decide("revoke")}
                                >
                                  Revoke
                                </Button>
                              )}
                            </div>
                          </li>
                        );
                      })}
                    </ul>
                  </section>
                )}
                <ul className="space-y-1">
                  {tiles.map((tile) => (
                    <li
                      key={tile.identity}
                      className="flex items-center gap-2.5 rounded-xl px-2 py-1.5 text-sm hover:bg-muted"
                    >
                      <PeopleIdentity
                        key={tile.avatarVersion ?? tile.identity}
                        tile={tile}
                        roomId={id}
                        token={ptoken}
                      />
                      {!tile.micEnabled && (
                        <MicOff
                          className="size-4 shrink-0 text-muted-foreground"
                          role="img"
                          aria-label="Microphone muted"
                        />
                      )}
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="size-9 shrink-0"
                        aria-label={`${pinned === `camera:${tile.identity}` ? "Unpin" : "Pin"} ${tile.name} from People`}
                        onClick={() => togglePin(`camera:${tile.identity}`)}
                      >
                        <Presentation
                          className={`size-4 ${pinned === `camera:${tile.identity}` ? "text-primary" : "text-muted-foreground"}`}
                        />
                      </Button>
                      {mediaHost && !tile.isLocal && tile.participantId && (
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon"
                              className="size-9 shrink-0"
                              aria-label={`Moderate ${tile.name}`}
                            >
                              <MoreHorizontal className="size-4" />
                            </Button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end">
                            {(["mic", "camera"] as const).map((device) => {
                              const participantId = tile.participantId;
                              const locked =
                                participantId &&
                                mediaLocks?.participants[participantId]?.[`${device}_locked`];
                              return (
                                <DropdownMenuItem
                                  key={device}
                                  disabled={moderatingMedia || locked == null}
                                  onSelect={() => {
                                    if (participantId) setMediaLock(device, !locked, participantId);
                                  }}
                                >
                                  {locked ? "Unlock" : "Lock"}{" "}
                                  {device === "mic" ? "microphone" : "camera"}
                                </DropdownMenuItem>
                              );
                            })}
                            <DropdownMenuItem
                              disabled={moderatingMedia || !tile.micEnabled}
                              onSelect={() => {
                                const { participantId } = tile;
                                if (participantId)
                                  void moderateMedia(() => api.moderate(id, participantId, "mute"));
                              }}
                            >
                              <MicOff /> Mute microphone
                            </DropdownMenuItem>
                            <DropdownMenuItem
                              disabled={moderatingMedia || !tile.camEnabled}
                              onSelect={() => {
                                const { participantId } = tile;
                                if (participantId)
                                  void moderateMedia(() =>
                                    api.moderate(id, participantId, "camera-off"),
                                  );
                              }}
                            >
                              <VideoOff /> Turn camera off
                            </DropdownMenuItem>
                          </DropdownMenuContent>
                        </DropdownMenu>
                      )}
                    </li>
                  ))}
                </ul>
                {((isHost && klass?.classroom_id) || tasks.length > 0) && (
                  <details className="mt-3 rounded-lg border p-2">
                    <summary className="cursor-pointer text-sm font-semibold">
                      Class activities
                    </summary>
                    {isHost && klass?.classroom_id && (
                      <Button
                        type="button"
                        variant="outline"
                        className="mt-2 h-auto min-h-10 w-full justify-start rounded-xl py-2 text-left whitespace-normal"
                        disabled={!connected}
                        onClick={() =>
                          void api
                            .snapshotAttendance(id)
                            .then((result) =>
                              toast.success(
                                `Attendance captured for ${result.rows.filter((row) => row.snapshot).length} students`,
                              ),
                            )
                            .catch((error) =>
                              toast.error(
                                error instanceof Error
                                  ? error.message
                                  : "Could not take attendance",
                              ),
                            )
                        }
                      >
                        <Users className="size-4" /> Take attendance now
                      </Button>
                    )}
                    <section className="mt-5">
                      {tasks.length === 0 && (
                        <p className="mt-2 text-sm text-muted-foreground">
                          No activities have been shared yet.
                        </p>
                      )}
                      {tasks.map((task) => (
                        <TaskCard
                          key={task.id}
                          task={task}
                          classId={id}
                          ptoken={ptoken}
                          onDone={() => api.tasks(id, ptoken).then(setTasks)}
                        />
                      ))}
                    </section>
                  </details>
                )}
              </div>
            )}

            {panel === "tools" && (
              <div className="flex min-h-0 flex-1 flex-col p-3">
                {noteOwner && klass ? (
                  <PrivateNotes
                    key={`${noteOwner.id}:${klass.classroom_id ?? id}`}
                    userId={noteOwner.id}
                    classId={id}
                    classroomId={klass.classroom_id}
                    fillPanel
                  />
                ) : (
                  <p className="text-sm text-muted-foreground">
                    {join?.participant.role === "guest"
                      ? "Sign in to save private notes."
                      : "Loading your notes…"}
                  </p>
                )}
              </div>
            )}
          </aside>
        )}
      </div>

      {immersive ? (
        controlsVisible && (
          <footer
            aria-label="Presentation controls"
            onPointerOver={closePickerOverOtherControl}
            className="room-presentation-controls absolute inset-x-0 bottom-0 z-40 flex flex-wrap items-center justify-center gap-1.5 border-t bg-card py-1.5"
          >
            <CallButton
              label={
                mediaBlocked.mic
                  ? "Microphone locked by host"
                  : micOn
                    ? "Mute microphone"
                    : "Unmute microphone"
              }
              icon={micOn ? Mic : MicOff}
              tone={micOn ? "default" : "muted"}
              onClick={() => void changeMedia("mic")}
              disabled={!connected || Boolean(changingDevice) || mediaBlocked.mic}
            />
            <CallButton
              label={
                mediaBlocked.camera
                  ? "Camera locked by host"
                  : camOn
                    ? "Turn camera off"
                    : "Turn camera on"
              }
              icon={camOn ? VideoIcon : VideoOff}
              tone={camOn ? "default" : "muted"}
              onClick={() => void changeMedia("camera")}
              disabled={!connected || Boolean(changingDevice) || mediaBlocked.camera}
            />
            <CallButton
              label="People"
              icon={Users}
              pressed={panel === "people"}
              onClick={() => togglePanel("people")}
            />
            <CallButton
              label="Chat"
              icon={MessageSquare}
              unread={panel === "chat" ? 0 : unreadChat.length}
              pressed={panel === "chat"}
              onClick={() => togglePanel("chat")}
            />
            <CallButton
              label="Notes"
              icon={ClipboardList}
              pressed={panel === "tools"}
              onClick={() => togglePanel("tools")}
            />
            {audioBlocked && connected && (
              <CallButton
                label="Enable audio"
                icon={Volume2}
                onClick={() =>
                  void roomRef.current
                    ?.startAudio()
                    .catch(() => toast.error("Could not enable audio."))
                }
              />
            )}
            {shareControl}
            {dedicatedControls}
            <CallButton label="Fullscreen presentation" icon={Maximize} onClick={fullScreen} />
            <CallButton
              label="Hide presentation controls"
              icon={Minimize}
              onClick={() => setPresentationControls(undefined)}
            />
            <Button type="button" variant="outline" className="h-10" onClick={closePresentation}>
              Back to call
            </Button>
          </footer>
        )
      ) : (
        <footer
          onPointerOver={closePickerOverOtherControl}
          className="relative z-40 grid shrink-0 grid-cols-1 items-center gap-2 border-t bg-card px-2 pt-2.5 pb-[max(.5rem,env(safe-area-inset-bottom))] xl:grid-cols-[1fr_auto_1fr] lg:gap-4 lg:px-4 lg:py-3"
        >
          <div className="hidden min-w-0 items-center gap-2 text-xs font-semibold text-muted-foreground xl:flex">
            <LayoutGrid className="size-4 shrink-0" />
            <span>{roomLayouts[layout]} layout</span>
          </div>
          <div
            role="group"
            aria-label="Call controls"
            className="flex flex-wrap items-center justify-center gap-1 min-[380px]:gap-1.5 sm:gap-2"
          >
            <CallButton
              label={
                mediaBlocked.mic
                  ? "Microphone locked by host"
                  : micOn
                    ? "Mute microphone"
                    : "Unmute microphone"
              }
              icon={micOn ? Mic : MicOff}
              onClick={() => void changeMedia("mic")}
              tone={micOn ? "default" : "muted"}
              disabled={!connected || Boolean(changingDevice) || mediaBlocked.mic}
            />
            <CallButton
              label={
                mediaBlocked.camera
                  ? "Camera locked by host"
                  : camOn
                    ? "Turn camera off"
                    : "Turn camera on"
              }
              icon={camOn ? VideoIcon : VideoOff}
              onClick={() => void changeMedia("camera")}
              tone={camOn ? "default" : "muted"}
              disabled={!connected || Boolean(changingDevice) || mediaBlocked.camera}
            />
            {shareControl}
            <CallButton
              label={handRaised ? "Lower hand" : "Raise hand"}
              icon={Hand}
              onClick={() =>
                handRaised ? socketRef.current?.lowerHand() : socketRef.current?.raiseHand()
              }
              pressed={handRaised}
              tone={handRaised ? "active" : "default"}
              disabled={!connected || !socketOpen}
            />
            <RoomSettings
              classId={id}
              room={roomRef.current}
              local={tiles.find((tile) => tile.isLocal)}
              connected={connected}
              audioBlocked={audioBlocked}
              layout={layout}
              onLayoutChange={changeLayout}
              background={background}
              onBackgroundChange={changeBackground}
              shareMode={shareMode}
              onShareModeChange={(mode) => {
                setShareMode(mode);
                rememberCallPreferences(roomPreferenceOwner(join), { screenShareMode: mode });
              }}
              sharingScreen={sharingScreen}
              {...(isHost ? { onEndSession: () => void endSession() } : {})}
            />
            <Button
              ref={layoutButton}
              type="button"
              variant={layoutPickerOpen ? "default" : "outline"}
              size="icon"
              className="shrink-0 min-[380px]:size-11 sm:size-12 [&_svg]:size-5"
              title={`Layout: ${roomLayouts[layout]}`}
              aria-label={`Layout: ${roomLayouts[layout]}`}
              aria-expanded={layoutPickerOpen}
              aria-controls={layoutPickerOpen ? "room-layout-options" : undefined}
              data-toolbar-picker=""
              onPointerEnter={(event) => enterToolbarPicker("layout", event)}
              onPointerLeave={(event) => leaveToolbarPicker("layout", event)}
              onClick={() => toggleToolbarPicker("layout")}
            >
              <LayoutGrid aria-hidden="true" />
            </Button>
            {layoutPickerOpen && (
              <div
                id="room-layout-options"
                role="group"
                aria-label="Choose a layout"
                data-toolbar-picker=""
                onPointerEnter={(event) => enterToolbarPicker("layout", event)}
                onPointerLeave={(event) => leaveToolbarPicker("layout", event)}
                className="absolute bottom-full left-1/2 mb-2 flex max-w-[calc(100%-1rem)] -translate-x-1/2 gap-0.5 overflow-x-auto rounded-2xl border bg-card p-1 shadow-lg sm:gap-1"
              >
                {layoutChoices.map(({ value, icon: Icon, description }) => (
                  <Button
                    key={value}
                    type="button"
                    variant={layout === value ? "default" : "ghost"}
                    title={description}
                    aria-pressed={layout === value}
                    className="h-auto min-w-14 shrink-0 flex-col gap-1 px-2 py-2 text-xs sm:min-w-20"
                    onClick={() => {
                      changeLayout(value);
                      setToolbarPicker(null);
                      layoutButton.current?.focus();
                    }}
                  >
                    <Icon aria-hidden="true" />
                    {roomLayouts[value]}
                  </Button>
                ))}
              </div>
            )}
            {touchRoom && remotePresentation && (
              <CallButton
                label="Open presentation view"
                icon={Maximize}
                onClick={() => {
                  setDismissedPresentation(undefined);
                  setRequestedPresentation(remotePresentation);
                }}
              />
            )}
            {dedicatedControls}
            {isHost ? (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <CallButton
                    label={klass?.is_meeting ? "Leave meeting" : "Leave class"}
                    icon={PhoneOff}
                    tone="danger"
                  />
                </DropdownMenuTrigger>
                <DropdownMenuContent side="top" align="end">
                  <DropdownMenuItem onSelect={leave}>
                    {klass?.is_meeting ? "Leave meeting" : "Leave class"}
                  </DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => void endSession()} className="text-destructive">
                    {klass?.is_meeting ? "End meeting for everyone" : "End class for everyone"}
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            ) : (
              <CallButton
                label={klass?.is_meeting ? "Leave meeting" : "Leave class"}
                icon={PhoneOff}
                onClick={leave}
                tone="danger"
              />
            )}
          </div>
          <div
            role="group"
            aria-label="Class panels"
            className="flex justify-center gap-1.5 sm:gap-2 xl:justify-end"
          >
            {(
              [
                ["people", Users, "People"],
                ["chat", MessageSquare, "Chat"],
                ["tools", ClipboardList, "Notes"],
              ] as const
            ).map(([key, Icon, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => togglePanel(key)}
                aria-expanded={panel === key}
                aria-label={key === "chat" && unreadChat.length && panel !== "chat" ? `Chat, ${unreadChat.length} unread` : label}
                aria-controls={panel === key ? "room-panel" : undefined}
                className={`inline-flex h-10 items-center gap-1.5 rounded-xl border px-2.5 text-xs font-bold transition-colors lg:h-11 ${panel === key ? "border-primary bg-primary text-primary-foreground hover:bg-primary-hover" : "border-input bg-card text-foreground hover:bg-muted"}`}
              >
                <Icon className="size-4" /> {label}
                {key === "chat" && panel !== "chat" && <NotificationBadge count={unreadChat.length} />}
                {key === "people" && (
                  <span className="text-[10px] tabular-nums">{tiles.length}</span>
                )}
              </button>
            ))}
          </div>
        </footer>
      )}
    </main>
  );
}

function TaskCard({
  task,
  classId,
  ptoken,
  onDone,
}: {
  task: Task;
  classId: string;
  ptoken: string;
  onDone: () => void;
}) {
  const [sent, setSent] = useState(false);
  async function answer(idx: number) {
    try {
      await api.respond(classId, task.id, ptoken, { answer_index: idx });
      setSent(true);
      onDone();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not submit");
    }
  }
  return (
    <div className="mt-2 rounded-lg bg-muted p-3">
      <p className="text-sm font-medium wrap-anywhere">{task.title}</p>
      {task.kind !== "file" && (
        <div className="mt-2 space-y-1">
          {task.options.map((opt, i) => (
            <button
              key={opt}
              disabled={sent || !task.is_open}
              onClick={() => answer(i)}
              className="block w-full rounded-md bg-muted px-2 py-1.5 text-left text-xs hover:bg-secondary disabled:opacity-50"
            >
              {opt}
            </button>
          ))}
        </div>
      )}
      {sent && <p className="mt-2 text-[11px] text-success">Answer submitted</p>}
      {!task.is_open && <p className="mt-2 text-[11px] text-muted-foreground">Closed by host</p>}
    </div>
  );
}
