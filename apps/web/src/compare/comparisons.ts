import { loadChunkWithRetry } from "../lib/chunk-recovery";
import type { ComparisonMeta } from "./comparison-types";

const META_MODULES = import.meta.glob<{ meta: ComparisonMeta }>(
  "./pages/*.meta.ts",
  { eager: true },
);

const METAS: readonly ComparisonMeta[] = Object.values(META_MODULES)
  .map((module) => module.meta)
  .sort((a, b) => a.name.localeCompare(b.name));

const BY_SLUG = new Map(METAS.map((meta) => [meta.slug, meta]));

export const comparisonMetas = () => METAS;

export const getComparisonMeta = (slug: string) => BY_SLUG.get(slug);

export const comparisonPath = (slug: string) => `/compare/${slug}`;

export const comparisonPaths = () =>
  METAS.map((meta) => comparisonPath(meta.slug));

let pendingBodies: Promise<{
  getComparisonBody: (
    slug: string,
  ) => ReturnType<typeof import("./comparison-bodies").getComparisonBody>;
}> | null = null;

export async function loadComparisonBody(slug: string) {
  pendingBodies ??= loadChunkWithRetry(() => import("./comparison-bodies")).catch(
    (error) => {
      pendingBodies = null;
      throw error;
    },
  );

  return (await pendingBodies).getComparisonBody(slug);
}
