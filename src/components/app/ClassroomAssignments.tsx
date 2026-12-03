import { useEffect, useState, type FormEvent } from "react";
import { useLocation } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  API_BASE,
  api,
  formatBytes,
  formatWhen,
  type AssignmentAttachment,
  type AssignmentSubmission,
  type ClassroomAssignment,
} from "@/lib/api";
import { useSession } from "@/lib/session";

function formData(form: HTMLFormElement) {
  const body = new FormData(form);
  const files = body
    .getAll("files")
    .filter((value): value is File => value instanceof File && Boolean(value.name));
  body.delete("files");
  if (files.length > 5 || files.reduce((total, file) => total + file.size, 0) > 25 * 1024 * 1024)
    throw new Error("Attach up to five files, totaling 25 MB.");
  files.forEach((file) => body.append("files", file));
  return body;
}

function Attachments({
  files,
  room,
  assignment,
}: {
  files: AssignmentAttachment[];
  room: string;
  assignment: string;
}) {
  if (!files.length) return null;
  return (
    <ul className="space-y-1 text-sm">
      {files.map((file) => (
        <li key={file.id}>
          <a
            className="font-medium underline underline-offset-4"
            href={`${API_BASE}/classrooms/${room}/assignments/${assignment}/files/${file.id}`}
          >
            {file.name}
          </a>
          <span className="ml-2 text-muted-foreground">{formatBytes(file.size_bytes)}</span>
        </li>
      ))}
    </ul>
  );
}

function Publish({ room, refresh }: { room: string; refresh: () => Promise<void> }) {
  const [open, setOpen] = useState(false);
  const publish = useMutation({
    mutationFn: (body: FormData) => api.publishAssignment(room, body),
  });
  async function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    try {
      const body = formData(event.currentTarget);
      const due = body.get("due_at");
      if (due) body.set("due_at", new Date(String(due)).toISOString());
      else body.delete("due_at");
      for (const format of ["allow_text", "allow_link", "allow_files"])
        body.set(format, String(body.has(format)));
      await publish.mutateAsync(body);
      await refresh();
      setOpen(false);
      toast.success("Assignment posted");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not post the assignment.");
    }
  }
  return (
    <>
      <Button variant="outline" onClick={() => setOpen(!open)} aria-expanded={open}>
        {open ? "Close form" : "Post assignment"}
      </Button>
      {open && (
        <form
          className="grid w-full gap-3 rounded-lg border p-3"
          onSubmit={(event) => void send(event)}
        >
          <label className="grid gap-1 text-sm">
            Assignment title
            <Input name="title" maxLength={200} required />
          </label>
          <label className="grid gap-1 text-sm">
            Instructions
            <Textarea name="instructions" maxLength={16000} required />
          </label>
          <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,9rem)]">
            <label className="grid gap-1 text-sm">
              Due date (optional)
              <Input type="datetime-local" name="due_at" />
            </label>
            <label className="grid gap-1 text-sm">
              Points
              <Input type="number" name="points" min={1} max={10000} defaultValue={100} required />
            </label>
          </div>
          <fieldset className="flex flex-wrap gap-3 text-sm">
            <legend className="mb-1 font-medium">Accepted responses</legend>
            <label>
              <input type="checkbox" name="allow_text" defaultChecked /> Written answer
            </label>
            <label>
              <input type="checkbox" name="allow_link" defaultChecked /> Web link
            </label>
            <label>
              <input type="checkbox" name="allow_files" defaultChecked /> File uploads
            </label>
          </fieldset>
          <label className="grid gap-1 text-sm">
            Assignment attachments (optional)
            <Input type="file" name="files" multiple />
          </label>
          <Button className="justify-self-start" disabled={publish.isPending}>
            Publish assignment
          </Button>
        </form>
      )}
    </>
  );
}

