import { guideHead } from "./guide-head";
import type { Guide } from "./guide-types";

const GUIDE_MODULES = import.meta.glob<Guide>("./pages/*.tsx", {
  eager: true,
  import: "guide",
});

const GUIDES = new Map<string, Guide>(
  Object.entries(GUIDE_MODULES).map(([path, entry]) => [
    path.slice("./pages/".length, -".tsx".length),
    entry,
  ]),
);

/** Look up a bundled guide by slug. */
export function getBundledGuide(slug: string): Guide | undefined {
  return GUIDES.get(slug);
}

export { guideHead };
