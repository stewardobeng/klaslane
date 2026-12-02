import { useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { api, formatWhen, type AttendanceRules, type Klass } from "@/lib/api";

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
    queryFn: () => api.classroomAttendance(classroomId),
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

  const rules = draft ?? result.data;
  const hasRows = report.data?.some((session) => session.rows.length > 0);
  function submit(event: FormEvent) {
    event.preventDefault();
    if (draft) update.mutate(draft);
  }

  return (
    <div className="space-y-4">
      <section className="space-y-3 rounded-xl border bg-card p-4">
        <h2 className="text-lg font-bold">Attendance rules</h2>
        {result.isPending && (
          <p role="status" className="text-sm">
            Loading rules…
          </p>
        )}
        {rules && (
          <form className="flex flex-wrap items-end gap-2" onSubmit={submit}>
            <label className="grid gap-1 text-sm">
              Match
              <select
                className="h-10 rounded-md border bg-background px-2"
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
              <label key={field} className="text-sm">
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
            <Button variant="outline" type="submit" disabled={update.isPending || !draft}>
              Save rules
            </Button>
            <p className="w-full text-xs text-muted-foreground">
              These rules apply to every session in this classroom. Enter 0 to turn off a condition.
              Live results use the planned end time and update when the session ends.
            </p>
          </form>
        )}
        {(result.error || update.error) && (
          <p role="alert" className="text-sm text-destructive">
            {result.error?.message ?? update.error?.message}
          </p>
        )}
      </section>
      <section className="space-y-3 rounded-xl border bg-card p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-lg font-bold">Attendance spreadsheet</h2>
          <Button variant="outline" size="sm" asChild>
            <a href={`/api/v1/classrooms/${classroomId}/attendance.csv`}>Download attendance CSV</a>
          </Button>
        </div>
        {liveSessions.map((session) => (
          <div key={session.id} className="flex flex-wrap items-center gap-2 text-sm">
            <span className="font-medium">{session.title}</span>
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
        {(report.error || snapshot.error) && (
          <p role="alert" className="text-sm text-destructive">
            {report.error?.message ?? snapshot.error?.message}
          </p>
        )}
        {report.isPending && (
          <p role="status" className="text-sm">
            Loading attendance…
          </p>
        )}
        {report.data && !hasRows && (
          <p className="text-sm text-muted-foreground">There are no attendance records yet.</p>
        )}
        {report.data && hasRows && (
          <div className="mt-3 overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="border-b">
                  <th className="p-2">Session</th>
                  <th className="p-2">Student</th>
                  <th className="p-2">Minutes</th>
                  <th className="p-2">Automatic</th>
                  <th className="p-2">Snapshot</th>
                </tr>
              </thead>
              <tbody>
                {report.data.flatMap((session) =>
                  session.rows.map((row) => (
                    <tr key={`${session.id}:${row.id}`} className="border-b">
                      <td className="p-2">
                        {session.title} · {formatWhen(session.start_at)}
                      </td>
                      <td className="p-2">{row.name}</td>
                      <td className="p-2">{row.minutes}</td>
                      <td className="p-2">
                        {row.automatic === null
                          ? "Unavailable"
                          : row.automatic
                            ? "Present"
                            : "Absent"}
                      </td>
                      <td className="p-2">
                        {row.snapshot === null ? "—" : row.snapshot ? "Present" : "Absent"}
                      </td>
                    </tr>
                  )),
                )}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
