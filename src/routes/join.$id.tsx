import { ThemeToggle } from "@/components/app/ThemeToggle";
import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { CalendarClock, LogIn, MailWarning, UserRound } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Logo } from "@/components/app/AppShell";
import { api, ApiError, formatWhen, type Klass } from "@/lib/api";
import { rememberCallPreferences, useCallDisplayName } from "@/lib/call-preferences";
import { loadRoomSession, loadSession, roomPreferenceOwner, useSession } from "@/lib/session";
import { openLobbyInTab, openSessionTab } from "@/lib/session-tab";

type JoinSearch = { invite?: string };

export const Route = createFileRoute("/join/$id")({
  head: () => ({ meta: [{ title: "Join class — Klaslane" }] }),
  validateSearch: (search: Record<string, unknown>): JoinSearch => {
    const invite = search["invite"];
    return typeof invite === "string" ? { invite } : {};
  },
  component: InviteJoin,
});

function InviteJoin() {
  const { id } = Route.useParams();
  const { invite } = Route.useSearch();
  const { user, loading } = useSession();
  const owner = loading ? undefined : (user?.id ?? null);
  const saved = loadRoomSession(id);

  const [klass, setKlass] = useState<Klass | null>(null);
  const [preferredName, setName] = useCallDisplayName(
    owner,
    saved && roomPreferenceOwner(saved) === owner ? saved.participant.display_name : undefined,
  );
  const nameLocked = user?.role === "student" && Boolean(klass?.classroom_id);
  const checkingName = user?.role === "student" && !klass;
  const name = user && (nameLocked || checkingName) ? user.name : preferredName;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void loadSession();
  }, []);

  useEffect(() => {
    if (loading) return;
    let active = true;
    setKlass(null);
    setError(null);
    void api.klass(id, invite).then((k) => {
      if (!active) return;
      setKlass(k);
      if (k.status === "ended") {
        setError("This class has already ended, ask your host for a new link.");
      }
    }).catch((err: unknown) => {
      if (!active) return;
      const status = err instanceof ApiError ? err.status : undefined;
      if (status === 401) {
        setError(invite ? "Sign in to open this session, or ask your host for a fresh invitation." : "Sign in to open this session.");
      } else if (err instanceof ApiError && status === 403) {
        setError(err.message);
      } else {
        setError(status === 404
          ? "This class link is not valid. Ask your host for a fresh invitation."
          : "Could not check this class link. Try again shortly.");
      }
    });
    return () => { active = false; };
  }, [id, invite, loading, user?.id]);

  async function join(e: React.FormEvent) {
    e.preventDefault();
    if (busy || owner === undefined) return;
    if (!invite && !user) {
      setError("This link is missing its invitation token. Ask your host to copy the full link.");
      return;
    }
    setBusy(true);
    setError(null);
    let tab: Window | undefined;
    try {
      tab = openSessionTab();
      const joinResult = user
        ? await api.join(id, name.trim() || user.name, invite)
        : await api.guestInviteJoin(invite as string, name.trim());
      if (!joinResult.display_name_locked && name.trim())
        rememberCallPreferences(owner, { displayName: joinResult.participant.display_name });
      openLobbyInTab(tab, id, { ...joinResult, preferenceOwner: owner });
    } catch (err) {
      tab?.close();
      setError(err instanceof Error ? err.message : "Could not join this class");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="grid min-h-dvh place-items-center p-4">
      <div className="relative w-full max-w-md rounded-xl border bg-card p-5 sm:p-8">
        <ThemeToggle className="absolute top-3 right-3 size-9" />
        <Logo />
        {klass ? (
          <>
            <p className="mt-6 text-xs font-semibold uppercase tracking-wide text-muted-foreground wrap-anywhere">
              {klass.subject}
            </p>
            <h1 className="mt-1 text-3xl leading-tight font-bold tracking-[-0.045em] wrap-anywhere sm:text-4xl">
              {klass.title}
            </h1>
            <p className="mt-2 flex items-center gap-1.5 text-sm text-muted-foreground">
              <CalendarClock className="size-4" /> {formatWhen(klass.start_at)} ·{" "}
              {klass.duration_min} min
            </p>
            {klass.host_name && (
              <p className="mt-1 text-sm text-muted-foreground wrap-anywhere">Hosted by {klass.host_name}</p>
            )}
          </>
        ) : (
          <h1 className="mt-6 text-3xl leading-tight font-bold tracking-[-0.045em] wrap-anywhere sm:text-4xl">
            Joining class…
          </h1>
        )}

        <form onSubmit={join} className="mt-6 space-y-4">
          <div className="space-y-2">
            <Label htmlFor="name">Your display name</Label>
            <div className="relative">
              <UserRound className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                id="name"
                required
                disabled={loading}
                readOnly={nameLocked || checkingName}
                aria-describedby={nameLocked ? "invite-name-hint" : undefined}
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="pl-9"
              />
            </div>
            {nameLocked && (
              <p id="invite-name-hint" className="text-xs text-muted-foreground">
                This session uses your profile name.
              </p>
            )}
          </div>
          {error && (
            <p
              role="alert"
              className="flex items-start gap-2 rounded-md bg-destructive px-3 py-2 text-sm font-medium text-destructive-foreground"
            >
              <MailWarning className="mt-0.5 size-4 shrink-0" /> {error}
            </p>
          )}
          <Button type="submit" className="h-11 w-full" disabled={busy || loading || !klass || klass.status === "ended"}>
            {busy ? "Joining…" : user ? "Join class" : "Join as guest"}
          </Button>
          {!user && (
            <p className="text-center text-xs text-muted-foreground">
              {klass && invite ? "You can join with this invitation, or " : ""}
              <a
                href="/login"
                className="font-semibold text-foreground underline underline-offset-4"
              >
                Sign in
              </a>
              <LogIn className="ml-1 inline size-3" />
            </p>
          )}
        </form>
      </div>
    </div>
  );
}
