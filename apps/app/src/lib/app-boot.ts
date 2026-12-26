import { resetPluginPageSession } from "./plugin-session";
import type { QueryClient } from "@tanstack/react-query";
import { z } from "zod";
import {
  BOOT_API_PATH,
  formatBootPartList,
  type BootPartName,
} from "@omnyo/server-contract";
import { startBootCache } from "@/hooks/cache-owners/boot-cache-owner";
import { clearPluginResourceQueries } from "@/hooks/cache-owners/plugin-cache-owner";
import { fetchWithAppSurface } from "./app-surface";
import {
  getInstalledBootRealtimeSeq,
  installBootReads,
  parseBootOutcome,
  type BootOutcome,
  type PageBoot,
} from "./boot-reads";
import { indexedDbBootSnapshotStore } from "./boot-snapshot-store";
import { clearCachedEnvironmentProviderLists } from "./environment-provider-list-cache";
import { clearCachedModelCatalogs } from "./model-catalog-cache";
import { clearCachedProviderLists } from "./provider-list-cache";
import { clearCachedSidebarBootstrap } from "./sidebar-bootstrap-cache";
import { clearCachedThreadExecutionOptions } from "./thread-execution-options-cache";
import { wsManager } from "./ws";

const PAGE_BOOT_GLOBAL = "__omnyoBootV1";

const inlineBootResultSchema = z.object({
  status: z.number().int(),
  text: z.string(),
  receivedAt: z.number(),
});

function failedOutcome(): BootOutcome {
  return { kind: "failed" };
}

export function takeInlinePageBoot(source: unknown): PageBoot | null {
  if (typeof source !== "object" || source === null) return null;
  const version: unknown = Reflect.get(source, "version");
  const startedAt: unknown = Reflect.get(source, "startedAt");
  const promise: unknown = Reflect.get(source, "promise");
  const requestedParts: unknown = Reflect.get(source, "requestedParts");

  if (
    version !== 1 ||
    typeof startedAt !== "number" ||
    !(promise instanceof Promise)
  )
    return null;

  // INVARIANT: Route preload callbacks retain the inline object for the page lifetime.
  Reflect.deleteProperty(source, "promise");

  const outcome = promise.then((raw: unknown): BootOutcome => {
    const parsed = inlineBootResultSchema.safeParse(raw);

    return parsed.success ? parseBootOutcome(parsed.data) : failedOutcome();
  }, failedOutcome);

  return {
    startedAt,
    settled: Reflect.get(source, "settled") === true,
    ...(typeof requestedParts === "string"
      ? { requestedParts: new Set(requestedParts.split(",")) }
      : {}),
    outcome,
  };
}

async function requestBoot(
  parts: readonly BootPartName[],
): Promise<BootOutcome> {
  const search = new URLSearchParams({ parts: formatBootPartList(parts) });

  try {
    const response = await fetchWithAppSurface(
      `${window.location.origin}${BOOT_API_PATH}?${search.toString()}`,
    );

    return parseBootOutcome({
      status: response.status,
      text: await response.text(),
      receivedAt: Date.now(),
    });
  } catch {
    return failedOutcome();
  }
}

function clearLastKnownCaches(): void {
  resetPluginPageSession();
  clearCachedSidebarBootstrap();
  clearCachedProviderLists();
  clearCachedModelCatalogs();
  clearCachedEnvironmentProviderLists();
  clearCachedThreadExecutionOptions();
}

let activeBootCache: { persist(): Promise<void> } | null = null;

export function persistAppBootCacheNow(): void {
  void activeBootCache?.persist();
}

export async function startAppBootCache(
  queryClient: QueryClient,
): Promise<void> {
  let warned = false;

  const cache = await startBootCache({
    queryClient,
    origin: window.location.origin,
    page: takeInlinePageBoot(Reflect.get(window, PAGE_BOOT_GLOBAL)),
    store: indexedDbBootSnapshotStore,
    requestBoot,
    clearLastKnownCaches: () => {
      clearLastKnownCaches();
      clearPluginResourceQueries(queryClient);
    },
    install: (reads) => {
      installBootReads(reads);
      wsManager.onConnected((event) => {
        if (event.reconnected) {
          reads.openRefreshWindow();

          return;
        }

        void Promise.all([
          getInstalledBootRealtimeSeq(),
          wsManager.waitForInitialRealtimeSeq(),
        ]).then(([bootSeq, wsSeq]) => {
          if (bootSeq !== null && wsSeq !== null && bootSeq === wsSeq) return;
          reads.openRefreshWindow();
        });
      });
    },
    onBootFailure: () => {
      if (warned) return;
      warned = true;
      console.warn(
        "[Omnyo] The combined startup read failed; loading each item separately",
      );
    },
    onSnapshotReadTimeout: () => {
      console.warn(
        "[Omnyo] The saved startup copy did not open in time; starting without it",
      );
    },
  });

  activeBootCache = cache;
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") void cache.persist();
  });
}
