import { Link, useNavigate } from "@tanstack/react-router";
import { useEffect, type ReactNode } from "react";
import { GraduationCap, LayoutDashboard, LogOut, Shield, Video } from "lucide-react";
import { Button } from "@/components/ui/button";
import { loadSession, signOut, useSession } from "@/lib/session";

export function Logo() {
  return (
    <Link to="/" className="flex items-center gap-2 text-lg font-extrabold tracking-tight">
      <span className="grid size-8 place-items-center rounded-lg bg-primary text-primary-foreground">
        <GraduationCap className="size-5" />
      </span>
      Chalkline
    </Link>
  );
}

export function RequireUser({ children }: { children: ReactNode }) {
  const { user, loading } = useSession();
  const nav = useNavigate();
  useEffect(() => {
    void loadSession();
  }, []);
  useEffect(() => {
    if (!loading && !user) void nav({ to: "/login" });
  }, [loading, user, nav]);
  if (loading) {
    return (
      <div className="grid min-h-screen place-items-center">
        <div className="flex items-center gap-3 text-muted-foreground">
          <span className="size-2 animate-ping rounded-full bg-primary" /> Loading your workspace…
        </div>
      </div>
    );
  }
  if (!user) return null;
  return <>{children}</>;
}

export function AppShell({ children, wide }: { children: ReactNode; wide?: boolean }) {
  const { user } = useSession();
  const nav = useNavigate();

  return (
    <div className="min-h-screen bg-background">
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:absolute focus:left-2 focus:top-2 rounded bg-primary px-3 py-1 text-primary-foreground"
      >
        Skip to content
      </a>
      <header className="sticky top-0 z-30 border-b border-border/60 bg-background/85 backdrop-blur">
        <div
          className={`mx-auto flex h-16 items-center gap-4 px-4 ${wide ? "max-w-[1600px]" : "max-w-6xl"}`}
        >
          <Logo />
          <nav className="ml-4 hidden items-center gap-1 sm:flex" aria-label="Main">
            <Link
              to="/dashboard"
              className="rounded-md px-3 py-2 text-sm text-muted-foreground transition-colors hover:text-foreground"
              activeProps={{ className: "text-foreground bg-secondary" }}
            >
              <LayoutDashboard className="mr-1.5 inline size-4" />
              Dashboard
            </Link>
            <Link
              to="/join"
              className="rounded-md px-3 py-2 text-sm text-muted-foreground transition-colors hover:text-foreground"
              activeProps={{ className: "text-foreground bg-secondary" }}
            >
              <Video className="mr-1.5 inline size-4" />
              Join by code
            </Link>
            {user?.role === "admin" && (
              <Link
                to="/admin"
                className="rounded-md px-3 py-2 text-sm text-muted-foreground transition-colors hover:text-foreground"
                activeProps={{ className: "text-foreground bg-secondary" }}
              >
                <Shield className="mr-1.5 inline size-4" />
                Admin
              </Link>
            )}
          </nav>
          <div className="ml-auto flex items-center gap-3">
            {user && (
              <>
                <div className="hidden text-right sm:block">
                  <div className="text-sm font-semibold leading-tight">{user.name}</div>
                  <div className="text-xs capitalize text-muted-foreground">{user.role}</div>
                </div>
                <span className="grid size-9 place-items-center rounded-full bg-secondary text-sm font-bold uppercase">
                  {user.name.slice(0, 2)}
                </span>
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label="Sign out"
                  onClick={async () => {
                    await signOut();
                    void nav({ to: "/login" });
                  }}
                >
                  <LogOut className="size-4" />
                </Button>
              </>
            )}
          </div>
        </div>
      </header>
      <main id="main" className={`mx-auto px-4 py-8 ${wide ? "max-w-[1600px]" : "max-w-6xl"}`}>
        {children}
      </main>
    </div>
  );
}

export function StatusPill({ status }: { status: string }) {
  const map: Record<string, string> = {
    scheduled: "bg-secondary text-secondary-foreground",
    live: "bg-success/15 text-success",
    ended: "bg-muted text-muted-foreground",
    cancelled: "bg-destructive/15 text-destructive",
  };
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-semibold capitalize ${map[status] ?? "bg-secondary"}`}
    >
      {status === "live" && <span className="size-1.5 animate-pulse rounded-full bg-success" />}
      {status}
    </span>
  );
}
