import { createRouter } from "@tanstack/react-router";
import { routeTree } from "./routeTree.gen";

export function getRouter() {
  return createRouter({
    routeTree,
    scrollRestoration: true,
    defaultPreload: "intent",
    defaultPreloadDelay: 25,
    defaultStaleTime: 5 * 60_000,
    defaultPreloadStaleTime: 5 * 60_000,
    defaultGcTime: 30 * 60_000,
  });
}

declare module "@tanstack/react-router" {
  interface Register {
    router: ReturnType<typeof getRouter>;
  }

  interface StaticDataRouteOption {
    ownsCanonical?: boolean;
  }
}
