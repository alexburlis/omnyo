import { useEffect, useMemo, type ReactNode } from "react";
import type { GlobalProvider } from "@ladle/react";
import { ThemeState } from "@ladle/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { WorkerPoolContextProvider } from "@pierre/diffs/react";
import { Provider as JotaiProvider, createStore } from "jotai";
import { MemoryRouter } from "react-router-dom";
import { z } from "zod";
import { AppToaster } from "../src/components/AppToaster";
import { RouteNavigationProvider } from "../src/components/ui/app-route-anchor";
import { TooltipProvider } from "@omnyo/shared-ui/tooltip";
import "@omnyo/shared-ui/icon-extended";
import {
  PreferredThemeOverride,
  setPreferredTheme,
} from "../src/hooks/useTheme";
import {
  createDiffWorker,
  getDiffWorkerPoolSize,
} from "../src/lib/diff-worker-pool";
import { createAppQueryClient } from "../src/lib/query-client";
import { ModelPickerStoryQueryProvider } from "./model-picker-query-provider";
import "./ladle.css";

const storyModelPickerMetaSchema = z.object({
  modelPickerCatalog: z.object({
    environmentIds: z.array(z.string()).readonly(),
  }),
});

function StoryModelPickerCatalog({
  storyMeta,
  children,
}: {
  storyMeta: unknown;
  children: ReactNode;
}) {
  const environmentIds = useMemo(() => {
    const parsed = storyModelPickerMetaSchema.safeParse(storyMeta);

    return parsed.success
      ? parsed.data.modelPickerCatalog.environmentIds
      : null;
  }, [storyMeta]);

  if (environmentIds === null) return children;

  return (
    <ModelPickerStoryQueryProvider environmentIds={environmentIds}>
      {children}
    </ModelPickerStoryQueryProvider>
  );
}

if (typeof window !== "undefined") {
  const params = new URLSearchParams(window.location.search);

  if (!params.has("theme")) {
    const stored = window.localStorage.getItem("omnyo.theme");

    if (stored === "light" || stored === "dark") {
      params.set("theme", stored);
      const next = `${window.location.pathname}?${params.toString()}${window.location.hash}`;
      window.history.replaceState(null, "", next);
    }
  }
}

const isCatalogFrame =
  typeof window !== "undefined" &&
  new URLSearchParams(window.location.search).has("frame");

export const Provider: GlobalProvider = ({
  globalState,
  storyMeta,
  children,
}) => {
  const isDark = globalState.theme === ThemeState.Dark;
  useEffect(() => {
    // INVARIANT: a catalog frame shows one theme without changing the reader's choice.
    if (isCatalogFrame) {
      document.documentElement.classList.toggle("dark", isDark);
    } else {
      setPreferredTheme(isDark ? "dark" : "light");
    }
  }, [isDark]);
  const store = useMemo(() => createStore(), []);

  const queryClient = useMemo(
    () =>
      createAppQueryClient({
        showMutationErrorToasts: false,
        defaultOptions: {
          mutations: {
            retry: false,
          },
          queries: {
            gcTime: Infinity,
            retry: false,
          },
        },
      }),
    [],
  );

  return (
    <MemoryRouter initialEntries={["/"]}>
      <RouteNavigationProvider>
        <JotaiProvider store={store}>
          <QueryClientProvider client={queryClient}>
            <WorkerPoolContextProvider
              poolOptions={{
                workerFactory: createDiffWorker,
                poolSize: getDiffWorkerPoolSize(),
              }}
              highlighterOptions={{}}
            >
              <TooltipProvider>
                <PreferredThemeOverride
                  value={isCatalogFrame ? (isDark ? "dark" : "light") : null}
                >
                  <div className="min-h-screen text-foreground">
                    <StoryModelPickerCatalog storyMeta={storyMeta}>
                      {children}
                    </StoryModelPickerCatalog>
                    <AppToaster />
                  </div>
                </PreferredThemeOverride>
              </TooltipProvider>
            </WorkerPoolContextProvider>
          </QueryClientProvider>
        </JotaiProvider>
      </RouteNavigationProvider>
    </MemoryRouter>
  );
};
