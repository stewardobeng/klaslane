import { Button } from "@/components/ui/button";
import { OnboardingSettings } from "@/components/app/OnboardingSettings";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Activity, BookOpen, ChevronDown, Users } from "lucide-react";
import { AdminRecordings, SystemUsageCards } from "@/components/app/AdminRecordings";
import { CallHealthPanel } from "@/components/app/CallHealthPanel";
import { AccountAvatar } from "@/components/app/AccountAvatar";
import { AppShell, RequireUser, StatusPill } from "@/components/app/AppShell";
import { FirefliesKeys } from "@/components/app/FirefliesKeys";
import { LiveKitProviders } from "@/components/app/LiveKitProviders";
import { Skeleton } from "@/components/ui/skeleton";
import { accountRoleLabel, api, formatWhen, type Klass } from "@/lib/api";
import { useIsMobile } from "@/hooks/use-mobile";
import { useSession } from "@/lib/session";

export const Route = createFileRoute("/admin")({
  head: () => ({ meta: [{ title: "Admin — Klaslane" }] }),
  component: () => (
    <RequireUser>
      <AppShell active="admin">
        <Admin />
      </AppShell>
    </RequireUser>
  ),
});

function Admin() {
  const compact = useIsMobile();
  const { user } = useSession();
  const [overview, setOverview] = useState<Awaited<ReturnType<typeof api.overview>> | null>(null);
  const [classes, setClasses] = useState<Klass[]>([]);
  const [error, setError] = useState<string | null>(null);
  const people = useQuery({
    queryKey: ["admin-users", user?.id],
    queryFn: api.adminUsers,
    enabled: user?.role === "admin",
    refetchInterval: 30_000,
  });

  useEffect(() => {
    if (user && user.role !== "admin") {
      setError("Admin only");
      return;
    }
    Promise.all([api.overview(), api.adminClasses()])
      .then(([o, c]) => {
        setOverview(o);
        setClasses(c);
      })
      .catch((err) => setError(err instanceof Error ? err.message : "Could not load admin data"));
  }, [user]);

  if (error || (people.error && !people.data))
    return (
      <p
        role="alert"
        className="rounded-lg bg-destructive px-4 py-3 text-sm font-medium text-destructive-foreground"
      >
        {error ?? people.error?.message}
      </p>
    );
  if (!overview || people.isPending) return <Skeleton className="h-64 rounded-2xl" />;

  const cards = [
    { icon: Users, label: "Users", value: overview.users },
    { icon: BookOpen, label: "Classes", value: overview.classes },
    { icon: Activity, label: "Live now", value: overview.live_classes },
  ];

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-3xl leading-tight font-bold tracking-[-0.045em] sm:text-[2.65rem]">
          Platform overview
        </h1>
        <Button asChild variant="outline">
          <Link to="/dashboard" search={{ view: "schools" }}>Manage schools</Link>
        </Button>
      </div>

      <div className="grid grid-cols-3 gap-2 sm:gap-4">
        {cards.map((c) => (
          <div key={c.label} className="min-w-0 rounded-xl border bg-card p-3 sm:p-5">
            <c.icon className="size-5 text-primary" />
            <p className="mt-2 text-2xl font-bold tabular-nums sm:mt-3 sm:text-3xl">{c.value ?? 0}</p>
            <p className="text-sm font-semibold text-muted-foreground">{c.label}</p>
          </div>
        ))}
      </div>

      <SystemUsageCards />
      <CallHealthPanel />
      <OnboardingSettings />
      <AdminRecordings />
      <FirefliesKeys />
      <details className="rounded-2xl border bg-card">
        <summary className="cursor-pointer px-4 py-3 text-sm font-semibold">
          LiveKit hosting and recording
        </summary>
        <div className="border-t p-2 sm:p-4">
          <LiveKitProviders />
        </div>
      </details>

      <details open={!compact} className="group rounded-2xl border bg-card">
        <summary className="flex cursor-pointer list-none items-center justify-between gap-2 px-4 py-3 text-lg font-bold tracking-tight group-open:border-b sm:px-5 [&::-webkit-details-marker]:hidden">
          Users<ChevronDown className="size-4 shrink-0 transition-transform group-open:rotate-180" aria-hidden="true" />
        </summary>
        <div className="divide-y divide-border">
          {people.data?.map((u) => (
            <div key={u.id} className="flex min-w-0 items-center gap-2 px-3 py-3 text-sm sm:gap-3 sm:px-5">
              <AccountAvatar user={u} className="size-8 text-xs" />
              <div className="min-w-0 flex-1">
                <p className="font-medium wrap-anywhere">{u.name}</p>
                <p className="text-xs text-muted-foreground wrap-anywhere">{u.email}</p>
              </div>
              <span className="ml-auto shrink-0 rounded-md bg-status-neutral px-2 py-1 text-xs font-semibold text-white">
                {accountRoleLabel(u.role, u.school_admin)}
              </span>
            </div>
          ))}
        </div>
      </details>

      <details open={!compact} className="group rounded-2xl border bg-card">
        <summary className="flex cursor-pointer list-none items-center justify-between gap-2 px-4 py-3 text-lg font-bold tracking-tight group-open:border-b sm:px-5 [&::-webkit-details-marker]:hidden">
          All classes<ChevronDown className="size-4 shrink-0 transition-transform group-open:rotate-180" aria-hidden="true" />
        </summary>
        <div className="divide-y divide-border">
          {classes.map((c) => (
            <div key={c.id} className="flex min-w-0 items-center gap-2 px-3 py-3 text-sm sm:gap-3 sm:px-5">
              <div className="min-w-0">
                <p className="truncate font-medium">{c.title}</p>
                <p className="text-xs text-muted-foreground wrap-anywhere">
                  {c.host_name ?? "Unknown host"} · {formatWhen(c.start_at)}
                </p>
              </div>
              <div className="ml-auto">
                <StatusPill status={c.status} />
              </div>
            </div>
          ))}
        </div>
      </details>
    </div>
  );
}
