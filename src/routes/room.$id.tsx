import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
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
  Hand,
  MessageSquare,
  Mic,
  MicOff,
  MonitorUp,
  Pencil,
  PhoneOff,
  Send,
  Smile,
  Users,
  Video as VideoIcon,
  VideoOff,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  api,
  type ChatMessage,
  type JoinResult,
  type Klass,
  type Recording,
  type Stroke,
  type Task,
} from "@/lib/api";
import { clearRoomSession, loadRoomSession, useSession } from "@/lib/session";
import { RoomSocket, type HandEntry, type RealtimeEvent } from "@/lib/realtime";

export const Route = createFileRoute("/room/$id")({
  head: () => ({ meta: [{ title: "Live class — Chalkline" }] }),
  component: RoomPage,
});

type Tile = {
  identity: string;
  name: string;
  isLocal: boolean;
  video?: VideoTrack;
  audio?: Track;
  screen?: VideoTrack;
  micEnabled: boolean;
  camEnabled: boolean;
  speaking: boolean;
};

function snapshot(room: Room): Tile[] {
  const tiles: Tile[] = [];
  const push = (p: LocalParticipant | RemoteParticipant, isLocal: boolean) => {
    let video: VideoTrack | undefined;
    let audio: Track | undefined;
    let screen: VideoTrack | undefined;
    p.trackPublications.forEach((pub: LocalTrackPublication | RemoteTrackPublication) => {
      const track = pub.track ?? undefined;
      if (!track) return;
      if (track.kind === Track.Kind.Video && pub.source === Track.Source.ScreenShare)
        screen = track as VideoTrack;
      else if (track.kind === Track.Kind.Video) video = track as VideoTrack;
      else if (track.kind === Track.Kind.Audio && pub.source === Track.Source.Microphone)
        audio = track;
    });
    tiles.push({
      identity: p.identity,
      name: p.name || p.identity,
      isLocal,
      video,
      audio,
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

/**
 * Largest 16:9 tile that fits `count` tiles inside `width` x `height`.
 *
 * Sizing this in CSS alone overflows the stage as soon as the side panel closes or the
 * window is short, which pushed the control bar out of the viewport. Computing the size
 * keeps every frame fully visible with no page scrolling.
 */
function fitGrid(count: number, width: number, height: number, gap = 12) {
  if (count < 1 || width < 40 || height < 40) return { cols: 1, rows: 1, tileW: 0, tileH: 0 };
  let best = { cols: 1, rows: 1, tileW: 0, tileH: 0, area: 0 };
  for (let cols = 1; cols <= count; cols += 1) {
    const rows = Math.ceil(count / cols);
    let tileW = (width - gap * (cols - 1)) / cols;
    let tileH = (tileW * 9) / 16;
    const needed = tileH * rows + gap * (rows - 1);
    if (needed > height) {
      tileH = (height - gap * (rows - 1)) / rows;
      tileW = (tileH * 16) / 9;
    }
    const area = tileW * tileH;
    if (area > best.area) best = { cols, rows, tileW, tileH, area };
  }
  return best;
}

function VideoSurface({ track, muted }: { track?: VideoTrack; muted?: boolean }) {
  const ref = useRef<HTMLVideoElement | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el || !track) return;
    track.attach(el);
    return () => {
      track.detach(el);
    };
  }, [track]);
  return (
    <video
      ref={ref}
      autoPlay
      playsInline
      muted={muted}
      className="h-full w-full bg-black object-contain"
    />
  );
}

function AudioSurface({ track }: { track?: Track }) {
  const ref = useRef<HTMLAudioElement | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el || !track) return;
    track.attach(el);
    return () => {
      track.detach(el);
    };
  }, [track]);
  return <audio ref={ref} autoPlay />;
}

type DockItem = {
  key: string;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  onClick: () => void;
  tone?: "default" | "active" | "muted" | "danger";
};

/**
 * Floating control dock, in the spirit of the macOS dock: it rises from the bottom edge on
 * pointer or keyboard activity, magnifies on hover and settles back down after a few seconds.
 *
 * It is a DOM element only. LiveKit Egress records the published media tracks from the SFU,
 * not the browser window, so the dock and every other control can never appear in a recording.
 */
