import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import {
  Mic, MicOff, Video, VideoOff, MonitorUp, Hand, Smile, MessageSquare, Users, ListChecks, PenTool, FileText,
  PhoneOff, LayoutGrid, User as UserIcon, Pin, PinOff, Send, Trash2, Lock, Unlock, Settings, WifiOff, Check, X, UserMinus, Loader2, Upload, Plus,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogDescription } from "@/components/ui/dialog";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Whiteboard } from "@/components/app/Whiteboard";
import { DocViewer } from "@/components/app/DocViewer";
import { TaskResult } from "./classes.$id";
import { demo, fmtTime, initials, newId, session, useDemo, type ChatMsg, type Task } from "@/lib/demo";

export const Route = createFileRoute("/room/$id")({
  head: () => ({ meta: [{ title: "Live class — Chalkline" }, { name: "description", content: "Live classroom with video, whiteboard, chat and tasks." }, { property: "og:title", content: "Live class — Chalkline" }, { property: "og:description", content: "Live classroom with video, whiteboard, chat and tasks." }] }),
  component: Room,
});

type P = { id: string; name: string; host?: boolean; mic: boolean; cam: boolean; quality: 1 | 2 | 3; local?: boolean };
type Panel = "chat" | "people" | "tasks" | null;
const EMOJI = ["👍", "👏", "🎉", "❤️", "😂", "🤔", "😮", "🙌"];
const HUES = [150, 35, 230, 330, 92, 190];
const BOT_LINES = ["Good morning everyone!", "Can you zoom in on the second example?", "That makes sense now 👍", "Will this be on the quiz?", "Thanks, Dr. Asante!"];

function Quality({ q }: { q: 1 | 2 | 3 }) {
  const label = ["", "Poor", "Fair", "Good"][q];
  return <span className="flex items-end gap-0.5" role="img" aria-label={`Connection ${label}`} title={`Connection: ${label}`}>{[1, 2, 3].map((b) => <span key={b} className={`w-1 rounded-sm ${b <= q ? (q === 1 ? "bg-destructive" : q === 2 ? "bg-warning" : "bg-success") : "bg-foreground/25"}`} style={{ height: 4 + b * 3 }} />)}</span>;
}

function Tile({ p, speaking, pinned, onPin, stream, big }: { p: P; speaking: boolean; pinned: boolean; onPin: () => void; stream?: MediaStream | null; big?: boolean }) {
  const v = useRef<HTMLVideoElement>(null);
  useEffect(() => { if (v.current && stream) v.current.srcObject = stream; }, [stream, p.cam]);
  const hue = HUES[p.name.length % HUES.length];
  return (
    <div className={`group relative overflow-hidden rounded-xl bg-tile ${big ? "size-full" : "aspect-video"} ${speaking ? "speaking" : "ring-1 ring-border"}`}>
      {p.local && stream && p.cam ? <video ref={v} autoPlay playsInline muted className="size-full -scale-x-100 object-cover" /> :
        p.cam && !p.local ? <div className="size-full" style={{ background: `radial-gradient(circle at 50% 40%, oklch(0.45 0.08 ${hue}), oklch(0.2 0.03 ${hue}))` }}><span className="absolute inset-0 m-auto grid size-[28%] max-h-28 min-h-12 place-items-center rounded-full text-xl font-bold" style={{ background: `oklch(0.7 0.1 ${hue})`, color: `oklch(0.2 0.03 ${hue})`, aspectRatio: 1, width: "auto", height: "40%" }}>{initials(p.name)}</span></div> :
        <span className="absolute inset-0 m-auto grid aspect-square h-[38%] max-h-28 place-items-center rounded-full bg-secondary text-xl font-bold">{initials(p.name)}</span>}
      <div className="absolute inset-x-0 bottom-0 flex items-center gap-1.5 bg-gradient-to-t from-background/80 to-transparent p-2 text-xs font-medium">
        {p.mic ? <Mic className="size-3.5" /> : <MicOff className="size-3.5 text-destructive" aria-label="Muted" />}
        <span className="truncate">{p.name}{p.local && " (you)"}{p.host && " · Host"}</span>
        <span className="ml-auto"><Quality q={p.quality} /></span>
      </div>
      <button onClick={onPin} aria-label={pinned ? `Unpin ${p.name}` : `Pin ${p.name}`} className="absolute right-2 top-2 rounded-md bg-background/70 p-1.5 opacity-0 focus:opacity-100 group-hover:opacity-100">{pinned ? <PinOff className="size-4" /> : <Pin className="size-4" />}</button>
    </div>
  );
}

