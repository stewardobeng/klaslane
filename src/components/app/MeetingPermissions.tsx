import { useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { api, formatWhen, type Classroom } from "@/lib/api";
import { useSession } from "@/lib/session";

export function useMeetingPermissions() {
  const { user } = useSession();
  return useQuery({
    queryKey: ["meeting-permissions", user?.id],
    queryFn: api.meetingPermissions,
    enabled: Boolean(user),
    refetchInterval: 10_000,
  });
}

export function MeetingPermissions({ classrooms = [] }: { classrooms?: Classroom[] }) {
  const { user } = useSession();
  const cache = useQueryClient();
  const permissions = useMeetingPermissions();
  const [minutes, setMinutes] = useState("60");
  const [reviewer, setReviewer] = useState("");
  const mutation = useMutation({
    mutationFn: (action: () => ReturnType<typeof api.requestMeeting>) => action(),
    onSuccess: () => cache.invalidateQueries({ queryKey: ["meeting-permissions", user?.id] }),
  });
  const student = user?.role === "student";
  const rows = permissions.data ?? [];
  const active = rows.some(({ state }) => ["pending", "approved", "used"].includes(state));
  if (!user || (!student && !rows.length && !permissions.isError)) return null;

  function submit(event: FormEvent) {
    event.preventDefault();
    mutation.mutate(() => api.requestMeeting(Number(minutes), reviewer || null));
  }

  return (
    <section className="space-y-3 rounded-xl border bg-card p-4" id="meeting-permissions">
      <h2 className="font-bold">Meeting permissions</h2>
      {student && !active && (
        <form className="flex flex-wrap items-end gap-2" onSubmit={submit}>
          <label className="text-sm">
            Duration (minutes)
            <Input
              type="number"
              min={5}
              max={720}
              required
              value={minutes}
              onChange={(e) => setMinutes(e.target.value)}
            />
          </label>
          <label className="grid min-w-0 gap-1 text-sm">
            Send request to
            <select
              className="h-10 w-full min-w-0 rounded-md border bg-background px-2"
              value={reviewer}
              onChange={(e) => setReviewer(e.target.value)}
            >
              <option value="">An administrator</option>
              {classrooms
                .filter((room) => room.membership === "approved")
                .map((room) => (
                  <option key={room.id} value={room.id}>
                    {room.teacher} · {room.title}
                  </option>
                ))}
            </select>
          </label>
          <Button disabled={mutation.isPending}>Request permission</Button>
        </form>
      )}
      {student && rows.some(({ state }) => state === "approved") && (
        <p className="text-sm">
          Approved for one meeting. Select Start a meeting to use this permission.
        </p>
      )}
      {permissions.isError && (
        <p role="alert" className="text-sm text-destructive">
          Could not load meeting permissions.
        </p>
      )}
      {mutation.error && (
        <p role="alert" className="text-sm text-destructive">
          {mutation.error.message}
        </p>
      )}
      <ul className="space-y-2">
        {rows.map((row) => (
          <li
            className="flex flex-wrap items-center gap-2 rounded-lg border p-2 text-sm"
            key={row.id}
          >
            <span className="mr-auto min-w-0 wrap-anywhere">
              {row.student} · {row.classroom ?? "Administrator"} · {row.duration_min} min ·{" "}
              {row.state === "used" ? "In use" : row.state}
              {row.state === "used" && row.expires_at
                ? ` · Ends ${formatWhen(row.expires_at)}`
                : ""}
            </span>
            {row.can_review && row.state === "pending" && (
              <>
                <Button
                  size="sm"
                  disabled={mutation.isPending}
                  onClick={() => mutation.mutate(() => api.reviewMeeting(row.id, "approve"))}
                >
                  Approve
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={mutation.isPending}
                  onClick={() => mutation.mutate(() => api.reviewMeeting(row.id, "decline"))}
                >
                  Decline
                </Button>
              </>
            )}
            {row.can_review && ["approved", "used"].includes(row.state) && (
              <Button
                size="sm"
                variant="outline"
                disabled={mutation.isPending}
                onClick={() => {
                  if (
                    window.confirm(
                      row.state === "used"
                        ? "Revoke permission and end the meeting?"
                        : "Revoke permission?",
                    )
                  )
                    mutation.mutate(() => api.reviewMeeting(row.id, "revoke"));
                }}
              >
                Revoke
              </Button>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
