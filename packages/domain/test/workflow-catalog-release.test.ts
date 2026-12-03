import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  sentryAutoSolveRelease,
  sentryAutoSolveWorkflow,
  weeklyContentFeedRelease,
  weeklyContentFeedWorkflow,
} from "../src/workflow-catalog-release.js";

describe("workflow-catalog-release", () => {
  it("matches the published sha256 digest of the canonical workflow payload", () => {
    const digest = createHash("sha256")
      .update(Buffer.from(weeklyContentFeedWorkflow, "utf8"))
      .digest("hex");

    expect(digest).toBe(weeklyContentFeedRelease.sha256);

    const autoSolveDigest = createHash("sha256")
      .update(Buffer.from(sentryAutoSolveWorkflow, "utf8"))
      .digest("hex");

    expect(autoSolveDigest).toBe(sentryAutoSolveRelease.sha256);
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

    const webAutoSolveRelease: unknown = JSON.parse(
      readFileSync(
        new URL(
          "../../../apps/web/src/workflow-catalog/sentry-auto-solve.release.json",
          import.meta.url,
        ),
        "utf8",
      ),
    );

    const webAutoSolveWorkflow = readFileSync(
      new URL(
        "../../../apps/web/src/workflow-catalog/sentry-auto-solve.state-machine.json",
        import.meta.url,
      ),
      "utf8",
    );

    expect(sentryAutoSolveRelease).toEqual(webAutoSolveRelease);
    expect(sentryAutoSolveWorkflow).toBe(webAutoSolveWorkflow);
  });
});
