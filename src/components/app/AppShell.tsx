import { AssignmentNotifications } from "@/components/app/AssignmentNotifications";
import { Link, useNavigate } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState, type ReactNode } from "react";
import {
  BookOpen,
  School,
  DoorOpen,
  LayoutDashboard,
  LogOut,
  Menu,
  Plus,
  Shield,
  Ticket,
  UserRound,
  Video,
} from "lucide-react";
import { toast } from "sonner";
import { ThemeToggle } from "@/components/app/ThemeToggle";
import { AccountAvatar } from "@/components/app/AccountAvatar";
import { PageLoader } from "@/components/app/PageLoader";
import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet";
import { accountRoleLabel, api, type User } from "@/lib/api";
import { loadSession, signOut, useSession } from "@/lib/session";
import { useStudentSchool } from "@/lib/student-school";

export type DashboardAction = "classroom" | "enroll" | "meeting";
export type WorkspaceView = "overview" | "classrooms" | "meetings" | "schools";

export function Logo({ inverse = false }: { inverse?: boolean }) {
  return (
    <Link to="/" className="flex items-center gap-2 text-xl font-bold tracking-[-0.055em]">
      <span
        className={`grid size-8 place-items-center rounded-md ${inverse ? "bg-card text-primary" : "bg-primary text-primary-foreground"}`}
      >
        <BookOpen className="size-[18px]" strokeWidth={1.8} aria-hidden="true" />
      </span>
      Klaslane
    </Link>
  );
}

export function RequireUser({ children }: { children: ReactNode }) {
  const { user, loading, error } = useSession();
  const nav = useNavigate();
  useEffect(() => {
    void loadSession();
  }, []);
  useEffect(() => {
    if (!loading && !user && !error) void nav({ to: "/login", replace: true });
  }, [loading, user, error, nav]);
  if (loading) {
    return <PageLoader delayed label="Loading your workspace…" />;
  }
  if (!user && error) {
    return (
      <div className="grid min-h-dvh place-items-center p-4 text-center">
        <div>
          <p role="alert" className="text-sm text-muted-foreground">
            {error}
          </p>
          <Button type="button" className="mt-4" onClick={() => void loadSession()}>
            Try again
          </Button>
        </div>
      </div>
    );
  }
  if (!user) return null;
  return <>{children}</>;
}

export function AppShell({
  children,
  active = "overview",
  onAction,
}: {
  children: ReactNode;
  active?: WorkspaceView | "admin" | "profile" | null;
  onAction?: (action: DashboardAction) => void;
}) {
  const { user } = useSession();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [menuOpen, setMenuOpen] = useState(false);
  const studentSchool = useStudentSchool();
  const isStudent = user?.role === "student";
  const schoolId = studentSchool.activeSchool?.id;
  const showNotifications = Boolean(user && (!isStudent || schoolId));
  const schools = useQuery({
    queryKey: ["schools", user?.id],
    queryFn: api.schools,
    enabled: user?.role === "instructor",
    refetchInterval: 30_000,
  });

  async function leaveWorkspace() {
    try {
      await signOut();
      queryClient.clear();
      void navigate({ to: "/login", replace: true });
    } catch {
      toast.error("Could not sign out. Please try again.");
    }
  }

  const sidebar = user && (
    <WorkspaceSidebar
      view={active}
      user={user}
      roleLabel={
        user.role === "instructor" && schools.isPending
          ? null
          : accountRoleLabel(user.role, user.role === "instructor" && (schools.data?.some((school) => school.manages) ?? false))
      }
      canTeach={user.role === "instructor" || user.role === "admin"}
      onNavigate={() => setMenuOpen(false)}
      onSchoolChange={(id) => {
        studentSchool.selectSchool(id);
        setMenuOpen(false);
        if (!onAction) {
          void navigate({
            to: "/dashboard",
            search: active === "classrooms" ? { view: "classrooms" } : {},
          });
        }
      }}
      onAction={(action) => {
        setMenuOpen(false);
        if (onAction) onAction(action);
        else
          void navigate({
            to: "/dashboard",
            search: { view: action === "meeting" ? "meetings" : "classrooms", action },
          });
      }}
      onSignOut={() => void leaveWorkspace()}
    />
  );

  return (
    <div className="min-h-dvh bg-background text-foreground lg:grid lg:grid-cols-[15.5rem_minmax(0,1fr)]">
      <a
        href="#main"
        className="sr-only z-[60] rounded-md bg-primary px-3 py-2 text-primary-foreground focus:not-sr-only focus:fixed focus:left-2 focus:top-2"
      >
        Skip to content
      </a>
      <aside className="sticky top-0 hidden h-dvh border-r border-sidebar-border bg-sidebar lg:flex lg:flex-col">
        <div className="flex items-center justify-between gap-2 px-4 pt-7 pb-8">
          <Logo />
          <div className="flex items-center gap-1">
            {user && showNotifications && <AssignmentNotifications key={schoolId} userId={user.id} schoolId={schoolId} />}
            <ThemeToggle className="size-9 shrink-0" />
          </div>
        </div>
        {sidebar}
      </aside>
      <div className="min-w-0">
        <header className="sticky top-0 z-20 flex h-16 items-center justify-between border-b border-sidebar-border bg-sidebar px-4 lg:hidden">
          <Logo />
          <div className="flex items-center gap-2">
          {user && showNotifications && <AssignmentNotifications key={schoolId} userId={user.id} schoolId={schoolId} />}
          <ThemeToggle />
          <Sheet open={menuOpen} onOpenChange={setMenuOpen}>
            <SheetTrigger asChild>
              <Button type="button" variant="outline" size="icon" aria-label="Open navigation">
                <Menu aria-hidden="true" />
              </Button>
            </SheetTrigger>
            <SheetContent
              side="left"
              className="workspace-mobile-menu flex w-[min(20rem,88vw)] flex-col gap-0 overflow-y-auto bg-sidebar p-0 text-sidebar-foreground"
            >
              <SheetTitle className="sr-only">Dashboard navigation</SheetTitle>
              <SheetDescription className="sr-only">Workspace pages and actions</SheetDescription>
              <div className="px-6 pt-7 pb-8">
                <Logo />
              </div>
              {sidebar}
            </SheetContent>
          </Sheet>
          </div>
        </header>
        <main
          id="main"
          tabIndex={-1}
          className="mx-auto max-w-[1296px] px-4 py-7 sm:px-8 md:py-10 xl:px-12 xl:py-12"
        >
          {children}
        </main>
      </div>
    </div>
  );
}

