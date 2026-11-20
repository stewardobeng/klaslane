import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { Activity, BookOpen, Server, Users } from "lucide-react";
import { AppShell, RequireUser, StatusPill } from "@/components/app/AppShell";
import { Skeleton } from "@/components/ui/skeleton";
import { api, formatWhen, type Klass, type User } from "@/lib/api";
import { useSession } from "@/lib/session";

export const Route = createFileRoute("/admin")({
  head: () => ({ meta: [{ title: "Admin — Chalkline" }] }),
  component: () => (
    <RequireUser>
      <AppShell>
        <Admin />
      </AppShell>
    </RequireUser>
  ),
});

function Admin() {
  const { user } = useSession();
  const [overview, setOverview] = useState<Record<string, number> | null>(null);
  const [people, setPeople] = useState<User[]>([]);
  const [classes, setClasses] = useState<Klass[]>([]);
  const [rooms, setRooms] = useState<{ name: string; participants: number }[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (user && user.role !== "admin") {
      setError("Admin only");
      return;
    }
    Promise.all([
      api.overview(),
      api.adminUsers(),
      api.adminClasses(),
      api.adminRooms().catch(() => []),
    ])
      .then(([o, u, c, r]) => {
        setOverview(o);
        setPeople(u);
        setClasses(c);
        setRooms(r);
      })
      .catch((err) => setError(err instanceof Error ? err.message : "Could not load admin data"));
  }, [user]);

  if (error)
    return (
      <p className="rounded-lg bg-destructive/10 px-4 py-3 text-sm text-destructive">{error}</p>
    );
  if (!overview) return <Skeleton className="h-64 rounded-2xl" />;

  const cards = [
    { icon: Users, label: "Users", value: overview.users },
    { icon: BookOpen, label: "Classes", value: overview.classes },
    { icon: Activity, label: "Live now", value: overview.live_classes },
    { icon: Server, label: "Media rooms", value: rooms.length },
  ];

  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">Platform overview</h1>
        <p className="text-sm text-muted-foreground">Live figures from the API and media server.</p>
      </div>

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {cards.map((c) => (
          <div key={c.label} className="rounded-2xl border border-border/60 bg-card p-5">
            <c.icon className="size-5 text-primary" />
            <p className="mt-3 text-3xl font-bold tabular-nums">{c.value ?? 0}</p>
            <p className="text-xs uppercase tracking-wide text-muted-foreground">{c.label}</p>
          </div>
        ))}
      </div>

      <section className="rounded-2xl border border-border/60 bg-card">
        <h2 className="border-b border-border/60 px-5 py-3 text-sm font-semibold uppercase tracking-wide text-muted-foreground">
          Users
        </h2>
        <div className="divide-y divide-border/50">
          {people.map((u) => (
            <div key={u.id} className="flex items-center gap-3 px-5 py-3 text-sm">
              <span className="grid size-8 place-items-center rounded-full bg-secondary text-xs font-bold uppercase">
                {u.name.slice(0, 2)}
              </span>
              <div>
                <p className="font-medium">{u.name}</p>
                <p className="text-xs text-muted-foreground">{u.email}</p>
              </div>
              <span className="ml-auto rounded bg-secondary px-2 py-0.5 text-[10px] font-semibold uppercase text-muted-foreground">
                {u.role}
              </span>
            </div>
          ))}
        </div>
      </section>

      <section className="rounded-2xl border border-border/60 bg-card">
        <h2 className="border-b border-border/60 px-5 py-3 text-sm font-semibold uppercase tracking-wide text-muted-foreground">
          All classes
        </h2>
        <div className="divide-y divide-border/50">
          {classes.map((c) => (
            <div key={c.id} className="flex items-center gap-3 px-5 py-3 text-sm">
              <div className="min-w-0">
                <p className="truncate font-medium">{c.title}</p>
                <p className="text-xs text-muted-foreground">
                  {c.host_name ?? "Unknown host"} · {formatWhen(c.start_at)}
                </p>
              </div>
              <div className="ml-auto">
                <StatusPill status={c.status} />
              </div>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
