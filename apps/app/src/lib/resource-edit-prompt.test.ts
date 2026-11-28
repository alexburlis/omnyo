import { describe, expect, it } from "vitest";
import { buildPluginEditThreadPrompt } from "@omnyo/shared-ui/resource-edit-prompt";

describe("resource edit thread prompts", () => {
  it("gives the thread an unambiguous writable resource locator", () => {
    expect(
      buildPluginEditThreadPrompt({
        name: "Pattern Atlas",
        path: "/Users/me/plugins/pattern-atlas",
      }),
    ).toBe(
      'Edit the Omnyo plugin "Pattern Atlas" at /Users/me/plugins/pattern-atlas. I want to ',
    );
  });
});
