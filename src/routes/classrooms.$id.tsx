import { NotificationBadge } from "@/components/app/NotificationBadge";
import { PrivateNotes } from "@/components/app/PrivateNotes";
import { ClassroomAssignments } from "@/components/app/ClassroomAssignments";
import { ClassroomAttendance } from "@/components/app/AttendanceReport";
import { ClassroomResourceRow } from "@/components/app/ClassroomResources";
import { MobileActions } from "@/components/app/MobileActions";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { createFileRoute, Link, useRouterState } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeft,
  ClipboardCheck,
  ClipboardList,
  Copy,
  FolderOpen,
  NotebookPen,
  MoreHorizontal,
  Pencil,
  Plus,
  Users,
  Video,
} from "lucide-react";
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
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { api, formatWhen, type Klass } from "@/lib/api";
import { useSession } from "@/lib/session";
import { useStudentSchoolForContent } from "@/lib/student-school";
import { openLobbyInTab, openSessionTab } from "@/lib/session-tab";

const classroomSections = [
  { id: "sessions", label: "Live sessions", icon: Video, management: false },
  { id: "attendance", label: "Attendance", icon: ClipboardCheck, management: true },
  { id: "assignments", label: "Assignments", icon: ClipboardList, management: false },
  { id: "notes", label: "My notes", icon: NotebookPen, management: false },
  { id: "resources", label: "Resources", icon: FolderOpen, management: false },
  { id: "members", label: "Members and requests", icon: Users, management: true },
] as const;

type ClassroomSection = (typeof classroomSections)[number]["id"];

