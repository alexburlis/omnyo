import { afterEach, describe, expect, it, vi } from "vitest";
import { PLUGIN_DYNAMIC_INSTRUCTIONS_MAX_CHARS } from "@omnyo/plugin-sdk/internal/host-policy";
import {
  clearThreadPluginInstructionSnapshots,
  resolveThreadPluginInstructionContributions,
  truncatePluginInstructions,
} from "./thread-runtime-config.js";

describe("thread-runtime-config plugin instruction contributions", () => {
  afterEach(() => {
    clearThreadPluginInstructionSnapshots();
  });

  it("appends a visible truncation marker within budget when instructions exceed the cap", () => {
    const oversized = "a".repeat(PLUGIN_DYNAMIC_INSTRUCTIONS_MAX_CHARS + 250);
    const result = truncatePluginInstructions(oversized);

    expect(result.text.length).toBeLessThanOrEqual(
      PLUGIN_DYNAMIC_INSTRUCTIONS_MAX_CHARS,
    );
    expect(result.truncatedChars).toBeGreaterThan(250);
    expect(result.text).toContain(
      `[truncated: omitted ${result.truncatedChars} chars]`,
    );
  });

  it("freezes plugin instruction contributions per thread across resumes to preserve prompt-cache stability", () => {
    const logger = { warn: vi.fn() };
    let remoteActive = true;

    const providers = [
      {
        pluginId: "connect",
        provider: () =>
          remoteActive ? "Use managed previews for loopback URLs." : null,
      },
      {
        pluginId: "oversized",
        provider: () => "x".repeat(PLUGIN_DYNAMIC_INSTRUCTIONS_MAX_CHARS + 100),
      },
    ];

    const first = resolveThreadPluginInstructionContributions({
      threadId: "thr_1",
      projectId: "proj_1",
      logger,
      providers,
    });

    expect(first).toHaveLength(2);
    expect(first[0]?.text).toBe("Use managed previews for loopback URLs.");
    expect(first[1]?.text).toContain("[truncated: omitted");
    expect(logger.warn).toHaveBeenCalledTimes(1);

    remoteActive = false;

    const resumed = resolveThreadPluginInstructionContributions({
      threadId: "thr_1",
      projectId: "proj_1",
      logger,
      providers,
    });

    expect(resumed).toEqual(first);

    const newThread = resolveThreadPluginInstructionContributions({
      threadId: "thr_2",
      projectId: "proj_1",
      logger,
      providers,
    });

    expect(newThread.map((entry) => entry.pluginId)).toEqual(["oversized"]);
  });

  it("skips stale temporary-copy instructions outside temporary-copy environments and re-resolves after clearing snapshots", () => {
    const logger = { warn: vi.fn() };

    const providers = [
      {
        pluginId: "environment-temporary-copy",
        provider: () => "This chat runs in a temporary copy.",
      },
      {
        pluginId: "connect",
        provider: () => "Use managed previews for loopback URLs.",
      },
    ];

    const onCopy = resolveThreadPluginInstructionContributions({
      threadId: "thr_copy",
      projectId: "proj_1",
      environmentProviderPluginId: "environment-temporary-copy",
      logger,
      providers,
    });

    expect(onCopy.map((entry) => entry.pluginId)).toEqual([
      "environment-temporary-copy",
      "connect",
    ]);

    clearThreadPluginInstructionSnapshots("thr_copy");

    const onCheckout = resolveThreadPluginInstructionContributions({
      threadId: "thr_copy",
      projectId: "proj_1",
      environmentProviderPluginId: "environment-project-checkout",
      logger,
      providers,
    });

    expect(onCheckout.map((entry) => entry.pluginId)).toEqual(["connect"]);
  });
});
