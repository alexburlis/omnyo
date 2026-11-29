import type { ReactNode } from "react";
import { render, type RenderOptions } from "@testing-library/react";
import { createStore, Provider as JotaiProvider } from "jotai";
import {
  QueryClientProvider,
  type QueryClient,
  type QueryClientConfig,
} from "@tanstack/react-query";
import { MemoryRouter, type MemoryRouterProps } from "react-router-dom";
import { TooltipProvider } from "@omnyo/shared-ui/tooltip";
import { CompactViewportOverrideProvider } from "@omnyo/shared-ui/hooks/use-compact-viewport";
import { createQueryClientTestHarness } from "./queryClientTestHarness";

type JotaiStore = ReturnType<typeof createStore>;

interface RenderWithProvidersOptions extends Omit<RenderOptions, "wrapper"> {
  queryClient?: QueryClient;
  queryDefaults?: QueryClientConfig["defaultOptions"];
  store?: JotaiStore;
  router?: boolean | Omit<MemoryRouterProps, "children">;
  tooltip?: boolean;
  compactViewport?: boolean;
}

export function renderWithProviders(
  ui: ReactNode,
  {
    queryClient: providedQueryClient,
    queryDefaults,
    store: providedStore,
    router = false,
    tooltip = false,
    compactViewport,
    ...renderOptions
  }: RenderWithProvidersOptions = {},
) {
  const queryClient =
    providedQueryClient ??
    createQueryClientTestHarness(queryDefaults).queryClient;

  const store = providedStore ?? createStore();

  function Wrapper({ children }: { children: ReactNode }) {
    let content = children;

    if (tooltip) {
      content = <TooltipProvider>{content}</TooltipProvider>;
    }

    if (compactViewport !== undefined) {
      content = (
        <CompactViewportOverrideProvider isCompactViewport={compactViewport}>
          {content}
        </CompactViewportOverrideProvider>
      );
    }

    if (router) {
      const routerProps = router === true ? {} : router;

      content = <MemoryRouter {...routerProps}>{content}</MemoryRouter>;
    }

    return (
      <JotaiProvider store={store}>
        <QueryClientProvider client={queryClient}>
          {content}
        </QueryClientProvider>
      </JotaiProvider>
    );
  }

  return {
    ...render(ui, { wrapper: Wrapper, ...renderOptions }),
    queryClient,
    store,
  };
}
