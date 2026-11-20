import { Link, useNavigate } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { GraduationCap, LogOut, LayoutDashboard, Shield } from "lucide-react";
import { Button } from "@/components/ui/button";
import { demo, initials, useDemo } from "@/lib/demo";

export function Logo() {
  return (
    <Link to="/" className="flex items-center gap-2 font-extrabold tracking-tight text-lg">
      <span className="grid size-8 place-items-center rounded-lg bg-primary text-primary-foreground"><GraduationCap className="size-5" /></span>
      Chalkline
    </Link>
  );
}

export function AppShell({ children }: { children: ReactNode }) {
  const { user } = useDemo();
  const nav = useNavigate();
  return (
    <div className="min-h-screen">
      <a href="#main" className="sr-only focus:not-sr-only focus:absolute focus:left-2 focus:top-2 bg-primary text-primary-foreground px-3 py-1 rounded">Skip to content</a>
      <header className="sticky top-0 z-30 border-b bg-background/85 backdrop-blur">
        <div className="mx-auto flex h-16 max-w-6xl items-center gap-4 px-4">
          <Logo />
          <nav className="ml-4 hidden gap-1 sm:flex" aria-label="Main">
            <Link to="/dashboard" className="rounded-md px-3 py-2 text-sm text-muted-foreground hover:text-foreground" activeProps={{ className: "text-foreground bg-secondary" }}>
              <LayoutDashboard className="mr-1.5 inline size-4" />Dashboard
            </Link>
            {user?.role === "admin" && (
              <Link to="/admin" className="rounded-md px-3 py-2 text-sm text-muted-foreground hover:text-foreground" activeProps={{ className: "text-foreground bg-secondary" }}>
                <Shield className="mr-1.5 inline size-4" />Admin
              </Link>
            )}
          </nav>
          <div className="ml-auto flex items-center gap-3">
            {user && (
              <>
                <div className="hidden text-right sm:block">
                  <div className="text-sm font-semibold">{user.name}</div>
                  <div className="text-xs capitalize text-muted-foreground">{user.role}</div>
                </div>
                <span className="grid size-9 place-items-center rounded-full bg-secondary text-sm font-bold" aria-hidden>{initials(user.name)}</span>
                <Button variant="ghost" size="icon" aria-label="Sign out" onClick={() => { demo.logout(); nav({ to: "/login" }); }}><LogOut /></Button>
              </>
            )}
          </div>
        </div>
      </header>
      <main id="main" className="mx-auto max-w-6xl px-4 py-8">{children}</main>
    </div>
  );
}

export function RequireUser({ children }: { children: ReactNode }) {
  const { user } = useDemo();
  if (!user)
    return (
      <div className="grid min-h-screen place-items-center p-6 text-center">
        <div>
          <h1 className="text-2xl font-bold">Please sign in</h1>
          <p className="mt-2 text-muted-foreground">You need an account to view this page.</p>
          <Button asChild className="mt-6"><Link to="/login">Go to sign in</Link></Button>
        </div>
      </div>
    );
  return <>{children}</>;
}