function ControlDock({ items, visible }: { items: DockItem[]; visible: boolean }) {
  return (
    <div
      className="pointer-events-none fixed inset-x-0 bottom-0 z-40 flex justify-center pb-3"
      aria-hidden={!visible}
    >
      <div
        className={`pointer-events-auto flex items-end gap-1.5 rounded-[26px] border border-white/10 bg-black/55 px-2.5 py-2 shadow-[0_18px_50px_-12px_rgba(0,0,0,0.85)] backdrop-blur-xl transition-all duration-300 ease-out ${
          visible ? "translate-y-0 scale-100 opacity-100" : "translate-y-[140%] scale-95 opacity-0"
        }`}
      >
        {items.map((item) => {
          const tone =
            item.tone === "danger"
              ? "bg-destructive text-white hover:bg-destructive/90"
              : item.tone === "muted"
                ? "bg-white/10 text-destructive hover:bg-white/20"
                : item.tone === "active"
                  ? "bg-primary text-primary-foreground hover:bg-primary/90"
                  : "bg-white/[0.08] text-white hover:bg-white/[0.16]";
          return (
            <button
              key={item.key}
              type="button"
              onClick={item.onClick}
              aria-label={item.label}
              title={item.label}
              className={`group relative grid size-11 place-items-center rounded-full transition-all duration-200 ease-out hover:z-10 hover:-translate-y-1 hover:scale-[1.18] focus-visible:z-10 focus-visible:-translate-y-1 focus-visible:scale-[1.18] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${tone}`}
            >
              <item.icon className="size-[18px]" />
              <span className="pointer-events-none absolute -top-9 whitespace-nowrap rounded-md bg-black/85 px-2 py-1 text-[11px] font-medium text-white opacity-0 shadow-lg transition-opacity duration-150 group-hover:opacity-100 group-focus-visible:opacity-100">
                {item.label}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

function RoomPage() {
  const { id } = Route.useParams();
  const nav = useNavigate();
  const { user } = useSession();

  const roomRef = useRef<Room | null>(null);
  const socketRef = useRef<RoomSocket | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const stageInnerRef = useRef<HTMLDivElement | null>(null);
  const hideTimer = useRef<number | null>(null);

  const [join, setJoin] = useState<JoinResult | null>(null);
  const [klass, setKlass] = useState<Klass | null>(null);
  const [tiles, setTiles] = useState<Tile[]>([]);
  const [status, setStatus] = useState<"connecting" | "connected" | "waiting" | "denied" | "lost">(
    "connecting",
  );
  const [panel, setPanel] = useState<"chat" | "people" | "none">("none");
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [draft, setDraft] = useState("");
  const [hands, setHands] = useState<HandEntry[]>([]);
  const [reactions, setReactions] = useState<{ id: number; emoji: string; name: string }[]>([]);
  const [recording, setRecording] = useState<Recording | null>(null);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [whiteboard, setWhiteboard] = useState(false);
  const [canDraw, setCanDraw] = useState(false);
  const [micOn, setMicOn] = useState(true);
  const [camOn, setCamOn] = useState(true);
  const [dockVisible, setDockVisible] = useState(true);
  const [stageSize, setStageSize] = useState({ w: 0, h: 0 });

  const ptoken = join?.participant_token ?? "";
  const isHost = join?.is_host ?? false;

  /* ---------- boot ---------- */
  useEffect(() => {
    const saved = loadRoomSession(id);
    if (!saved) {
      void nav({ to: "/lobby/$id", params: { id } });
      return;
    }
    setJoin(saved);
    setCanDraw(saved.can_draw);
    api
      .klass(id)
      .then(setKlass)
      .catch(() => undefined);
    if (saved.status !== "admitted" || !saved.livekit_token || !saved.livekit_url)
      setStatus("waiting");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  const refreshTiles = useCallback(() => {
    const room = roomRef.current;
    if (room) setTiles(snapshot(room));
    const local = room?.localParticipant;
    if (local) {
      setMicOn(local.isMicrophoneEnabled);
      setCamOn(local.isCameraEnabled);
    }
  }, []);

  /* ---------- stage measurement keeps every tile inside the viewport ---------- */
  useEffect(() => {
    const el = stageInnerRef.current;
    if (!el) return;
    const observer = new ResizeObserver(() => {
      setStageSize({ w: el.clientWidth, h: el.clientHeight });
    });
    observer.observe(el);
    setStageSize({ w: el.clientWidth, h: el.clientHeight });
    return () => observer.disconnect();
  }, [status, panel]);

  /* ---------- dock auto-hide ---------- */
  const revealDock = useCallback(() => {
    setDockVisible(true);
    if (hideTimer.current) window.clearTimeout(hideTimer.current);
    hideTimer.current = window.setTimeout(() => setDockVisible(false), 4000);
  }, []);

  useEffect(() => {
    revealDock();
    const onMove = (e: PointerEvent) => {
      if (e.clientY > window.innerHeight - 170) revealDock();
      else if (!hideTimer.current) revealDock();
    };
    const onKey = () => revealDock();
    window.addEventListener("pointermove", onMove);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("keydown", onKey);
      if (hideTimer.current) window.clearTimeout(hideTimer.current);
    };
  }, [revealDock]);

  /* ---------- livekit ---------- */
  useEffect(() => {
    if (!join || join.status !== "admitted" || !join.livekit_token || !join.livekit_url) return;
    let disposed = false;
    const room = new Room({ adaptiveStream: true, dynacast: true });
    roomRef.current = room;

    async function connect() {
      try {
        await room.connect(join!.livekit_url as string, join!.livekit_token as string);
        if (disposed) return;
        await room.localParticipant.enableCameraAndMicrophone().catch(() => undefined);
        setStatus("connected");
        refreshTiles();
      } catch (err) {
        if (!disposed) {
          setStatus("lost");
          toast.error(err instanceof Error ? err.message : "Could not connect to the media server");
        }
      }
    }
    void connect();

    const onUpdate = () => refreshTiles();
    [
      RoomEvent.TrackSubscribed,
      RoomEvent.TrackUnsubscribed,
      RoomEvent.TrackPublished,
      RoomEvent.TrackUnpublished,
      RoomEvent.ParticipantConnected,
      RoomEvent.ParticipantDisconnected,
      RoomEvent.LocalTrackPublished,
      RoomEvent.LocalTrackUnpublished,
      RoomEvent.ActiveSpeakersChanged,
      RoomEvent.TrackMuted,
      RoomEvent.TrackUnmuted,
    ].forEach((ev) => room.on(ev as never, onUpdate as never));
    room.on(RoomEvent.Disconnected, () => setStatus("lost"));

    return () => {
      disposed = true;
      room.removeAllListeners();
      void room.disconnect();
      roomRef.current = null;
    };
  }, [join, refreshTiles]);

  /* ---------- realtime socket ---------- */
  useEffect(() => {
    if (!ptoken) return;
    const socket = new RoomSocket(id, ptoken, {
      onEvent: (e: RealtimeEvent) => handleEvent(e),
      onStatus: () => undefined,
    });
    socketRef.current = socket;
    socket.connect();
    api
      .chat(id)
      .then(setMessages)
      .catch(() => undefined);
    api
      .tasks(id, ptoken)
      .then(setTasks)
      .catch(() => undefined);
    api
      .recordings(id)
      .then((rows) =>
        setRecording(rows.find((r) => r.status === "active" || r.status === "starting") ?? null),
      )
      .catch(() => undefined);
    return () => {
      socket.close();
      socketRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ptoken, id]);

  function handleEvent(e: RealtimeEvent) {
    switch (e.type) {
      case "chat":
        setMessages((prev) => [...prev, e.message]);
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
        api.myState(id, ptoken).then((next) => {
          setJoin(next);
          setCanDraw(next.can_draw);
          if (next.status === "admitted") setStatus("connecting");
        });
        break;
      case "deny":
        setStatus("denied");
        break;
      case "removed":
        toast.error("You were removed from the class");
        void nav({ to: "/dashboard" });
        break;
      case "permission":
        setCanDraw(e.can_draw);
        toast.message(e.can_draw ? "Host granted you drawing access" : "Drawing access revoked");
        break;
      case "task":
        setTasks((prev) => [...prev, e.task as Task]);
        toast.message("New task from the host");
        break;
      case "recording":
        if (e.event === "started") toast.message("Recording started");
        if (e.event === "ready") toast.success("Recording is ready to download");
        api
          .recordings(id)
          .then((rows) =>
            setRecording(
              rows.find((r) => r.status === "active" || r.status === "starting") ?? null,
            ),
          )
          .catch(() => undefined);
        break;
      case "ended":
        toast.message("The host ended the class");
        setStatus("lost");
        break;
      case "room_lock":
        toast.message(e.locked ? "Room locked" : "Room unlocked");
        break;
      default:
        break;
    }
  }

  async function toggleMic() {
    const room = roomRef.current;
    if (!room) return;
    await room.localParticipant.setMicrophoneEnabled(!micOn);
    setMicOn(!micOn);
    revealDock();
  }
  async function toggleCam() {
    const room = roomRef.current;
    if (!room) return;
    await room.localParticipant.setCameraEnabled(!camOn);
    setCamOn(!camOn);
    revealDock();
  }
  async function shareScreen() {
    const room = roomRef.current;
    if (!room) return;
    try {
      const enabled = room.localParticipant.isScreenShareEnabled;
      await room.localParticipant.setScreenShareEnabled(!enabled);
      toast.message(enabled ? "Screen share stopped" : "Screen sharing");
    } catch {
      toast.error("Screen share was cancelled");
    }
  }
  async function toggleRecording() {
    try {
      if (recording) {
        await api.stopRecording(id);
        setRecording(null);
        toast.success("Stopping recording, it will be ready shortly");
      } else {
        const rec = await api.startRecording(id);
        setRecording(rec);
        toast.success("Recording started");
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Recording action failed");
    }
  }
  function send() {
    const text = draft.trim();
    if (!text) return;
    setDraft("");
    socketRef.current?.chat(text);
  }
  function leave() {
    clearRoomSession(id);
    void nav({ to: "/dashboard" });
  }

  const screenTile = tiles.find((t) => t.screen);
  const speaker = useMemo(() => tiles.find((t) => t.speaking)?.name, [tiles]);
  const grid = useMemo(
    () => fitGrid(tiles.length, stageSize.w, stageSize.h),
    [tiles.length, stageSize.w, stageSize.h],
  );

  const dockItems: DockItem[] = [
    {
      key: "mic",
      label: micOn ? "Mute microphone" : "Unmute microphone",
      icon: micOn ? Mic : MicOff,
      onClick: toggleMic,
      tone: micOn ? "default" : "muted",
    },
    {
      key: "cam",
      label: camOn ? "Turn camera off" : "Turn camera on",
      icon: camOn ? VideoIcon : VideoOff,
      onClick: toggleCam,
      tone: camOn ? "default" : "muted",
    },
    { key: "screen", label: "Share screen", icon: MonitorUp, onClick: shareScreen },
    { key: "hand", label: "Raise hand", icon: Hand, onClick: () => socketRef.current?.raiseHand() },
    {
      key: "react",
      label: "Send a reaction",
      icon: Smile,
      onClick: () => socketRef.current?.reaction("👍"),
    },
    {
      key: "board",
      label: "Whiteboard",
      icon: Pencil,
      onClick: () => setWhiteboard((v) => !v),
      tone: whiteboard ? "active" : "default",
    },
    {
      key: "people",
      label: "Participants",
      icon: Users,
      onClick: () => setPanel((p) => (p === "people" ? "none" : "people")),
      tone: panel === "people" ? "active" : "default",
    },
    {
      key: "chat",
      label: "Chat",
      icon: MessageSquare,
      onClick: () => setPanel((p) => (p === "chat" ? "none" : "chat")),
      tone: panel === "chat" ? "active" : "default",
    },
    ...(isHost
      ? [
          {
            key: "record",
            label: recording ? "Stop recording" : "Record session",
            icon: Circle,
            onClick: toggleRecording,
            tone: (recording ? "active" : "default") as DockItem["tone"],
          },
        ]
      : []),
    { key: "leave", label: "Leave class", icon: PhoneOff, onClick: leave, tone: "danger" },
  ];

  if (status === "denied") {
    return (
      <div className="grid min-h-dvh place-items-center p-6 text-center">
        <div>
          <h1 className="text-2xl font-bold">Not admitted</h1>
          <p className="mt-2 text-muted-foreground">The host did not admit you to this class.</p>
          <Button className="mt-6" onClick={() => nav({ to: "/dashboard" })}>
            Back to dashboard
          </Button>
        </div>
      </div>
    );
  }

  if (status === "waiting") {
    return (
      <div className="chalk-grid grid min-h-dvh place-items-center p-6 text-center">
        <div className="max-w-md">
          <div className="mx-auto flex size-14 items-center justify-center rounded-full bg-primary/10">
            <Circle className="size-6 animate-pulse text-primary" />
          </div>
          <h1 className="mt-5 text-2xl font-bold">You are in the waiting room</h1>
          <p className="mt-2 text-muted-foreground">
            The host will admit you shortly. Keep this tab open.
          </p>
          <Button variant="outline" className="mt-6" onClick={() => nav({ to: "/dashboard" })}>
            Leave
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-dvh flex-col overflow-hidden bg-[oklch(0.16_0.02_265)] text-foreground">
      {/* Slim status bar; every control lives in the floating dock. */}
      <header className="flex h-14 shrink-0 items-center gap-3 border-b border-white/10 px-4">
        <div className="min-w-0">
          <p className="truncate text-sm font-semibold">{klass?.title ?? "Live class"}</p>
          <p className="text-xs text-white/50">
            {tiles.length} connected{speaker ? ` · ${speaker} speaking` : ""}
          </p>
        </div>
        {recording && (
          <span className="inline-flex items-center gap-1.5 rounded-full bg-destructive/20 px-2 py-1 text-[11px] font-semibold text-destructive">
            <span className="size-1.5 animate-pulse rounded-full bg-destructive" /> REC
          </span>
        )}
      </header>

      <div className="flex min-h-0 flex-1">
        {/* bottom padding reserves the dock strip so the floating controls never cover the video */}
        <div ref={stageRef} className="relative min-h-0 min-w-0 flex-1 px-2 pt-2 pb-[86px]">
          <div ref={stageInnerRef} className="relative h-full w-full">
            {screenTile ? (
              <div className="flex h-full w-full items-center justify-center">
                <div
                  className="overflow-hidden rounded-xl bg-black ring-1 ring-white/10"
                  style={{
                    width: Math.min(stageSize.w, (stageSize.h * 16) / 9),
                    height: Math.min(stageSize.h, (stageSize.w * 9) / 16),
                  }}
                >
                  <VideoSurface track={screenTile.screen} />
                </div>
              </div>
            ) : (
              <div className="flex h-full w-full items-center justify-center">
                <div
                  className="grid"
                  style={{
                    gridTemplateColumns: `repeat(${grid.cols}, ${Math.floor(grid.tileW)}px)`,
                    gap: 12,
                    justifyContent: "center",
                  }}
                >
                  {tiles.map((t) => (
                    <div
                      key={t.identity}
                      className={`relative overflow-hidden rounded-xl bg-black ring-2 transition-all ${
                        t.speaking ? "ring-primary" : "ring-transparent"
                      }`}
                      style={{ width: Math.floor(grid.tileW), height: Math.floor(grid.tileH) }}
                    >
                      {t.video && t.camEnabled ? (
                        <VideoSurface track={t.video} muted={t.isLocal} />
                      ) : (
                        <div className="grid h-full w-full place-items-center bg-white/5">
                          <span className="grid size-14 place-items-center rounded-full bg-white/10 text-lg font-bold uppercase">
                            {t.name.slice(0, 2)}
                          </span>
                        </div>
                      )}
                      {t.audio && <AudioSurface track={t.audio} />}
                      <div className="absolute inset-x-2 bottom-2 flex items-center gap-2 rounded-lg bg-black/50 px-2 py-1 text-xs backdrop-blur">
                        <span className="truncate font-medium">
                          {t.name}
                          {t.isLocal ? " (you)" : ""}
                        </span>
                        {!t.micEnabled && <MicOff className="ml-auto size-3.5 text-destructive" />}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div className="pointer-events-none absolute bottom-24 right-4 flex flex-col gap-1">
              {reactions.map((r) => (
                <span
                  key={r.id}
                  className="animate-fade-in rounded-full bg-white/10 px-2 py-1 text-sm backdrop-blur"
                >
                  {r.emoji} {r.name}
                </span>
              ))}
            </div>

            {hands.length > 0 && (
              <div className="absolute left-1/2 top-3 flex -translate-x-1/2 flex-wrap items-center justify-center gap-1.5 text-xs">
                {hands.map((h) => (
                  <button
                    key={h.participant_id}
                    onClick={() => socketRef.current?.lowerHandFor(h.participant_id)}
                    className="rounded-full bg-warning/20 px-2 py-1 font-medium text-warning backdrop-blur"
                  >
                    ✋ {h.display_name}
                  </button>
                ))}
              </div>
            )}

            {whiteboard && (
              <Whiteboard
                classId={id}
                ptoken={ptoken}
                canDraw={canDraw || isHost}
                socket={socketRef.current}
                onClose={() => setWhiteboard(false)}
              />
            )}
          </div>
        </div>

        {panel !== "none" && (
          <aside className="flex w-80 shrink-0 flex-col border-l border-white/10">
            {panel === "chat" ? (
              <>
                <div className="flex h-12 items-center border-b border-white/10 px-4 text-sm font-semibold">
                  Chat
                </div>
                <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-3">
                  {messages.length === 0 && (
                    <p className="text-xs text-white/40">No messages yet.</p>
                  )}
                  {messages.map((m) => (
                    <div key={m.id}>
                      <p className="text-[11px] font-semibold text-white/50">
                        {m.display_name} ·{" "}
                        {new Date(m.created_at).toLocaleTimeString([], {
                          hour: "2-digit",
                          minute: "2-digit",
                        })}
                      </p>
                      <p className="text-sm leading-snug">{m.text}</p>
                    </div>
                  ))}
                </div>
                <div className="border-t border-white/10 p-3">
                  <div className="flex gap-2">
                    <Input
                      value={draft}
                      onChange={(e) => setDraft(e.target.value)}
                      onKeyDown={(e) => e.key === "Enter" && !e.shiftKey && send()}
                      placeholder="Message the class"
                      className="bg-white/5"
                    />
                    <Button size="icon" onClick={send} aria-label="Send message">
                      <Send className="size-4" />
                    </Button>
                  </div>
                </div>
              </>
            ) : (
              <>
                <div className="flex h-12 items-center border-b border-white/10 px-4 text-sm font-semibold">
                  People ({tiles.length})
                </div>
                <ul className="min-h-0 flex-1 space-y-1 overflow-y-auto p-3 text-sm">
                  {tiles.map((t) => (
                    <li
                      key={t.identity}
                      className="flex items-center gap-2 rounded-lg px-2 py-1.5 hover:bg-white/5"
                    >
                      <span className="grid size-7 place-items-center rounded-full bg-white/10 text-[10px] font-bold uppercase">
                        {t.name.slice(0, 2)}
                      </span>
                      <span className="truncate">{t.name}</span>
                      {!t.micEnabled && <MicOff className="ml-auto size-3.5 text-destructive" />}
                    </li>
                  ))}
                </ul>
                {tasks.length > 0 && (
                  <div className="border-t border-white/10 p-3">
                    <p className="text-xs font-semibold uppercase tracking-wide text-white/50">
                      Tasks
                    </p>
                    {tasks.map((t) => (
                      <TaskCard
                        key={t.id}
                        task={t}
                        classId={id}
                        ptoken={ptoken}
                        onDone={() => api.tasks(id, ptoken).then(setTasks)}
                      />
                    ))}
                  </div>
                )}
              </>
            )}
          </aside>
        )}
      </div>

      <ControlDock items={dockItems} visible={dockVisible} />
    </div>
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
    <div className="mt-2 rounded-lg bg-white/5 p-3">
      <p className="text-sm font-medium">{task.title}</p>
      {task.kind !== "file" && (
        <div className="mt-2 space-y-1">
          {task.options.map((opt, i) => (
            <button
              key={opt}
              disabled={sent || !task.is_open}
              onClick={() => answer(i)}
              className="block w-full rounded-md bg-white/5 px-2 py-1.5 text-left text-xs hover:bg-white/10 disabled:opacity-50"
            >
              {opt}
            </button>
          ))}
        </div>
      )}
      {sent && <p className="mt-2 text-[11px] text-success">Answer submitted</p>}
      {!task.is_open && <p className="mt-2 text-[11px] text-white/40">Closed by host</p>}
    </div>
  );
}

function Whiteboard({
  classId,
  ptoken,
  canDraw,
  socket,
  onClose,
}: {
  classId: string;
  ptoken: string;
  canDraw: boolean;
  socket: RoomSocket | null;
  onClose: () => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [page, setPage] = useState(0);
  const [color, setColor] = useState("#f8fafc");
  const [width, setWidth] = useState(3);
  const [tool, setTool] = useState<"pen" | "highlighter" | "eraser">("pen");
  const strokesRef = useRef<Stroke[]>([]);
  const drawing = useRef(false);
  const current = useRef<Stroke | null>(null);

  const redraw = useCallback(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    for (const s of strokesRef.current) {
      ctx.beginPath();
      ctx.strokeStyle = s.color;
      ctx.lineWidth = s.width;
      ctx.lineCap = "round";
      ctx.globalAlpha = s.tool === "highlighter" ? 0.35 : 1;
      s.points.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
      ctx.stroke();
      ctx.globalAlpha = 1;
    }
  }, []);

  useEffect(() => {
    api
      .whiteboard(classId, ptoken)
      .then((pages) => {
        strokesRef.current = pages.find((p) => p.page_index === page)?.strokes ?? [];
        redraw();
      })
      .catch(() => undefined);
  }, [classId, ptoken, page, redraw]);

  function pos(e: React.PointerEvent<HTMLCanvasElement>) {
    const rect = e.currentTarget.getBoundingClientRect();
    return {
      x: ((e.clientX - rect.left) / rect.width) * e.currentTarget.width,
      y: ((e.clientY - rect.top) / rect.height) * e.currentTarget.height,
    };
  }

  function start(e: React.PointerEvent<HTMLCanvasElement>) {
    if (!canDraw) return;
    drawing.current = true;
    current.current = {
      tool,
      color: tool === "eraser" ? "#0b1220" : color,
      width: tool === "eraser" ? width * 6 : width,
      points: [pos(e)],
    };
  }
  function move(e: React.PointerEvent<HTMLCanvasElement>) {
    if (!drawing.current || !current.current) return;
    current.current.points.push(pos(e));
    const ctx = canvasRef.current?.getContext("2d");
    if (!ctx || !current.current) return;
    ctx.beginPath();
    ctx.strokeStyle = current.current.color;
    ctx.lineWidth = current.current.width;
    ctx.lineCap = "round";
    current.current.points.forEach((p, i) =>
      i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y),
    );
    ctx.stroke();
  }
  async function end() {
    if (!drawing.current || !current.current) return;
    drawing.current = false;
    const stroke = current.current;
    current.current = null;
    strokesRef.current = [...strokesRef.current, stroke];
    socket?.stroke(page, stroke);
    try {
      await api.saveWhiteboard(classId, ptoken, page, strokesRef.current);
    } catch {
      toast.error("Could not save the whiteboard");
    }
  }

  return (
    <div className="absolute inset-2 z-20 flex flex-col rounded-xl border border-white/15 bg-[#0b1220]">
      <div className="flex items-center gap-2 border-b border-white/10 p-2">
        <span className="text-sm font-semibold">Whiteboard</span>
        <div className="ml-2 flex gap-1">
          {(["pen", "highlighter", "eraser"] as const).map((t) => (
            <Button
              key={t}
              size="sm"
              variant={tool === t ? "secondary" : "ghost"}
              onClick={() => setTool(t)}
              className="capitalize"
            >
              {t}
            </Button>
          ))}
        </div>
        <input
          type="color"
          value={color}
          onChange={(e) => setColor(e.target.value)}
          aria-label="Ink colour"
          className="ml-2 h-7 w-8 rounded border border-white/20 bg-transparent"
        />
        <input
          type="range"
          min={1}
          max={12}
          value={width}
          onChange={(e) => setWidth(Number(e.target.value))}
          aria-label="Stroke width"
          className="w-24"
        />
        <div className="ml-auto flex items-center gap-1">
          <Button size="sm" variant="ghost" onClick={() => setPage((p) => Math.max(0, p - 1))}>
            Prev
          </Button>
          <span className="text-xs text-white/60">Page {page + 1}</span>
          <Button size="sm" variant="ghost" onClick={() => setPage((p) => p + 1)}>
            Next
          </Button>
          <Button size="sm" variant="ghost" onClick={onClose}>
            Close
          </Button>
        </div>
      </div>
      <canvas
        ref={canvasRef}
        width={1600}
        height={900}
        onPointerDown={start}
        onPointerMove={move}
        onPointerUp={end}
        onPointerLeave={end}
        className={`min-h-0 flex-1 touch-none bg-[#0b1220] ${
          canDraw ? "cursor-crosshair" : "cursor-not-allowed"
        }`}
      />
      {!canDraw && (
        <p className="p-2 text-center text-xs text-white/40">
          The host has not granted you drawing access.
        </p>
      )}
    </div>
  );
}
