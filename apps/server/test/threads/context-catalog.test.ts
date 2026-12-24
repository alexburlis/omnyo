import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  clearThreadContextCatalogs,
  deriveThreadContextCatalog,
  getThreadContextCatalog,
  handleOmnyoLookupToolCall,
  invalidateThreadContextCatalogs,
  OMNYO_LOOKUP_TOOL_NAME,
  setThreadContextCatalog,
  validateCompactToolCallDispatch,
} from "../../src/services/threads/context-catalog.js";
import {
  assertAllBundledPluginsClassified,
  classifyPluginId,
  CONSOLIDATED_RULE_MAP,
} from "../../src/services/threads/context-classification.js";
import {
  CONTEXT_ROUTE_POLICIES,
  resolveAutomaticThreadContextPolicy,
  resolveThreadRuntimeCommandConfig,
  clearThreadPluginInstructionSnapshots,
} from "../../src/services/threads/thread-runtime-config.js";
import { setPluginAgentContributions } from "../../src/services/plugins/plugin-agent-contributions.js";
import { SkillTreeRegistry } from "../../src/services/skills/injected-skills.js";
import { createResourceGrant, threads, upsertTeamMember } from "@omnyo/db";
import { eq } from "drizzle-orm";
import { registerHostRpcResponder } from "../helpers/host-rpc.js";
import { seedThreadFixture } from "../helpers/seed.js";
import { withTestHarness } from "../helpers/test-app.js";

afterEach(() => {
  clearThreadContextCatalogs();
  clearThreadPluginInstructionSnapshots();
  setPluginAgentContributions(undefined);
});

describe("context classification and rule map", () => {
  it("classifies every bundled and official plugin id explicitly", () => {
    expect(() => assertAllBundledPluginsClassified()).not.toThrow();
    expect(classifyPluginId("custom-instructions")).toBe("user-content");
    expect(classifyPluginId("environment-temporary-copy")).toBe(
      "thread-state-notice",
    );
    expect(classifyPluginId("glance")).toBe("conditional-procedure");
    expect(classifyPluginId("third-party-unbundled")).toBe("legacy-plugin");
    expect(CONSOLIDATED_RULE_MAP.length).toBeGreaterThanOrEqual(20);
  });
});

