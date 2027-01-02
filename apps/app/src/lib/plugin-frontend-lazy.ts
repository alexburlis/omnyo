import type { PluginDeferredSurface } from "@omnyo/server-contract";
import {
  handlePluginFrontendBootError,
  markPluginFrontendBootStarted,
  markPluginFrontendLoadingDeadlineReached,
  markPluginFrontendsSettled,
  readPluginStartup,
} from "./plugin-frontend-boot-state";

type PluginFrontendModule = typeof import("./plugin-frontend");

export const PLUGIN_FRONTEND_LOADING_DEADLINE_MS = 3_000;

const PLUGIN_RUNTIME_IMPORT_DEADLINE_MS = 30_000;

export function createRetryingModuleLoader<T>(
  load: () => Promise<T>,
): () => Promise<T> {
  let pending: Promise<T> | null = null;

  return () => {
    pending ??= load().catch((error: unknown) => {
      pending = null;
      throw error;
    });

    return pending;
  };
}

const loadPluginFrontend = createRetryingModuleLoader<PluginFrontendModule>(
  () =>
    readPluginStartup(
      import("./plugin-frontend"),
      "Loading the plugin runtime",
      PLUGIN_RUNTIME_IMPORT_DEADLINE_MS,
      () => void bootPluginFrontends(),
    ),
);

let bootRequested = false;

const pendingDeferredSurfaces = new Set<PluginDeferredSurface>();

export function activatePluginDeferredSurface(
  surface: PluginDeferredSurface,
): void {
  if (pendingDeferredSurfaces.has(surface)) return;
  pendingDeferredSurfaces.add(surface);

  void loadPluginFrontend()
    .then((pluginFrontend) => {
      pluginFrontend.activatePluginDeferredSurface(surface);
    })
    .catch(() => {
      pendingDeferredSurfaces.delete(surface);
    });
}

export async function bootPluginFrontends(): Promise<void> {
  if (!bootRequested) {
    setTimeout(
      markPluginFrontendLoadingDeadlineReached,
      PLUGIN_FRONTEND_LOADING_DEADLINE_MS,
    );
  }

  bootRequested = true;
  markPluginFrontendBootStarted();

  try {
    const pluginFrontend = await loadPluginFrontend();
    await pluginFrontend.bootPluginFrontends();
  } catch (error) {
    handlePluginFrontendBootError(error);
    markPluginFrontendsSettled();
  }
}

export function schedulePluginFrontendReconcile(options?: {
  startIfUnrequested?: boolean;
}): void {
  if (!bootRequested) {
    if (options?.startIfUnrequested === true) {
      void bootPluginFrontends();
    }

    return;
  }

  void (async () => {
    try {
      const pluginFrontend = await loadPluginFrontend();
      pluginFrontend.invalidatePluginFrontendInventory();
      await pluginFrontend.bootPluginFrontends();
      pluginFrontend.schedulePluginFrontendReconcile();
    } catch {}
  })();
}

export async function retryPluginFrontends(): Promise<void> {
  const pluginFrontend = await loadPluginFrontend();
  await pluginFrontend.retryPluginFrontends();
}
