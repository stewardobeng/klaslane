import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { CalendarClock, Copy, Plus, Radio, Trash2, Users } from "lucide-react";
import { AppShell, RequireUser, StatusPill } from "@/components/app/AppShell";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { api, formatWhen, relativeTime, type Klass } from "@/lib/api";
import { useSession } from "@/lib/session";

export const Route = createFileRoute("/dashboard")({
  head: () => ({
    meta: [
      { title: "Dashboard — Chalkline" },
      { name: "description", content: "Your upcoming and past live classes." },
    ],
  }),
  component: () => (
    <RequireUser>
      <AppShell>
        <Dashboard />
      </AppShell>
    </RequireUser>
  ),
});

const toLocalInput = (iso: string) => {
  const d = new Date(iso);
  d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
  return d.toISOString().slice(0, 16);
};

function CreateClassDialog({
  open,
  onClose,
  onCreated,
}: {
  open: boolean;
  onClose: () => void;
  onCreated: () => void;
}) {
  const [form, setForm] = useState({
    title: "",
    subject: "",
    description: "",
    start_at: "",
    duration_min: 60,
    waiting_room: true,
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setError(null);
      setForm({
        title: "",
        subject: "",
        description: "",
        start_at: toLocalInput(new Date(Date.now() + 3600_000).toISOString()),
        duration_min: 60,
        waiting_room: true,
      });
    }
  }, [open]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const created = await api.createClass({
        title: form.title.trim(),
        subject: form.subject.trim() || "General",
        description: form.description.trim(),
        start_at: new Date(form.start_at).toISOString(),
        duration_min: form.duration_min,
        waiting_room: form.waiting_room,
      });
      toast.success("Class scheduled", { description: `Join code ${created.join_code}` });
      onCreated();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create the class");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={(v) => !v && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Schedule a class</DialogTitle>
        </DialogHeader>
        <form onSubmit={submit} className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="title">Title</Label>
            <Input
              id="title"
              required
              minLength={3}
              value={form.title}
              onChange={(e) => setForm({ ...form, title: e.target.value })}
              placeholder="Linear Algebra: Eigenvectors"
            />
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-2">
              <Label htmlFor="subject">Subject</Label>
              <Input
                id="subject"
                value={form.subject}
                onChange={(e) => setForm({ ...form, subject: e.target.value })}
                placeholder="Mathematics"
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="duration">Duration (minutes)</Label>
              <Input
                id="duration"
                type="number"
                min={5}
                max={480}
                value={form.duration_min}
                onChange={(e) => setForm({ ...form, duration_min: Number(e.target.value) })}
              />
            </div>
          </div>
          <div className="space-y-2">
            <Label htmlFor="start">Starts</Label>
            <Input
              id="start"
              type="datetime-local"
              required
              value={form.start_at}
              onChange={(e) => setForm({ ...form, start_at: e.target.value })}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="description">Description</Label>
            <Textarea
              id="description"
              rows={3}
              value={form.description}
              onChange={(e) => setForm({ ...form, description: e.target.value })}
              placeholder="What will you cover?"
            />
          </div>
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              className="size-4 accent-[var(--primary)]"
              checked={form.waiting_room}
              onChange={(e) => setForm({ ...form, waiting_room: e.target.checked })}
            />
            Use a waiting room for students
          </label>
          {error && (
            <p className="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive">
              {error}
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={busy}>
              {busy ? "Creating…" : "Create class"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function Dashboard() {
  const { user } = useSession();
  const [classes, setClasses] = useState<Klass[] | null>(null);
  const [tab, setTab] = useState<"upcoming" | "past">("upcoming");
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const canCreate = user?.role === "instructor" || user?.role === "admin";

  async function refresh() {
    try {
      setError(null);
      const all = await api.classes("mine");
      setClasses(all);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load classes");
    }
  }

  useEffect(() => {
    void refresh();
  }, []);

  const visible = (classes ?? []).filter((c) =>
    tab === "upcoming"
      ? c.status === "scheduled" || c.status === "live"
      : c.status === "ended" || c.status === "cancelled",
  );

  async function copyCode(code: string) {
    try {
      await navigator.clipboard.writeText(code);
      toast.success(`Join code ${code} copied`);
    } catch {
      toast.error("Copy failed");
    }
  }

  async function remove(id: string) {
    if (!confirm("Delete this class and its history?")) return;
    try {
      await api.deleteClass(id);
      toast.success("Class deleted");
      void refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not delete");
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Your classes</h1>
          <p className="text-sm text-muted-foreground">
            {user?.role === "student"
              ? "Classes you have joined or been invited to."
              : "Host live sessions and manage your schedule."}
          </p>
        </div>
        {canCreate && (
          <Button className="ml-auto" onClick={() => setCreating(true)}>
            <Plus className="mr-2 size-4" /> New class
          </Button>
        )}
      </div>

      <div className="inline-flex rounded-lg border border-border p-1">
        {(["upcoming", "past"] as const).map((t) => (
          <button
            key={t}
            onClick={() => setTab(t)}
            className={`rounded-md px-4 py-1.5 text-sm font-medium capitalize transition-colors ${tab === t ? "bg-secondary text-foreground" : "text-muted-foreground"}`}
          >
            {t}
          </button>
        ))}
      </div>

      {error && (
        <p className="rounded-lg bg-destructive/10 px-4 py-3 text-sm text-destructive">{error}</p>
      )}

      {classes === null && (
        <div className="grid gap-4 sm:grid-cols-2">
          <Skeleton className="h-40 rounded-2xl" />
          <Skeleton className="h-40 rounded-2xl" />
        </div>
      )}

      {classes !== null && visible.length === 0 && (
        <div className="rounded-2xl border border-dashed border-border/70 p-12 text-center">
          <CalendarClock className="mx-auto size-8 text-muted-foreground" />
          <p className="mt-3 font-semibold">Nothing here yet</p>
          <p className="mt-1 text-sm text-muted-foreground">
            {tab === "upcoming"
              ? canCreate
                ? "Schedule your first class to get started."
                : "Join a class with a code to see it here."
              : "Past classes will appear here."}
          </p>
        </div>
      )}

      <div className="grid gap-4 sm:grid-cols-2">
        {visible.map((c) => (
          <article
            key={c.id}
            className="group rounded-2xl border border-border/60 bg-card p-5 transition-shadow hover:shadow-lg"
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                  {c.subject}
                </p>
                <h2 className="mt-1 text-lg font-semibold leading-tight">{c.title}</h2>
              </div>
              <StatusPill status={c.status} />
            </div>
            <p className="mt-3 line-clamp-2 text-sm text-muted-foreground">
              {c.description || "No description"}
            </p>
            <dl className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
              <div className="flex items-center gap-1.5">
                <CalendarClock className="size-3.5" /> {formatWhen(c.start_at)} ·{" "}
                {relativeTime(c.start_at)}
              </div>
              <div className="flex items-center gap-1.5">
                <Users className="size-3.5" /> {c.participant_count}
              </div>
              {c.is_host && (
                <button
                  onClick={() => copyCode(c.join_code)}
                  className="flex items-center gap-1.5 hover:text-foreground"
                >
                  <Copy className="size-3.5" /> {c.join_code}
                </button>
              )}
            </dl>
            <div className="mt-5 flex items-center gap-2">
              {c.status === "ended" ? (
                <Button variant="outline" size="sm" asChild>
                  <Link to="/classes/$id" params={{ id: c.id }}>
                    View recap
                  </Link>
                </Button>
              ) : (
                <Button size="sm" asChild>
                  <Link to={c.is_host ? "/classes/$id" : "/lobby/$id"} params={{ id: c.id }}>
                    <Radio className="mr-1.5 size-3.5" />{" "}
                    {c.is_host ? "Open room controls" : "Join class"}
                  </Link>
                </Button>
              )}
              {c.is_host && (
                <>
                  <Button variant="ghost" size="sm" asChild>
                    <Link to="/classes/$id" params={{ id: c.id }}>
                      Manage
                    </Link>
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon"
                    className="ml-auto"
                    aria-label="Delete class"
                    onClick={() => remove(c.id)}
                  >
                    <Trash2 className="size-4" />
                  </Button>
                </>
              )}
            </div>
          </article>
        ))}
      </div>

      <CreateClassDialog open={creating} onClose={() => setCreating(false)} onCreated={refresh} />
    </div>
  );
}
