import { createFileRoute, Link } from "@tanstack/react-router";
import { ArrowRight, MonitorUp, PencilLine, Radio, ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Logo } from "@/components/app/AppShell";

export const Route = createFileRoute("/")({
  head: () => ({
    meta: [
      { title: "Chalkline — Teach live, together" },
      {
        name: "description",
        content:
          "Live virtual classrooms with HD video, shared whiteboard, chat and session recording.",
      },
    ],
  }),
  component: Landing,
});

const features = [
  {
    icon: Radio,
    title: "Real-time HD classrooms",
    body: "Self-hosted WebRTC with adaptive quality, screen share and active speaker detection.",
  },
  {
    icon: PencilLine,
    title: "Shared whiteboard",
    body: "Multi-page canvas with pen, shapes and host-granted drawing permissions.",
  },
  {
    icon: MonitorUp,
    title: "Session recording",
    body: "One click records the class to MP4. Learners get the replay afterwards.",
  },
  {
    icon: ShieldCheck,
    title: "Roles and moderation",
    body: "Waiting rooms, mute-all, remove participant and room lock, enforced server-side.",
  },
];

function Landing() {
  return (
    <div className="min-h-screen">
      <header className="mx-auto flex h-20 max-w-6xl items-center px-4">
        <Logo />
        <div className="ml-auto flex items-center gap-2">
          <Button variant="ghost" asChild>
            <Link to="/login">Sign in</Link>
          </Button>
          <Button asChild>
            <Link to="/register">Get started</Link>
          </Button>
        </div>
      </header>

      <section className="chalk-grid border-y border-border/60">
        <div className="mx-auto max-w-6xl px-4 py-24 text-center">
          <p className="inline-flex items-center gap-2 rounded-full border border-border/70 bg-background/70 px-3 py-1 text-xs font-semibold text-muted-foreground">
            <span className="size-1.5 rounded-full bg-success" /> Self-hosted · no per-minute fees
          </p>
          <h1 className="mx-auto mt-6 max-w-3xl text-balance text-5xl font-extrabold leading-[1.05] tracking-tight sm:text-6xl">
            Teach live, together.
          </h1>
          <p className="mx-auto mt-5 max-w-2xl text-pretty text-lg text-muted-foreground">
            Chalkline is a complete virtual classroom: HD video, shared whiteboard, in-room tasks
            and recorded replays. Run it on your own server and keep every session.
          </p>
          <div className="mt-9 flex flex-wrap items-center justify-center gap-3">
            <Button size="lg" asChild>
              <Link to="/register">
                Start a class <ArrowRight className="ml-2 size-4" />
              </Link>
            </Button>
            <Button size="lg" variant="outline" asChild>
              <Link to="/join">Join with a code</Link>
            </Button>
          </div>
        </div>
      </section>

      <section className="mx-auto max-w-6xl px-4 py-20">
        <div className="grid gap-5 sm:grid-cols-2">
          {features.map((f) => (
            <div key={f.title} className="rounded-2xl border border-border/60 bg-card p-6">
              <span className="grid size-10 place-items-center rounded-xl bg-primary/10 text-primary">
                <f.icon className="size-5" />
              </span>
              <h2 className="mt-4 text-lg font-semibold">{f.title}</h2>
              <p className="mt-1.5 text-sm text-muted-foreground">{f.body}</p>
            </div>
          ))}
        </div>
      </section>

      <footer className="border-t border-border/60">
        <div className="mx-auto flex max-w-6xl flex-col gap-2 px-4 py-8 text-sm text-muted-foreground sm:flex-row sm:items-center">
          <span>© {new Date().getFullYear()} Chalkline</span>
          <span className="sm:ml-auto">Built on LiveKit · FastAPI · PostgreSQL</span>
        </div>
      </footer>
    </div>
  );
}