function StudentWork({
  room,
  assignment,
  refresh,
}: {
  room: string;
  assignment: ClassroomAssignment;
  refresh: () => Promise<void>;
}) {
  const submission = assignment.submission;
  const submit = useMutation({
    mutationFn: (body: FormData) => api.submitAssignment(room, assignment.id, body),
  });
  async function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    try {
      await submit.mutateAsync(formData(form));
      const file = form.elements.namedItem("files");
      if (file instanceof HTMLInputElement) file.value = "";
      await refresh();
      toast.success("Submission sent to your instructor");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not submit the assignment.");
    }
  }
  if (submission?.graded_at) {
    return (
      <div className="space-y-2 text-sm">
        <p className="font-semibold">
          Grade {submission.score} / {assignment.points}
        </p>
        {submission.feedback && <p className="whitespace-pre-wrap wrap-anywhere">{submission.feedback}</p>}
        {submission.answer && <p className="whitespace-pre-wrap wrap-anywhere">{submission.answer}</p>}
        {submission.link && (
          <a href={submission.link} target="_blank" rel="noreferrer" className="underline">
            Submitted link
          </a>
        )}
        <Attachments files={submission.files} room={room} assignment={assignment.id} />
      </div>
    );
  }
  return (
    <form className="grid gap-3 text-sm" onSubmit={(event) => void send(event)}>
      {submission && (
        <p className="text-muted-foreground">
          Submitted {formatWhen(submission.submitted_at)}
          {submission.late ? " · Late" : ""}
        </p>
      )}
      {assignment.allow_text && (
        <label className="grid gap-1">
          Your answer
          <Textarea name="answer" maxLength={32000} defaultValue={submission?.answer} />
        </label>
      )}
      {assignment.allow_link && (
        <label className="grid gap-1">
          Link to your work
          <Input type="url" name="link" maxLength={2083} defaultValue={submission?.link ?? ""} />
        </label>
      )}
      {assignment.allow_files && (
        <label className="grid gap-1">
          {submission?.files.length ? "Replace attachments (optional)" : "Attach files"}
          <Input type="file" name="files" multiple />
        </label>
      )}
      <Attachments files={submission?.files ?? []} room={room} assignment={assignment.id} />
      <Button className="justify-self-start" disabled={submit.isPending}>
        {submission ? "Update submission" : "Submit assignment"}
      </Button>
    </form>
  );
}

function GradeWork({
  room,
  assignment,
  work,
  refresh,
}: {
  room: string;
  assignment: ClassroomAssignment;
  work: AssignmentSubmission;
  refresh: () => Promise<void>;
}) {
  const grade = useMutation({
    mutationFn: ({ score, feedback }: { score: number; feedback: string }) =>
      api.gradeAssignment(room, assignment.id, work.id, score, feedback),
  });
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    try {
      await grade.mutateAsync({
        score: Number(values.get("score")),
        feedback: String(values.get("feedback") ?? ""),
      });
      await refresh();
      toast.success("Grade sent to student");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not save the grade.");
    }
  }
  return (
    <li className="space-y-2 rounded-lg border p-3 text-sm">
      <p className="font-semibold wrap-anywhere">
        {work.student_name}{" "}
        <span className="font-normal text-muted-foreground">
          · {formatWhen(work.submitted_at)}
          {work.late ? " · Late" : ""}
        </span>
      </p>
      {work.answer && <p className="whitespace-pre-wrap wrap-anywhere">{work.answer}</p>}
      {work.link && (
        <a href={work.link} target="_blank" rel="noreferrer" className="underline">
          Open submitted link
        </a>
      )}
      <Attachments files={work.files} room={room} assignment={assignment.id} />
      <form className="grid gap-2" onSubmit={(event) => void save(event)}>
        <label className="grid max-w-36 gap-1">
          Score out of {assignment.points}
          <Input
            type="number"
            name="score"
            min={0}
            max={assignment.points}
            defaultValue={work.score ?? undefined}
            required
          />
        </label>
        <label className="grid gap-1">
          Feedback
          <Textarea name="feedback" maxLength={16000} defaultValue={work.feedback ?? ""} />
        </label>
        <Button className="justify-self-start" disabled={grade.isPending}>
          {work.graded_at ? "Update grade" : "Return grade"}
        </Button>
      </form>
    </li>
  );
}

