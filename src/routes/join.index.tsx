import { ThemeToggle } from "@/components/app/ThemeToggle";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Logo } from "@/components/app/AppShell";
import { api } from "@/lib/api";
import { rememberCallPreferences, useCallDisplayName } from "@/lib/call-preferences";
import { loadSession, saveRoomSession, useSession } from "@/lib/session";
import { openLobbyInTab, openSessionTab } from "@/lib/session-tab";

export const Route = createFileRoute("/join/")({
  head: () => ({ meta: [{ title: "Join a meeting — Chalkline" }] }),
  validateSearch: (search: Record<string, unknown>) => ({
    sessionTab: search["sessionTab"] === true ? true : undefined,
  }),
  component: JoinByCode,
});

function JoinByCode() {
  const { user, loading } = useSession();
  const owner = loading ? undefined : (user?.id ?? null);
  const nav = useNavigate();
  const { sessionTab } = Route.useSearch();
  const [code, setCode] = useState("");
  const [name, setName] = useCallDisplayName(owner);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void loadSession();
  }, []);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (busy || owner === undefined) return;
    setBusy(true);
    setError(null);
    let tab: Window | undefined;
    try {
      if (!sessionTab) tab = openSessionTab();
      const result = await api.guestJoin(
        code.trim().toLowerCase(),
        name.trim() || user?.name || "Guest",
      );
      if (name.trim())
        rememberCallPreferences(owner, { displayName: result.participant.display_name });
      const join = { ...result, preferenceOwner: owner };
      if (tab) openLobbyInTab(tab, join.class_id, join);
      else {
        saveRoomSession(join.class_id, join);
        void nav({ to: "/lobby/$id", params: { id: join.class_id } });
      }
    } catch (err) {
      tab?.close();
      setError(err instanceof Error ? err.message : "Could not join with that code");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="grid min-h-dvh place-items-center p-4">
      <div className="relative w-full max-w-md rounded-xl border bg-card p-5 sm:p-8">
        <ThemeToggle className="absolute top-3 right-3 size-9" />
        <header className="text-center">
          <div className="flex justify-center">
            <Logo />
          </div>
          <h1 className="mt-6 text-3xl leading-tight font-bold tracking-[-0.045em] wrap-anywhere sm:text-4xl">
            Join a meeting
          </h1>
          <p className="mt-2 text-sm text-muted-foreground">
            Enter the meeting code from your host. No account needed.
          </p>
        </header>
        <form onSubmit={submit} className="mt-6 space-y-4">
          <div className="space-y-2">
            <Label htmlFor="code">Meeting code</Label>
            <Input
              id="code"
              required
              value={code}
              onChange={(e) => setCode(e.target.value)}
              placeholder="e.g. 41af-8c2d"
              className="font-mono tracking-wider"
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="name">Display name</Label>
            <Input
              id="name"
              required
              disabled={loading}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </div>
          {error && (
            <p
              role="alert"
              className="rounded-md bg-destructive px-3 py-2 text-sm font-medium text-destructive-foreground"
            >
              {error}
            </p>
          )}
          <Button type="submit" className="h-11 w-full" disabled={busy || loading}>
            {busy ? "Joining…" : "Continue"}
          </Button>
        </form>
        {!user && (
          <p className="mt-5 text-center text-xs text-muted-foreground">
            Joining a classroom?{" "}
            <Link
              to="/login"
              className="font-semibold text-foreground underline underline-offset-4"
            >
              Sign in
            </Link>
          </p>
        )}
      </div>
    </main>
  );
}
