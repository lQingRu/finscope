import { createRootRoute, createRoute, createRouter, Outlet } from "@tanstack/react-router";
import { SessionGate } from "../session/session-gate";

const rootRoute = createRootRoute({ component: Outlet });
const workspaceRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: "workspace",
  component: SessionGate,
});
const overviewRoute = createRoute({ getParentRoute: () => workspaceRoute, path: "/" });
const accountsRoute = createRoute({
  getParentRoute: () => workspaceRoute,
  path: "/accounts",
  validateSearch: (search: Record<string, unknown>): { open?: boolean } => ({
    open: search.open === true || undefined,
  }),
});
function validateAccountSearch(search: Record<string, unknown>): { account?: string } {
  return {
    account: search.account === undefined ? undefined : typeof search.account === "string" ? search.account : "",
  };
}

const transactionsRoute = createRoute({
  getParentRoute: () => workspaceRoute,
  path: "/transactions",
  validateSearch: validateAccountSearch,
});
const investmentsRoute = createRoute({
  getParentRoute: () => workspaceRoute,
  path: "/investments",
  validateSearch: validateAccountSearch,
});
export const router = createRouter({
  routeTree: rootRoute.addChildren([workspaceRoute.addChildren([overviewRoute, accountsRoute, transactionsRoute, investmentsRoute])]),
});

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}
