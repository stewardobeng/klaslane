import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { Mic, MicOff, Video, VideoOff, ArrowLeft, AlertTriangle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Logo } from "@/components/app/AppShell";
import { fmtDate, initials, session, useDemo } from "@/lib/demo";

export const Route = createFileRoute("/lobby/$id")({
  head: () => ({ meta: [{ title: "Get ready — Chalkline" }, { name: "description", content: "Check your camera and microphone before joining class." }, { property: "og:title", content: "Get ready — Chalkline" }, { property: "og:description", content: "Check your camera and microphone before joining class." }] }),
  component: Lobby,
});

function Lobby() {
  const { id } = Route.useParams();
  const { classes, user } = useDemo();
  const c = classes.find((x) => x.id === id);
  const nav = useNavigate();
  const videoRef = useRef<HTMLVideoElement>(null);
  const [stream, setStream] = useState<MediaStream | null>(null);
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [camId, setCamId] = useState("");
  const [micId, setMicId] = useState("");
  const [cam, setCam] = useState(true);
  const [mic, setMic] = useState(true);
  const [level, setLevel] = useState(0);
  const [err, setErr] = useState("");
  const [name, setName] = useState(user?.name ?? "");
  const [nameErr, setNameErr] = useState("");

  useEffect(() => {
    let active = true; let s: MediaStream | null = null; let raf = 0; let ctx: AudioContext | null = null;
    (async () => {
      try {
        s = await navigator.mediaDevices.getUserMedia({ video: camId ? { deviceId: { exact: camId } } : true, audio: micId ? { deviceId: { exact: micId } } : true });
        if (!active) return s.getTracks().forEach((t) => t.stop());
        setStream(s); setErr("");
        if (videoRef.current) videoRef.current.srcObject = s;
        const list = await navigator.mediaDevices.enumerateDevices(); setDevices(list);
        ctx = new AudioContext(); const an = ctx.createAnalyser(); an.fftSize = 256;
        ctx.createMediaStreamSource(s).connect(an);
        const buf = new Uint8Array(an.frequencyBinCount);
        const tick = () => { an.getByteFrequencyData(buf); setLevel(Math.min(1, buf.reduce((a, b) => a + b, 0) / buf.length / 60)); raf = requestAnimationFrame(tick); };
        tick();
      } catch { setErr("We couldn't access your camera or microphone. Check your browser permissions — you can still join without them."); }
    })();
    return () => { active = false; cancelAnimationFrame(raf); ctx?.close(); s?.getTracks().forEach((t) => t.stop()); };
  }, [camId, micId]);

  useEffect(() => { stream?.getVideoTracks().forEach((t) => (t.enabled = cam)); }, [cam, stream]);
  useEffect(() => { stream?.getAudioTracks().forEach((t) => (t.enabled = mic)); }, [mic, stream]);

  if (!c) return <div className="grid min-h-screen place-items-center"><p>Class not found. <Link to="/" className="text-primary">Go home</Link></p></div>;
  const join = () => {
    if (name.trim().length < 2) return setNameErr("Enter the name others will see.");
    stream?.getTracks().forEach((t) => t.stop());
    Object.assign(session, { name: name.trim(), cam: cam && !err, mic: mic && !err, camId, micId });
    nav({ to: "/room/$id", params: { id } });
  };
  const cams = devices.filter((d) => d.kind === "videoinput" && d.deviceId);
  const mics = devices.filter((d) => d.kind === "audioinput" && d.deviceId);
  return (
    <div className="min-h-screen chalk-grid">
      <header className="mx-auto flex h-16 max-w-5xl items-center px-4"><Logo /><Link to={user ? "/dashboard" : "/"} className="ml-auto inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"><ArrowLeft className="size-4" />Leave</Link></header>
      <main className="mx-auto grid max-w-5xl gap-8 px-4 py-8 lg:grid-cols-[1.4fr_1fr]">
        <div>
          <div className="relative aspect-video overflow-hidden rounded-2xl border bg-tile">
            <video ref={videoRef} autoPlay playsInline muted className={`size-full -scale-x-100 object-cover ${cam && stream ? "" : "invisible"}`} />
            {(!cam || !stream) && <span className="absolute inset-0 m-auto grid size-24 place-items-center rounded-full bg-secondary text-3xl font-bold">{initials(name || "?")}</span>}
            <div className="absolute bottom-3 left-1/2 flex -translate-x-1/2 gap-3">
              <Button size="icon" variant={mic ? "secondary" : "destructive"} className="size-12 rounded-full" onClick={() => setMic(!mic)} aria-pressed={!mic} aria-label={mic ? "Mute microphone" : "Unmute microphone"}>{mic ? <Mic /> : <MicOff />}</Button>
              <Button size="icon" variant={cam ? "secondary" : "destructive"} className="size-12 rounded-full" onClick={() => setCam(!cam)} aria-pressed={!cam} aria-label={cam ? "Turn camera off" : "Turn camera on"}>{cam ? <Video /> : <VideoOff />}</Button>
            </div>
          </div>
          {err && <p role="alert" className="mt-3 flex gap-2 rounded-lg border border-warning/40 bg-warning/10 p-3 text-sm"><AlertTriangle className="size-4 shrink-0 text-warning" />{err}</p>}
          <div className="mt-4 flex items-center gap-3" aria-label="Microphone level">
            <Mic className="size-4 text-muted-foreground" />
            <div className="flex flex-1 gap-1">{Array.from({ length: 20 }, (_, i) => <span key={i} className={`h-2 flex-1 rounded-sm ${mic && level * 20 > i ? "bg-success" : "bg-secondary"}`} />)}</div>
          </div>
        </div>
        <div className="space-y-5">
          <div><p className="text-sm text-primary">{c.subject} · {fmtDate(c.start)}</p><h1 className="text-2xl font-extrabold">{c.title}</h1></div>
          <div className="space-y-1.5"><Label htmlFor="name">Display name</Label><Input id="name" value={name} onChange={(e) => { setName(e.target.value); setNameErr(""); }} aria-invalid={!!nameErr} />{nameErr && <p className="text-xs text-destructive">{nameErr}</p>}</div>
          <div className="space-y-1.5"><Label>Camera</Label>
            <Select value={camId || cams[0]?.deviceId || "none"} onValueChange={setCamId} disabled={!cams.length}><SelectTrigger aria-label="Camera"><SelectValue placeholder="No camera found" /></SelectTrigger><SelectContent>{cams.length ? cams.map((d, i) => <SelectItem key={d.deviceId} value={d.deviceId}>{d.label || `Camera ${i + 1}`}</SelectItem>) : <SelectItem value="none">No camera found</SelectItem>}</SelectContent></Select></div>
          <div className="space-y-1.5"><Label>Microphone</Label>
            <Select value={micId || mics[0]?.deviceId || "none"} onValueChange={setMicId} disabled={!mics.length}><SelectTrigger aria-label="Microphone"><SelectValue placeholder="No microphone found" /></SelectTrigger><SelectContent>{mics.length ? mics.map((d, i) => <SelectItem key={d.deviceId} value={d.deviceId}>{d.label || `Microphone ${i + 1}`}</SelectItem>) : <SelectItem value="none">No microphone found</SelectItem>}</SelectContent></Select></div>
          <Button size="lg" className="w-full" onClick={join}>{user?.role === "instructor" || user?.role === "admin" ? "Start class" : "Ask to join"}</Button>
        </div>
      </main>
    </div>
  );
}