export const Route = createFileRoute("/classrooms/$id")({
  validateSearch: (search: Record<string, unknown>): { section?: ClassroomSection } => {
    const section = classroomSections.find((item) => item.id === search["section"])?.id;
    return section ? { section } : {};
  },
  head: () => ({ meta: [{ title: "Classroom — Klaslane" }] }),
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
  const { section: requestedSection } = Route.useSearch();
  const hash = useRouterState({ select: (state) => state.location.hash });
  const cache = useQueryClient();
  const { user } = useSession();
  const detail = useQuery({
    queryKey: ["classroom", id, user?.id],
    queryFn: () => api.classroom(id),
    refetchInterval: 8000,
    retry: false,
  });
  useStudentSchoolForContent(detail.data?.classroom.school_id);
  const [dialog, setDialog] = useState<"session" | "resource" | "edit" | "edit-session" | null>(
    null,
  );
  const [resourceKind, setResourceKind] = useState<"link" | "file" | "text">("link");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [pendingDecision, setPendingDecision] = useState<string | null>(null);
  const [editingSession, setEditingSession] = useState<Klass | null>(null);
  const [pendingSession, setPendingSession] = useState<string | null>(null);

  async function restartSession(session: Klass) {
    if (pendingSession) return;
    let tab: Window | undefined;
    try {
      tab = openSessionTab();
      setPendingSession(session.id);
      const next = await api.restartSession(session.id);
      void detail.refetch();
      openLobbyInTab(tab, next.id);
    } catch (err) {
      tab?.close();
      toast.error(err instanceof Error ? err.message : "Could not restart the session.");
    } finally {
      setPendingSession(null);
    }
  }

  async function deleteSession(session: Klass) {
    if (
      pendingSession ||
      !window.confirm(`Delete “${session.title}” and its recordings and attendance records?`)
    )
      return;
    setPendingSession(session.id);
    try {
      await api.deleteClass(session.id);
      await detail.refetch();
      toast.success("Session deleted");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not delete the session.");
    } finally {
      setPendingSession(null);
    }
  }

  function openDialog(next: "session" | "resource" | "edit") {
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
      if (dialog === "edit") {
        const classroom = await api.updateClassroom(id, {
          title: String(form.get("title") ?? "").trim(),
          subject: String(form.get("subject") ?? "").trim(),
          description: String(form.get("description") ?? "").trim(),
        });
        await cache.cancelQueries({ queryKey: ["classroom", id] });
        cache.setQueryData<typeof detail.data>(["classroom", id, user?.id], (current) =>
          current ? { ...current, classroom } : current,
        );
        void cache.invalidateQueries({ queryKey: ["classrooms"] });
        void detail.refetch();
        toast.success("Classroom updated");
      } else if (dialog === "edit-session" && editingSession) {
        const start = String(form.get("start") ?? "");
        await api.updateClass(editingSession.id, {
          title: String(form.get("title") ?? "").trim(),
          subject: String(form.get("subject") ?? "").trim(),
          description: String(form.get("description") ?? "").trim(),
          duration_min: Number(form.get("duration")),
          allow_guests: form.has("allow_guests"),
          ...(start && start !== localDateTime(editingSession.start_at)
            ? { start_at: new Date(start).toISOString() }
            : {}),
        });
        await detail.refetch();
        toast.success("Session updated");
      } else if (dialog === "session") {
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
      search={{ view: "classrooms" }}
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
  const pendingRequests = manages ? members.filter((member) => member.status === "pending").length : 0;
  const canStartSessions = manages && !classroom.requires_school;

  const sections = classroomSections.filter((section) => manages || !section.management);
  const desiredSection =
    requestedSection ??
    (hash.replace(/^#/, "").startsWith("assignment-") ? "assignments" : "sessions");
  const activeSection = sections.some((section) => section.id === desiredSection)
    ? desiredSection
    : "sessions";

  return (
    <div className="space-y-5">
      {back}
      <div className="grid items-start gap-5 lg:grid-cols-[11.5rem_minmax(0,1fr)] xl:gap-7">
        <nav
          aria-label="Classroom sections"
          className="min-w-0 rounded-xl border bg-card p-2 lg:sticky lg:top-6"
        >
          <ul className="grid grid-cols-2 gap-1 sm:flex sm:flex-wrap lg:flex-col">
            {sections.map(({ id: section, label, icon: Icon }) => (
              <li key={section}>
                <Link
                  to="/classrooms/$id"
                  params={{ id }}
                  search={{ section }}
                  aria-current={activeSection === section ? "page" : undefined}
                  aria-label={section === "members" && pendingRequests ? `${label}, ${pendingRequests} pending` : undefined}
                  className={`flex h-full min-h-11 items-center gap-2 rounded-lg px-2 py-2 text-sm leading-snug font-medium transition-colors sm:px-3 lg:min-h-9 ${activeSection === section ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:bg-muted hover:text-foreground"}`}
                >
                  <Icon className="size-4 shrink-0" aria-hidden="true" />
                  {label}
                  {section === "members" && <NotificationBadge count={pendingRequests} className="ml-auto" />}
                </Link>
              </li>
            ))}
          </ul>
        </nav>
        <div className="min-w-0 space-y-5">
          <header className="space-y-4">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div className="min-w-0">
                <p className="text-sm text-muted-foreground wrap-anywhere">
                  {classroom.subject} · {classroom.teacher}
                </p>
                <h1 className="mt-1 text-3xl leading-tight font-bold tracking-[-0.045em] wrap-anywhere sm:text-[2.65rem]">
                  {classroom.title}
                </h1>
                {classroom.description && (
                  <p className="mt-3 max-w-2xl text-muted-foreground wrap-anywhere">{classroom.description}</p>
                )}
              </div>
              {classroom.can_edit && (
                <Button type="button" variant="outline" onClick={() => openDialog("edit")}>
                  <Pencil /> Edit classroom
                </Button>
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
          {activeSection === "attendance" && (
            <ClassroomAttendance
              key={id}
              classroomId={id}
              liveSessions={sessions.filter((session) => session.status === "live")}
            />
          )}
          {activeSection === "assignments" && <ClassroomAssignments room={id} />}
          {activeSection === "notes" && user && (
            <section className="space-y-3 rounded-xl border bg-card p-4">
              <h2 className="text-lg font-bold tracking-tight">My notes</h2>
              <PrivateNotes
                key={`${user.id}:${id}`}
                classroomId={id}
                classId={id}
                userId={user.id}
              />
            </section>
          )}

          {activeSection === "sessions" && (
            <section
              aria-labelledby="sessions-heading"
              className="overflow-hidden rounded-xl border bg-card"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-3 sm:px-5">
                <h2 id="sessions-heading" className="text-lg font-bold tracking-tight">
                  Live sessions
                </h2>
                {canStartSessions && (
                  <Button type="button" onClick={() => openDialog("session")}>
                    <Video /> Start a session
                  </Button>
                )}
              </div>
              {manages && classroom.requires_school && (
                <p className="border-b px-4 py-3 text-sm text-muted-foreground sm:px-5">
                  Ask a platform administrator to assign this classroom to a school before starting sessions.
                </p>
              )}
              {sessions.length === 0 ? (
                <p className="p-5 text-sm text-muted-foreground">There are no sessions yet.</p>
              ) : (
                <ul className="divide-y">
                  {sessions.map((session) => {
                    const canJoin =
                      session.status === "live" || (canStartSessions && session.status === "scheduled");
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
                        <StatusPill
                          status={session.status}
                          {...(session.status === "live" ? { tone: "danger" } : {})}
                        />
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
                        {session.status === "ended" && (
                          <Button size="sm" variant="outline" asChild>
                            <Link to="/classes/$id" params={{ id: session.id }}>
                              View recap
                            </Link>
                          </Button>
                        )}
                        {manages && (
                          <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                              <Button
                                variant="outline"
                                size="icon"
                                className="size-9 shrink-0"
                                aria-label={`Actions for ${session.title}`}
                                disabled={pendingSession !== null}
                              >
                                <MoreHorizontal aria-hidden="true" />
                              </Button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="end">
                              {session.status === "ended" && canStartSessions && (
                                <DropdownMenuItem onSelect={() => void restartSession(session)}>
                                  Restart session
                                </DropdownMenuItem>
                              )}
                              <DropdownMenuItem
                                onSelect={() => {
                                  setError("");
                                  setEditingSession(session);
                                  setDialog("edit-session");
                                }}
                              >
                                Edit session
                              </DropdownMenuItem>
                              {session.status !== "ended" && (
                                <DropdownMenuItem asChild>
                                  <Link to="/classes/$id" params={{ id: session.id }}>
                                    Manage session
                                  </Link>
                                </DropdownMenuItem>
                              )}
                              <DropdownMenuItem
                                className="text-destructive"
                                disabled={session.status === "live"}
                                onSelect={() => void deleteSession(session)}
                              >
                                {session.status === "live"
                                  ? "End session before deleting"
                                  : "Delete session"}
                              </DropdownMenuItem>
                            </DropdownMenuContent>
                          </DropdownMenu>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>
          )}

          {activeSection === "resources" && (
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
                <p className="p-5 text-sm text-muted-foreground">
                  There are no shared resources yet.
                </p>
              ) : (
                <ul className="divide-y">
                  {resources.map((resource) => (
                    <ClassroomResourceRow key={resource.id} classroomId={id} resource={resource} userId={user?.id} />
                  ))}
                </ul>
              )}
            </section>
          )}

          {activeSection === "members" && manages && (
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
                        <p className="text-xs text-muted-foreground wrap-anywhere">
                          {member.email}
                        </p>
                      </div>
                      <StatusPill status={member.status} />
                      {member.status !== "approved" && (
                        <MobileActions label={`Actions for ${member.name}`}>
                          <DropdownMenuItem
                            disabled={Boolean(pendingDecision)}
                            onSelect={() => void decide(member.user_id, "approved")}
                          >
                            Approve
                          </DropdownMenuItem>
                          {member.status === "pending" && (
                            <DropdownMenuItem
                              disabled={Boolean(pendingDecision)}
                              onSelect={() => void decide(member.user_id, "declined")}
                            >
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
        </div>
      </div>

      <Dialog
        open={dialog !== null}
        onOpenChange={(open) => {
          if (!open && !busy) setDialog(null);
        }}
      >
        {dialog && (
          <DialogContent className="max-h-[90dvh] overflow-y-auto">
            <DialogHeader>
              <DialogTitle>
                {dialog === "edit"
                  ? "Edit classroom"
                  : dialog === "session"
                    ? "New live session"
                    : dialog === "edit-session"
                      ? "Edit session"
                      : "Share a resource"}
              </DialogTitle>
              <DialogDescription>
                {dialog === "edit"
                  ? "Update the classroom name, subject, and description."
                  : dialog === "session"
                    ? "Approved classroom members can join once the session starts."
                    : dialog === "edit-session"
                      ? "Update the details for this classroom session."
                      : "Approved classroom members can access shared resources anytime."}
              </DialogDescription>
            </DialogHeader>
            <form onSubmit={(event) => void submit(event)} className="grid gap-4">
              <div className="space-y-2">
                <Label htmlFor="item-title">{dialog === "edit" ? "Classroom name" : "Title"}</Label>
                <Input
                  id="item-title"
                  name="title"
                  required={dialog !== "session"}
                  defaultValue={
                    dialog === "edit"
                      ? classroom.title
                      : dialog === "edit-session"
                        ? editingSession?.title
                        : undefined
                  }
                  minLength={3}
                  maxLength={200}
                  placeholder={dialog === "session" ? classroom.title : undefined}
                />
              </div>
              {dialog === "edit" ? (
                <>
                  <div className="space-y-2">
                    <Label htmlFor="classroom-subject">Subject</Label>
                    <Input
                      id="classroom-subject"
                      name="subject"
                      maxLength={120}
                      defaultValue={classroom.subject}
                    />
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="classroom-description">Description</Label>
                    <Textarea
                      id="classroom-description"
                      name="description"
                      maxLength={4000}
                      defaultValue={classroom.description}
                    />
                  </div>
                </>
              ) : dialog === "session" || dialog === "edit-session" ? (
                <>
                  {dialog === "edit-session" && (
                    <>
                      <div className="space-y-2">
                        <Label htmlFor="session-subject">Subject</Label>
                        <Input
                          id="session-subject"
                          name="subject"
                          maxLength={120}
                          defaultValue={editingSession?.subject}
                        />
                      </div>
                      <div className="space-y-2">
                        <Label htmlFor="session-description">Description</Label>
                        <Textarea
                          id="session-description"
                          name="description"
                          maxLength={4000}
                          defaultValue={editingSession?.description}
                        />
                      </div>
                    </>
                  )}
                  {(dialog === "session" || editingSession?.status === "scheduled") && (
                    <div className="space-y-2">
                      <Label htmlFor="session-start">
                        {dialog === "session" ? "Schedule for later" : "Start date and time"}
                      </Label>
                      <Input
                        id="session-start"
                        name="start"
                        type="datetime-local"
                        defaultValue={
                          dialog === "edit-session" && editingSession
                            ? localDateTime(editingSession.start_at)
                            : undefined
                        }
                        required={dialog === "edit-session"}
                      />
                      {dialog === "session" && (
                        <p className="text-xs text-muted-foreground">Leave blank to start now.</p>
                      )}
                    </div>
                  )}
                  <div className="space-y-2">
                    <Label htmlFor="session-duration">Duration in minutes</Label>
                    <Input
                      id="session-duration"
                      name="duration"
                      type="number"
                      min={5}
                      max={480}
                      defaultValue={dialog === "edit-session" ? editingSession?.duration_min : 60}
                      required
                    />
                  </div>
                  <label className="flex items-start gap-2.5 rounded-lg border bg-muted p-3 text-sm">
                    <input
                      type="checkbox"
                      name="allow_guests"
                      defaultChecked={dialog === "edit-session" && editingSession?.allow_guests}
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
                      onChange={(event) => setResourceKind(event.target.value as typeof resourceKind)}
                    >
                      <option value="link">Web link</option>
                      <option value="file">Upload file</option>
                      <option value="text">Text snippet</option>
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
                  ) : resourceKind === "file" ? (
                    <div className="space-y-2">
                      <Label htmlFor="resource-file">File</Label>
                      <Input id="resource-file" name="file" type="file" required />
                    </div>
                  ) : (
                    <div className="space-y-2">
                      <Label htmlFor="resource-text">Text to share</Label>
                      <Textarea
                        id="resource-text"
                        name="text_content"
                        className="min-h-52 resize-y font-mono leading-relaxed"
                        placeholder="Paste your text here…"
                        aria-describedby="resource-text-help"
                        maxLength={100_000}
                        required
                      />
                      <p id="resource-text-help" className="text-xs text-muted-foreground">
                        Up to 100,000 characters. Members can copy it or download a .txt file.
                      </p>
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
                {busy
                  ? "Saving…"
                  : dialog === "edit" || dialog === "edit-session"
                    ? "Save changes"
                    : dialog === "session"
                      ? "Create session"
                      : "Share resource"}
              </Button>
            </form>
          </DialogContent>
        )}
      </Dialog>
    </div>
  );
}

function localDateTime(timestamp: string) {
  const date = new Date(timestamp);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}
