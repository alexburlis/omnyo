import { makeProviderInfo } from "@omnyo/test-helpers/domain-fixtures";
import { describe, expect, it } from "vitest";
import { OWNER_ACTOR } from "../../src/services/inbox/actor.js";
import { createProviderRegistryService } from "../../src/services/providers/provider-registry.js";
import { assertInteractiveOnlyProviderAllowed } from "../../src/services/threads/interactive-only-provider.js";
import { minimalProviderRegistration } from "../helpers/provider-registry.js";

function setupRegistry() {
  const providerRegistry = createProviderRegistryService();

  providerRegistry.register(
    minimalProviderRegistration({
      pluginId: "provider-acp-next",
      info: makeProviderInfo({
        id: "acp-antigravity",
        displayName: "Antigravity",
        capabilities: { interactiveOnly: true },
      }),
      serverCapabilities: {
        reasoningLevels: ["low", "medium", "high", "xhigh"],
        fork: "none",
        supportsManualCompaction: true,
      },
    }),
  );

  providerRegistry.register(
    minimalProviderRegistration({
      pluginId: "provider-codex",
      info: makeProviderInfo({
        id: "codex",
        displayName: "Codex",
      }),
      serverCapabilities: {
        reasoningLevels: ["low", "medium", "high"],
        fork: "checkpoint",
        supportsManualCompaction: true,
      },
    }),
  );

  return { providerRegistry };
}

describe("assertInteractiveOnlyProviderAllowed", () => {
  it("allows direct human interactive operations and handoff on interactive-only providers", () => {
    const deps = setupRegistry();

    expect(() =>
      assertInteractiveOnlyProviderAllowed(deps, {
        providerId: "acp-antigravity",
        actor: OWNER_ACTOR,
      }),
    ).not.toThrow();

    expect(() =>
      assertInteractiveOnlyProviderAllowed(deps, {
        providerId: "acp-antigravity",
        actor: OWNER_ACTOR,
        originKind: "handoff",
      }),
    ).not.toThrow();
  });

  it("blocks non-owner actors, delegation markers, forks, and scheduled sends", () => {
    const deps = setupRegistry();

    const blockedCases = [
      { actor: { kind: "thread" as const, threadId: "thr_parent" } },
      {
        actor: {
          kind: "automation" as const,
          automationId: "auto_1",
          runId: null,
        },
      },
      { actor: { kind: "plugin" as const, pluginId: "workflows" } },
      { actor: OWNER_ACTOR, callerPluginId: "tasks" },
      { actor: OWNER_ACTOR, parentThreadId: "thr_parent" },
      { actor: OWNER_ACTOR, launchedByThreadId: "thr_parent" },
      {
        actor: OWNER_ACTOR,
        startedOnBehalfOf: {
          initiator: "agent" as const,
          senderThreadId: "thr_parent",
        },
      },
      { actor: OWNER_ACTOR, senderThreadId: "thr_sender" },
      { actor: OWNER_ACTOR, originKind: "fork" as const },
      { actor: OWNER_ACTOR, sendAt: Date.now() + 60_000 },
    ];

    for (const testCase of blockedCases) {
      expect(() =>
        assertInteractiveOnlyProviderAllowed(deps, {
          providerId: "acp-antigravity",
          ...testCase,
        }),
      ).toThrow(/interactive-only/u);
    }
  });

  it("leaves normal non-interactive-only providers unrestricted", () => {
    const deps = setupRegistry();

    expect(() =>
      assertInteractiveOnlyProviderAllowed(deps, {
        providerId: "codex",
        actor: { kind: "automation", automationId: "auto_1", runId: null },
        callerPluginId: "workflows",
        parentThreadId: "thr_parent",
        launchedByThreadId: "thr_parent",
        startedOnBehalfOf: { initiator: "agent", senderThreadId: "thr_parent" },
        senderThreadId: "thr_sender",
        originKind: "fork",
        sendAt: Date.now() + 60_000,
      }),
    ).not.toThrow();
  });
});