describe("context catalog derivation, lookup, and dispatch validation", () => {
  it("preserves user content verbatim, legacy plugins eagerly, and separates product skills from user/project skills", async () => {
    await withTestHarness(async (harness) => {
      const skillRoot = path.join(harness.deps.config.dataDir, "fixture-skill");
      const assetDir = path.join(skillRoot, "references");
      await mkdir(assetDir, { recursive: true });
      await writeFile(
        path.join(skillRoot, "SKILL.md"),
        "---\nname: sample-product\ndescription: Sample bundled procedure.\n---\nRead references/guide.md.\n",
        "utf8",
      );
      await writeFile(
        path.join(assetDir, "guide.md"),
        "# Asset Guide\n",
        "utf8",
      );

      const treeRegistry = new SkillTreeRegistry();
      treeRegistry.register("a".repeat(64), skillRoot);

      const catalog = deriveThreadContextCatalog({
        sessionId: "sess-1",
        threadId: "thr-1",
        environmentId: "env-1",
        workspacePath: "/synthetic/ws",
        providerId: "codex",
        model: "gpt-test",
        actorUserId: "local-owner",
        discoveryStrategy: "native-tool-search",
        supportsNativeUserQuestion: false,
        questionOwnerThreadId: null,
        interactiveOnly: false,
        explicitWaits: false,
        coreWaitInstructions: "Detailed wait rules.",
        selectedTools: [
          {
            tool: {
              name: "AskUserQuestion",
              description: "Ask the user a structured question.",
              inputSchema: {
                type: "object",
                required: ["questions"],
                properties: {
                  questions: { type: "array", items: { type: "object" } },
                },
              },
            },
            instructions: "Use required only when blocked.",
            pluginId: "ask-user-question",
            registeredInputSchema: { type: "object" },
          },
          {
            tool: {
              name: "legacy_custom_tool",
              description: "Third-party tool.",
              inputSchema: { type: "object", properties: {} },
            },
            instructions: null,
            pluginId: "my-legacy-plugin",
            registeredInputSchema: { type: "object", properties: {} },
          },
        ],
        staticInstructions: [
          {
            pluginId: "custom-instructions",
            text: "Always prefer short bullet lists.",
          },
          {
            pluginId: "my-legacy-plugin",
            text: "Legacy plugin instructions stay verbatim.",
          },
          {
            pluginId: "glance",
            text: "Full verbose glance instructions belong in lookup.",
          },
        ],
        dynamicInstructions: [],
        skillCatalogEntries: [
          {
            provenance: { kind: "plugin", pluginId: "glance" },
            runtimeSource: {
              kind: "tree",
              treeHash: "a".repeat(64),
              entryPath: "SKILL.md",
              sourceType: "data-dir",
              name: "glance",
              description: "Update the Glance card.",
            },
          },
          {
            provenance: { kind: "project" },
            runtimeSource: {
              kind: "workspace-path",
              sourceType: "project",
              name: "repo-deploy",
              description: "Deploy workflow for this repo.",
              sourceRootPath: "/synthetic/ws/.omnyo/skills/repo-deploy",
              skillFilePath: "/synthetic/ws/.omnyo/skills/repo-deploy/SKILL.md",
            },
          },
        ],
        skillTreeRegistry: treeRegistry,
        dataDirAgentInstructions: "Data-dir user rule.",
        workspaceAgentInstructions: "Workspace user rule.",
        input: [
          {
            type: "text",
            text: "Use /glance for this chat.",
            mentions: [],
          },
        ],
      });

      expect(catalog.instructions).toContain(
        "Always prefer short bullet lists.",
      );
      expect(catalog.instructions).toContain(
        "Legacy plugin instructions stay verbatim.",
      );
      expect(catalog.instructions).toContain("Data-dir user rule.");
      expect(catalog.instructions).toContain("Workspace user rule.");
      expect(catalog.instructions).not.toContain(
        "Full verbose glance instructions belong in lookup.",
      );
      expect(catalog.instructions).toContain("AskUserQuestion");
      expect(catalog.explicitSkillBlocks).toHaveLength(1);
      expect(catalog.explicitSkillBlocks[0]).toContain(
        "Read references/guide.md.",
      );
      expect(catalog.explicitSkillBlocks[0]).toContain(skillRoot);

      const toolsByName = new Map(
        catalog.dynamicTools.map((tool) => [tool.name, tool]),
      );

      expect(toolsByName.get(OMNYO_LOOKUP_TOOL_NAME)?.exposure).toBe("eager");
      expect(toolsByName.get("legacy_custom_tool")?.exposure).toBe("eager");
      expect(toolsByName.get("AskUserQuestion")?.exposure).toBe(
        "deferred-native",
      );
      expect(toolsByName.get("AskUserQuestion")?.description).toContain(
        "Use required only when blocked.",
      );

      const skillsByName = new Map(
        catalog.injectedSkillSources.map((source) => [source.name, source]),
      );

      expect(skillsByName.get("glance")?.visibility).toBe("deferred");
      expect(skillsByName.get("repo-deploy")?.visibility).toBe("eager");
    });
  });

  it("handles unique matches, bounded ambiguity, stale revisions, disabled entries, and schema drift without executing targets", () => {
    const toolSchema = {
      type: "object",
      additionalProperties: false,
      required: ["count"],
      properties: {
        count: { type: "integer" },
      },
    };

    const catalog = deriveThreadContextCatalog({
      sessionId: "sess-2",
      threadId: "thr-2",
      environmentId: "env-2",
      workspacePath: "/synthetic/ws",
      providerId: "pi",
      model: "pi-test",
      actorUserId: "local-owner",
      discoveryStrategy: "lookup-activation",
      supportsNativeUserQuestion: false,
      questionOwnerThreadId: null,
      interactiveOnly: false,
      explicitWaits: false,
      coreWaitInstructions: "Detailed callback wait rules.",
      selectedTools: [
        {
          tool: {
            name: "alpha_one",
            description: "Widget alpha helper one.",
            inputSchema: toolSchema,
          },
          instructions: "Requires count integer.",
          pluginId: "plugin-a",
          registeredInputSchema: toolSchema,
        },
        ...Array.from({ length: 6 }, (_, index) => ({
          tool: {
            name: `widget_tool_${index}`,
            description: "Shared widget action.",
            inputSchema: toolSchema,
          },
          instructions: null,
          pluginId: "plugin-a",
          registeredInputSchema: toolSchema,
        })),
      ],
      staticInstructions: [],
      dynamicInstructions: [],
      skillCatalogEntries: [],
      skillTreeRegistry: new SkillTreeRegistry(),
      dataDirAgentInstructions: null,
      workspaceAgentInstructions: null,
    });

    setThreadContextCatalog(catalog);

    const unique = handleOmnyoLookupToolCall({
      threadId: "thr-2",
      catalogRevision: catalog.revision,
      input: { query: "alpha_one" },
      isPluginActive: () => true,
    });

    expect(unique.success).toBe(true);

    const uniqueJson = JSON.parse(
      unique.contentItems[0]?.type === "inputText"
        ? unique.contentItems[0].text
        : "{}",
    ) as { status: string; id: string; content: string };

    expect(uniqueJson.status).toBe("matched");
    expect(uniqueJson.id).toBe("tool:alpha_one");
    expect(uniqueJson.content).toContain("Requires count integer.");

    const ambiguous = handleOmnyoLookupToolCall({
      threadId: "thr-2",
      catalogRevision: catalog.revision,
      input: { query: "widget" },
      isPluginActive: () => true,
    });

    const ambiguousJson = JSON.parse(
      ambiguous.contentItems[0]?.type === "inputText"
        ? ambiguous.contentItems[0].text
        : "{}",
    ) as { status: string; matches: Array<{ id: string }> };

    expect(ambiguousJson.status).toBe("ambiguous");
    expect(ambiguousJson.matches).toHaveLength(5);

    const stale = handleOmnyoLookupToolCall({
      threadId: "thr-2",
      catalogRevision: "cat_stale",
      input: { id: "tool:alpha_one" },
      isPluginActive: () => true,
    });

    expect(stale.success).toBe(false);
    expect(stale.contentItems[0]).toMatchObject({
      type: "inputText",
      text: expect.stringContaining("refresh-required"),
    });

    const disabled = handleOmnyoLookupToolCall({
      threadId: "thr-2",
      catalogRevision: catalog.revision,
      input: { id: "tool:alpha_one" },
      isPluginActive: () => false,
    });

    expect(disabled.success).toBe(false);

    expect(
      validateCompactToolCallDispatch({
        threadId: "thr-2",
        catalogRevision: catalog.revision,
        toolName: "alpha_one",
        arguments: { count: 3 },
        currentRegisteredSchema: toolSchema,
        pluginActive: true,
      }),
    ).toEqual({ ok: true });

    expect(
      validateCompactToolCallDispatch({
        threadId: "thr-2",
        catalogRevision: catalog.revision,
        toolName: "alpha_one",
        arguments: { count: "bad" },
        currentRegisteredSchema: toolSchema,
        pluginActive: true,
      }),
    ).toMatchObject({ ok: false, reason: "invalid-arguments" });

    expect(
      validateCompactToolCallDispatch({
        threadId: "thr-2",
        catalogRevision: catalog.revision,
        toolName: "alpha_one",
        arguments: { count: 3 },
        currentRegisteredSchema: { ...toolSchema, description: "changed" },
        pluginActive: true,
      }),
    ).toMatchObject({ ok: false, reason: "refresh-required" });

    expect(
      validateCompactToolCallDispatch({
        threadId: "thr-2",
        catalogRevision: catalog.revision,
        toolName: "alpha_one",
        arguments: { count: 3 },
        currentRegisteredSchema: toolSchema,
        pluginActive: false,
      }),
    ).toMatchObject({ ok: false, reason: "plugin-disabled" });

    invalidateThreadContextCatalogs("thr-2");
    expect(getThreadContextCatalog("thr-2")?.invalidated).toBe(true);
    expect(
      validateCompactToolCallDispatch({
        threadId: "thr-2",
        catalogRevision: catalog.revision,
        toolName: "alpha_one",
        arguments: { count: 3 },
        currentRegisteredSchema: toolSchema,
        pluginActive: true,
      }),
    ).toMatchObject({ ok: false, reason: "refresh-required" });
  });

  it("keeps restricted shared runs identical with zero tools, skills, or omnyo_lookup in compact mode", async () => {
    await withTestHarness(async (harness) => {
      const { host, session, environment, thread } = seedThreadFixture(harness);
      const actor = "compact-member";
      upsertTeamMember(harness.deps.db, {
        userId: actor,
        role: "member",
        handle: "compact-peer",
        displayName: "Compact Peer",
        membershipGeneration: 1,
      });
      harness.deps.db
        .update(threads)
        .set({ ownerUserId: actor })
        .where(eq(threads.id, thread.id))
        .run();
      createResourceGrant(harness.deps.db, {
        resourceKind: "host",
        resourceId: host.id,
        grantedByUserId: "local-owner",
        subjectType: "user",
        subjectId: actor,
        membershipGeneration: 1,
        permission: "use",
      });
      createResourceGrant(harness.deps.db, {
        resourceKind: "environment",
        resourceId: environment.id,
        grantedByUserId: "local-owner",
        subjectType: "user",
        subjectId: actor,
        membershipGeneration: 1,
        permission: "use",
      });
      harness.deps.hub.recordDaemonSeatbeltVerification(session.id);

      const responder = registerHostRpcResponder(harness, {
        hostId: host.id,
        sessionId: session.id,
        handle: ({ command }) => {
          if (command.type !== "shared.run.prepare") {
            throw new Error(`Unexpected command ${command.type}`);
          }

          return {
            ok: true,
            result: {
              workspacePath: path.join(harness.deps.config.dataDir, "shared"),
              runId: command.executionContext.runId,
              expiresAt: command.executionContext.expiresAt,
            },
          };
        },
      });

      try {
        const legacy = await resolveThreadRuntimeCommandConfig(harness.deps, {
          thread,
          environment,
          model: "gpt-test",
          contextMode: "legacy",
        });

        const compact = await resolveThreadRuntimeCommandConfig(harness.deps, {
          thread,
          environment,
          model: "gpt-test",
          contextMode: "compact",
          discoveryStrategy: "native-tool-search",
        });

        expect(compact.instructions).toBe(
          "Work in the assigned shared workspace.",
        );
        expect(compact.dynamicTools).toEqual([]);
        expect(compact.injectedSkillSources).toEqual([]);
        expect(compact.catalogRevision).toBeUndefined();
        expect({
          ...compact,
          executionContext: compact.executionContext
            ? { ...compact.executionContext, expiresAt: 0 }
            : undefined,
        }).toEqual({
          ...legacy,
          executionContext: legacy.executionContext
            ? { ...legacy.executionContext, expiresAt: 0 }
            : undefined,
        });
        expect(compact.executionContext?.expiresAt).toBeGreaterThanOrEqual(
          legacy.executionContext?.expiresAt ?? 0,
        );
        expect(getThreadContextCatalog(thread.id)).toBeUndefined();
      } finally {
        responder.unregister();
      }
    });
  });

  it("keeps unproven routes and legacy host daemons on legacy context mode by default", () => {
    assertAllBundledPluginsClassified();

    expect(
      resolveAutomaticThreadContextPolicy({
        providerId: "codex",
        hostSupportsCatalogRevision: false,
      }),
    ).toMatchObject({
      contextMode: "legacy",
      discoveryStrategy: "static-full",
      reason: "host daemon does not advertise supportsCatalogRevision",
    });

    for (const providerId of [
      "codex",
      "claude-code",
      "pi",
      "acp-antigravity",
      "acp-opencode",
    ]) {
      expect(CONTEXT_ROUTE_POLICIES[providerId]?.status).toBe("unproven");
      expect(
        resolveAutomaticThreadContextPolicy({
          providerId,
          hostSupportsCatalogRevision: true,
        }).contextMode,
      ).toBe("legacy");
    }

    expect(
      resolveAutomaticThreadContextPolicy({
        providerId: "acp-static",
        hostSupportsCatalogRevision: true,
      }).contextMode,
    ).toBe("legacy");
  });
});