function Submissions({
  room,
  assignment,
  refresh,
  expanded,
}: {
  room: string;
  assignment: ClassroomAssignment;
  refresh: () => Promise<void>;
  expanded: boolean;
}) {
  const results = useQuery({
    queryKey: ["assignment-submissions", room, assignment.id],
    queryFn: () => api.assignmentSubmissions(room, assignment.id),
    enabled: expanded,
    refetchInterval: expanded ? 15_000 : false,
  });
  return (
    <>
      {results.error && (
        <p role="alert" className="text-sm text-destructive">
          {results.error.message}
        </p>
      )}
      {results.data?.length === 0 && (
        <p className="text-sm text-muted-foreground">No submissions yet.</p>
      )}
      <ul className="space-y-2">
        {results.data?.map((work) => (
          <GradeWork
            key={work.id}
            room={room}
            assignment={assignment}
            work={work}
            refresh={async () => {
              await Promise.all([results.refetch(), refresh()]);
            }}
          />
        ))}
      </ul>
    </>
  );
}

function AssignmentRow({
  room,
  assignment,
  manages,
  canSubmit,
  refresh,
}: {
  room: string;
  assignment: ClassroomAssignment;
  manages: boolean;
  canSubmit: boolean;
  refresh: () => Promise<void>;
}) {
  const fragment = useLocation({ select: (location) => location.hash });
  const id = `assignment-${assignment.id}`;
  const [expanded, setExpanded] = useState(fragment === id);
  useEffect(() => {
    if (fragment === id) {
      setExpanded(true);
      document.getElementById(id)?.scrollIntoView({ block: "start" });
    }
  }, [fragment, id]);
  const work = assignment.submission;
  return (
    <details
      id={id}
      className="scroll-mt-20 rounded-lg border p-3"
      open={expanded}
      onToggle={(event) => setExpanded(event.currentTarget.open)}
    >
      <summary className="cursor-pointer wrap-anywhere">
        <span className="font-semibold">{assignment.title}</span>
        <span className="mt-1 block text-sm text-muted-foreground sm:mt-0 sm:ml-2 sm:inline">
          {assignment.points} points
          {assignment.due_at ? ` · Due ${formatWhen(assignment.due_at)}` : ""}
          {manages
            ? ` · ${assignment.pending} awaiting grading`
            : work?.graded_at
              ? " · Graded"
              : work
                ? " · Submitted"
                : ""}
        </span>
      </summary>
      <div className="mt-3 space-y-3">
        <p className="whitespace-pre-wrap wrap-anywhere">{assignment.instructions}</p>
        <Attachments files={assignment.files} room={room} assignment={assignment.id} />
        {manages ? (
          <Submissions room={room} assignment={assignment} expanded={expanded} refresh={refresh} />
        ) : (
          canSubmit && <StudentWork room={room} assignment={assignment} refresh={refresh} />
        )}
      </div>
    </details>
  );
}

export function ClassroomAssignments({ room }: { room: string }) {
  const { user } = useSession();
  const cache = useQueryClient();
  const queryKey = ["classroom-assignments", room, user?.id];
  const list = useQuery({
    queryKey,
    queryFn: () => api.assignments(room),
    enabled: Boolean(user),
    refetchInterval: 15_000,
  });
  const refresh = () => cache.invalidateQueries({ queryKey });
  return (
    <section id="assignments" className="space-y-3 rounded-xl border bg-card p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-lg font-bold">Assignments</h2>
        {list.data?.manages && <Publish room={room} refresh={refresh} />}
      </div>
      {list.isPending && <p className="text-sm text-muted-foreground">Loading assignments…</p>}
      {list.error && (
        <p role="alert" className="text-sm text-destructive">
          {list.error.message}
        </p>
      )}
      {list.data?.items.length === 0 && (
        <p className="text-sm text-muted-foreground">No assignments yet.</p>
      )}
      {list.data?.items.map((assignment) => (
        <AssignmentRow
          key={assignment.id}
          room={room}
          assignment={assignment}
          manages={list.data.manages}
          canSubmit={user?.role === "student"}
          refresh={refresh}
        />
      ))}
    </section>
  );
}
