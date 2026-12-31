import { describe, expect, it } from "vitest";
import { chatSubtitle } from "@omnyo/shared-ui/lib/chat-subtitle";

describe("chatSubtitle", () => {
  it("normalizes status prefixes, requests, and matching titles", () => {
    expect(chatSubtitle("Working: Checking CI status")).toBe(
      "Checking CI status",
    );
    expect(chatSubtitle("Could you please merge this PR?")).toBe(
      "Merge this PR?",
    );
    expect(chatSubtitle("Fix build error...", "Fix build error!")).toBeNull();
    expect(chatSubtitle("First sentence. Second sentence here.")).toBe(
      "First sentence. Second sentence here.",
    );
    expect(
      chatSubtitle(
        "First sentence is clearly done. Second sentence adds way more detail here.",
      ),
    ).toBe("First sentence is clearly done.");
    expect(
      chatSubtitle(
        "Primary status update · Secondary detail that pushes past forty eight characters",
      ),
    ).toBe("Primary status update");
    expect(
      chatSubtitle("Result: no completion assessment is available."),
    ).toBeNull();
  });

  it("completes in linear time on pathological repeated characters", () => {
    const start = performance.now();
    const bangs = "!".repeat(50_000);
    const tabs = "\t".repeat(50_000);

    expect(chatSubtitle(`Could you check ${bangs}`, `check${bangs}`)).toBe(
      "Check ?",
    );
    expect(chatSubtitle(`Summary${tabs}detail`)).toBe("Summary detail");
    expect(chatSubtitle(`Hello world${bangs}`)).toBe("Hello…");
    expect(performance.now() - start).toBeLessThan(250);
  });
});
