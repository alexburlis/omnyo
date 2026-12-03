import type { ComparisonBody } from "./comparison-types";

const BODY_MODULES = import.meta.glob<{ page: ComparisonBody }>(
  ["./pages/*.ts", "!./pages/*.meta.ts"],
  { eager: true },
);

const BY_SLUG = new Map<string, ComparisonBody>(
  Object.entries(BODY_MODULES).map(([path, entry]) => [
    path.slice("./pages/".length, -".ts".length),
    entry.page,
  ]),
);

/** Return bundled body content for a comparison slug. */
export function getComparisonBody(slug: string): ComparisonBody | undefined {
  return BY_SLUG.get(slug);
}
