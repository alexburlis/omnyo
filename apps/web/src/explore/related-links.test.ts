import { describe, expect, it } from "vitest";

import { GUIDES } from "../guides/guides";
import { workflowCatalog } from "../workflow-catalog/entries.server";
import { exploreCatalog } from "./entries.server";
import { getStaticExploreRelated } from "./related-links";

describe("static related explore links", () => {
  it("matches server exploreCatalog.relatedFor for every guide", () => {
    for (const guide of GUIDES) {
      expect(getStaticExploreRelated("guide", guide.slug)).toEqual(
        exploreCatalog.relatedFor("guide", guide.slug),
      );
    }
  });

  it("matches server exploreCatalog.relatedFor for every workflow", () => {
    for (const listing of workflowCatalog.listings) {
      expect(getStaticExploreRelated("workflow", listing.slug)).toEqual(
        exploreCatalog.relatedFor("workflow", listing.slug),
      );
    }
  });

  it("returns an empty array for unknown slugs", () => {
    expect(getStaticExploreRelated("guide", "nonexistent-slug")).toEqual([]);
    expect(getStaticExploreRelated("workflow", "nonexistent-slug")).toEqual([]);
  });
});
