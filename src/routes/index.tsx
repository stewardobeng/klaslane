import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { Video, PenTool, MessageSquare, ListChecks, Hand, FileText } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Logo } from "@/components/app/AppShell";
import { useDemo } from "@/lib/demo";

export const Route = createFileRoute("/")({
  head: () => ({
    meta: [
      { title: "Chalkline — Teach live, together" },
      { name: "description", content: "A virtual classroom with live video, shared whiteboard, chat, polls and quizzes." },
      { property: "og:title", content: "Chalkline — Teach live, together" },
      { property: "og:description", content: "A virtual classroom with live video, shared whiteboard, chat, polls and quizzes." },
    ],
  }),
  component: Landing,
});

const features = [
  { icon: Video, t: "HD video & screen share", d: "Grid and speaker layouts, pinning, active-speaker highlights." },
  { icon: PenTool, t: "Live whiteboard", d: "Pens, shapes, text, pages and PNG export — drawn together." },
  { icon: MessageSquare, t: "Class chat", d: "Persistent chat with emoji and unread badges." },
  { icon: ListChecks, t: "Polls & quizzes", d: "Launch tasks mid-class and see results live." },
  { icon: Hand, t: "Hand-raise queue", d: "Ordered queue the host can acknowledge." },
  { icon: FileText, t: "Shared documents", d: "Present PDFs and images page by page." },
];

function Landing() {
  const { user } = useDemo();
  const nav = useNavigate();
  const [code, setCode] = useState("");
  const [err, setErr] = useState("");
  const { classes } = useDemo();
  const join = (e: React.FormEvent) => {
    e.preventDefault();
    const c = classes.find((x) => x.code === code.trim().toLowerCase());
    if (!c) return setErr("No class found with that code. Try lin-alg-101.");
    nav({ to: "/lobby/$id", params: { id: c.id } });
  };
  return (
    <div className="min-h-screen chalk-grid">
      <header className="mx-auto flex h-16 max-w-6xl items-center px-4">
        <Logo />
        <div className="ml-auto flex gap-2">
          {user ? <Button asChild><Link to="/dashboard">Dashboard</Link></Button> : (
            <>
              <Button variant="ghost" asChild><Link to="/login">Sign in</Link></Button>
              <Button asChild><Link to="/register">Create account</Link></Button>
            </>
          )}
        </div>
      </header>
      <main className="mx-auto max-w-6xl px-4 pb-20">
        <section className="grid items-center gap-10 py-16 lg:grid-cols-2">
          <div>
            <p className="mb-4 inline-block rounded-full border px-3 py-1 text-xs font-semibold uppercase tracking-widest text-primary">Virtual classroom</p>
            <h1 className="text-5xl font-extrabold leading-[1.05] tracking-tight sm:text-6xl">Teach live.<br /><span className="text-primary">Draw together.</span></h1>
            <p className="mt-6 max-w-md text-lg text-muted-foreground">Chalkline brings video, a shared whiteboard, chat and in-class quizzes into one room your students can join from any browser.</p>
            <form onSubmit={join} className="mt-8 flex max-w-md flex-col gap-2 sm:flex-row" noValidate>
              <label htmlFor="code" className="sr-only">Join code</label>
              <Input id="code" placeholder="Enter a join code, e.g. lin-alg-101" value={code} onChange={(e) => { setCode(e.target.value); setErr(""); }} aria-invalid={!!err} aria-describedby="code-err" className="h-11" />
              <Button type="submit" size="lg" className="h-11" disabled={!code.trim()}>Join class</Button>
            </form>
            <p id="code-err" role="alert" className="mt-2 text-sm text-destructive">{err}</p>
          </div>
          <div className="relative rounded-2xl border bg-card p-3 shadow-2xl">
            <div className="grid grid-cols-2 gap-2">
              {["Dr. Kwame Asante", "Efua Owusu", "Kofi Boateng", "Abena Darko"].map((n, i) => (
                <div key={n} className={`relative aspect-video rounded-lg bg-tile ${i === 0 ? "speaking" : ""}`}>
                  <span className="absolute inset-0 m-auto grid size-12 place-items-center rounded-full bg-secondary font-bold">{n.replace("Dr. ", "").split(" ").map((p) => p[0]).join("")}</span>
                  <span className="absolute bottom-1.5 left-2 text-xs font-medium">{n}</span>
                </div>
              ))}
            </div>
          </div>
        </section>
        <section aria-labelledby="feat" className="py-10">
          <h2 id="feat" className="mb-8 text-2xl font-bold">Everything a live class needs</h2>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {features.map(({ icon: I, t, d }) => (
              <div key={t} className="rounded-xl border bg-card p-5">
                <I className="mb-3 size-6 text-primary" />
                <h3 className="font-semibold">{t}</h3>
                <p className="mt-1 text-sm text-muted-foreground">{d}</p>
              </div>
            ))}
          </div>
        </section>
      </main>
    </div>
  );
}
