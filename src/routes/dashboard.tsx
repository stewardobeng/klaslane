import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { CalendarClock, Copy, Pencil, Plus, Trash2, Video, History, CalendarX } from "lucide-react";
import { AppShell, RequireUser } from "@/components/app/AppShell";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Skeleton } from "@/components/ui/skeleton";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { demo, fmtDate, useDemo, type ClassItem } from "@/lib/demo";

export const Route = createFileRoute("/dashboard")({
  head: () => ({ meta: [{ title: "Dashboard — Chalkline" }, { name: "description", content: "Your upcoming and past live classes." }, { property: "og:title", content: "Dashboard — Chalkline" }, { property: "og:description", content: "Your upcoming and past live classes." }] }),
  component: () => <RequireUser><AppShell><Dashboard /></AppShell></RequireUser>,
});

const toLocal = (s: string) => { const d = new Date(s); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 16); };

function ClassForm({ initial, open, onClose }: { initial?: ClassItem | undefined; open: boolean; onClose: () => void }) {
  const [f, setF] = useState({ title: "", subject: "", description: "", start: "", durationMin: 60 });
  const [tried, setTried] = useState(false);
  useEffect(() => {
    if (open) { setTried(false); setF(initial ? { title: initial.title, subject: initial.subject, description: initial.description, start: toLocal(initial.start), durationMin: initial.durationMin } : { title: "", subject: "", description: "", start: toLocal(new Date(Date.now() + 86400000).toISOString()), durationMin: 60 }); }
  }, [open, initial]);
  const errs = { title: f.title.trim().length < 3 ? "Give the class a title (3+ characters)." : "", subject: f.subject.trim() ? "" : "Enter a subject.", start: f.start && new Date(f.start).getTime() > Date.now() - 60000 ? "" : "Pick a future date and time.", durationMin: f.durationMin >= 15 && f.durationMin <= 300 ? "" : "Between 15 and 300 minutes." };
  const save = (e: React.FormEvent) => {
    e.preventDefault(); setTried(true);
    if (Object.values(errs).some(Boolean)) return;
    demo.saveClass({ ...(initial ? { id: initial.id } : {}), ...f, start: new Date(f.start).toISOString() });
    toast.success(initial ? "Class updated" : "Class scheduled"); onClose();
  };
  const E = ({ k }: { k: keyof typeof errs }) => tried && errs[k] ? <p className="text-xs text-destructive">{errs[k]}</p> : null;
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader><DialogTitle>{initial ? "Edit or reschedule class" : "Schedule a class"}</DialogTitle><DialogDescription>Students can join with the code once it starts.</DialogDescription></DialogHeader>
        <form onSubmit={save} className="space-y-4" noValidate>
          <div className="space-y-1.5"><Label htmlFor="t">Title</Label><Input id="t" value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} /><E k="title" /></div>
          <div className="space-y-1.5"><Label htmlFor="s">Subject</Label><Input id="s" value={f.subject} onChange={(e) => setF({ ...f, subject: e.target.value })} /><E k="subject" /></div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5"><Label htmlFor="d">Starts</Label><Input id="d" type="datetime-local" value={f.start} onChange={(e) => setF({ ...f, start: e.target.value })} /><E k="start" /></div>
            <div className="space-y-1.5"><Label htmlFor="m">Minutes</Label><Input id="m" type="number" min={15} max={300} value={f.durationMin} onChange={(e) => setF({ ...f, durationMin: +e.target.value })} /><E k="durationMin" /></div>
          </div>
          <div className="space-y-1.5"><Label htmlFor="desc">Description</Label><Textarea id="desc" value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} /></div>
          <DialogFooter><Button type="button" variant="ghost" onClick={onClose}>Cancel</Button><Button type="submit">{initial ? "Save changes" : "Schedule"}</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function Dashboard() {
  const { user, classes } = useDemo();
  const [loading, setLoading] = useState(true);
  const [tab, setTab] = useState<"upcoming" | "past">("upcoming");
  const [editing, setEditing] = useState<ClassItem | undefined>();
  const [formOpen, setFormOpen] = useState(false);
  const [del, setDel] = useState<ClassItem | null>(null);
  useEffect(() => { const t = setTimeout(() => setLoading(false), 500); return () => clearTimeout(t); }, []);
  const isHost = user?.role !== "student";
  const list = classes.filter((c) => (tab === "upcoming" ? c.status === "scheduled" : c.status === "ended")).sort((a, b) => (tab === "upcoming" ? 1 : -1) * (+new Date(a.start) - +new Date(b.start)));
  return (
    <>
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div><h1 className="text-3xl font-extrabold tracking-tight">Hello, {user?.name.replace("Dr. ", "").split(" ")[0]}</h1><p className="mt-1 text-muted-foreground">{isHost ? "Manage and launch your classes." : "Your enrolled classes."}</p></div>
        {isHost && <Button onClick={() => { setEditing(undefined); setFormOpen(true); }}><Plus />Schedule class</Button>}
      </div>
      <div role="tablist" className="mt-8 inline-flex rounded-lg bg-secondary p-1">
        {(["upcoming", "past"] as const).map((t) => (
          <button key={t} role="tab" aria-selected={tab === t} onClick={() => setTab(t)} className={`rounded-md px-4 py-1.5 text-sm font-medium capitalize ${tab === t ? "bg-background shadow" : "text-muted-foreground"}`}>{t}</button>
        ))}
      </div>
      <div className="mt-6 grid gap-4 md:grid-cols-2">
        {loading ? Array.from({ length: 4 }, (_, i) => <Skeleton key={i} className="h-44 rounded-xl" />) :
          list.length === 0 ? (
            <div className="col-span-full rounded-xl border border-dashed p-12 text-center">
              <CalendarX className="mx-auto size-10 text-muted-foreground" />
              <p className="mt-3 font-semibold">No {tab} classes</p>
              <p className="text-sm text-muted-foreground">{isHost && tab === "upcoming" ? "Schedule one to get started." : "They'll show up here."}</p>
            </div>
          ) : list.map((c) => (
            <article key={c.id} className="flex flex-col rounded-xl border bg-card p-5">
              <div className="flex items-start justify-between gap-2">
                <span className="rounded-full bg-secondary px-2.5 py-0.5 text-xs font-semibold text-primary">{c.subject}</span>
                {c.status === "scheduled" && (
                  <button className="flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground" onClick={() => { navigator.clipboard?.writeText(c.code); toast.success("Join code copied"); }} aria-label={`Copy join code ${c.code}`}><Copy className="size-3" />{c.code}</button>
                )}
              </div>
              <h2 className="mt-3 text-lg font-bold">{c.title}</h2>
              <p className="mt-1 line-clamp-2 text-sm text-muted-foreground">{c.description}</p>
              <p className="mt-3 flex items-center gap-1.5 text-sm"><CalendarClock className="size-4 text-muted-foreground" />{fmtDate(c.start)} · {c.durationMin} min</p>
              <div className="mt-4 flex flex-wrap gap-2 pt-1">
                {c.status === "scheduled" ? (
                  <>
                    <Button asChild size="sm"><Link to="/lobby/$id" params={{ id: c.id }}><Video />{isHost ? "Start" : "Join"}</Link></Button>
                    {isHost && <><Button size="sm" variant="secondary" onClick={() => { setEditing(c); setFormOpen(true); }}><Pencil />Edit</Button><Button size="sm" variant="ghost" className="text-destructive" onClick={() => setDel(c)} aria-label={`Delete ${c.title}`}><Trash2 /></Button></>}
                  </>
                ) : <Button asChild size="sm" variant="secondary"><Link to="/classes/$id" params={{ id: c.id }}><History />View history</Link></Button>}
              </div>
            </article>
          ))}
      </div>
      <ClassForm open={formOpen} initial={editing} onClose={() => setFormOpen(false)} />
      <AlertDialog open={!!del} onOpenChange={(o) => !o && setDel(null)}>
        <AlertDialogContent>
          <AlertDialogHeader><AlertDialogTitle>Delete “{del?.title}”?</AlertDialogTitle><AlertDialogDescription>Students will no longer be able to join. This can't be undone.</AlertDialogDescription></AlertDialogHeader>
          <AlertDialogFooter><AlertDialogCancel>Keep</AlertDialogCancel><AlertDialogAction className="bg-destructive text-destructive-foreground hover:bg-destructive/90" onClick={() => { if (del) demo.deleteClass(del.id); toast.success("Class deleted"); }}>Delete</AlertDialogAction></AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
