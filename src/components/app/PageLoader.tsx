import { BookOpen } from "lucide-react";

export const PAGE_LOADING_DELAY_MS = 280;

export function PageLoader({
  label = "Loading page…",
  delayed = false,
}: {
  label?: string;
  delayed?: boolean;
}) {
  return (
    <main className="grid min-h-dvh place-items-center bg-background p-6">
      <div
        role="status"
        className="page-loader grid justify-items-center gap-5"
        style={delayed ? { animationDelay: `${PAGE_LOADING_DELAY_MS}ms` } : undefined}
      >
        <div className="relative grid size-[4.5rem] place-items-center" aria-hidden="true">
          <div className="page-loader-orbit absolute inset-0 rounded-full" />
          <span className="relative grid size-12 place-items-center rounded-2xl bg-primary text-primary-foreground shadow-lg">
            <BookOpen className="size-6" strokeWidth={1.7} />
          </span>
        </div>
        <span className="text-center text-sm font-medium text-muted-foreground">{label}</span>
      </div>
    </main>
  );
}
