import { describe, expect, it } from "vitest";
import type { PluginThreadListSlot } from "@/lib/plugin-slots";
import {
  AUTOMATIC_REPLACEMENT_PROVIDER,
  BUILT_IN_REPLACEMENT_PROVIDER,
  normalizeThreadListPreference,
  replacementProviderKey,
  resolvePreferredReplacement,
} from "./plugin-replacement-preference";

function slot(pluginId: string, id: string): PluginThreadListSlot {
  return {
    pluginId,
    id,
    generation: 1,
    title: `${pluginId} list`,
    component: () => null,
  };
}

function resolve(
  slots: readonly PluginThreadListSlot[],
  preference?: string,
  bundledProvider?: string,
): PluginThreadListSlot | null {
  const resolved = resolvePreferredReplacement(
    slots,
    preference,
    bundledProvider,
  );

  return resolved.kind === "plugin" ? resolved.registration : null;
}

describe("resolvePreferredReplacement", () => {
  it("uses the owner when no replacement is registered", () => {
    expect(resolve([])).toBeNull();
  });

  it("activates the first registered replacement", () => {
    const first = slot("alpha", "inbox");
    expect(
      resolve([first, slot("beta", "inbox")], AUTOMATIC_REPLACEMENT_PROVIDER),
    ).toBe(first);
  });

  it("lets the user keep Omnyo's implementation", () => {
    expect(
      resolve([slot("alpha", "inbox")], BUILT_IN_REPLACEMENT_PROVIDER),
    ).toBeNull();
  });

  it("lets the user pin a specific provider", () => {
    const first = slot("alpha", "inbox");
    const second = slot("beta", "inbox");
    expect(resolve([first, second], replacementProviderKey(second))).toBe(
      second,
    );
  });

  it("uses the owner while an explicitly selected provider is unavailable", () => {
    expect(resolve([], "alpha/inbox")).toBeNull();
  });

  it("prefers an installed replacement over the bundled provider regardless of plugin order", () => {
    const bundled = slot("chat-topics", "topics");
    const community = slot("zen", "list");
    expect(
      resolve(
        [bundled, community],
        AUTOMATIC_REPLACEMENT_PROVIDER,
        "chat-topics/topics",
      ),
    ).toBe(community);
    expect(
      resolve([bundled], AUTOMATIC_REPLACEMENT_PROVIDER, "chat-topics/topics"),
    ).toBe(bundled);
    expect(
      resolve([bundled, community], "chat-topics/topics", "chat-topics/topics"),
    ).toBe(bundled);
  });

  it("normalizes legacy __builtin__ and thread-list/thread-list selections to chat-topics/topics", () => {
    expect(normalizeThreadListPreference(BUILT_IN_REPLACEMENT_PROVIDER)).toBe(
      "chat-topics/topics",
    );
    expect(normalizeThreadListPreference("thread-list/thread-list")).toBe(
      "chat-topics/topics",
    );
    expect(normalizeThreadListPreference("zen/list")).toBe("zen/list");
  });
});