function Room() {
  const { id } = Route.useParams();
  const nav = useNavigate();
  const { classes, user } = useDemo();
  const cls = classes.find((c) => c.id === id);
  const isHost = user?.role === "instructor" || user?.role === "admin";
  const myName = session.name || user?.name || "Guest";

  const [admitted, setAdmitted] = useState(isHost);
  const [mic, setMic] = useState(session.mic);
  const [cam, setCam] = useState(session.cam);
  const [stream, setStream] = useState<MediaStream | null>(null);
  const [screen, setScreen] = useState<MediaStream | null>(null);
  const [others, setOthers] = useState<P[]>(() => [
    ...(isHost ? [] : [{ id: "h", name: "Dr. Kwame Asante", host: true, mic: true, cam: true, quality: 3 as const }]),
    { id: "s1", name: "Efua Owusu", mic: false, cam: true, quality: 3 },
    { id: "s2", name: "Kofi Boateng", mic: false, cam: true, quality: 2 },
    { id: "s3", name: "Abena Darko", mic: false, cam: false, quality: 3 },
    { id: "s4", name: "Yaw Ofori", mic: true, cam: true, quality: 3 },
  ].filter((p) => p.name !== myName) as P[]);
  const [speaker, setSpeaker] = useState<string>("me");
  const [layout, setLayout] = useState<"grid" | "speaker">("grid");
  const [pinned, setPinned] = useState<string | null>(null);
  const [stage, setStage] = useState<"video" | "whiteboard" | "document">("video");
  const [panel, setPanel] = useState<Panel>(null);
  const [chat, setChat] = useState<ChatMsg[]>([]);
  const [unread, setUnread] = useState(0);
  const [draft, setDraft] = useState("");
  const [reactions, setReactions] = useState<{ id: string; e: string; x: number; who: string }[]>([]);
  const [hands, setHands] = useState<{ id: string; name: string }[]>([]);
  const [waiting, setWaiting] = useState<{ id: string; name: string }[]>([]);
  const [locked, setLocked] = useState(false);
  const [drawers, setDrawers] = useState<Set<string>>(new Set());
  const [tasks, setTasks] = useState<Task[]>([]);
  const [answered, setAnswered] = useState<Record<string, number | string>>({});
  const [taskForm, setTaskForm] = useState(false);
  const [reconnecting, setReconnecting] = useState(false);
  const [settings, setSettings] = useState(false);
  const [confirmEnd, setConfirmEnd] = useState(false);
  const [removeP, setRemoveP] = useState<P | null>(null);
  const [files, setFiles] = useState<{ name: string; size: string }[]>([]);
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [camId, setCamId] = useState(session.camId);
  const [micId, setMicId] = useState(session.micId);
  const [live, setLive] = useState("");
  const panelRef = useRef(panel); panelRef.current = panel;

  const me: P = { id: "me", name: myName, host: isHost, mic, cam, quality: reconnecting ? 1 : 3, local: true };
  const everyone = [me, ...others];

  // media
  useEffect(() => {
    if (!admitted) return;
    let s: MediaStream | null = null; let alive = true;
    navigator.mediaDevices?.getUserMedia({ video: camId ? { deviceId: { exact: camId } } : true, audio: micId ? { deviceId: { exact: micId } } : true })
      .then(async (m) => { if (!alive) return m.getTracks().forEach((t) => t.stop()); s = m; setStream(m); setDevices(await navigator.mediaDevices.enumerateDevices()); })
      .catch(() => { setCam(false); setMic(false); toast.warning("Camera and microphone unavailable — you've joined without them."); });
    return () => { alive = false; s?.getTracks().forEach((t) => t.stop()); };
  }, [admitted, camId, micId]);
  useEffect(() => { stream?.getVideoTracks().forEach((t) => (t.enabled = cam)); }, [cam, stream]);
  useEffect(() => { stream?.getAudioTracks().forEach((t) => (t.enabled = mic)); }, [mic, stream]);

  // waiting room for students
  useEffect(() => { if (!admitted) { const t = setTimeout(() => { setAdmitted(true); toast.success("The host let you in"); }, 2500); return () => clearTimeout(t); } return undefined; }, [admitted]);

  const addMsg = (m: ChatMsg) => { setChat((c) => [...c, m]); if (panelRef.current !== "chat" && m.userId !== "me") setUnread((u) => u + 1); setLive(`${m.name}: ${m.text}`); };
  const react = (e: string, who: string) => { const r = { id: newId(), e, x: 10 + Math.random() * 70, who }; setReactions((rs) => [...rs, r]); setLive(`${who} reacted ${e}`); setTimeout(() => setReactions((rs) => rs.filter((x) => x.id !== r.id)), 2700); };

  // simulated classroom activity
  useEffect(() => {
    if (!admitted) return;
    const ts: ReturnType<typeof setTimeout>[] = [];
    const iv = setInterval(() => {
      setOthers((o) => { const talkers = o.filter((p) => p.mic); const pool = [...talkers.map((t) => t.id), ...(mic ? ["me"] : [])]; if (pool.length) setSpeaker(pool[Math.floor(Math.random() * pool.length)]!); return o; });
    }, 3500);
    BOT_LINES.forEach((line, i) => ts.push(setTimeout(() => { const p = others[(i + 1) % others.length]; if (p) addMsg({ id: newId(), userId: p.id, name: p.name, text: line, at: Date.now() }); }, 5000 + i * 14000)));
    ts.push(setTimeout(() => react("👏", "Efua Owusu"), 9000));
    ts.push(setTimeout(() => setHands((h) => (h.some((x) => x.id === "s2") ? h : [...h, { id: "s2", name: "Kofi Boateng" }])), 16000));
    if (isHost) ts.push(setTimeout(() => { setWaiting((w) => [...w, { id: newId(), name: "Nana Adjei (guest)" }]); toast("Nana Adjei is waiting to join", { action: { label: "Review", onClick: () => setPanel("people") } }); }, 7000));
    ts.push(setTimeout(() => { setReconnecting(true); ts.push(setTimeout(() => { setReconnecting(false); toast.success("Reconnected"); }, 4000)); }, 45000));
    if (!isHost) ts.push(setTimeout(() => setTasks((t) => [...t, { id: newId(), kind: "poll", title: "How is the pace so far?", options: ["Too slow", "Just right", "Too fast"], votes: [1, 3, 1], open: true }]), 20000));
    return () => { clearInterval(iv); ts.forEach(clearTimeout); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [admitted]);

  // simulated votes on open tasks
  useEffect(() => {
    const iv = setInterval(() => setTasks((ts) => ts.map((t) => (t.open && t.kind !== "file" && t.votes.reduce((a, b) => a + b, 0) < others.length + 3 ? { ...t, votes: t.votes.map((v, i) => (i === Math.floor(Math.random() * t.votes.length) ? v + 1 : v)) } : t.open && t.kind === "file" && (t.submissions?.length ?? 0) < 2 ? { ...t, submissions: [...(t.submissions ?? []), { name: others[(t.submissions?.length ?? 0) % others.length]?.name ?? "Student", file: `submission-${(t.submissions?.length ?? 0) + 1}.pdf`, at: Date.now() }] } : t))), 2500);
    return () => clearInterval(iv);
  }, [others]);

  useEffect(() => { if (panel === "chat") setUnread(0); }, [panel]);

  const toggleShare = async () => {
    if (screen) { screen.getTracks().forEach((t) => t.stop()); setScreen(null); return; }
    try { const s = await navigator.mediaDevices.getDisplayMedia({ video: true }); s.getVideoTracks()[0]!.onended = () => setScreen(null); setScreen(s); setStage("video"); }
    catch { toast.error("Screen sharing was cancelled or isn't allowed."); }
  };
  const send = (e: React.FormEvent) => { e.preventDefault(); const t = draft.trim(); if (!t) return; if (t.length > 1000) { toast.error("Messages are limited to 1000 characters."); return; } addMsg({ id: newId(), userId: "me", name: myName, text: t, at: Date.now() }); setDraft(""); };
  const myHand = hands.some((h) => h.id === "me");
  const leave = () => { stream?.getTracks().forEach((t) => t.stop()); screen?.getTracks().forEach((t) => t.stop()); };
  const endForAll = () => {
    leave();
    demo.endClass(id, { chat: chat.map((m) => ({ ...m, userId: m.userId === "me" ? user?.id ?? "me" : m.userId })), tasks: tasks.map((t) => ({ ...t, open: false })), files, attendees: others.map((o) => o.name) });
    toast.success("Class ended for everyone"); nav({ to: "/classes/$id", params: { id } });
  };

  const focusId = pinned ?? (layout === "speaker" ? speaker : null);
  const focus = everyone.find((p) => p.id === focusId);
  const canDraw = isHost || drawers.has("me");

  if (!cls) return <div className="grid min-h-screen place-items-center"><p>Class not found. <Link to="/" className="text-primary">Go home</Link></p></div>;
  if (!admitted)
    return <div className="grid min-h-screen place-items-center chalk-grid p-6 text-center"><div role="status"><Loader2 className="mx-auto size-10 animate-spin text-primary" /><h1 className="mt-4 text-2xl font-bold">Waiting for the host to let you in</h1><p className="mt-1 text-muted-foreground">{cls.title}</p><Button variant="ghost" className="mt-6" asChild><Link to="/">Cancel</Link></Button></div></div>;

  const CtrlBtn = ({ label, onClick, active, danger, children, badge, pressed }: { label: string; onClick: () => void; active?: boolean; danger?: boolean; children: React.ReactNode; badge?: number; pressed?: boolean }) => (
    <Tooltip><TooltipTrigger asChild>
      <Button size="icon" aria-label={label} aria-pressed={pressed} onClick={onClick} variant={danger ? "destructive" : active ? "default" : "secondary"} className="relative size-11 shrink-0 rounded-full">
        {children}{!!badge && <span className="absolute -right-1 -top-1 grid min-w-5 place-items-center rounded-full bg-accent px-1 text-[10px] font-bold text-accent-foreground">{badge > 9 ? "9+" : badge}</span>}
      </Button>
    </TooltipTrigger><TooltipContent>{label}</TooltipContent></Tooltip>
  );

  const panelBody = (
    <>
      {panel === "chat" && (
        <div className="flex h-full flex-col">
          <ol className="flex-1 space-y-3 overflow-auto p-4" aria-label="Chat messages">
            {chat.length === 0 && <li className="py-10 text-center text-sm text-muted-foreground">No messages yet. Say hello 👋</li>}
            {chat.map((m) => (
              <li key={m.id} className="group">
                <div className="flex items-baseline gap-2 text-xs"><span className="font-semibold text-sm">{m.userId === "me" ? "You" : m.name}</span><time className="text-muted-foreground">{fmtTime(m.at)}</time>
                  {m.userId === "me" && <button className="ml-auto opacity-0 focus:opacity-100 group-hover:opacity-100" aria-label="Delete message" onClick={() => setChat((c) => c.filter((x) => x.id !== m.id))}><Trash2 className="size-3.5 text-muted-foreground hover:text-destructive" /></button>}
                </div>
                <p className="whitespace-pre-wrap break-words text-sm">{m.text}</p>
              </li>
            ))}
          </ol>
          <form onSubmit={send} className="flex gap-1.5 border-t p-3">
            <Popover><PopoverTrigger asChild><Button type="button" size="icon" variant="ghost" aria-label="Insert emoji"><Smile /></Button></PopoverTrigger>
              <PopoverContent className="grid w-auto grid-cols-4 gap-1 p-2">{EMOJI.map((e) => <button key={e} type="button" className="rounded p-1.5 text-xl hover:bg-secondary" onClick={() => setDraft((d) => d + e)}>{e}</button>)}</PopoverContent></Popover>
            <Input aria-label="Message" placeholder="Message the class" value={draft} onChange={(e) => setDraft(e.target.value)} maxLength={1000} />
            <Button type="submit" size="icon" aria-label="Send" disabled={!draft.trim()}><Send /></Button>
          </form>
        </div>
      )}
      {panel === "people" && (
        <div className="h-full space-y-5 overflow-auto p-4">
          {isHost && (
            <div className="flex gap-2">
              <Button size="sm" variant="secondary" onClick={() => { setOthers((o) => o.map((p) => ({ ...p, mic: false }))); toast.success("Everyone was muted"); }}><MicOff />Mute all</Button>
              <Button size="sm" variant="secondary" onClick={() => { setLocked(!locked); toast(locked ? "Room unlocked" : "Room locked — new people can't join"); }}>{locked ? <Unlock /> : <Lock />}{locked ? "Unlock" : "Lock room"}</Button>
            </div>
          )}
          {isHost && waiting.length > 0 && (
            <section><h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-muted-foreground">Waiting room ({waiting.length})</h3>
              <ul className="space-y-2">{waiting.map((w) => <li key={w.id} className="flex items-center gap-2 rounded-lg bg-secondary p-2 text-sm"><span className="flex-1">{w.name}</span>
                <Button size="icon" variant="ghost" className="size-8 text-success" aria-label={`Admit ${w.name}`} onClick={() => { setWaiting((x) => x.filter((y) => y.id !== w.id)); setOthers((o) => [...o, { id: w.id, name: w.name.replace(" (guest)", ""), mic: false, cam: true, quality: 2 }]); toast.success(`${w.name} joined`); }}><Check /></Button>
                <Button size="icon" variant="ghost" className="size-8 text-destructive" aria-label={`Deny ${w.name}`} onClick={() => setWaiting((x) => x.filter((y) => y.id !== w.id))}><X /></Button></li>)}</ul>
            </section>
          )}
          {hands.length > 0 && (
            <section><h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-muted-foreground">Raised hands</h3>
              <ol className="space-y-1.5">{hands.map((h, i) => <li key={h.id} className="flex items-center gap-2 text-sm"><span className="grid size-6 place-items-center rounded-full bg-primary text-xs font-bold text-primary-foreground">{i + 1}</span><span className="flex-1">{h.id === "me" ? "You" : h.name}</span>
                {isHost && <Button size="sm" variant="ghost" onClick={() => { setHands((x) => x.filter((y) => y.id !== h.id)); toast(`Acknowledged ${h.name}`); }}>Lower</Button>}</li>)}</ol>
            </section>
          )}
          <section><h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-muted-foreground">In class ({everyone.length})</h3>
            <ul className="space-y-1">{everyone.map((p) => (
              <li key={p.id} className="flex items-center gap-2 rounded-lg p-1.5 text-sm hover:bg-secondary">
                <span className="grid size-8 place-items-center rounded-full bg-secondary text-xs font-bold">{initials(p.name)}</span>
                <span className="flex-1 truncate">{p.name}{p.local && " (you)"}{p.host && <span className="ml-1 text-xs text-primary">Host</span>}</span>
                {p.mic ? <Mic className="size-4" /> : <MicOff className="size-4 text-muted-foreground" />}
                {isHost && !p.local && <>
                  <Button size="icon" variant="ghost" className={`size-7 ${drawers.has(p.id) ? "text-primary" : ""}`} aria-label={drawers.has(p.id) ? `Stop ${p.name} drawing` : `Let ${p.name} draw`} aria-pressed={drawers.has(p.id)} onClick={() => setDrawers((d) => { const n = new Set(d); n.has(p.id) ? n.delete(p.id) : n.add(p.id); return n; })}><PenTool /></Button>
                  <Button size="icon" variant="ghost" className="size-7" aria-label={`Mute ${p.name}`} disabled={!p.mic} onClick={() => setOthers((o) => o.map((x) => (x.id === p.id ? { ...x, mic: false } : x)))}><MicOff /></Button>
                  <Button size="icon" variant="ghost" className="size-7 text-destructive" aria-label={`Remove ${p.name}`} onClick={() => setRemoveP(p)}><UserMinus /></Button>
                </>}
              </li>))}</ul>
          </section>
        </div>
      )}
      {panel === "tasks" && (
        <div className="h-full space-y-4 overflow-auto p-4">
          {isHost && <Button className="w-full" onClick={() => setTaskForm(true)}><Plus />Launch a task</Button>}
          {tasks.length === 0 && <p className="py-10 text-center text-sm text-muted-foreground">{isHost ? "Launch a poll, quiz or file prompt." : "No tasks yet. They'll appear here when the host starts one."}</p>}
          {[...tasks].reverse().map((t) => (
            <div key={t.id} className="rounded-xl border bg-background/40 p-3">
              {isHost || answered[t.id] !== undefined || !t.open ? (
                <>
                  <TaskResult t={t} />
                  {isHost && t.open && <Button size="sm" variant="secondary" className="mt-3" onClick={() => setTasks((ts) => ts.map((x) => (x.id === t.id ? { ...x, open: false } : x)))}>Close task</Button>}
                  {!isHost && answered[t.id] !== undefined && <p className="mt-2 text-xs text-success">✓ Your answer was submitted</p>}
                </>
              ) : (
                <div>
                  <p className="text-xs font-semibold uppercase tracking-wider text-primary">{t.kind === "file" ? "File submission" : t.kind}</p>
                  <p className="font-medium">{t.title}</p>
                  {t.kind === "file" ? (
                    <label className="mt-3 flex cursor-pointer items-center justify-center gap-2 rounded-lg border border-dashed p-4 text-sm hover:bg-secondary"><Upload className="size-4" />Choose a PDF or image
                      <input type="file" className="sr-only" accept="application/pdf,image/png,image/jpeg" onChange={(e) => { const f = e.target.files?.[0]; if (!f) return; if (f.size > 20 * 1024 * 1024) { toast.error("Max 20 MB"); return; } setAnswered((a) => ({ ...a, [t.id]: f.name })); setTasks((ts) => ts.map((x) => (x.id === t.id ? { ...x, submissions: [...(x.submissions ?? []), { name: myName, file: f.name, at: Date.now() }] } : x))); toast.success("Submitted"); }} /></label>
                  ) : (
                    <div className="mt-2 space-y-1.5">{t.options.map((o, i) => <Button key={o} variant="secondary" className="w-full justify-start" onClick={() => { setAnswered((a) => ({ ...a, [t.id]: i })); setTasks((ts) => ts.map((x) => (x.id === t.id ? { ...x, votes: x.votes.map((v, j) => (j === i ? v + 1 : v)) } : x))); toast.success("Answer submitted"); }}>{o}</Button>)}</div>
                  )}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </>
  );

  const panelTitle = panel === "chat" ? "Chat" : panel === "people" ? "People" : "Tasks";
  const togglePanel = (p: Panel) => setPanel((cur) => (cur === p ? null : p));

  return (
    <TooltipProvider delayDuration={300}>
      <div className="flex h-dvh flex-col bg-background">
        <div className="sr-only" aria-live="polite">{live}</div>
        {reconnecting && <div role="alert" className="flex items-center justify-center gap-2 bg-warning px-4 py-2 text-sm font-semibold text-primary-foreground"><WifiOff className="size-4" />Connection unstable — reconnecting…<Loader2 className="size-4 animate-spin" /></div>}
        <header className="flex h-14 shrink-0 items-center gap-3 border-b px-4">
          <span className="flex items-center gap-1.5 rounded-full bg-destructive/15 px-2.5 py-0.5 text-xs font-bold text-destructive"><span className="size-2 rounded-full bg-destructive" />LIVE</span>
          <h1 className="truncate font-semibold">{cls.title}</h1>
          {locked && <Lock className="size-4 text-warning" aria-label="Room locked" />}
          <div className="ml-auto flex items-center gap-1">
            <Button size="sm" variant="ghost" onClick={() => setLayout(layout === "grid" ? "speaker" : "grid")} aria-label={`Switch to ${layout === "grid" ? "speaker" : "grid"} layout`}>{layout === "grid" ? <UserIcon /> : <LayoutGrid />}<span className="hidden sm:inline">{layout === "grid" ? "Speaker" : "Grid"}</span></Button>
            <Button size="icon" variant="ghost" aria-label="Device settings" onClick={() => setSettings(true)}><Settings /></Button>
          </div>
        </header>

        <div className="flex min-h-0 flex-1">
          <main className="relative flex min-w-0 flex-1 flex-col gap-3 p-3">
            {stage !== "video" || screen ? (
              <>
                <div className="min-h-0 flex-1">
                  {screen ? <ScreenView stream={screen} /> : stage === "whiteboard" ? <Whiteboard canDraw={canDraw} /> : <DocViewer isHost={isHost} onShared={(f) => setFiles((x) => [...x, f])} />}
                </div>
                <div className="flex shrink-0 gap-2 overflow-x-auto pb-1">{everyone.map((p) => <div key={p.id} className="w-40 shrink-0"><Tile p={p} speaking={speaker === p.id && p.mic} pinned={pinned === p.id} onPin={() => setPinned(pinned === p.id ? null : p.id)} stream={p.local ? stream : null} /></div>)}</div>
              </>
            ) : focus ? (
              <>
                <div className="min-h-0 flex-1"><Tile big p={focus} speaking={speaker === focus.id && focus.mic} pinned={pinned === focus.id} onPin={() => setPinned(pinned === focus.id ? null : focus.id)} stream={focus.local ? stream : null} /></div>
                <div className="flex shrink-0 gap-2 overflow-x-auto pb-1">{everyone.filter((p) => p.id !== focus.id).map((p) => <div key={p.id} className="w-40 shrink-0"><Tile p={p} speaking={speaker === p.id && p.mic} pinned={false} onPin={() => setPinned(p.id)} stream={p.local ? stream : null} /></div>)}</div>
              </>
            ) : (
              <div className="grid min-h-0 flex-1 auto-rows-min content-center gap-2 overflow-auto sm:gap-3" style={{ gridTemplateColumns: `repeat(auto-fit, minmax(min(46%, ${everyone.length > 4 ? 260 : 340}px), 1fr))` }}>
                {everyone.map((p) => <Tile key={p.id} p={p} speaking={speaker === p.id && p.mic} pinned={false} onPin={() => setPinned(p.id)} stream={p.local ? stream : null} />)}
              </div>
            )}
            <div className="pointer-events-none absolute inset-x-0 bottom-0 h-72 overflow-hidden" aria-hidden>
              {reactions.map((r) => <span key={r.id} className="reaction-float absolute bottom-4 text-4xl" style={{ left: `${r.x}%` }}>{r.e}</span>)}
            </div>
          </main>
          {panel && <aside className="hidden w-80 shrink-0 flex-col border-l lg:flex" aria-label={panelTitle}><div className="flex h-12 items-center border-b px-4 font-semibold">{panelTitle}<Button size="icon" variant="ghost" className="ml-auto size-8" aria-label="Close panel" onClick={() => setPanel(null)}><X /></Button></div><div className="min-h-0 flex-1">{panelBody}</div></aside>}
        </div>

        <Sheet open={!!panel && typeof window !== "undefined" && window.innerWidth < 1024} onOpenChange={(o) => !o && setPanel(null)}>
          <SheetContent side="bottom" className="flex h-[80dvh] flex-col p-0 lg:hidden"><SheetHeader className="border-b p-4"><SheetTitle>{panelTitle}</SheetTitle></SheetHeader><div className="min-h-0 flex-1">{panelBody}</div></SheetContent>
        </Sheet>

        <footer className="flex shrink-0 items-center gap-2 overflow-x-auto border-t px-3 py-3 sm:justify-center">
          <CtrlBtn label={mic ? "Mute" : "Unmute"} pressed={!mic} danger={!mic} onClick={() => setMic(!mic)}>{mic ? <Mic /> : <MicOff />}</CtrlBtn>
          <CtrlBtn label={cam ? "Turn camera off" : "Turn camera on"} pressed={!cam} danger={!cam} onClick={() => setCam(!cam)}>{cam ? <Video /> : <VideoOff />}</CtrlBtn>
          {isHost && <CtrlBtn label={screen ? "Stop sharing" : "Share screen"} active={!!screen} onClick={toggleShare}><MonitorUp /></CtrlBtn>}
          <Popover><Tooltip><TooltipTrigger asChild><PopoverTrigger asChild><Button size="icon" variant="secondary" className="size-11 shrink-0 rounded-full" aria-label="Send a reaction"><Smile /></Button></PopoverTrigger></TooltipTrigger><TooltipContent>Reactions</TooltipContent></Tooltip>
            <PopoverContent className="flex w-auto gap-1 p-2">{EMOJI.map((e) => <button key={e} className="rounded p-1.5 text-2xl hover:bg-secondary" aria-label={`React ${e}`} onClick={() => react(e, "You")}>{e}</button>)}</PopoverContent></Popover>
          {!isHost && <CtrlBtn label={myHand ? "Lower hand" : "Raise hand"} active={myHand} pressed={myHand} onClick={() => setHands((h) => (myHand ? h.filter((x) => x.id !== "me") : [...h, { id: "me", name: myName }]))}><Hand /></CtrlBtn>}
          <span className="mx-1 h-8 w-px shrink-0 bg-border" />
          <CtrlBtn label="Whiteboard" active={stage === "whiteboard"} pressed={stage === "whiteboard"} onClick={() => setStage(stage === "whiteboard" ? "video" : "whiteboard")}><PenTool /></CtrlBtn>
          <CtrlBtn label="Documents" active={stage === "document"} pressed={stage === "document"} onClick={() => setStage(stage === "document" ? "video" : "document")}><FileText /></CtrlBtn>
          <CtrlBtn label="Chat" active={panel === "chat"} badge={unread} onClick={() => togglePanel("chat")}><MessageSquare /></CtrlBtn>
          <CtrlBtn label="People" active={panel === "people"} badge={isHost ? waiting.length + hands.length : 0} onClick={() => togglePanel("people")}><Users /></CtrlBtn>
          <CtrlBtn label="Tasks" active={panel === "tasks"} badge={!isHost ? tasks.filter((t) => t.open && answered[t.id] === undefined).length : 0} onClick={() => togglePanel("tasks")}><ListChecks /></CtrlBtn>
          <span className="mx-1 h-8 w-px shrink-0 bg-border" />
          {isHost ? <Button variant="destructive" className="h-11 shrink-0 rounded-full px-5" onClick={() => setConfirmEnd(true)}><PhoneOff />End class</Button>
            : <Button variant="destructive" className="h-11 shrink-0 rounded-full px-5" onClick={() => { leave(); nav({ to: user ? "/dashboard" : "/" }); }}><PhoneOff />Leave</Button>}
        </footer>
      </div>

      <TaskDialog open={taskForm} onClose={() => setTaskForm(false)} onLaunch={(t) => { setTasks((x) => [...x, t]); toast.success("Task launched"); }} />
      <Dialog open={settings} onOpenChange={setSettings}>
        <DialogContent><DialogHeader><DialogTitle>Devices</DialogTitle><DialogDescription>Switch camera or microphone without leaving.</DialogDescription></DialogHeader>
          {(["videoinput", "audioinput"] as const).map((k) => { const list = devices.filter((d) => d.kind === k && d.deviceId); const val = k === "videoinput" ? camId : micId; return (
            <div key={k} className="space-y-1.5"><Label>{k === "videoinput" ? "Camera" : "Microphone"}</Label>
              <Select value={val || list[0]?.deviceId || "none"} onValueChange={k === "videoinput" ? setCamId : setMicId} disabled={!list.length}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent>{list.length ? list.map((d, i) => <SelectItem key={d.deviceId} value={d.deviceId}>{d.label || `Device ${i + 1}`}</SelectItem>) : <SelectItem value="none">None found</SelectItem>}</SelectContent></Select></div>); })}
          <DialogFooter><Button onClick={() => setSettings(false)}>Done</Button></DialogFooter></DialogContent>
      </Dialog>
      <AlertDialog open={confirmEnd} onOpenChange={setConfirmEnd}><AlertDialogContent><AlertDialogHeader><AlertDialogTitle>End class for everyone?</AlertDialogTitle><AlertDialogDescription>All participants will be disconnected. Chat, files and task results are saved to the class history.</AlertDialogDescription></AlertDialogHeader>
        <AlertDialogFooter><AlertDialogCancel>Stay</AlertDialogCancel><AlertDialogAction className="bg-destructive text-destructive-foreground hover:bg-destructive/90" onClick={endForAll}>End class</AlertDialogAction></AlertDialogFooter></AlertDialogContent></AlertDialog>
      <AlertDialog open={!!removeP} onOpenChange={(o) => !o && setRemoveP(null)}><AlertDialogContent><AlertDialogHeader><AlertDialogTitle>Remove {removeP?.name}?</AlertDialogTitle><AlertDialogDescription>They'll be disconnected and can't rejoin this session.</AlertDialogDescription></AlertDialogHeader>
        <AlertDialogFooter><AlertDialogCancel>Cancel</AlertDialogCancel><AlertDialogAction className="bg-destructive text-destructive-foreground hover:bg-destructive/90" onClick={() => { setOthers((o) => o.filter((p) => p.id !== removeP?.id)); setHands((h) => h.filter((x) => x.id !== removeP?.id)); toast(`${removeP?.name} was removed`); }}>Remove</AlertDialogAction></AlertDialogFooter></AlertDialogContent></AlertDialog>
    </TooltipProvider>
  );
}

function ScreenView({ stream }: { stream: MediaStream }) {
  const v = useRef<HTMLVideoElement>(null);
  useEffect(() => { if (v.current) v.current.srcObject = stream; }, [stream]);
  return <div className="relative size-full overflow-hidden rounded-xl bg-tile"><video ref={v} autoPlay playsInline muted className="size-full object-contain" /><span className="absolute left-3 top-3 rounded-full bg-primary px-3 py-1 text-xs font-semibold text-primary-foreground">You're presenting</span></div>;
}

function TaskDialog({ open, onClose, onLaunch }: { open: boolean; onClose: () => void; onLaunch: (t: Task) => void }) {
  const [kind, setKind] = useState<Task["kind"]>("poll");
  const [title, setTitle] = useState("");
  const [opts, setOpts] = useState(["", ""]);
  const [correct, setCorrect] = useState(0);
  const [tried, setTried] = useState(false);
  useEffect(() => { if (open) { setKind("poll"); setTitle(""); setOpts(["", ""]); setCorrect(0); setTried(false); } }, [open]);
  const clean = useMemo(() => opts.map((o) => o.trim()).filter(Boolean), [opts]);
  const err = title.trim().length < 3 ? "Write a question or prompt." : kind !== "file" && clean.length < 2 ? "Add at least two options." : "";
  const launch = (e: React.FormEvent) => { e.preventDefault(); setTried(true); if (err) return; onLaunch({ id: newId(), kind, title: title.trim(), options: kind === "file" ? [] : clean, votes: kind === "file" ? [] : clean.map(() => 0), correct: kind === "quiz" ? Math.min(correct, clean.length - 1) : undefined, open: true, submissions: kind === "file" ? [] : undefined }); onClose(); };
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent><DialogHeader><DialogTitle>Launch a task</DialogTitle></DialogHeader>
        <form onSubmit={launch} className="space-y-4" noValidate>
          <div role="radiogroup" aria-label="Task type" className="grid grid-cols-3 gap-2">{(["poll", "quiz", "file"] as const).map((k) => <button key={k} type="button" role="radio" aria-checked={kind === k} onClick={() => setKind(k)} className={`rounded-lg border p-2 text-sm capitalize ${kind === k ? "border-primary bg-secondary" : ""}`}>{k === "file" ? "File upload" : k}</button>)}</div>
          <div className="space-y-1.5"><Label htmlFor="tq">{kind === "file" ? "Prompt" : "Question"}</Label><Input id="tq" value={title} onChange={(e) => setTitle(e.target.value)} /></div>
          {kind !== "file" && (
            <div className="space-y-2"><Label>Options{kind === "quiz" && " — select the correct one"}</Label>
              {opts.map((o, i) => (
                <div key={i} className="flex items-center gap-2">
                  {kind === "quiz" && <input type="radio" name="correct" aria-label={`Option ${i + 1} is correct`} checked={correct === i} onChange={() => setCorrect(i)} className="accent-[var(--primary)]" />}
                  <Input aria-label={`Option ${i + 1}`} value={o} onChange={(e) => setOpts(opts.map((x, j) => (j === i ? e.target.value : x)))} />
                  {opts.length > 2 && <Button type="button" size="icon" variant="ghost" aria-label={`Remove option ${i + 1}`} onClick={() => setOpts(opts.filter((_, j) => j !== i))}><X /></Button>}
                </div>))}
              {opts.length < 6 && <Button type="button" size="sm" variant="ghost" onClick={() => setOpts([...opts, ""])}><Plus />Add option</Button>}
            </div>
          )}
          {tried && err && <p role="alert" className="text-sm text-destructive">{err}</p>}
          <DialogFooter><Button type="button" variant="ghost" onClick={onClose}>Cancel</Button><Button type="submit">Launch</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
