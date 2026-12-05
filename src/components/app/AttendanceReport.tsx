import { useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { api, formatWhen, type AttendanceRules, type Klass } from "@/lib/api";

function attendanceLabel(present: boolean | null | undefined, empty = "Unavailable") {
  return present == null ? empty : present ? "Present" : "Absent";
}

export function ClassroomAttendance({
  classroomId,
  liveSessions,
}: {
  classroomId: string;
  liveSessions: Pick<Klass, "id" | "title">[];
}) {
  const cache = useQueryClient();
  const ruleKey = ["classroom-attendance-rules", classroomId];
  const reportKey = ["classroom-attendance", classroomId];
  const result = useQuery({
    queryKey: ruleKey,
    queryFn: () => api.classroomAttendanceRules(classroomId),
  });
  const report = useQuery({
    queryKey: reportKey,
    queryFn: () => api.classroomAttendanceGrid(classroomId),
    refetchInterval: liveSessions.length ? 10_000 : false,
  });
  const [draft, setDraft] = useState<AttendanceRules | null>(null);
  const update = useMutation({
    mutationFn: (rules: AttendanceRules) => api.setClassroomAttendanceRules(classroomId, rules),
    onSuccess: async (rules) => {
      cache.setQueryData(ruleKey, rules);
      setDraft(null);
      await cache.invalidateQueries({ queryKey: reportKey });
      toast.success("Attendance rules saved");
    },
  });
  const snapshot = useMutation({
    mutationFn: api.snapshotAttendance,
    onSuccess: async () => {
      await cache.invalidateQueries({ queryKey: reportKey });
      toast.success("Attendance snapshot taken");
    },
  });

  const mark = useMutation({
    mutationFn: ({ sessionId, studentId, present }: { sessionId: string; studentId: string; present: boolean | null }) =>
      api.setAttendanceOverride(sessionId, studentId, present),
    onSuccess: async (_, { sessionId }) => {
      await Promise.all([
        cache.invalidateQueries({ queryKey: reportKey }),
        cache.invalidateQueries({ queryKey: ["lesson-recap-attendance", sessionId] }),
      ]);
    },
  });

  const rules = draft ?? result.data;
  const grid = report.data;
  const columns = grid?.sessions.map((session) => ({
    ...session,
    byStudent: new Map(session.rows.map((row) => [row.id, row])),
  }));
  function submit(event: FormEvent) {
    event.preventDefault();
    if (draft) update.mutate(draft);
  }

  return (
    <div className="space-y-4">
      <section className="space-y-3 rounded-xl border bg-card p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-lg font-bold">Attendance spreadsheet</h2>
          <Button variant="outline" size="sm" asChild>
            <a href={`/api/v1/classrooms/${classroomId}/attendance.csv?layout=grid`}>Download attendance CSV</a>
          </Button>
        </div>
        {liveSessions.map((session) => (
          <div key={session.id} className="flex flex-wrap items-center gap-2 text-sm">
            <span className="min-w-0 font-medium wrap-anywhere">{session.title}</span>
            <Button
              size="sm"
              variant="outline"
              disabled={snapshot.isPending}
              onClick={() => snapshot.mutate(session.id)}
            >
              Take attendance now
            </Button>
          </div>
        ))}
        {(report.error || snapshot.error || mark.error) && (
          <p role="alert" className="text-sm text-destructive">
            {report.error?.message ?? snapshot.error?.message ?? mark.error?.message}
          </p>
        )}
        {report.isPending && (
          <p role="status" className="text-sm">
            Loading attendance…
          </p>
        )}
        {grid && columns?.length === 0 && (
          <p className="text-sm text-muted-foreground">Attendance columns appear when sessions start.</p>
        )}
        {grid && grid.students.length === 0 && (
          <p className="text-sm text-muted-foreground">There are no students on the classroom roster yet.</p>
        )}
        {grid && columns && columns.length > 0 && grid.students.length > 0 && (
          <>
            <p className="text-sm text-muted-foreground">
              Choose Present or Absent in a cell to override attendance. Select the first option to clear an override.
            </p>
            <div
              role="region"
              aria-label="Attendance spreadsheet"
              tabIndex={0}
              className="max-h-[70vh] overflow-auto rounded-lg border focus-visible:outline-2 focus-visible:outline-primary"
            >
              <table className="w-full border-separate border-spacing-0 text-left text-sm">
                <thead>
                  <tr>
                    <th scope="col" className="sticky top-0 left-0 z-20 min-w-32 border-r border-b bg-muted p-3 sm:min-w-48">
                      Student
                    </th>
                    {columns.map((session) => (
                      <th key={session.id} scope="col" className="sticky top-0 z-10 min-w-40 max-w-56 border-r border-b bg-muted p-3 align-top">
                        <span className="block font-semibold wrap-anywhere">{session.title}</span>
                        <span className="block text-xs font-normal text-muted-foreground">{formatWhen(session.start_at)}</span>
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {grid.students.map((student) => (
                    <tr key={student.id}>
                      <th scope="row" className="sticky left-0 z-10 max-w-48 border-r border-b bg-card p-3 font-medium wrap-anywhere">
                        {student.name}
                      </th>
                      {columns.map((session) => {
                        const row = session.byStudent.get(student.id);
                        const tracked = row?.automatic ?? row?.snapshot;
                        const current = row?.present;
                        const status = row?.override == null ? "" : row.override ? "present" : "absent";
                        const label = `Attendance for ${student.name}, ${session.title}, ${formatWhen(session.start_at)}`;
                        return (
                          <td key={session.id} className="border-r border-b p-2 align-top">
                            {row || student.enrolled ? (
                              <div className="space-y-1">
                                <select
                                  aria-label={label}
                                  value={status}
                                  disabled={mark.isPending}
                                  className={`h-9 w-full rounded-md border bg-background px-2 font-medium ${current === true ? "text-primary" : current === false ? "text-destructive" : "text-muted-foreground"}`}
                                  onChange={(event) => {
                                    const choice = event.currentTarget.value;
                                    mark.mutate({
                                      sessionId: session.id,
                                      studentId: student.id,
                                      present: choice === "" ? null : choice === "present",
                                    });
                                  }}
                                >
                                  <option value="">
                                    {tracked == null
                                      ? attendanceLabel(tracked, row ? "Unavailable" : "No roster entry")
                                      : `${attendanceLabel(tracked)} · Tracked`}
                                  </option>
                                  <option value="present">Present · Manual</option>
                                  <option value="absent">Absent · Manual</option>
                                </select>
                                {row && <p className="px-1 text-xs text-muted-foreground">{row.minutes} min connected</p>}
                              </div>
                            ) : (
                              <span className="px-2 text-xs text-muted-foreground">No roster entry</span>
                            )}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </section>
      <details className="space-y-3 rounded-xl border bg-card p-4">
        <summary className="cursor-pointer text-lg font-bold">Attendance rules</summary>
        {result.isPending && (
          <p role="status" className="text-sm">
            Loading rules…
          </p>
        )}
        {rules && (
          <form className="grid items-end gap-3 min-[380px]:grid-cols-2 xl:grid-cols-4" onSubmit={submit}>
            <label className="grid gap-1 text-sm">
              Match
              <select
                className="h-10 min-w-0 rounded-md border bg-background px-2"
                value={rules.mode}
                disabled={update.isPending}
                onChange={(e) =>
                  setDraft({ ...rules, mode: e.target.value as AttendanceRules["mode"] })
                }
              >
                <option value="all">All enabled conditions</option>
                <option value="any">Any enabled condition</option>
              </select>
            </label>
            {(
              [
                ["minimum_minutes", "Minimum minutes connected"],
                ["join_before_last", "Join before final N minutes"],
                ["stay_until_last", "Stay into final N minutes"],
              ] as const
            ).map(([field, label]) => (
              <label key={field} className="grid gap-1 text-sm">
                {label}
                <Input
                  type="number"
                  min={0}
                  max={720}
                  required
                  value={rules[field]}
                  disabled={update.isPending}
                  onChange={(e) => setDraft({ ...rules, [field]: Number(e.target.value) })}
                />
              </label>
            ))}
            <div className="col-span-full flex flex-wrap items-center gap-3">
              <Button variant="outline" type="submit" disabled={update.isPending || !draft}>
                Save rules
              </Button>
              <p className="text-xs text-muted-foreground sm:flex-1">
                These rules apply to every session in this classroom. Enter 0 to turn off a condition.
                Live results use the planned end time and update when the session ends.
              </p>
            </div>
          </form>
        )}
        {(result.error || update.error) && (
          <p role="alert" className="text-sm text-destructive">
            {result.error?.message ?? update.error?.message}
          </p>
        )}
      </details>
    </div>
  );
}
