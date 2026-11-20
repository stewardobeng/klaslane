import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { KeyRound } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Logo } from "@/components/app/AppShell";
import { api } from "@/lib/api";
import { loadSession, saveRoomSession, useSession } from "@/lib/session";

export const Route = createFileRoute("/join/")({
  head: () => ({ meta: [{ title: "Join a class — Chalkline" }] }),
  component: JoinByCode,
});

function JoinByCode() {
  const { user } = useSession();
  const nav = useNavigate();
  const [code, setCode] = useState("");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void loadSession();
  }, []);

  useEffect(() => {
    if (user) setName((prev) => prev || user.name);
  }, [user]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const join = await api.guestJoin(
        code.trim().toLowerCase(),
        name.trim() || user?.name || "Guest",
      );
      saveRoomSession(join.class_id, join);
      void nav({
        to: join.status === "admitted" ? "/lobby/$id" : "/room/$id",
        params: { id: join.class_id },
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not join with that code");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="chalk-grid grid min-h-screen place-items-center p-4">
      <div className="w-full max-w-md rounded-2xl border border-border/60 bg-card p-8 shadow-2xl">
        <Logo />
        <span className="mt-6 grid size-11 place-items-center rounded-xl bg-primary/10 text-primary">
          <KeyRound className="size-5" />
        </span>
        <h1 className="mt-4 text-2xl font-bold tracking-tight">Join a class</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Enter the join code your instructor shared. No account needed.
        </p>
        <form onSubmit={submit} className="mt-6 space-y-4">
          <div className="space-y-2">
            <Label htmlFor="code">Join code</Label>
            <Input
              id="code"
              required
              value={code}
              onChange={(e) => setCode(e.target.value)}
              placeholder="lin-alg-101"
              className="font-mono tracking-wider"
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="name">Display name</Label>
            <Input
              id="name"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="How others will see you"
            />
          </div>
          {error && (
            <p className="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive">
              {error}
            </p>
          )}
          <Button type="submit" className="w-full" disabled={busy}>
            {busy ? "Joining…" : "Continue"}
          </Button>
        </form>
        {!user && (
          <p className="mt-5 text-center text-xs text-muted-foreground">
            Have an invitation link? Open it directly.{" "}
            <a href="/login" className="font-semibold text-foreground underline underline-offset-4">
              Sign in
            </a>
          </p>
        )}
      </div>
    </div>
  );
}
