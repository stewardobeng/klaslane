import { createFileRoute, Link } from "@tanstack/react-router";
import { ArrowRight } from "lucide-react";
import { Button } from "@/components/ui/button";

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

function Landing() {
  return (
    <section className="chalk-grid flex min-h-dvh flex-col items-center justify-center px-6 py-16 text-center">
      <p className="inline-flex items-center gap-2 rounded-full border border-border/70 bg-background/70 px-3 py-1 text-xs font-semibold text-muted-foreground">
        <span className="size-1.5 rounded-full bg-success" /> Self-hosted · no per-minute fees
      </p>

      <h1 className="mt-7 max-w-3xl text-balance text-5xl font-extrabold leading-[1.05] tracking-tight sm:text-6xl lg:text-7xl">
        Teach live, together.
      </h1>

      <p className="mt-6 max-w-2xl text-pretty text-lg text-muted-foreground">
        Chalkline is a complete virtual classroom: HD video, shared whiteboard, in-room tasks and
        recorded replays. Run it on your own server and keep every session.
      </p>

      <div className="mt-10 flex flex-wrap items-center justify-center gap-3">
        <Button size="lg" asChild>
          <Link to="/register">
            Start a class <ArrowRight className="ml-2 size-4" />
          </Link>
        </Button>
        <Button size="lg" variant="outline" asChild>
          <Link to="/join">Join with a code</Link>
        </Button>
      </div>

      <p className="mt-8 text-sm text-muted-foreground">
        Already have an account?{" "}
        <Link to="/login" className="font-semibold text-foreground underline underline-offset-4">
          Sign in
        </Link>
      </p>
    </section>
  );
}
