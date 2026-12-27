import { ClientOnly } from "@tanstack/react-router";
import { lazy, Suspense } from "react";

import { loadChunkWithRetry } from "../lib/chunk-recovery";

type PluginGuideModule = typeof import("./plugin-guide");

let pendingModule: Promise<PluginGuideModule> | null = null;

/** Preload the client-only plugin guide chunk once and cache the inflight promise. */
export function preloadPluginGuide(): Promise<PluginGuideModule> {
  pendingModule ??= loadChunkWithRetry(() => import("./plugin-guide")).catch(
    (error) => {
      pendingModule = null;
      throw error;
    },
  );

  return pendingModule;
}

export function warmPluginGuide() {
  if (typeof window === "undefined") return;

  void preloadPluginGuide().catch(() => {
    console.warn(
      "Could not preload the plugin guide. Opening the guide will retry.",
    );
  });
}

const PluginGuide = lazy(preloadPluginGuide);

export function LazyPluginGuide({
  initialSlideId,
  onSlideChange,
}: {
  initialSlideId?: string;
  onSlideChange?: (slideId: string) => void;
}) {
  const placeholder = <div aria-busy="true" className="min-h-96" />;

  return (
    <div className="app-theme">
      <ClientOnly fallback={placeholder}>
        <Suspense fallback={placeholder}>
          <PluginGuide
            initialSlideId={initialSlideId}
            onSlideChange={onSlideChange}
          />
        </Suspense>
      </ClientOnly>
    </div>
  );
}
