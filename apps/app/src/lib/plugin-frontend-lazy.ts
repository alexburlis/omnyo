import type { PluginDeferredSurface } from "@omnyo/server-contract";
import {
  markPluginFrontendBootStarted,
  markPluginFrontendsSettled,
} from "./plugin-frontend-boot-state";

type PluginFrontendModule = typeof import("./plugin-frontend");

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
  () => import("./plugin-frontend"),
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
  bootRequested = true;
  markPluginFrontendBootStarted();

  try {
    const pluginFrontend = await loadPluginFrontend();
    await pluginFrontend.bootPluginFrontends();
  } catch (error) {
    console.warn(
      `plugin runtime load failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  } finally {
    markPluginFrontendsSettled();
  }
}

export function schedulePluginFrontendReconcile(): void {
  if (!bootRequested) return;
  void (async () => {
    try {
      const pluginFrontend = await loadPluginFrontend();
      await pluginFrontend.bootPluginFrontends();
      pluginFrontend.schedulePluginFrontendReconcile();
    } catch {}
  })();
}
