import { createFileRoute, Link } from "@tanstack/react-router";
import { ArrowLeft, FileText, Download, Users } from "lucide-react";
import { toast } from "sonner";
import { AppShell, RequireUser } from "@/components/app/AppShell";
import { fmtDate, fmtTime, useDemo } from "@/lib/demo";

export const Route = createFileRoute("/classes/$id")({
  head: () => ({ meta: [{ title: "Class history — Chalkline" }, { name: "description", content: "Chat transcript, shared files and task results from a past class." }, { property: "og:title", content: "Class history — Chalkline" }, { property: "og:description", content: "Chat transcript, shared files and task results from a past class." }] }),
  component: () => <RequireUser><AppShell><History /></AppShell></RequireUser>,
});

function History() {
  const { id } = Route.useParams();
  const c = useDemo().classes.find((x) => x.id === id);
  if (!c) return <p className="py-20 text-center text-muted-foreground">This class doesn't exist.</p>;
  return (
    <>
      <Link to="/dashboard" className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"><ArrowLeft className="size-4" />Back</Link>
      <h1 className="mt-3 text-3xl font-extrabold tracking-tight">{c.title}</h1>
      <p className="mt-1 text-muted-foreground">{fmtDate(c.start)} · {c.durationMin} min · <Users className="inline size-4" /> {c.attendees.length} attended</p>
      <div className="mt-8 grid gap-6 lg:grid-cols-5">
        <section className="rounded-xl border bg-card lg:col-span-3">
          <h2 className="border-b p-4 font-bold">Chat transcript</h2>
          {c.chat.length === 0 ? <p className="p-8 text-center text-sm text-muted-foreground">No messages were sent.</p> :
            <ol className="max-h-[480px] space-y-4 overflow-auto p-4">{c.chat.map((m) => <li key={m.id}><div className="text-sm"><span className="font-semibold">{m.name}</span> <span className="text-xs text-muted-foreground">{fmtTime(m.at)}</span></div><p className="text-sm">{m.text}</p></li>)}</ol>}
        </section>
        <div className="space-y-6 lg:col-span-2">
          <section className="rounded-xl border bg-card">
            <h2 className="border-b p-4 font-bold">Shared files</h2>
            {c.files.length === 0 ? <p className="p-6 text-center text-sm text-muted-foreground">No files shared.</p> :
              <ul>{c.files.map((f) => <li key={f.name} className="flex items-center gap-3 border-b p-4 last:border-0"><FileText className="size-5 text-primary" /><div className="flex-1"><div className="text-sm font-medium">{f.name}</div><div className="text-xs text-muted-foreground">{f.size}</div></div><button aria-label={`Download ${f.name}`} onClick={() => toast.info("Downloads work once the backend is connected.")} className="rounded p-1.5 hover:bg-secondary"><Download className="size-4" /></button></li>)}</ul>}
          </section>
          <section className="rounded-xl border bg-card">
            <h2 className="border-b p-4 font-bold">Task results</h2>
            {c.tasks.length === 0 ? <p className="p-6 text-center text-sm text-muted-foreground">No tasks were launched.</p> :
              <div className="space-y-5 p-4">{c.tasks.map((t) => <TaskResult key={t.id} t={t} />)}</div>}
          </section>
        </div>
      </div>
    </>
  );
}

export function TaskResult({ t }: { t: import("@/lib/demo").Task }) {
  const total = t.votes.reduce((a, b) => a + b, 0) || 1;
  return (
    <div>
      <p className="text-xs font-semibold uppercase tracking-wider text-primary">{t.kind === "file" ? "File submission" : t.kind}</p>
      <p className="font-medium">{t.title}</p>
      {t.kind === "file" ? (
        <ul className="mt-2 space-y-1 text-sm">{(t.submissions ?? []).length === 0 ? <li className="text-muted-foreground">No submissions yet.</li> : t.submissions!.map((s) => <li key={s.file} className="flex justify-between"><span>{s.name}</span><span className="text-muted-foreground">{s.file}</span></li>)}</ul>
      ) : (
        <ul className="mt-2 space-y-1.5">{t.options.map((o, i) => (
          <li key={o} className="text-sm">
            <div className="flex justify-between"><span>{o}{t.correct === i && <span className="ml-1.5 text-success">✓ correct</span>}</span><span className="text-muted-foreground">{t.votes[i] ?? 0} · {Math.round(((t.votes[i] ?? 0) / total) * 100)}%</span></div>
            <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-secondary"><div className={`h-full ${t.correct === i ? "bg-success" : "bg-primary"}`} style={{ width: `${((t.votes[i] ?? 0) / total) * 100}%` }} /></div>
          </li>))}</ul>
      )}
    </div>
  );
}
