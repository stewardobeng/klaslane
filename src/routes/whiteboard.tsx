import { createClientOnlyFn } from "@tanstack/react-start";
import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState, type ComponentType } from "react";

export const Route = createFileRoute("/whiteboard")({
  head: () => ({ meta: [{ title: "Board — Klaslane" }] }),
  validateSearch: (query: Record<string, unknown>): { session?: string } =>
    typeof query["session"] === "string" ? { session: query["session"] } : {},
  component: WhiteboardTab,
});

const loadWhiteboard = createClientOnlyFn(() => import("@/components/app/SharedWhiteboard"));

function WhiteboardTab() {
  const { session } = Route.useSearch();
  const [Board, setBoard] = useState<ComponentType<{ session?: string }> | null>(null);
  const [error, setError] = useState(false);

  useEffect(() => {
    let active = true;
    void loadWhiteboard()
      .then(({ default: Component }) => {
        if (active) setBoard(() => Component);
      })
      .catch(() => {
        if (active) setError(true);
      });
    return () => {
      active = false;
    };
  }, []);

  if (Board) return <Board key={session} {...(session ? { session } : {})} />;
  return (
    <p role="status" className="p-6">
      {error ? "Could not open the board." : "Opening board…"}
    </p>
  );
}
