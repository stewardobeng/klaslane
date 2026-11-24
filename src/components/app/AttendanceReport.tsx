import { useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { api, formatWhen, type AttendanceRules } from "@/lib/api";

export function AttendanceReport({ classId, live }: { classId: string; live: boolean }) {
  const cache = useQueryClient();
  const queryKey = ["attendance", classId];
  const result = useQuery({
    queryKey,
    queryFn: () => api.attendance(classId),
    refetchInterval: live ? 10_000 : false,
  });
  const [draft, setDraft] = useState<AttendanceRules | null>(null);
  const update = useMutation({
    mutationFn: (rules: AttendanceRules | null) =>
      rules ? api.setAttendance(classId, rules) : api.snapshotAttendance(classId),
    onSuccess: (data) => {
      cache.setQueryData(queryKey, data);
      setDraft(null);
    },
  });
  const data = result.data;
  const rules = draft ?? data?.rules;
  function submit(event: FormEvent) {
    event.preventDefault();
    if (rules) update.mutate(rules);
  }
  return (
    <section className="space-y-3 rounded-2xl border bg-card p-4">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="mr-auto font-bold">Attendance</h2>
        {live && (
          <Button size="sm" disabled={update.isPending} onClick={() => update.mutate(null)}>
            Take attendance now
          </Button>
        )}
        <Button variant="outline" size="sm" asChild>
          <a href={`/api/v1/classes/${classId}/attendance.csv`}>Download CSV</a>
        </Button>
      </div>
      {rules && (
        <form className="flex flex-wrap items-end gap-2" onSubmit={submit}>
          <label className="grid gap-1 text-sm">
            Match
            <select
              className="h-10 rounded-md border bg-background px-2"
              value={rules.mode}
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
                onChange={(e) => setDraft({ ...rules, [field]: Number(e.target.value) })}
              />
            </label>
          ))}
          <Button variant="outline" disabled={update.isPending}>
            Save rules
          </Button>
          <p className="w-full text-xs text-muted-foreground">
            Enter 0 to leave a condition off. Live results use the planned end time and are
            recalculated when the session ends.
          </p>
        </form>
      )}
      {(result.error || update.error) && (
        <p role="alert" className="text-sm text-destructive">
          {result.error?.message ?? update.error?.message}
        </p>
      )}
      {data?.snapshot_at && (
        <p className="text-sm text-muted-foreground">
          Last snapshot {formatWhen(data.snapshot_at)}
        </p>
      )}
      {data && (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="border-b">
                <th className="p-2">Student</th>
                <th className="p-2">Minutes</th>
                <th className="p-2">Automatic</th>
                <th className="p-2">Snapshot</th>
              </tr>
            </thead>
            <tbody>
              {data.rows.map((row) => (
                <tr key={row.id} className="border-b">
                  <td className="p-2">{row.name}</td>
                  <td className="p-2">{row.minutes}</td>
                  <td className="p-2">
                    {row.automatic === null ? "Unavailable" : row.automatic ? "Present" : "Absent"}
                  </td>
                  <td className="p-2">
                    {row.snapshot === null ? "—" : row.snapshot ? "Present" : "Absent"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

export function ClassroomAttendance({ classroomId }: { classroomId: string }) {
  const [open, setOpen] = useState(false);
  const report = useQuery({
    queryKey: ["classroom-attendance", classroomId],
    queryFn: () => api.classroomAttendance(classroomId),
    enabled: open,
  });
  return (
    <details
      className="rounded-xl border bg-card p-4"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary className="cursor-pointer font-semibold">Attendance spreadsheet</summary>
      {report.isPending && open && <p className="mt-2 text-sm">Loading attendance…</p>}
      {report.error && (
        <p role="alert" className="mt-2 text-sm text-destructive">
          {report.error.message}
        </p>
      )}
      {report.data && (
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
    </details>
  );
}
