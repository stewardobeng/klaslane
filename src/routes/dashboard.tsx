import { createFileRoute, Link, Navigate, useNavigate } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowRight, BookOpen, DoorOpen, Plus, Ticket, Trash2, Video } from "lucide-react";
import { useState, type FormEvent } from "react";
import { toast } from "sonner";
import {
  AppShell,
  RequireUser,
  StatusPill,
  type DashboardAction,
  type WorkspaceView,
} from "@/components/app/AppShell";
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
import { Textarea } from "@/components/ui/textarea";
import { api, formatWhen, type Classroom, type Klass } from "@/lib/api";
import { useSession } from "@/lib/session";
import { useSchoolWorkspace } from "@/lib/school-workspace";
import { SchoolWorkspaces } from "@/components/app/SchoolWorkspaces";
import { openLobbyInTab, openSessionTab } from "@/lib/session-tab";

export const Route = createFileRoute("/dashboard")({
  validateSearch: (
    search: Record<string, unknown>,
  ): { view?: Exclude<WorkspaceView, "overview">; action?: DashboardAction } => {
    const { view, action } = search;
    return {
      ...((view === "classrooms" || view === "meetings" || view === "schools") && { view }),
      ...((action === "classroom" || action === "enroll" || action === "meeting") && { action }),
    };
  },
  head: () => ({ meta: [{ title: "Dashboard — Klaslane" }] }),
  component: () => (
    <RequireUser>
      <Workspace />
    </RequireUser>
  ),
});

const dialogCopy = {
  classroom: {
    title: "Create a classroom",
    description: "Give students a place to find lessons and resources.",
    button: "Create classroom",
  },
  enroll: {
    title: "Join a classroom",
    description: "Enter the enrollment code from your teacher to request access.",
    button: "Request access",
  },
  meeting: {
    title: "Start a meeting",
    description: "Share the meeting code with anyone you want to invite.",
    button: "Continue to lobby",
  },
};

