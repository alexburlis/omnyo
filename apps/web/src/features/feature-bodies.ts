import type { FeaturePageBody } from "./feature-types";

const BODY_MODULES = import.meta.glob<{ page: FeaturePageBody }>(
  ["./pages/*.ts", "!./pages/*.meta.ts"],
  { eager: true },
);

const BY_SLUG = new Map<string, FeaturePageBody>(
  Object.entries(BODY_MODULES).map(([path, entry]) => [
    path.slice("./pages/".length, -".ts".length),
    entry.page,
  ]),
);

/** Return bundled body content for a feature slug. */
export function getFeatureBody(slug: string): FeaturePageBody | undefined {
  return BY_SLUG.get(slug);
}
