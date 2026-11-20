import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  LocalParticipant,
  RemoteParticipant,
  Room,
  RoomEvent,
  Track,
  type LocalTrackPublication,
  type RemoteTrack,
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
  type Klass,
  type JoinResult,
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

function RoomPage() {
  const { id } = Route.useParams();
  const nav = useNavigate();
  const { user } = useSession();

  const roomRef = useRef<Room | null>(null);
  const socketRef = useRef<RoomSocket | null>(null);
  const [join, setJoin] = useState<JoinResult | null>(null);
  const [klass, setKlass] = useState<Klass | null>(null);
  const [tiles, setTiles] = useState<Tile[]>([]);
  const [status, setStatus] = useState<"connecting" | "connected" | "waiting" | "denied" | "lost">(
    "connecting",
  );
  const [panel, setPanel] = useState<"chat" | "people" | "none">("chat");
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

  const ptoken = join?.participant_token ?? "";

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
      case "task_results":
        setTasks((prev) =>
          prev.map((t) => (t.id === e.task_id ? { ...t, options: t.options } : t)),
        );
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
  }
  async function toggleCam() {
    const room = roomRef.current;
    if (!room) return;
    await room.localParticipant.setCameraEnabled(!camOn);
    setCamOn(!camOn);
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
    if (socketRef.current) socketRef.current.chat(text);
  }
  function leave() {
    clearRoomSession(id);
    void nav({ to: "/dashboard" });
  }

  const isHost = join?.is_host ?? false;
  const screenTile = tiles.find((t) => t.screen);
  const speaker = useMemo(() => tiles.find((t) => t.speaking)?.name, [tiles]);

  if (status === "denied") {
    return (
      <div className="grid min-h-screen place-items-center p-6 text-center">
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
      <div className="chalk-grid grid min-h-screen place-items-center p-6 text-center">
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
    <div className="flex h-screen flex-col bg-[oklch(0.16_0.02_265)] text-foreground">
      {/* top bar */}
      <header className="flex h-14 shrink-0 items-center gap-3 border-b border-white/10 px-4">
        <div className="min-w-0">
          <p className="truncate text-sm font-semibold">{klass?.title ?? "Live class"}</p>
          <p className="text-xs text-white/50">
            {tiles.length} connected{speaker ? ` · ${speaker} speaking` : ""}
            {recording ? " · recording" : ""}
          </p>
        </div>
        {recording && (
          <span className="ml-2 inline-flex items-center gap-1.5 rounded-full bg-destructive/20 px-2 py-1 text-[11px] font-semibold text-destructive">
            <span className="size-1.5 animate-pulse rounded-full bg-destructive" /> REC
          </span>
        )}
        <div className="ml-auto flex items-center gap-1.5">
          {isHost && (
            <Button
              size="sm"
              variant={recording ? "destructive" : "secondary"}
              onClick={toggleRecording}
            >
              <Circle className="mr-1.5 size-3.5" /> {recording ? "Stop rec" : "Record"}
            </Button>
          )}
          <Button
            size="icon"
            variant="ghost"
            aria-label="Whiteboard"
            onClick={() => setWhiteboard((v) => !v)}
          >
            <Pencil className="size-4" />
          </Button>
          <Button
            size="icon"
            variant="ghost"
            aria-label="People"
            onClick={() => setPanel((p) => (p === "people" ? "none" : "people"))}
          >
            <Users className="size-4" />
          </Button>
          <Button
            size="icon"
            variant="ghost"
            aria-label="Chat"
            onClick={() => setPanel((p) => (p === "chat" ? "none" : "chat"))}
          >
            <MessageSquare className="size-4" />
          </Button>
        </div>
      </header>

      <div className="flex min-h-0 flex-1">
        {/* stage */}
        <div className="relative flex min-w-0 flex-1 flex-col p-3">
          {screenTile ? (
            <div className="flex min-h-0 flex-1 items-center justify-center">
              <div className="aspect-video max-h-full w-auto max-w-full overflow-hidden rounded-xl bg-black ring-1 ring-white/10">
                <VideoSurface track={screenTile.screen} />
              </div>
            </div>
          ) : (
            <div
              className={`grid min-h-0 flex-1 content-center justify-center gap-3 ${tiles.length <= 1 ? "grid-cols-1" : tiles.length <= 4 ? "grid-cols-2" : "grid-cols-3"}`}
            >
              {tiles.map((t) => (
                <div
                  key={t.identity}
                  className={`relative aspect-video w-full overflow-hidden rounded-xl bg-black ring-2 transition-all ${t.speaking ? "ring-primary" : "ring-transparent"}`}
                >
                  {t.video && t.camEnabled ? (
                    <VideoSurface track={t.video} muted={t.isLocal} />
                  ) : (
                    <div className="grid h-full w-full place-items-center bg-white/5">
                      <span className="grid size-16 place-items-center rounded-full bg-white/10 text-xl font-bold uppercase">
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
          )}

          {/* reactions */}
          <div className="pointer-events-none absolute bottom-24 right-6 flex flex-col gap-1">
            {reactions.map((r) => (
              <span
                key={r.id}
                className="animate-fade-in rounded-full bg-white/10 px-2 py-1 text-sm backdrop-blur"
              >
                {r.emoji} {r.name}
              </span>
            ))}
          </div>

          {/* controls */}
          <div className="mt-3 flex items-center justify-center gap-2">
            <Button
              size="icon"
              variant={micOn ? "secondary" : "destructive"}
              onClick={toggleMic}
              aria-label="Toggle microphone"
              className="size-11 rounded-full"
            >
              {micOn ? <Mic className="size-5" /> : <MicOff className="size-5" />}
            </Button>
            <Button
              size="icon"
              variant={camOn ? "secondary" : "destructive"}
              onClick={toggleCam}
              aria-label="Toggle camera"
              className="size-11 rounded-full"
            >
              {camOn ? <VideoIcon className="size-5" /> : <VideoOff className="size-5" />}
            </Button>
            <Button
              size="icon"
              variant="secondary"
              onClick={shareScreen}
              aria-label="Share screen"
              className="size-11 rounded-full"
            >
              <MonitorUp className="size-5" />
            </Button>
            <Button
              size="icon"
              variant="secondary"
              aria-label="Raise hand"
              className="size-11 rounded-full"
              onClick={() => socketRef.current?.raiseHand()}
            >
              <Hand className="size-5" />
            </Button>
            <Button
              size="icon"
              variant="secondary"
              aria-label="Send reaction"
              className="size-11 rounded-full"
              onClick={() => socketRef.current?.reaction("👍")}
            >
              <Smile className="size-5" />
            </Button>
            <Button
              size="icon"
              variant="destructive"
              aria-label="Leave"
              className="size-11 rounded-full"
              onClick={leave}
            >
              <PhoneOff className="size-5" />
            </Button>
          </div>

          {hands.length > 0 && (
            <div className="mt-2 flex flex-wrap items-center justify-center gap-1.5 text-xs">
              {hands.map((h) => (
                <button
                  key={h.participant_id}
                  onClick={() => socketRef.current?.lowerHandFor(h.participant_id)}
                  className="rounded-full bg-warning/20 px-2 py-1 font-medium text-warning"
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

        {/* side panel */}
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
    redraw();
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
    <div className="absolute inset-3 z-20 flex flex-col rounded-xl border border-white/15 bg-[#0b1220]">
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
        className={`min-h-0 flex-1 touch-none bg-[#0b1220] ${canDraw ? "cursor-crosshair" : "cursor-not-allowed"}`}
      />
      {!canDraw && (
        <p className="p-2 text-center text-xs text-white/40">
          The host has not granted you drawing access.
        </p>
      )}
    </div>
  );
}
