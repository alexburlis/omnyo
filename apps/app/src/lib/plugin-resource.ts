import { identifyPluginError } from "./plugin-request-error";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useSyncExternalStore } from "react";
import type { PluginResourceOptions } from "@omnyo/plugin-sdk";
import {
  PluginStartupPending,
  usePluginResourceQuery,
} from "@omnyo/plugin-sdk/internal/plugin-resource";
import { usePluginId } from "@/components/plugin/plugin-context";
import { useThreadInitialLoadPending } from "@/components/thread/ThreadInitialLoad";
import { usePageBackgroundRefresh } from "@/lib/page-refresh-activity";
import {
  getPluginResourceGeneration,
  subscribePluginSlots,
} from "./plugin-slots";

export function usePluginErrorReporter() {
  const pluginId = usePluginId();

  return useCallback(
    (operation: string, cause: unknown) =>
      identifyPluginError(pluginId, operation, cause, "resource"),
    [pluginId],
  );
}

export function usePluginResource<T>(options: PluginResourceOptions<T>) {
  const pluginId = usePluginId();

  const generation = useSyncExternalStore(subscribePluginSlots, () =>
    getPluginResourceGeneration(pluginId),
  );

  const result = usePluginResourceQuery(
    {
      ...options,
      async load() {
        try {
          return await options.load();
        } catch (cause) {
          if (cause instanceof PluginStartupPending) throw cause;

          throw identifyPluginError(pluginId, "resource", cause, "resource");
        }
      },
    },
    [pluginId, generation],
    useQueryClient(),
  );

  useThreadInitialLoadPending(
    result.status === "loading" && result.data === undefined,
  );

  usePageBackgroundRefresh(
    `plugin-resource:${pluginId}:${JSON.stringify(options.key)}`,
    result.status === "loading" || result.isRefreshing,
  );

  return result;
}