const views = [
  { id: "overview", label: "Overview", icon: LayoutDashboard },
  { id: "classrooms", label: "Classrooms", icon: BookOpen },
  { id: "meetings", label: "Meeting rooms", icon: Video },
  { id: "schools", label: "Schools", icon: School },
] as const;

const navItem =
  "flex min-h-10 w-full items-center gap-3 rounded-lg px-3 text-left text-sm font-semibold text-foreground transition-colors hover:bg-muted aria-[current=page]:bg-primary aria-[current=page]:text-primary-foreground aria-[current=page]:hover:bg-primary-hover dark:aria-[current=page]:bg-sidebar-primary dark:aria-[current=page]:text-sidebar-primary-foreground dark:aria-[current=page]:hover:bg-sidebar-accent";
function WorkspaceSidebar({
  view,
  user,
  roleLabel,
  canTeach,
  onNavigate,
  onSchoolChange,
  onAction,
  onSignOut,
}: {
  view: WorkspaceView | "admin" | "profile" | null;
  user: User;
  roleLabel: string | null;
  canTeach: boolean;
  onNavigate: () => void;
  onSchoolChange: (id: string) => void;
  onAction: (action: DashboardAction) => void;
  onSignOut: () => void;
}) {
  const { schools, activeSchool } = useStudentSchool();
  return (
    <>
      <nav aria-label="Dashboard" className="flex-1 overflow-y-auto px-4 pb-6">
        {user.role === "student" && activeSchool && (
          <div className="mb-5">
            {schools.length === 1 ? (
              <p className="rounded-lg border border-sidebar-border px-3 py-2 text-sm font-semibold wrap-anywhere">
                {activeSchool.name}
              </p>
            ) : (
              <select
                aria-label="Active school"
                className="h-10 w-full min-w-0 rounded-lg border border-sidebar-border bg-sidebar px-3 text-sm font-semibold text-sidebar-foreground"
                value={activeSchool.id}
                onChange={(event) => onSchoolChange(event.target.value)}
              >
                {schools.map((school) => (
                  <option key={school.id} value={school.id}>{school.name}</option>
                ))}
              </select>
            )}
          </div>
        )}
        <p className="mb-2 px-3 text-xs font-bold text-muted-foreground">Workspace</p>
        <ul className="space-y-1">
          {views.filter(({ id }) => id !== "schools" || user.role !== "student").map(({ id, label, icon: Icon }) => (
            <li key={id}>
              <Link
                to="/dashboard"
                search={id === "overview" ? {} : { view: id }}
                aria-current={view === id ? "page" : undefined}
                onClick={onNavigate}
                className={navItem}
                activeOptions={{ exact: true }}
                activeProps={{ "aria-current": view === id ? "page" : undefined }}
              >
                <Icon className="size-[18px] shrink-0" aria-hidden="true" /> {label}
              </Link>
            </li>
          ))}
          <li>
            <Link
              to="/profile"
              aria-current={view === "profile" ? "page" : undefined}
              onClick={onNavigate}
              className={navItem}
            >
              <UserRound className="size-[18px]" aria-hidden="true" /> Profile
            </Link>
          </li>
          {user.role === "admin" && (
            <li>
              <Link
                to="/admin"
                onClick={onNavigate}
                className={navItem}
                aria-current={view === "admin" ? "page" : undefined}
              >
                <Shield className="size-[18px]" aria-hidden="true" /> Admin
              </Link>
            </li>
          )}
        </ul>
        <div className="mt-6 border-t pt-5">
          <p className="mb-2 px-3 text-xs font-bold text-muted-foreground">Quick actions</p>
          <ul className="space-y-1">
            {canTeach && (
              <li>
                <button
                  type="button"
                  className={navItem + " cursor-pointer"}
                  onClick={() => onAction("classroom")}
                >
                  <Plus className="size-[18px]" aria-hidden="true" /> Create classroom
                </button>
              </li>
            )}
            <li>
              <button
                type="button"
                className={navItem + " cursor-pointer"}
                onClick={() => onAction("enroll")}
              >
                <DoorOpen className="size-[18px]" aria-hidden="true" /> Join a classroom
              </button>
            </li>
            {canTeach && (
              <li>
                <button
                  type="button"
                  className={navItem + " cursor-pointer"}
                  onClick={() => onAction("meeting")}
                >
                  <Video className="size-[18px]" aria-hidden="true" /> Start a meeting
                </button>
              </li>
            )}
            <li>
              <Link
                to="/join"
                search={{ sessionTab: true }}
                target="_blank"
                rel="noopener"
                onClick={onNavigate}
                className={navItem}
              >
                <Ticket className="size-[18px]" aria-hidden="true" /> Join by code
              </Link>
            </li>
          </ul>
        </div>
      </nav>
      <div className="mt-auto flex min-w-0 items-center gap-3 border-t p-4">
        <Link
          to="/profile"
          onClick={onNavigate}
          aria-label="Open your profile"
          className="flex min-w-0 flex-1 items-center gap-3 rounded-lg"
        >
          <AccountAvatar user={user} className="text-sm" />
          <div className="min-w-0">
            <p className="truncate text-sm font-bold">{user.name}</p>
            {roleLabel && <p className="text-xs text-muted-foreground">{roleLabel}</p>}
          </div>
        </Link>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="shrink-0 hover:bg-muted"
          aria-label="Sign out"
          onClick={onSignOut}
        >
          <LogOut aria-hidden="true" />
        </Button>
      </div>
    </>
  );
}