function Workspace() {
  const { user } = useSession();
  const { view = "overview", action: requestedAction } = Route.useSearch();
  const navigate = useNavigate();
  const cache = useQueryClient();
  const [selectedAction, setSelectedAction] = useState<DashboardAction | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [deleting, setDeleting] = useState<string | null>(null);
  const isStudent = user?.role === "student";
  const schoolWorkspace = useSchoolWorkspace();
  const schoolId = schoolWorkspace.activeSchool?.id;
  const schoolRequired = user?.role === "instructor";
  const showWorkspace = Boolean(user && (user.role === "admin" || schoolId));
  const standaloneMeetings = schoolRequired && view === "meetings";
  const sessionSchoolId = standaloneMeetings ? undefined : schoolId;
  const showSessions = standaloneMeetings || showWorkspace;
  const classrooms = useQuery({
    queryKey: ["classrooms", user?.id, schoolId],
    queryFn: () => api.classrooms(schoolId),
    enabled: showWorkspace,
    refetchInterval: 10000,
  });
  const sessions = useQuery({
    queryKey: ["workspace-sessions", user?.id, sessionSchoolId],
    queryFn: () => api.classes("mine", sessionSchoolId),
    enabled: showSessions,
  });
  const schools = useQuery({
    queryKey: ["schools", user?.id],
    queryFn: api.schools,
    enabled: Boolean(user && !isStudent),
  });
  const canTeach = user?.role === "instructor" || user?.role === "admin";
  const selected = selectedAction ?? requestedAction;
  const action = !canTeach && (selected === "classroom" || selected === "meeting") ? null : selected;
  const orderedClassrooms = [...(classrooms.data ?? [])].sort(
    (a, b) => Number(b.has_live_session) - Number(a.has_live_session),
  );
  const overviewLimit = Math.max(
    3,
    orderedClassrooms.filter((room) => room.has_live_session).length,
  );
  const visibleClassrooms =
    view === "overview" ? orderedClassrooms.slice(0, overviewLimit) : orderedClassrooms;
  const schoolSessions = sessions.data?.filter((session) => session.classroom_id && !session.is_meeting) ?? [];
  const meetings =
    sessions.data
      ?.filter((session) => session.is_meeting)
      .sort((a, b) => Number(b.status === "live") - Number(a.status === "live")) ?? [];
  const earlier =
    sessions.data?.filter((session) => !session.is_meeting && !session.classroom_id) ?? [];

  function open(next: DashboardAction) {
    setError("");
    setSelectedAction(next);
  }

  function closeAction() {
    setError("");
    setSelectedAction(null);
    if (requestedAction) {
      void navigate({
        to: "/dashboard",
        search: view === "overview" ? {} : { view },
        replace: true,
      });
    }
  }

  async function deleteEarlierSession(session: Klass) {
    if (deleting || !window.confirm(`Delete “${session.title}” and its session history?`)) return;
    setDeleting(session.id);
    try {
      await api.deleteClass(session.id);
      await sessions.refetch();
      toast.success("Session deleted");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not delete the session.");
    } finally {
      setDeleting(null);
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!action || busy) return;
    const form = new FormData(event.currentTarget);
    const field = (name: string) => String(form.get(name) ?? "").trim();
    setBusy(true);
    setError("");
    let tab: Window | undefined;
    try {
      if (action === "classroom") {
        const classroomSchoolId = schoolRequired ? schoolId : field("school");
        if (schoolRequired && !classroomSchoolId) return;
        const classroom = await api.createClassroom({
          title: field("title"),
          subject: field("subject"),
          description: field("description"),
          ...(classroomSchoolId && { school_id: classroomSchoolId }),
        });
        void cache.invalidateQueries({ queryKey: ["classrooms"] });
        await navigate({ to: "/classrooms/$id", params: { id: classroom.id } });
        return;
      } else if (action === "enroll") {
        const classroom = await api.enroll(field("code"));
        void cache.invalidateQueries({ queryKey: ["classrooms"] });
        if (classroom.membership === "approved" || classroom.membership === "host") {
          await navigate({ to: "/classrooms/$id", params: { id: classroom.id } });
          return;
        } else if (classroom.membership === "pending") {
          toast.success("Request sent to your teacher");
        } else {
          toast.message("Your teacher declined this request");
        }
      } else {
        tab = openSessionTab();
        const meeting = await api.createMeeting(field("title"));
        void cache.invalidateQueries({ queryKey: ["workspace-sessions"] });
        openLobbyInTab(tab, meeting.id);
      }
      closeAction();
    } catch (err) {
      tab?.close();
      setError(err instanceof Error ? err.message : "Could not finish this action.");
    } finally {
      setBusy(false);
    }
  }

  if (view === "schools" && isStudent) return <Navigate to="/dashboard" search={{}} replace />;
  if (view === "schools" && user) return (
    <AppShell active="schools"><SchoolWorkspaces user={user} options={schools} /></AppShell>
  );

  return (
    <AppShell active={view} onAction={open}>
      <header className="mb-8 flex flex-wrap items-end justify-between gap-x-6 gap-y-5 md:mb-9">
        <div className="min-w-0">
          <h1 className="text-3xl leading-tight font-bold tracking-[-0.045em] sm:text-[2.65rem]">
            {view === "overview"
              ? "Dashboard"
              : view === "classrooms"
                ? "Classrooms"
                : "Meeting rooms"}
          </h1>
          {view === "overview" && (
            <p className="mt-2 text-sm text-muted-foreground wrap-anywhere sm:text-base">
              Welcome back, {user?.name.split(/\s+/)[0]}.
            </p>
          )}
        </div>
        <div className="flex w-full flex-wrap gap-2.5 *:flex-auto empty:hidden sm:w-auto sm:*:flex-none">
          {view === "overview" && schoolRequired && schoolId && (
            <Button asChild variant="outline">
              <Link to="/dashboard" search={{ view: "schools" }}>School workspace</Link>
            </Button>
          )}
          {view === "classrooms" && (
            <Button
              type="button"
              variant="outline"

              onClick={() => open("enroll")}
            >
              <DoorOpen aria-hidden="true" /> Join a classroom
            </Button>
          )}
          {view === "meetings" && (
            <Button asChild variant="outline">
              <Link to="/join" search={{ sessionTab: true }} target="_blank" rel="noopener">
                <Ticket aria-hidden="true" /> Join by code
              </Link>
            </Button>
          )}
          {view !== "classrooms" && canTeach && (
            <Button
              type="button"
              variant={view === "overview" && canTeach ? "outline" : "default"}
              onClick={() => open("meeting")}
            >
              <Video aria-hidden="true" /> Start a meeting
            </Button>
          )}
          {view !== "meetings" && canTeach && (
            <Button type="button" onClick={() => open("classroom")}>
              <Plus aria-hidden="true" /> Create classroom
            </Button>
          )}
        </div>
      </header>

      <div className="space-y-9 md:space-y-10">
        {view !== "meetings" && (
          <section aria-labelledby="classrooms-heading">
            <div className="mb-4 flex items-center justify-between gap-3">
              <h2
                id="classrooms-heading"
                className={
                  view === "overview" ? "text-xl font-bold tracking-tight sm:text-2xl" : "sr-only"
                }
              >
                Your classrooms
              </h2>
              {view === "overview" && Boolean(classrooms.data?.length) && (
                <Link
                  to="/dashboard"
                  search={{ view: "classrooms" }}
                  className="flex shrink-0 items-center gap-1.5 text-sm font-semibold text-primary underline-offset-4 hover:underline"
                >
                  All classrooms <ArrowRight className="size-4" aria-hidden="true" />
                </Link>
              )}
            </div>
            {(schoolWorkspace.loading || (showWorkspace && classrooms.isPending)) && (
              <p role="status" className="text-sm text-muted-foreground">
                Loading classrooms…
              </p>
            )}
            {(isStudent || schoolRequired) && !schoolWorkspace.loading && !schoolId && (
              <p className="text-sm text-muted-foreground" role={schoolWorkspace.error ? "alert" : undefined}>
                {schoolWorkspace.error ? "Could not load your schools." : "You haven’t been added to a school yet."}
              </p>
            )}
            {classrooms.error && (
              <p role="alert" className="text-sm text-destructive">
                {classrooms.error.message}
              </p>
            )}
            {classrooms.data?.length === 0 && (
              <div className="rounded-xl border bg-card p-5 sm:p-6">
                <BookOpen className="mb-3 size-5 text-primary" aria-hidden="true" />
                <h3 className="font-semibold">No classrooms yet</h3>
                <p className="mt-1 text-sm text-muted-foreground">
                  {canTeach
                    ? "Create a classroom to share lessons and resources with your students."
                    : "Ask your teacher for an enrollment code to request access."}
                </p>
              </div>
            )}
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {visibleClassrooms.map((classroom) => (
                <ClassroomCard key={classroom.id} classroom={classroom} />
              ))}
            </div>
          </section>
        )}

        {schoolRequired && view === "overview" && schoolSessions.length > 0 && (
          <section aria-labelledby="school-sessions-heading">
            <h2 id="school-sessions-heading" className="mb-4 text-xl font-bold tracking-tight sm:text-2xl">
              Class sessions
            </h2>
            <SessionList sessions={schoolSessions.slice(0, 4)} />
          </section>
        )}

        {view !== "classrooms" && !(schoolRequired && view === "overview") && (
          <section aria-labelledby="meetings-heading">
            <div className="mb-4 flex items-center justify-between gap-3">
              <h2 id="meetings-heading" className="text-xl font-bold tracking-tight sm:text-2xl">
                {view === "overview" ? "Meeting rooms" : "Your meetings"}
              </h2>
              {view === "overview" && Boolean(meetings.length) && (
                <Link
                  to="/dashboard"
                  search={{ view: "meetings" }}
                  className="flex shrink-0 items-center gap-1.5 text-sm font-semibold text-primary underline-offset-4 hover:underline"
                >
                  All meetings <ArrowRight className="size-4" aria-hidden="true" />
                </Link>
              )}
            </div>
            {showSessions && sessions.isPending && (
              <p role="status" className="text-sm text-muted-foreground">
                Loading meetings…
              </p>
            )}
            {sessions.error && (
              <p role="alert" className="text-sm text-destructive">
                {sessions.error.message}
              </p>
            )}
            {(sessions.data || isStudent) && meetings.length === 0 && (
              <div className="rounded-xl border bg-card p-5 sm:p-6">
                <Video className="mb-3 size-5 text-primary" aria-hidden="true" />
                <h3 className="font-semibold">No meetings yet</h3>
                <p className="mt-1 text-sm text-muted-foreground">
                  {canTeach
                    ? "Start a meeting and share its code with the people you want to invite."
                    : "Join an existing meeting with its invite link or code."}
                </p>
              </div>
            )}
            <SessionList sessions={view === "overview" ? meetings.slice(0, 4) : meetings} />
          </section>
        )}

        {view !== "classrooms" && earlier.length > 0 && (
          <section aria-labelledby="earlier-heading">
            <h2 id="earlier-heading" className="mb-4 text-xl font-bold tracking-tight sm:text-2xl">
              Earlier sessions
            </h2>
            <SessionList sessions={earlier} deleting={deleting} onDelete={deleteEarlierSession} />
          </section>
        )}
      </div>

      <Dialog
        open={Boolean(action)}
        onOpenChange={(open) => {
          if (!open && !busy) closeAction();
        }}
      >
        {action && (
          <DialogContent className="max-h-[90dvh] w-[calc(100%-2rem)] overflow-y-auto rounded-xl bg-card text-foreground">
            <DialogHeader>
              <DialogTitle>{dialogCopy[action].title}</DialogTitle>
              <DialogDescription>{dialogCopy[action].description}</DialogDescription>
            </DialogHeader>
            <form className="grid gap-4" onSubmit={(event) => void submit(event)}>
              {action === "enroll" ? (
                <div className="space-y-2">
                  <Label htmlFor="enrollment-code">Enrollment code</Label>
                  <Input id="enrollment-code" name="code" required maxLength={24} />
                </div>
              ) : (
                <div className="space-y-2">
                  <Label htmlFor="workspace-title">Name</Label>
                  <Input
                    id="workspace-title"
                    name="title"
                    required={action === "classroom"}
                    minLength={action === "classroom" ? 3 : 1}
                    maxLength={200}
                    placeholder={action === "meeting" ? "Meeting" : undefined}
                  />
                </div>
              )}
              {action === "classroom" && (
                <>
                  {schoolRequired ? (
                    <p className="text-sm text-muted-foreground">
                      {schoolWorkspace.activeSchool
                        ? `School: ${schoolWorkspace.activeSchool.name}`
                        : schoolWorkspace.error
                          ? "Could not load your schools."
                          : schoolWorkspace.loading
                            ? "Loading schools…"
                            : "Ask a school administrator to add your account to their roster."}
                    </p>
                  ) : Boolean(schools.data?.length) && (
                    <div className="space-y-2">
                      <Label htmlFor="workspace-school">School</Label>
                      <select id="workspace-school" name="school" className="h-10 w-full rounded-lg border bg-card px-3 text-sm">
                        <option value="">No school</option>
                        {schools.data?.map((school) => <option key={school.id} value={school.id}>{school.name}</option>)}
                      </select>
                    </div>
                  )}
                  <div className="space-y-2">
                    <Label htmlFor="workspace-subject">Subject</Label>
                    <Input id="workspace-subject" name="subject" maxLength={120} />
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="workspace-description">Description</Label>
                    <Textarea id="workspace-description" name="description" maxLength={4000} />
                  </div>
                </>
              )}
              {error && (
                <p role="alert" className="text-sm text-destructive">
                  {error}
                </p>
              )}
              <Button type="submit" disabled={busy || (action === "classroom" && schoolRequired && !schoolId)}>
                {busy ? "Please wait…" : dialogCopy[action].button}
              </Button>
            </form>
          </DialogContent>
        )}
      </Dialog>
    </AppShell>
  );
}

