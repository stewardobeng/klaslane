import { Link } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Bell } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { api, formatWhen } from "@/lib/api";
import { useState } from "react";

export function AssignmentNotifications({ userId, schoolId }: { userId: string; schoolId: string | undefined }) {
  const queryKey = ["assignment-notifications", userId, schoolId];
  const cache = useQueryClient();
  const [open, setOpen] = useState(false);
  const notices = useQuery({ queryKey, queryFn: () => api.assignmentNotices(schoolId), refetchInterval: 15_000 });
  const unread = notices.data?.unread ?? 0;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          size="icon"
          variant="outline"
          className="relative size-9 shrink-0"
          aria-label={unread ? `Notifications, ${unread} unread` : "Notifications"}
        >
          <Bell aria-hidden="true" />
          {unread > 0 && (
            <span
              aria-hidden="true"
              className="absolute -top-1 -right-1 rounded-full bg-primary px-1 text-[10px] font-bold text-primary-foreground"
            >
              {unread > 99 ? "99+" : unread}
            </span>
          )}
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-[min(22rem,90vw)]" align="end">
        <h2 className="mb-2 font-semibold">Notifications</h2>
        {notices.isError && (
          <p role="alert" className="text-sm text-destructive">
            Could not load notifications.
          </p>
        )}
        {notices.data?.items.length === 0 && (
          <p className="text-sm text-muted-foreground">No assignment notifications yet.</p>
        )}
        <ul className="max-h-80 divide-y overflow-auto">
          {notices.data?.items.map((item) => (
            <li key={item.id}>
              <Link
                to="/classrooms/$id"
                params={{ id: item.classroom_id }}
                search={{ section: "assignments" }}
                hash={`assignment-${item.assignment_id}`}
                className={`block px-1 py-2 text-sm hover:bg-muted ${item.read ? "" : "font-semibold"}`}
                onClick={() => {
                  setOpen(false);
                  if (!item.read)
                    void api
                      .readAssignmentNotice(item.id)
                      .then(() => cache.invalidateQueries({ queryKey }))
                      .catch(() => undefined);
                }}
              >
                {item.actor_name}{" "}
                {item.kind === "assigned"
                  ? "posted"
                  : item.kind === "submitted"
                    ? "submitted work for"
                    : "graded"}{" "}
                {item.title}
                <span className="block text-xs font-normal text-muted-foreground">
                  {formatWhen(item.created_at)}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      </PopoverContent>
    </Popover>
  );
}
