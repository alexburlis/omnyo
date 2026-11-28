import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  weeklyContentFeedRelease,
  weeklyContentFeedWorkflow,
} from "../src/workflow-catalog-release.js";

describe("workflow-catalog-release", () => {
  it("matches the published sha256 digest of the canonical workflow payload", () => {
    const digest = createHash("sha256")
      .update(Buffer.from(weeklyContentFeedWorkflow, "utf8"))
      .digest("hex");

    expect(digest).toBe(weeklyContentFeedRelease.sha256);
  });

  it("stays synchronized with apps/web workflow-catalog generated files", () => {
    const webRelease: unknown = JSON.parse(
      readFileSync(
        new URL(
          "../../../apps/web/src/workflow-catalog/weekly-content-feed.release.json",
          import.meta.url,
        ),
        "utf8",
      ),
    );

    const webWorkflow = readFileSync(
      new URL(
        "../../../apps/web/src/workflow-catalog/weekly-content-feed.omnyoworkflow",
        import.meta.url,
      ),
      "utf8",
    );

    expect(weeklyContentFeedRelease).toEqual(webRelease);
    expect(weeklyContentFeedWorkflow).toBe(webWorkflow);
  });
});
