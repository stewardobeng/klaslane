import { PrivateNotes } from "@/components/app/PrivateNotes";
import { useSession } from "@/lib/session";
import { useSchoolWorkspaceForContent } from "@/lib/school-workspace";
import { openLobbyInTab, openSessionTab } from "@/lib/session-tab";
import { RecordingTranscription } from "@/components/app/RecordingTranscription";
import { LessonRecap } from "@/components/app/LessonRecap";
import { MobileActions } from "@/components/app/MobileActions";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useCallback, useEffect, useRef, useState } from "react";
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
  Trash2,
  Video,
} from "lucide-react";
import { AppShell, RequireUser, StatusPill } from "@/components/app/AppShell";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import {
  api,
  ApiError,
  formatBytes,
  hasRecordingMedia,
  formatWhen,
  type Klass,
  type Participant,
  type Recording,
} from "@/lib/api";

export const Route = createFileRoute("/classes/$id")({
  head: () => ({ meta: [{ title: "Class — Klaslane" }] }),
  component: () => {
    const { id } = Route.useParams();
    return (
      <RequireUser>
        <AppShell active={null}>
          <ClassDetail key={id} />
        </AppShell>
      </RequireUser>
    );
  },
});

function ClassDetail() {
  const { id } = Route.useParams();
  const { user } = useSession();
  const [restarting, setRestarting] = useState(false);
  async function restart() {
    const tab = openSessionTab();
    setRestarting(true);
    try {
      const meeting = await api.restartSession(id);
      openLobbyInTab(tab, meeting.id);
    } catch (error) {
      tab?.close();
      toast.error(error instanceof Error ? error.message : "Could not restart this meeting");
    } finally {
      setRestarting(false);
    }
  }
  const [klass, setKlass] = useState<Klass | null>(null);
  useSchoolWorkspaceForContent(klass?.school_id);
  const [people, setPeople] = useState<Participant[]>([]);
  const [recordings, setRecordings] = useState<Recording[]>([]);
  const [deletingRecording, setDeletingRecording] = useState<string | null>(null);
  const [error, setError] = useState<{ message: string; denied: boolean; signedOut: boolean } | null>(null);
  const loadRevision = useRef(0);

  const load = useCallback(async () => {
    const revision = ++loadRevision.current;
    try {
      const [k, p, r] = await Promise.all([
        api.klass(id),
        api.participants(id),
        api.recordings(id),
      ]);
      if (revision !== loadRevision.current) return;
      setKlass(k);
      setPeople(p);
      setRecordings(r);
      setError(null);
    } catch (err) {
      if (revision !== loadRevision.current) return;
      const status = err instanceof ApiError ? err.status : undefined;
      setError({
        denied: status === 403 || status === 404,
        signedOut: status === 401,
        message: status === 401
          ? "Sign in again to open this session."
          : status === 403 || status === 404
            ? (err as ApiError).message
            : "Could not load this session. Try again shortly.",
      });
    }
  }, [id]);

  useEffect(() => {
    void load();
    const t = window.setInterval(load, 15000);
    return () => {
      window.clearInterval(t);
      loadRevision.current++;
    };
  }, [load]);

  async function deleteRecording(recording: Recording) {
    if (deletingRecording || !window.confirm("Permanently delete this recording?")) return;
    setDeletingRecording(recording.id);
    try {
      await api.deleteRecording(recording.id);
      setRecordings((current) => current.filter(({ id }) => id !== recording.id));
      toast.success("Recording deleted");
      void load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not delete the recording");
    } finally {
      setDeletingRecording(null);
    }
  }

  async function invite() {
    try {
      const res = await api.invite(id);
      await navigator.clipboard.writeText(res.join_url);
      toast.success("Invite link copied", { description: "Share it with your guests." });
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

  if (error && (error.denied || error.signedOut || !klass))
    return (
      <div
        role="alert"
        className="rounded-lg bg-destructive px-4 py-3 text-sm font-medium text-destructive-foreground"
      >
        <p>{error.message}</p>
        {error.signedOut ? (
          <Link to="/login" className="mt-2 inline-block underline">Sign in</Link>
        ) : !error.denied && (
          <button type="button" className="mt-2 underline" onClick={() => void load()}>Try again</button>
        )}
      </div>
    );
  if (!klass) return <Skeleton className="h-64 rounded-2xl" />;

  const waiting = people.filter((p) => p.status === "waiting");
  const admitted = people.filter((p) => p.status === "admitted");
  const recap = Boolean(klass.classroom_id && klass.status === "ended");

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start gap-3">
        <div className="min-w-0">
          {klass.classroom_id && (
            <Link
              to="/classrooms/$id"
              params={{ id: klass.classroom_id }}
              className="mb-2 inline-block text-sm font-medium text-primary hover:underline"
            >
              Back to classroom
            </Link>
          )}
          <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground wrap-anywhere">
            {klass.subject}
          </p>
          <h1 className="mt-1 text-3xl font-bold tracking-tight wrap-anywhere">{klass.title}</h1>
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
          {klass.is_host &&
            (!klass.classroom_id || klass.allow_guests) &&
            (klass.status === "scheduled" || klass.status === "live") && (
              <Button variant="outline" onClick={invite}>
                <Copy className="mr-2 size-4" /> Copy guest link
              </Button>
            )}
          {klass.is_host && klass.is_meeting && klass.status === "ended" && user?.role !== "student" && (
            <Button disabled={restarting} onClick={() => void restart()}>Restart meeting</Button>
          )}
          {(klass.status === "live" || (klass.is_host && klass.status === "scheduled")) && (
            <Button asChild>
              <Link to="/lobby/$id" params={{ id }} target="_blank" rel="noopener">
                <Video className="mr-2 size-4" />{" "}
                {klass.status === "live" ? "Join session" : "Start session"}
              </Link>
            </Button>
          )}
        </div>
      </div>

      <div className="grid gap-5 lg:grid-cols-3">
        <section className={`rounded-2xl border bg-card p-5 ${recap ? "lg:col-span-3" : "lg:col-span-2"}`}>
          <h2 className="text-lg font-bold tracking-tight">About this class</h2>
          <p className="mt-2 text-sm leading-relaxed wrap-anywhere">
            {klass.description || "No description provided."}
          </p>
          <dl className="mt-5 grid gap-4 sm:grid-cols-3">
            <div>
              <dt className="text-xs uppercase tracking-wide text-muted-foreground">
                {klass.classroom_id ? "Access" : "Join code"}
              </dt>
              <dd className="mt-1 text-sm font-semibold">
                {klass.classroom_id ? (
                  klass.allow_guests ? (
                    "Members and invited guests"
                  ) : (
                    "Classroom members"
                  )
                ) : (
                  <span className="font-mono">{klass.join_code}</span>
                )}
              </dd>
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
          {klass.is_host && klass.status !== "ended" && (
            <div className="mt-6 flex flex-wrap gap-2 border-t pt-4">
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

        <section className={`rounded-2xl border bg-card p-5 ${recap ? "lg:col-span-2" : ""}`}>
          <h2 className="text-lg font-bold tracking-tight">Recordings</h2>
          {recordings.length === 0 && (
            <p className="mt-3 text-sm text-muted-foreground">
              No recordings yet. Start one from inside the room.
            </p>
          )}
          <ul className="mt-3 space-y-2">
            {recordings.map((r) => (
              <li
                key={r.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2 text-sm"
              >
                <div>
                  <StatusPill status={r.status} { ...(r.status === "processing" && hasRecordingMedia(r) ? { label: "Optimizing" } : {}) } />
                  <p className="text-xs text-muted-foreground">
                    {formatWhen(r.started_at)} · {formatBytes(r.size_bytes)}
                    {r.duration_sec ? ` · ${Math.round(r.duration_sec / 60)} min` : ""}
                  </p>
                </div>
                <div className="flex flex-wrap items-center justify-end gap-2">
                  {hasRecordingMedia(r) && (
                    <a
                      className="text-xs font-semibold underline underline-offset-4"
                      href={`/api/v1/recordings/${r.id}/file`}
                      target="_blank"
                      rel="noreferrer"
                    >
                      Download
                    </a>
                  )}
                  {klass.is_host && (r.status === "completed" || r.status === "failed") && (
                    <Button
                      type="button"
                      size="sm"
                      variant="destructive"
                      disabled={deletingRecording !== null}
                      onClick={() => void deleteRecording(r)}
                    >
                      <Trash2 aria-hidden="true" />
                      {deletingRecording === r.id ? "Deleting…" : "Delete"}
                    </Button>
                  )}
                </div>
                {hasRecordingMedia(r) && (
                  <RecordingTranscription
                    recordingId={r.id}
                    fileName={r.file_name}
                    canStart={klass.is_host && r.status === "completed"}
                    preloadPlayback={recap}
                  />
                )}
              </li>
            ))}
          </ul>
        </section>
        {recap && klass.classroom_id && (
          <LessonRecap classId={id} classroomId={klass.classroom_id} canManage={klass.is_host} />
        )}
      </div>

      {(klass.is_meeting || recap) && user && (
        <section className="rounded-2xl border bg-card p-5" id="my-notes">
          <h2 className="mb-3 text-lg font-bold tracking-tight">My notes</h2>
          <PrivateNotes key={`${user.id}:${id}`} classId={id} userId={user.id} />
        </section>
      )}

      {!recap && <div className="grid gap-5 lg:grid-cols-2">
        <section className="rounded-2xl border bg-card p-5">
          <h2 className="flex items-center gap-2 text-lg font-bold tracking-tight">
            <Radio className="size-4" /> Waiting room
            {waiting.length > 0 && (
              <span className="rounded-md bg-warning px-2 py-1 text-xs font-semibold text-white">
                {waiting.length}
              </span>
            )}
          </h2>
          {waiting.length === 0 && (
            <p className="mt-3 text-sm text-muted-foreground">Nobody is waiting.</p>
          )}
          <ul className="mt-3 space-y-2">
            {waiting.map((p) => (
              <li key={p.id} className="flex items-center gap-2 rounded-lg border px-3 py-2">
                <span className="min-w-0 flex-1 text-sm font-medium wrap-anywhere">{p.display_name}</span>
                <MobileActions label={`Actions for ${p.display_name}`}>
                  <DropdownMenuItem onSelect={() => void moderate(p.id, "admit")}>Admit</DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => void moderate(p.id, "deny")}>Deny</DropdownMenuItem>
                </MobileActions>
                <div className="ml-auto hidden gap-1 sm:flex">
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

        <section className="rounded-2xl border bg-card p-5">
          <h2 className="text-lg font-bold tracking-tight">In the room</h2>
          {admitted.length === 0 && (
            <p className="mt-3 text-sm text-muted-foreground">No one has joined yet.</p>
          )}
          <ul className="mt-3 space-y-2">
            {admitted.map((p) => (
              <li key={p.id} className="flex items-center gap-2 rounded-lg border px-3 py-2">
                <span className="min-w-0 flex-1 text-sm font-medium wrap-anywhere">{p.display_name}</span>
                <span className="rounded bg-secondary px-1.5 py-0.5 text-[10px] font-semibold uppercase text-muted-foreground">
                  {p.role}
                </span>
                <MobileActions label={`Actions for ${p.display_name}`}>
                  <DropdownMenuItem onSelect={() => void moderate(p.id, "draw")}>
                    {p.can_draw ? "Revoke draw" : "Allow draw"}
                  </DropdownMenuItem>
                  <DropdownMenuItem className="text-destructive" onSelect={() => void moderate(p.id, "remove")}>
                    Remove
                  </DropdownMenuItem>
                </MobileActions>
                <div className="ml-auto hidden gap-1 sm:flex">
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
      </div>}

      {!recap && <p className="text-sm text-muted-foreground">
        Need the student view?{" "}
        <Link
          to="/lobby/$id"
          params={{ id }}
          target="_blank"
          rel="noopener"
          className="font-semibold text-foreground underline underline-offset-4"
        >
          Open the pre-join lobby
        </Link>
      </p>}
    </div>
  );
}
