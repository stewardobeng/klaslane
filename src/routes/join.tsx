import { createFileRoute, Outlet } from "@tanstack/react-router";

/**
 * Layout for the join flows.
 *
 * It must NOT gate on auth: `/join/$id` is the invitation link that anonymous guests open.
 * Keeping the auth check in here made every invite render the login screen instead.
 */
export const Route = createFileRoute("/join")({
  component: () => <Outlet />,
});
