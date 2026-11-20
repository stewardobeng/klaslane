import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import {
  CalendarClock,
  Clock,
  Copy,
  Lock,
  Radio,
  UserCheck,
  UserX,
  Users,
  Video,
} from "lucide-react";
import { AppShell, RequireUser, StatusPill } from "@/components/app/AppShell";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import {
  api,
  formatBytes,
  formatWhen,
  type Klass,
  type Participant,
  type Recording,
} from "@/lib/api";

export const Route = createFileRoute("/classes/$id")({
  head: () => ({ meta: [{ title: "Class — Chalkline" }] }),
  component: () => (
    <RequireUser>
      <AppShell>
        <ClassDetail />
      </AppShell>
    </RequireUser>
  ),
});

function ClassDetail() {
  const { id } = Route.useParams();
  const nav = useNavigate();
  const [klass, setKlass] = useState<Klass | null>(null);
  const [people, setPeople] = useState<Participant[]>([]);
  const [recordings, setRecordings] = useState<Recording[]>([]);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [k, p, r] = await Promise.all([
        api.klass(id),
        api.participants(id),
        api.recordings(id),
      ]);
      setKlass(k);
      setPeople(p);
      setRecordings(r);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load the class");
    }
  }, [id]);

  useEffect(() => {
    void load();
    const t = window.setInterval(load, 15000);
    return () => window.clearInterval(t);
  }, [load]);

  async function invite() {
    try {
      const res = await api.invite(id);
      await navigator.clipboard.writeText(res.join_url);
      toast.success("Invite link copied", { description: "Share it with your students." });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not create an invite");
    }
  }

  async function moderate(participantId: string, action: "admit" | "deny" | "remove" | "draw") {
    try {
      await api.moderate(id, participantId, action);
      toast.success(`Participant ${action === "draw" ? "permission updated" : action + "ed"}`);
      void load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Action failed");
    }
  }

  async function lock(locked: boolean) {
    try {
      await api.lock(id, locked);
      toast.success(locked ? "Room locked" : "Room unlocked");
      void load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not change the lock");
    }
  }

  async function endClass() {
    if (!confirm("End the session for everyone?")) return;
    try {
      await api.end(id);
      toast.success("Class ended");
      void load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not end the class");
    }
  }

  if (error)
    return (
      <p className="rounded-lg bg-destructive/10 px-4 py-3 text-sm text-destructive">{error}</p>
    );
  if (!klass) return <Skeleton className="h-64 rounded-2xl" />;

  const waiting = people.filter((p) => p.status === "waiting");
  const admitted = people.filter((p) => p.status === "admitted");

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start gap-3">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            {klass.subject}
          </p>
          <h1 className="mt-1 text-3xl font-bold tracking-tight">{klass.title}</h1>
          <div className="mt-2 flex flex-wrap items-center gap-3 text-sm text-muted-foreground">
            <StatusPill status={klass.status} />
            <span className="inline-flex items-center gap-1.5">
              <CalendarClock className="size-4" /> {formatWhen(klass.start_at)}
            </span>
            <span className="inline-flex items-center gap-1.5">
              <Clock className="size-4" /> {klass.duration_min} min
            </span>
            <span className="inline-flex items-center gap-1.5">
              <Users className="size-4" /> {admitted.length} in class
            </span>
          </div>
        </div>
        <div className="ml-auto flex flex-wrap gap-2">
          <Button variant="outline" onClick={invite}>
            <Copy className="mr-2 size-4" /> Invite link
          </Button>
          {klass.status !== "ended" && (
            <Button onClick={() => nav({ to: "/room/$id", params: { id } })}>
              <Video className="mr-2 size-4" />{" "}
              {klass.status === "live" ? "Rejoin room" : "Start class"}
            </Button>
          )}
        </div>
      </div>

      <div className="grid gap-5 lg:grid-cols-3">
        <section className="rounded-2xl border border-border/60 bg-card p-5 lg:col-span-2">
          <h2 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">
            About this class
          </h2>
          <p className="mt-2 text-sm leading-relaxed">
            {klass.description || "No description provided."}
          </p>
          <dl className="mt-5 grid gap-4 sm:grid-cols-3">
            <div>
              <dt className="text-xs uppercase tracking-wide text-muted-foreground">Join code</dt>
              <dd className="mt-1 font-mono text-sm font-semibold">{klass.join_code}</dd>
            </div>
            <div>
              <dt className="text-xs uppercase tracking-wide text-muted-foreground">
                Waiting room
              </dt>
              <dd className="mt-1 text-sm font-semibold">{klass.waiting_room ? "On" : "Off"}</dd>
            </div>
            <div>
              <dt className="text-xs uppercase tracking-wide text-muted-foreground">Recording</dt>
              <dd className="mt-1 text-sm font-semibold">
                {klass.recording_enabled ? "Recording" : "Not recording"}
              </dd>
            </div>
          </dl>
          {klass.status !== "ended" && (
            <div className="mt-6 flex flex-wrap gap-2 border-t border-border/60 pt-4">
              <Button size="sm" variant="outline" onClick={() => lock(!klass.room_locked)}>
                <Lock className="mr-2 size-3.5" /> {klass.room_locked ? "Unlock room" : "Lock room"}
              </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={() =>
                  api
                    .muteAll(id)
                    .then(() => toast.success("Everyone muted"))
                    .catch((e) => toast.error(e.message))
                }
              >
                Mute all
              </Button>
              <Button size="sm" variant="destructive" onClick={endClass}>
                End for everyone
              </Button>
            </div>
          )}
        </section>

        <section className="rounded-2xl border border-border/60 bg-card p-5">
          <h2 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">
            Recordings
          </h2>
          {recordings.length === 0 && (
            <p className="mt-3 text-sm text-muted-foreground">
              No recordings yet. Start one from inside the room.
            </p>
          )}
          <ul className="mt-3 space-y-2">
            {recordings.map((r) => (
              <li
                key={r.id}
                className="flex items-center justify-between gap-2 rounded-lg border border-border/50 px-3 py-2 text-sm"
              >
                <div>
                  <p className="font-medium capitalize">{r.status}</p>
                  <p className="text-xs text-muted-foreground">
                    {formatWhen(r.started_at)} · {formatBytes(r.size_bytes)}
                    {r.duration_sec ? ` · ${Math.round(r.duration_sec / 60)} min` : ""}
                  </p>
                </div>
                {r.status === "completed" && (
                  <a
                    className="text-xs font-semibold underline underline-offset-4"
                    href={`/api/v1/recordings/${r.id}/file`}
                    target="_blank"
                    rel="noreferrer"
                  >
                    Download
                  </a>
                )}
              </li>
            ))}
          </ul>
        </section>
      </div>

      <div className="grid gap-5 lg:grid-cols-2">
        <section className="rounded-2xl border border-border/60 bg-card p-5">
          <h2 className="flex items-center gap-2 text-sm font-semibold uppercase tracking-wide text-muted-foreground">
            <Radio className="size-4" /> Waiting room
            {waiting.length > 0 && (
              <span className="rounded-full bg-warning/20 px-2 py-0.5 text-xs text-warning">
                {waiting.length}
              </span>
            )}
          </h2>
          {waiting.length === 0 && (
            <p className="mt-3 text-sm text-muted-foreground">Nobody is waiting.</p>
          )}
          <ul className="mt-3 space-y-2">
            {waiting.map((p) => (
              <li
                key={p.id}
                className="flex items-center gap-2 rounded-lg border border-border/50 px-3 py-2"
              >
                <span className="text-sm font-medium">{p.display_name}</span>
                <div className="ml-auto flex gap-1">
                  <Button size="sm" variant="ghost" onClick={() => moderate(p.id, "admit")}>
                    <UserCheck className="mr-1 size-3.5" /> Admit
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => moderate(p.id, "deny")}>
                    <UserX className="mr-1 size-3.5" /> Deny
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        </section>

        <section className="rounded-2xl border border-border/60 bg-card p-5">
          <h2 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">
            In the room
          </h2>
          {admitted.length === 0 && (
            <p className="mt-3 text-sm text-muted-foreground">No one has joined yet.</p>
          )}
          <ul className="mt-3 space-y-2">
            {admitted.map((p) => (
              <li
                key={p.id}
                className="flex items-center gap-2 rounded-lg border border-border/50 px-3 py-2"
              >
                <span className="text-sm font-medium">{p.display_name}</span>
                <span className="rounded bg-secondary px-1.5 py-0.5 text-[10px] font-semibold uppercase text-muted-foreground">
                  {p.role}
                </span>
                <div className="ml-auto flex gap-1">
                  <Button size="sm" variant="ghost" onClick={() => moderate(p.id, "draw")}>
                    {p.can_draw ? "Revoke draw" : "Allow draw"}
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => moderate(p.id, "remove")}>
                    Remove
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        </section>
      </div>

      <p className="text-sm text-muted-foreground">
        Need the student view?{" "}
        <Link
          to="/lobby/$id"
          params={{ id }}
          className="font-semibold text-foreground underline underline-offset-4"
        >
          Open the pre-join lobby
        </Link>
      </p>
    </div>
  );
}
