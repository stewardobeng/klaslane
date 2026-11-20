import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { Mic, MicOff, Video, VideoOff } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { api, type Klass } from "@/lib/api";
import { loadRoomSession, loadSession, saveRoomSession, useSession } from "@/lib/session";

export const Route = createFileRoute("/lobby/$id")({
  head: () => ({ meta: [{ title: "Pre-join — Chalkline" }] }),
  component: Lobby,
});

function Lobby() {
  const { id } = Route.useParams();
  const nav = useNavigate();
  const { user } = useSession();
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const [klass, setKlass] = useState<Klass | null>(null);
  const [name, setName] = useState("");
  const [camOn, setCamOn] = useState(true);
  const [micOn, setMicOn] = useState(true);
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void loadSession();
  }, []);

  useEffect(() => {
    const saved = loadRoomSession(id);
    setName(saved?.participant.display_name || user?.name || "");
    api
      .klass(id)
      .then(setKlass)
      .catch((err) => setError(err instanceof Error ? err.message : "Class not found"));
  }, [id, user?.name]);

  useEffect(() => {
    let cancelled = false;
    async function start() {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: true });
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        streamRef.current = stream;
        if (videoRef.current) videoRef.current.srcObject = stream;
        setDevices(
          (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === "videoinput"),
        );
      } catch {
        setCamOn(false);
        setMicOn(false);
      }
    }
    void start();
    return () => {
      cancelled = true;
      streamRef.current?.getTracks().forEach((t) => t.stop());
    };
  }, []);

  function toggleCam() {
    const track = streamRef.current?.getVideoTracks()[0];
    if (track) track.enabled = !camOn;
    setCamOn((v) => !v);
  }
  function toggleMic() {
    const track = streamRef.current?.getAudioTracks()[0];
    if (track) track.enabled = !micOn;
    setMicOn((v) => !v);
  }

  async function enter() {
    setBusy(true);
    setError(null);
    try {
      let join = loadRoomSession(id);
      if (!join || user) {
        join = await api.join(id, name.trim() || user?.name || "Guest");
        saveRoomSession(id, join);
      }
      streamRef.current?.getTracks().forEach((t) => t.stop());
      void nav({ to: "/room/$id", params: { id } });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not join the class");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="min-h-screen bg-background">
      <div className="mx-auto grid max-w-5xl gap-8 px-4 py-12 lg:grid-cols-[1.2fr_1fr]">
        <div className="relative overflow-hidden rounded-2xl border border-border/60 bg-black/90">
          <video
            ref={videoRef}
            autoPlay
            playsInline
            muted
            className="aspect-video w-full bg-black object-contain"
          />
          {!camOn && (
            <div className="absolute inset-0 grid place-items-center bg-secondary/70 text-sm text-muted-foreground">
              Camera is off
            </div>
          )}
          <div className="absolute bottom-4 left-1/2 flex -translate-x-1/2 gap-2">
            <Button
              size="icon"
              variant={micOn ? "secondary" : "destructive"}
              onClick={toggleMic}
              aria-label="Toggle microphone"
            >
              {micOn ? <Mic className="size-4" /> : <MicOff className="size-4" />}
            </Button>
            <Button
              size="icon"
              variant={camOn ? "secondary" : "destructive"}
              onClick={toggleCam}
              aria-label="Toggle camera"
            >
              {camOn ? <Video className="size-4" /> : <VideoOff className="size-4" />}
            </Button>
          </div>
        </div>

        <div>
          <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            {klass?.subject ?? "Class"}
          </p>
          <h1 className="mt-1 text-2xl font-bold tracking-tight">{klass?.title ?? "Loading…"}</h1>
          <p className="mt-2 text-sm text-muted-foreground">{klass?.description}</p>

          <div className="mt-6 space-y-4">
            <div className="space-y-2">
              <Label htmlFor="display">Display name</Label>
              <Input
                id="display"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Your name"
              />
            </div>
            {devices.length > 1 && (
              <div className="space-y-2">
                <Label htmlFor="camera">Camera</Label>
                <select
                  id="camera"
                  className="w-full rounded-md border border-border bg-background px-3 py-2 text-sm"
                  onChange={async (e) => {
                    const deviceId = e.target.value;
                    streamRef.current?.getVideoTracks().forEach((t) => t.stop());
                    const stream = await navigator.mediaDevices.getUserMedia({
                      video: { deviceId },
                    });
                    if (videoRef.current) videoRef.current.srcObject = stream;
                  }}
                >
                  {devices.map((d) => (
                    <option key={d.deviceId} value={d.deviceId}>
                      {d.label || "Camera"}
                    </option>
                  ))}
                </select>
              </div>
            )}
            {klass?.waiting_room && (
              <p className="rounded-lg bg-secondary px-3 py-2 text-xs text-muted-foreground">
                The host admits people from the waiting room.
              </p>
            )}
            {error && (
              <p className="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive">
                {error}
              </p>
            )}
            <Button className="w-full" size="lg" onClick={enter} disabled={busy}>
              {busy ? "Joining…" : "Join now"}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
