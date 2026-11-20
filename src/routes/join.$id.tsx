import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { CalendarClock, LogIn, MailWarning, UserRound } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Logo } from "@/components/app/AppShell";
import { api, formatWhen, type Klass } from "@/lib/api";
import { loadRoomSession, loadSession, saveRoomSession, useSession } from "@/lib/session";

type JoinSearch = { invite?: string };

export const Route = createFileRoute("/join/$id")({
  head: () => ({ meta: [{ title: "Join class — Chalkline" }] }),
  validateSearch: (search: Record<string, unknown>): JoinSearch => ({
    invite: typeof search.invite === "string" ? search.invite : undefined,
  }),
  component: InviteJoin,
});

function InviteJoin() {
  const { id } = Route.useParams();
  const { invite } = Route.useSearch();
  const nav = useNavigate();
  const { user } = useSession();

  const [klass, setKlass] = useState<Klass | null>(null);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void loadSession();
  }, []);

  useEffect(() => {
    if (user) setName((prev) => prev || user.name);
  }, [user]);

  useEffect(() => {
    api
      .klass(id, invite)
      .then((k) => {
        setKlass(k);
        if (k.status === "ended")
          setError("This class has already ended, ask your host for a new link.");
      })
      .catch(() => setError("This class link is not valid. Ask your host for a fresh invitation."));
  }, [id, invite]);

  useEffect(() => {
    // already joined in this tab: go straight back in
    const saved = loadRoomSession(id);
    if (saved && saved.status === "admitted")
      setName((prev) => prev || saved.participant.display_name);
  }, [id]);

  async function join(e: React.FormEvent) {
    e.preventDefault();
    if (!invite && !user) {
      setError("This link is missing its invitation token. Ask your host to copy the full link.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const joinResult = user
        ? await api.join(id, name.trim() || user.name, invite)
        : await api.guestInviteJoin(invite as string, name.trim());
      saveRoomSession(id, joinResult);
      if (joinResult.status === "admitted") {
        void nav({ to: "/lobby/$id", params: { id } });
      } else {
        void nav({ to: "/room/$id", params: { id } });
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not join this class");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="chalk-grid grid min-h-screen place-items-center p-4">
      <div className="w-full max-w-md rounded-2xl border border-border/60 bg-card p-8 shadow-2xl">
        <Logo />
        {klass ? (
          <>
            <p className="mt-6 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              {klass.subject}
            </p>
            <h1 className="mt-1 text-2xl font-bold tracking-tight">{klass.title}</h1>
            <p className="mt-2 flex items-center gap-1.5 text-sm text-muted-foreground">
              <CalendarClock className="size-4" /> {formatWhen(klass.start_at)} ·{" "}
              {klass.duration_min} min
            </p>
            {klass.host_name && (
              <p className="mt-1 text-sm text-muted-foreground">Hosted by {klass.host_name}</p>
            )}
          </>
        ) : (
          <h1 className="mt-6 text-2xl font-bold tracking-tight">Joining class…</h1>
        )}

        <form onSubmit={join} className="mt-6 space-y-4">
          <div className="space-y-2">
            <Label htmlFor="name">Your display name</Label>
            <div className="relative">
              <UserRound className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                id="name"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="How others will see you"
                className="pl-9"
              />
            </div>
          </div>
          {error && (
            <p
              role="alert"
              className="flex items-start gap-2 rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive"
            >
              <MailWarning className="mt-0.5 size-4 shrink-0" /> {error}
            </p>
          )}
          <Button type="submit" className="w-full" disabled={busy}>
            {busy ? "Joining…" : user ? "Join class" : "Join as guest"}
          </Button>
          {!user && (
            <p className="text-center text-xs text-muted-foreground">
              No account needed.{" "}
              <a
                href="/login"
                className="font-semibold text-foreground underline underline-offset-4"
              >
                Sign in
              </a>{" "}
              if your host gave you one.
              <LogIn className="ml-1 inline size-3" />
            </p>
          )}
        </form>
      </div>
    </div>
  );
}