const memberships = {
  host: "You teach",
  approved: "Member",
  pending: "Awaiting approval",
  declined: "Request declined",
};

function ClassroomCard({ classroom }: { classroom: Classroom }) {
  const canOpen = classroom.membership === "host" || classroom.membership === "approved";
  return (
    <article className="flex min-w-0 flex-col rounded-xl border bg-card">
      <div className="flex flex-1 flex-col items-start px-5 pt-5 pb-4">
        <div className="mb-4 flex w-full flex-wrap items-center justify-between gap-2">
          <span className="grid size-10 shrink-0 place-items-center rounded-lg border bg-card text-primary dark:border-accent dark:bg-accent">
            <BookOpen className="size-[19px]" aria-hidden="true" />
          </span>
          <div className="ml-auto flex flex-wrap items-center justify-end gap-1.5">
            {canOpen && classroom.has_live_session && (
              <span className="inline-flex items-center gap-1.5 rounded-md bg-destructive px-2 py-1 text-xs font-semibold text-destructive-foreground">
                <span className="size-1.5 rounded-full bg-current" aria-hidden="true" />
                Live now
              </span>
            )}
            <StatusPill status={classroom.membership} label={memberships[classroom.membership]} />
          </div>
        </div>
        {classroom.subject && (
          <p className="mb-1 text-xs font-semibold text-muted-foreground wrap-anywhere">{classroom.subject}</p>
        )}
        <h3 className="text-lg leading-snug font-bold wrap-anywhere">{classroom.title}</h3>
        <p className="mt-1 text-sm wrap-anywhere text-muted-foreground">{classroom.teacher}</p>
      </div>
      {canOpen && (
        <Link
          to="/classrooms/$id"
          params={{ id: classroom.id }}
          aria-label={`Open classroom ${classroom.title}`}
          className="flex min-h-12 items-center justify-between gap-2 rounded-b-xl border-t px-5 text-sm font-bold text-primary transition-colors hover:bg-muted"
        >
          Open classroom <ArrowRight className="size-4 shrink-0" aria-hidden="true" />
        </Link>
      )}
    </article>
  );
}

