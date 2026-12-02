import { ThemeToggle } from "@/components/app/ThemeToggle";
import { createFileRoute, Link } from "@tanstack/react-router";
import { ArrowUpRightIcon } from "@phosphor-icons/react/ssr";
import { Logo } from "@/components/app/AppShell";
import { Button } from "@/components/ui/button";
import { publicEntryHeaders, redirectSignedIn } from "@/lib/public-entry";

export const Route = createFileRoute("/")({
  beforeLoad: redirectSignedIn,
  headers: () => publicEntryHeaders,
  head: () => ({
    meta: [
      { title: "Klaslane — Online classrooms for live teaching" },
      {
        name: "description",
        content:
          "Host a live class with video, screen sharing, a whiteboard, and recorded replays.",
      },
    ],
  }),
  component: Landing,
});

function Landing() {
  return (
    <div className="flex min-h-dvh flex-col sm:h-dvh">
      <header className="shrink-0 border-b bg-card">
        <div className="mx-auto flex min-h-16 max-w-[1336px] items-center justify-between gap-3 px-4 sm:px-8 lg:px-12">
          <Logo />
          <nav aria-label="Main" className="flex items-center gap-2 text-sm font-medium sm:gap-4">
            <Link
              to="/join"
              search={{ sessionTab: true }}
              target="_blank"
              rel="noopener"
              className="hidden font-semibold text-foreground underline-offset-4 hover:underline sm:inline"
            >
              Join a meeting
            </Link>
            <ThemeToggle />
            <Button asChild variant="outline" className="px-3 sm:px-4">
              <Link to="/login">Sign in</Link>
            </Button>
          </nav>
        </div>
      </header>
      <main className="mx-auto flex w-full max-w-[1336px] flex-1 flex-col justify-center px-4 py-[clamp(0.625rem,2.5dvh,1.25rem)] sm:px-5 md:px-8 md:py-[clamp(0.75rem,4dvh,3rem)] lg:px-12">
        <section className="grid items-center gap-[clamp(1rem,3dvh,2rem)] sm:min-h-min sm:flex-1 sm:grid-cols-2 md:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)] xl:gap-16">
          <div>
            <h1 className="text-[clamp(2rem,min(5.3vw,9.5dvh),5rem)] leading-[0.99] font-bold tracking-[-0.06em]">
              A classroom
              <br />
              without walls
            </h1>
            <p className="mt-[clamp(0.625rem,2.5dvh,1.5rem)] max-w-[35ch] text-sm leading-relaxed text-muted-foreground sm:text-base xl:text-lg">
              Create a classroom students can return to for live lessons, shared resources, and
              recordings.
            </p>
            <div className="mt-[clamp(0.875rem,3.5dvh,2rem)] flex flex-wrap items-center gap-2 md:gap-3">
              <Button asChild size="lg" className="h-10 px-3 lg:h-12 lg:px-5">
                <Link to="/register">
                  Create Account{" "}
                  <ArrowUpRightIcon
                    className="hidden min-[360px]:block sm:hidden md:block"
                    weight="bold"
                    aria-hidden="true"
                  />
                </Link>
              </Button>
              <Button asChild variant="outline" size="lg" className="h-10 px-3 lg:h-12 lg:px-5">
                <Link to="/join" search={{ sessionTab: true }} target="_blank" rel="noopener">
                  Join a meeting
                </Link>
              </Button>
            </div>
          </div>
          <figure className="relative aspect-[1.5] max-h-[min(29dvh,19rem)] w-full overflow-hidden rounded-xl sm:aspect-auto sm:h-full sm:max-h-[34rem]">
            <img
              className="absolute inset-0 size-full object-cover object-[50%_76%]"
              src="/online-class.jpg"
              width={1500}
              height={2250}
              alt="A woman teaching from her laptop with a book open on the desk"
              fetchPriority="high"
            />
          </figure>
        </section>
      </main>
      <footer className="shrink-0 bg-primary text-primary-foreground dark:border-t dark:bg-sidebar dark:text-sidebar-foreground [&_a:focus-visible]:outline-primary-foreground">
        <div className="mx-auto flex max-w-[1336px] flex-wrap items-center justify-between gap-x-6 gap-y-2 px-4 py-3 sm:px-8 md:py-5 lg:px-12">
          <Logo inverse />
          <nav
            aria-label="Footer"
            className="flex flex-wrap gap-x-4 gap-y-2 text-xs font-semibold sm:gap-x-6 sm:text-sm"
          >
            <Link
              to="/join"
              search={{ sessionTab: true }}
              target="_blank"
              rel="noopener"
              className="underline-offset-4 hover:underline"
            >
              Join a meeting
            </Link>
            <Link to="/register" className="underline-offset-4 hover:underline">
              Create Account
            </Link>
            <Link to="/login" className="underline-offset-4 hover:underline">
              Sign in
            </Link>
          </nav>
        </div>
      </footer>
    </div>
  );
}
