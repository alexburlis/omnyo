import { loadChunkWithRetry } from "../lib/chunk-recovery";

type GuideBundleModule = typeof import("./guide-bundle");

let pendingBundle: Promise<GuideBundleModule> | null = null;

/** Load and cache the lazy guide bundle chunk once across all guide routes. */
export function loadGuideBundle(): Promise<GuideBundleModule> {
  pendingBundle ??= loadChunkWithRetry(() => import("./guide-bundle")).catch(
    (error) => {
      pendingBundle = null;
      throw error;
    },
  );

  return pendingBundle;
}