function SessionList({
  sessions,
  deleting,
  onDelete,
}: {
  sessions: Klass[];
  deleting?: string | null;
  onDelete?: (session: Klass) => Promise<void>;
}) {
  if (!sessions.length) return null;
  return (
    <ul className="divide-y rounded-xl border bg-card">
      {sessions.map((session) => (
        <li
          key={session.id}
          className="flex min-h-[4.5rem] flex-wrap items-center gap-2 px-3 py-3 sm:gap-5 sm:px-5"
        >
          <span className="hidden size-9 shrink-0 place-items-center rounded-lg border text-primary sm:grid dark:border-accent dark:bg-accent">
            <Video className="size-[17px]" aria-hidden="true" />
          </span>
          <div className="min-w-0 flex-1">
            <p className="text-sm font-bold wrap-anywhere sm:text-base">{session.title}</p>
            <p className="mt-0.5 text-xs text-muted-foreground sm:text-sm">
              {session.is_meeting && session.status !== "ended" && session.join_code
                ? `Code ${session.join_code}`
                : formatWhen(session.start_at)}
            </p>
          </div>
          <StatusPill
            status={session.status}
            {...(session.is_meeting && session.status === "live" ? { tone: "danger" } : {})}
          />
          <Button variant="outline" size="sm" asChild>
            <Link
              to="/classes/$id"
              params={{ id: session.id }}
              aria-label={`Open ${session.title}`}
            >
              Open <ArrowRight className="hidden sm:block" aria-hidden="true" />
            </Link>
          </Button>
          {session.is_meeting && session.status === "ended" && (
            <Button variant="ghost" size="sm" asChild>
              <Link to="/classes/$id" params={{ id: session.id }} hash="my-notes" aria-label={`Notes for ${session.title}`}>
                Notes
              </Link>
            </Button>
          )}
          {session.is_host && onDelete && (
            <Button
              type="button"
              size="icon"
              variant="ghost"
              disabled={Boolean(deleting)}
              aria-label={`Delete ${session.title}`}
              onClick={() => void onDelete(session)}
            >
              <Trash2 />
            </Button>
          )}
        </li>
      ))}
    </ul>
  );
}
