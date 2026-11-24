import { ClassroomAssignments } from "@/components/app/ClassroomAssignments";
import { ClassroomAttendance } from "@/components/app/AttendanceReport";
import { MobileActions } from "@/components/app/MobileActions";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, Copy, Download, ExternalLink, Plus, Video } from "lucide-react";
import { useState, type FormEvent } from "react";
import { toast } from "sonner";
import { AppShell, RequireUser, StatusPill } from "@/components/app/AppShell";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { api, API_BASE, formatBytes, formatWhen } from "@/lib/api";
import { useSession } from "@/lib/session";
import { openLobbyInTab, openSessionTab } from "@/lib/session-tab";

export const Route = createFileRoute("/classrooms/$id")({
  head: () => ({ meta: [{ title: "Classroom — Chalkline" }] }),
  component: () => (
    <RequireUser>
      <AppShell active="classrooms">
        <ClassroomPage />
      </AppShell>
    </RequireUser>
  ),
});

function ClassroomPage() {
  const { id } = Route.useParams();
  const { user } = useSession();
  const detail = useQuery({
    queryKey: ["classroom", id, user?.id],
    queryFn: () => api.classroom(id),
    refetchInterval: 8000,
    retry: false,
  });
  const [dialog, setDialog] = useState<"session" | "resource" | null>(null);
  const [resourceKind, setResourceKind] = useState<"link" | "file">("link");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [pendingDecision, setPendingDecision] = useState<string | null>(null);

  function openDialog(next: "session" | "resource") {
    setError("");
    setResourceKind("link");
    setDialog(next);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const form = new FormData(event.currentTarget);
    setError("");
    setBusy(true);
    let tab: Window | undefined;
    try {
      if (dialog === "session") {
        const title = String(form.get("title") ?? "").trim();
        const start = String(form.get("start") ?? "");
        if (!start) tab = openSessionTab();
        const session = await api.createSession(id, {
          ...(title ? { title } : {}),
          ...(start ? { start_at: new Date(start).toISOString() } : {}),
          duration_min: Number(form.get("duration")),
          allow_guests: form.has("allow_guests"),
        });
        void detail.refetch();
        if (tab) openLobbyInTab(tab, session.id);
        else toast.success("Session scheduled");
      } else if (dialog === "resource") {
        await api.shareResource(id, form);
        toast.success("Resource shared");
        void detail.refetch();
      }
      setDialog(null);
    } catch (err) {
      tab?.close();
      setError(err instanceof Error ? err.message : "Could not save.");
    } finally {
      setBusy(false);
    }
  }

  async function decide(member: string, status: "approved" | "declined") {
    if (pendingDecision) return;
    setPendingDecision(member);
    try {
      await api.decideEnrollment(id, member, status);
      await detail.refetch();
      toast.success(status === "approved" ? "Member approved" : "Request declined");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not update membership.");
    } finally {
      setPendingDecision(null);
    }
  }

  async function copyEnrollmentCode(code: string) {
    try {
      await navigator.clipboard.writeText(code);
      toast.success("Enrollment code copied");
    } catch {
      toast.error("Could not copy the enrollment code.");
    }
  }

  const back = (
    <Link
      to="/dashboard"
      className="inline-flex items-center gap-1.5 text-sm font-medium text-primary hover:underline"
    >
      <ArrowLeft className="size-4" /> Your classrooms
    </Link>
  );
  if (detail.isPending)
    return (
      <p role="status" className="text-muted-foreground">
        Loading classroom…
      </p>
    );
  if (detail.isError || !detail.data) {
    return (
      <div className="space-y-4">
        {back}
        <p role="alert" className="text-destructive">
          {detail.error?.message ?? "Classroom unavailable"}
        </p>
      </div>
    );
  }
  const { classroom, sessions, resources, members } = detail.data;
  const manages = classroom.membership === "host";

  return (
    <div className="space-y-8">
      <header className="space-y-4">
        {back}
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0">
            <p className="text-sm text-muted-foreground">
              {classroom.subject} · {classroom.teacher}
            </p>
            <h1 className="mt-1 text-3xl leading-tight font-bold tracking-[-0.045em] wrap-anywhere sm:text-[2.65rem]">
              {classroom.title}
            </h1>
            {classroom.description && (
              <p className="mt-3 max-w-2xl text-muted-foreground">{classroom.description}</p>
            )}
          </div>
          {manages && (
            <div className="flex flex-wrap gap-2">
              <Button asChild variant="outline"><a href={`/api/v1/classrooms/${id}/attendance.csv`}>Download attendance</a></Button>
              <Button type="button" onClick={() => openDialog("session")}>
                <Video /> Start a session
              </Button>
            </div>
          )}
        </div>
        {manages && classroom.enrollment_code && (
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-xl border bg-card px-4 py-3 text-sm">
            <span className="font-semibold">Enrollment code</span>
            <span className="rounded-md bg-status-neutral px-2.5 py-1.5 font-mono tracking-wider text-white">
              {classroom.enrollment_code}
            </span>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => void copyEnrollmentCode(classroom.enrollment_code ?? "")}
            >
              <Copy /> Copy code
            </Button>
          </div>
        )}
      </header>
      {manages && <ClassroomAttendance classroomId={id} />}
      {(manages || classroom.membership === "approved") && <ClassroomAssignments room={id} />}

      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
        <section
          aria-labelledby="sessions-heading"
          className="overflow-hidden rounded-xl border bg-card"
        >
          <div className="border-b px-4 py-3 sm:px-5">
            <h2 id="sessions-heading" className="text-lg font-bold tracking-tight">
              Live sessions
            </h2>
          </div>
          {sessions.length === 0 ? (
            <p className="p-5 text-sm text-muted-foreground">There are no sessions yet.</p>
          ) : (
            <ul className="divide-y">
              {sessions.map((session) => {
                const canJoin =
                  session.status === "live" || (manages && session.status === "scheduled");
                return (
                  <li
                    key={session.id}
                    className="flex flex-wrap items-center gap-3 px-4 py-3 sm:px-5"
                  >
                    <div className="min-w-0 flex-1">
                      <p className="font-semibold wrap-anywhere">{session.title}</p>
                      <p className="mt-0.5 text-xs text-muted-foreground">
                        {formatWhen(session.start_at)}
                      </p>
                    </div>
                    <StatusPill status={session.status} {...(session.status === "live" ? { tone: "danger" } : {})} />
                    {canJoin && (
                      <Button size="sm" asChild>
                        <Link
                          to="/lobby/$id"
                          params={{ id: session.id }}
                          target="_blank"
                          rel="noopener"
                        >
                          {session.status === "scheduled" ? "Start session" : "Join session"}
                        </Link>
                      </Button>
                    )}
                    {(manages || session.status === "ended") && (
                      <>
                        <Button variant="outline" size="sm" className="hidden sm:inline-flex" asChild>
                          <Link to="/classes/$id" params={{ id: session.id }}>
                            {session.status === "ended" ? "View recap" : "Manage"}
                          </Link>
                        </Button>
                        <MobileActions label={`Actions for ${session.title}`}>
                          <DropdownMenuItem asChild>
                            <Link to="/classes/$id" params={{ id: session.id }}>
                              {session.status === "ended" ? "View recap" : "Manage session"}
                            </Link>
                          </DropdownMenuItem>
                        </MobileActions>
                      </>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        <section
          aria-labelledby="resources-heading"
          className="overflow-hidden rounded-xl border bg-card"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-3 sm:px-5">
            <h2 id="resources-heading" className="text-lg font-bold tracking-tight">
              Classroom resources
            </h2>
            {manages && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => openDialog("resource")}
              >
                <Plus /> Add resource
              </Button>
            )}
          </div>
          {resources.length === 0 ? (
            <p className="p-5 text-sm text-muted-foreground">There are no shared resources yet.</p>
          ) : (
            <ul className="divide-y">
              {resources.map((resource) => (
                <li key={resource.id} className="flex items-center gap-3 px-4 py-3 sm:px-5">
                  <div className="min-w-0 flex-1">
                    <p className="font-semibold wrap-anywhere">{resource.title}</p>
                    {resource.file_name && (
                      <p className="truncate text-xs text-muted-foreground">
                        {resource.file_name} · {formatBytes(resource.size_bytes)}
                      </p>
                    )}
                  </div>
                  <Button variant="ghost" size="sm" asChild>
                    {resource.url ? (
                      <a
                        href={resource.url}
                        target="_blank"
                        rel="noreferrer"
                        aria-label={`Open ${resource.title}`}
                      >
                        <ExternalLink /> Open
                      </a>
                    ) : (
                      <a
                        href={`${API_BASE}/classrooms/${id}/resources/${resource.id}/file`}
                        aria-label={`Download ${resource.title}`}
                      >
                        <Download /> Download
                      </a>
                    )}
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      {manages && (
        <section
          aria-labelledby="members-heading"
          className="overflow-hidden rounded-xl border bg-card"
        >
          <div className="border-b px-4 py-3 sm:px-5">
            <h2 id="members-heading" className="text-lg font-bold tracking-tight">
              Members and requests
            </h2>
          </div>
          {members.length === 0 ? (
            <p className="p-5 text-sm text-muted-foreground">
              Share the enrollment code to receive membership requests.
            </p>
          ) : (
            <ul className="divide-y">
              {members.map((member) => (
                <li
                  key={member.user_id}
                  className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3 sm:px-5"
                >
                  <div className="min-w-0 flex-1">
                    <p className="font-semibold wrap-anywhere">{member.name}</p>
                    <p className="text-xs text-muted-foreground wrap-anywhere">{member.email}</p>
                  </div>
                  <StatusPill status={member.status} />
                  {member.status !== "approved" && (
                    <MobileActions label={`Actions for ${member.name}`}>
                      <DropdownMenuItem disabled={Boolean(pendingDecision)} onSelect={() => void decide(member.user_id, "approved")}>
                        Approve
                      </DropdownMenuItem>
                      {member.status === "pending" && (
                        <DropdownMenuItem disabled={Boolean(pendingDecision)} onSelect={() => void decide(member.user_id, "declined")}>
                          Decline
                        </DropdownMenuItem>
                      )}
                    </MobileActions>
                  )}
                  {member.status === "pending" && (
                    <Button
                      size="sm"
                      type="button"
                      variant="outline"
                      className="hidden sm:inline-flex"
                      disabled={Boolean(pendingDecision)}
                      onClick={() => void decide(member.user_id, "declined")}
                    >
                      Decline
                    </Button>
                  )}
                  {member.status !== "approved" && (
                    <Button
                      size="sm"
                      type="button"
                      className="hidden sm:inline-flex"
                      disabled={Boolean(pendingDecision)}
                      onClick={() => void decide(member.user_id, "approved")}
                    >
                      Approve
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      <Dialog
        open={dialog !== null}
        onOpenChange={(open) => {
          if (!open && !busy) setDialog(null);
        }}
      >
        {dialog && (
          <DialogContent>
            <DialogHeader>
              <DialogTitle>
                {dialog === "session" ? "New live session" : "Share a resource"}
              </DialogTitle>
              <DialogDescription>
                {dialog === "session"
                  ? "Approved classroom members can join once the session starts."
                  : "Approved classroom members can access shared resources anytime."}
              </DialogDescription>
            </DialogHeader>
            <form onSubmit={(event) => void submit(event)} className="grid gap-4">
              <div className="space-y-2">
                <Label htmlFor="item-title">Title</Label>
                <Input
                  id="item-title"
                  name="title"
                  required={dialog === "resource"}
                  minLength={3}
                  maxLength={200}
                  placeholder={dialog === "session" ? classroom.title : undefined}
                />
              </div>
              {dialog === "session" ? (
                <>
                  <div className="space-y-2">
                    <Label htmlFor="session-start">Schedule for later</Label>
                    <Input
                      id="session-start"
                      name="start"
                      type="datetime-local"
                      aria-describedby="start-hint"
                    />
                    <p id="start-hint" className="text-xs text-muted-foreground">
                      Leave blank to start now.
                    </p>
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="session-duration">Duration in minutes</Label>
                    <Input
                      id="session-duration"
                      name="duration"
                      type="number"
                      min={5}
                      max={480}
                      defaultValue={60}
                      required
                    />
                  </div>
                  <label className="flex items-start gap-2.5 rounded-lg border bg-muted p-3 text-sm">
                    <input
                      type="checkbox"
                      name="allow_guests"
                      className="mt-0.5 size-4 accent-primary"
                    />
                    <span>
                      <span className="block font-medium">
                        Allow guests with an invitation link
                      </span>
                      <span className="text-xs text-muted-foreground">
                        Guest access applies to this live session only.
                      </span>
                    </span>
                  </label>
                </>
              ) : (
                <>
                  <div className="space-y-2">
                    <Label htmlFor="resource-kind">Resource type</Label>
                    <select
                      id="resource-kind"
                      className="h-9 w-full rounded-md border border-input bg-card px-3 text-sm"
                      value={resourceKind}
                      onChange={(event) =>
                        setResourceKind(event.target.value === "file" ? "file" : "link")
                      }
                    >
                      <option value="link">Web link</option>
                      <option value="file">Upload file</option>
                    </select>
                  </div>
                  {resourceKind === "link" ? (
                    <div className="space-y-2">
                      <Label htmlFor="resource-link">Web link</Label>
                      <Input
                        id="resource-link"
                        type="url"
                        name="url"
                        required
                        placeholder="https://"
                      />
                    </div>
                  ) : (
                    <div className="space-y-2">
                      <Label htmlFor="resource-file">File</Label>
                      <Input id="resource-file" name="file" type="file" required />
                    </div>
                  )}
                </>
              )}
              {error && (
                <p role="alert" className="text-sm text-destructive">
                  {error}
                </p>
              )}
              <Button type="submit" disabled={busy}>
                {busy ? "Saving…" : dialog === "session" ? "Create session" : "Share resource"}
              </Button>
            </form>
          </DialogContent>
        )}
      </Dialog>
    </div>
  );
}