type Status = {
  tone: "success" | "info" | "warning" | "danger" | "neutral";
  label?: string;
};

const tones = {
  success: "bg-primary text-primary-foreground",
  info: "bg-info text-white",
  warning: "bg-warning text-white",
  danger: "bg-destructive text-white",
  neutral: "bg-status-neutral text-white",
};

const statuses: Record<string, Status> = {
  live: { tone: "success" },
  active: { tone: "success" },
  available: { tone: "success" },
  admitted: { tone: "success" },
  completed: { tone: "success" },
  approved: { tone: "info" },
  scheduled: { tone: "info" },
  processing: { tone: "info" },
  starting: { tone: "info" },
  waiting: { tone: "warning" },
  pending: { tone: "warning" },
  full: { tone: "warning", label: "At capacity" },
  paused: { tone: "neutral" },
  host: { tone: "neutral" },
  cancelled: { tone: "danger" },
  declined: { tone: "danger" },
  denied: { tone: "danger" },
  removed: { tone: "danger" },
  failed: { tone: "danger" },
  unavailable: { tone: "danger" },
};

export function StatusPill({ status, label, tone }: { status: string; label?: string; tone?: keyof typeof tones }) {
  const appearance = statuses[status];
  return (
    <span
      className={`inline-flex items-center rounded-md px-2 py-1 text-xs font-semibold capitalize ${tones[tone ?? appearance?.tone ?? "neutral"]}`}
    >
      {label ?? appearance?.label ?? status}
    </span>
  );
}
