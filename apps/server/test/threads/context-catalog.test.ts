import { PARALLEL_TASKS_TOOL } from "../../src/services/threads/parallel-task-tool.js";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  clearThreadContextCatalogs,
  deriveThreadContextCatalog,
  evictThreadContextCatalog,
  getThreadContextCatalog,
  handleOmnyoLookupToolCall,
  invalidateThreadContextCatalogs,
  OMNYO_LOOKUP_TOOL_NAME,
  setThreadContextCatalog,
  trimThreadContextCatalogs,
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
  it.each([
    ["lazy-mcp", true],
    ["native-tool-search", false],
    ["lookup-activation", false],
    ["static-full", false],
  ] as const)(
    "batches independent reads and preserves required reporting before the reply (%s)",
    (discoveryStrategy, supportsNativeUserQuestion) => {
      const input = {
        sessionId: null,
        threadId: "thr-glance",
        environmentId: "env-glance",
        workspacePath: "/synthetic/ws",
        providerId: "test",
        model: "test",
        actorUserId: "local-owner",
        discoveryStrategy,
        supportsNativeUserQuestion,
        questionOwnerThreadId: null,
        interactiveOnly: false,
        explicitWaits: false,
        coreWaitInstructions: "",
        staticInstructions: [],
        dynamicInstructions: [
          { pluginId: "glance", text: "Register managed previews." },
        ],
        skillCatalogEntries: [],
        skillTreeRegistry: new SkillTreeRegistry(),
        dataDirAgentInstructions: null,
        workspaceAgentInstructions: null,
      };

      const parallelTask = {
        tool: PARALLEL_TASKS_TOOL,
        pluginId: null,
        instructions: null,
        registeredInputSchema: PARALLEL_TASKS_TOOL.inputSchema,
      };

      const parallel = deriveThreadContextCatalog({
        ...input,
        selectedTools: [parallelTask],
      });

      expect(parallel.dynamicTools).toContainEqual(
        expect.objectContaining({ name: "parallel_tasks", exposure: "eager" }),
      );

      const selectedTools = ["glance_set", "report_chat_outcome"].map(
        (name) => ({
          tool: { name, description: name, inputSchema: { type: "object" } },
          pluginId:
            name === "glance_set" ? "glance" : "omnyo--composer-predictions",
          instructions: null,
          registeredInputSchema: { type: "object" },
        }),
      );

      const combined = deriveThreadContextCatalog({
        ...input,
        selectedTools: [parallelTask, ...selectedTools],
      });

      const exposure =
        discoveryStrategy === "static-full"
          ? "eager"
          : discoveryStrategy === "lookup-activation"
            ? "deferred-lookup"
            : "deferred-native";

      expect(combined.instructions).toContain("parallel_tasks");
      expect(combined.dynamicTools).toContainEqual(
        expect.objectContaining({ ...PARALLEL_TASKS_TOOL, exposure }),
      );
      expect(combined.eligibleToolByName.get("parallel_tasks")).toMatchObject({
        exposure,
        effectiveInputSchema: PARALLEL_TASKS_TOOL.inputSchema,
      });

      const manual = deriveThreadContextCatalog({
        ...input,
        selectedTools,
      });

      expect(manual.instructions).not.toContain("parallel_tasks");
      expect(manual.instructions).toContain(
        "Batch authorized independent reads when supported.",
      );
      expect(manual.instructions).toContain(
        "Check Tidy obligations even for trivial edits.",
      );
      expect(manual.instructions).toMatch(
        /Check Tidy obligations.*After checks, batch glance_set .* and report_chat_outcome .* with unrelated final reads.*Then reply with results or blockers\./s,
      );
      expect(manual.instructions).toContain("status, phase, headline");
      expect(manual.instructions).toContain("drafts may be null");
      expect(manual.instructions).toContain(
        "Verify results. Retry failures if safe.",
      );
      expect(manual.instructions.match(/glance_set/g)).toHaveLength(1);
      expect(manual.eligibleToolByName.has("glance_set")).toBe(true);
      expect(
        manual.instructions.includes(
          "Activate missing reporting tools via omnyo_lookup",
        ),
      ).toBe(discoveryStrategy === "lookup-activation");

      for (const selected of selectedTools) {
        const single = deriveThreadContextCatalog({
          ...input,
          selectedTools: [selected],
        });

        expect(single.instructions).toContain(
          `After checks, call ${selected.tool.name}`,
        );
        expect(single.instructions).not.toContain(
          selected.tool.name === "glance_set"
            ? "report_chat_outcome"
            : "glance_set",
        );
        expect(single.instructions).toContain("with unrelated final reads");
        expect(single.instructions.includes("supply the exact command")).toBe(
          selected.tool.name === "glance_set",
        );
        expect(
          single.instructions.includes("Nest the outcome inside report"),
        ).toBe(selected.tool.name === "report_chat_outcome");
        expect(
          single.instructions.includes(
            "Activate missing reporting tools via omnyo_lookup",
          ),
        ).toBe(discoveryStrategy === "lookup-activation");
      }

      for (const dynamicInstructions of [input.dynamicInstructions, []]) {
        const silent = deriveThreadContextCatalog({
          ...input,
          dynamicInstructions,
          selectedTools: [],
        });

        expect(silent.instructions).not.toContain("glance_set");
        expect(silent.instructions).not.toContain("report_chat_outcome");
        expect(silent.instructions).not.toContain("reporting tool");
        expect(silent.instructions).not.toContain("unrelated final reads");
        expect(silent.eligibleToolByName.has("glance_set")).toBe(false);
      }
    },
  );

  it("links only an unambiguous enabled CLI guide in each catalog", () => {
    const describeLookup = (names: string[]) => {
      const catalog = deriveThreadContextCatalog({
        sessionId: null,
        threadId: "thr-cli",
        environmentId: "env-cli",
        workspacePath: "/synthetic/ws",
        providerId: "codex",
        model: "test",
        actorUserId: "local-owner",
        discoveryStrategy: "native-tool-search",
        supportsNativeUserQuestion: false,
        questionOwnerThreadId: null,
        interactiveOnly: false,
        explicitWaits: false,
        coreWaitInstructions: "",
        selectedTools: [],
        staticInstructions: [],
        dynamicInstructions: [],
        skillCatalogEntries: names.map((name) => ({
          provenance: { kind: "plugin", pluginId: "omnyo-guide" },
          runtimeSource: {
            kind: "workspace-path",
            sourceType: "project",
            name,
            description: name,
            sourceRootPath: "/synthetic/" + name,
            skillFilePath: "/synthetic/" + name + "/SKILL.md",
          },
        })),
        skillTreeRegistry: new SkillTreeRegistry(),
        dataDirAgentInstructions: null,
        workspaceAgentInstructions: null,
      });

      return catalog.dynamicTools.find(
        (tool) => tool.name === OMNYO_LOOKUP_TOOL_NAME,
      )?.description;
    };

    const other = ["skill-creator", "omnyo-plugin-authoring"];
    const enabled = describeLookup([...other, "omnyo-cli"]);
    expect(enabled).toContain('{"id":"skill:omnyo-cli"}');
    expect(describeLookup(other)).not.toContain("skill:omnyo-cli");
    expect(describeLookup(["omnyo-cli", "omnyo-cli"])).not.toContain(
      "skill:omnyo-cli",
    );
    expect(describeLookup(["omnyo-cli"])).toBe(enabled);
  });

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

  it("handles unique matches, bounded ambiguity, stale revisions, disabled entries, and schema drift without executing targets", async () => {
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

    expect(catalog.instructions).toContain("procedure:core-waits-callbacks");

    const unique = await handleOmnyoLookupToolCall({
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

    const ambiguous = await handleOmnyoLookupToolCall({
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

    const stale = await handleOmnyoLookupToolCall({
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

    const disabled = await handleOmnyoLookupToolCall({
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

  it("promotes verified routes on catalog-capable hosts while keeping unproven and legacy hosts on legacy mode", () => {
    assertAllBundledPluginsClassified();

    for (const providerId of ["codex", "claude-code", "acp-antigravity"]) {
      expect(
        resolveAutomaticThreadContextPolicy({
          providerId,
          hostSupportsCatalogRevision: false,
        }),
      ).toMatchObject({
        contextMode: "legacy",
        discoveryStrategy: "static-full",
        reason: "host daemon does not advertise supportsCatalogRevision",
      });

      expect(CONTEXT_ROUTE_POLICIES[providerId]?.status).toBe("promoted");
      expect(CONTEXT_ROUTE_POLICIES[providerId]?.liveTrialPassed).toBe(true);
      expect(
        resolveAutomaticThreadContextPolicy({
          providerId,
          hostSupportsCatalogRevision: true,
        }).contextMode,
      ).toBe("compact");
    }

    for (const providerId of ["pi", "acp-opencode"]) {
      expect(
        resolveAutomaticThreadContextPolicy({
          providerId,
          hostSupportsCatalogRevision: false,
        }),
      ).toMatchObject({
        contextMode: "legacy",
        discoveryStrategy: "static-full",
        reason: "host daemon does not advertise supportsCatalogRevision",
      });

      expect(CONTEXT_ROUTE_POLICIES[providerId]?.status).toBe("unproven");
      expect(CONTEXT_ROUTE_POLICIES[providerId]?.liveTrialPassed).toBe(false);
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

  it("indexes procedure tokens past the 180-char summary and resolves unique exact names in one round while keeping exact ties ambiguous", async () => {
    const padding = "intro ".repeat(45);

    const catalog = deriveThreadContextCatalog({
      sessionId: "sess-lookup-kw",
      threadId: "thr-lookup-kw",
      environmentId: "env-lookup-kw",
      workspacePath: "/synthetic/ws",
      providerId: "acp-antigravity",
      model: "gemini-test",
      actorUserId: "local-owner",
      discoveryStrategy: "lazy-mcp",
      supportsNativeUserQuestion: false,
      questionOwnerThreadId: null,
      interactiveOnly: false,
      explicitWaits: false,
      coreWaitInstructions: "Detailed wait instructions.",
      selectedTools: [],
      staticInstructions: [
        {
          pluginId: "glance",
          text: `${padding}register and restart managed previews via omnyo preview register.`,
        },
        {
          pluginId: "tidy",
          text: "Mentions canvas in passing only.",
        },
        {
          pluginId: "canvas",
          text: "Interactive board workflow.",
        },
        {
          pluginId: "canvas",
          text: "Dynamic canvas override workflow.",
        },
      ],
      dynamicInstructions: [
        {
          pluginId: "canvas",
          text: "Dynamic canvas entry sharing exact name.",
        },
        {
          pluginId: "unique-board",
          text: "Unique exact name procedure.",
        },
      ],
      skillCatalogEntries: [],
      skillTreeRegistry: new SkillTreeRegistry(),
      dataDirAgentInstructions: null,
      workspaceAgentInstructions: null,
    });

    setThreadContextCatalog(catalog);

    const deepMatch = await handleOmnyoLookupToolCall({
      threadId: "thr-lookup-kw",
      catalogRevision: catalog.revision,
      input: { query: "register restart previews" },
      isPluginActive: () => true,
    });

    expect(deepMatch.success).toBe(true);

    const deepJson = JSON.parse(
      deepMatch.contentItems[0]?.type === "inputText"
        ? deepMatch.contentItems[0].text
        : "{}",
    ) as { status: string; id: string };

    expect(deepJson.status).toBe("matched");
    expect(deepJson.id).toBe("procedure:plugin:glance");

    const uniqueExactCatalog = deriveThreadContextCatalog({
      sessionId: "sess-lookup-exact",
      threadId: "thr-lookup-exact",
      environmentId: "env-lookup-exact",
      workspacePath: "/synthetic/ws",
      providerId: "acp-antigravity",
      model: "gemini-test",
      actorUserId: "local-owner",
      discoveryStrategy: "lazy-mcp",
      supportsNativeUserQuestion: false,
      questionOwnerThreadId: null,
      interactiveOnly: false,
      explicitWaits: false,
      coreWaitInstructions: "",
      selectedTools: [],
      staticInstructions: [
        {
          pluginId: "canvas",
          text: "Turn on interactive board with omnyo canvas on.",
        },
        {
          pluginId: "tidy",
          text: "Mentions canvas in passing only.",
        },
      ],
      dynamicInstructions: [],
      skillCatalogEntries: [],
      skillTreeRegistry: new SkillTreeRegistry(),
      dataDirAgentInstructions: null,
      workspaceAgentInstructions: null,
    });

    let keywordReads = 0;
    setThreadContextCatalog({
      ...uniqueExactCatalog,
      entries: uniqueExactCatalog.entries.map((entry) => ({
        ...entry,
        get keywords() {
          keywordReads += 1;

          return entry.keywords;
        },
      })),
    });
    keywordReads = 0;

    const exactMatch = await handleOmnyoLookupToolCall({
      threadId: "thr-lookup-exact",
      catalogRevision: uniqueExactCatalog.revision,
      input: { query: "  CaNvAs  " },
      isPluginActive: () => true,
    });

    expect(exactMatch.success).toBe(true);

    const exactJson = JSON.parse(
      exactMatch.contentItems[0]?.type === "inputText"
        ? exactMatch.contentItems[0].text
        : "{}",
    ) as { status: string; id: string };

    expect(exactJson.status).toBe("matched");
    expect(exactJson.id).toBe("procedure:plugin:canvas");

    const byId = await handleOmnyoLookupToolCall({
      threadId: uniqueExactCatalog.threadId,
      catalogRevision: uniqueExactCatalog.revision,
      input: { query: "  PROCEDURE:PLUGIN:Canvas " },
      isPluginActive: () => true,
    });

    expect(byId).toEqual(exactMatch);
    expect(keywordReads).toBe(0);

    const disabled = await handleOmnyoLookupToolCall({
      threadId: uniqueExactCatalog.threadId,
      catalogRevision: uniqueExactCatalog.revision,
      input: { query: "canvas" },
      isPluginActive: (id) => id !== "canvas",
    });

    expect(disabled.success).toBe(true);
    expect(disabled.contentItems[0]).toMatchObject({
      type: "inputText",
      text: expect.stringContaining("procedure:plugin:tidy"),
    });
    expect(keywordReads).toBeGreaterThan(0);

    const tieMatch = await handleOmnyoLookupToolCall({
      threadId: "thr-lookup-kw",
      catalogRevision: catalog.revision,
      input: { query: "  CaNvAs  " },
      isPluginActive: () => true,
    });

    expect(tieMatch.success).toBe(true);

    const tieJson = JSON.parse(
      tieMatch.contentItems[0]?.type === "inputText"
        ? tieMatch.contentItems[0].text
        : "{}",
    ) as { status: string; matches: Array<{ id: string }> };

    expect(tieJson.status).toBe("ambiguous");
    expect(tieJson.matches.map(({ id }) => id)).toEqual([
      "procedure:plugin:canvas",
      "procedure:plugin:canvas",
      "procedure:plugin:canvas:dynamic",
      "procedure:plugin:tidy",
    ]);
  });

  it("matches multi-word natural-language queries partially, avoids substring false positives, and reflects plugin procedures in lazy-mcp opening", async () => {
    const catalog = deriveThreadContextCatalog({
      sessionId: "sess-nl-lookup",
      threadId: "thr-nl-lookup",
      environmentId: "env-nl-lookup",
      workspacePath: "/synthetic/ws",
      providerId: "acp-antigravity",
      model: "gemini-test",
      actorUserId: "local-owner",
      discoveryStrategy: "lazy-mcp",
      supportsNativeUserQuestion: true,
      questionOwnerThreadId: null,
      interactiveOnly: false,
      explicitWaits: false,
      coreWaitInstructions: "",
      selectedTools: [
        {
          tool: {
            name: "ManagedScratch",
            description: "Allocate disposable scratch.",
            inputSchema: { type: "object", properties: {} },
          },
          instructions: null,
          pluginId: "omnyo--storage-retention",
          registeredInputSchema: { type: "object", properties: {} },
        },
      ],
      staticInstructions: [
        {
          pluginId: "canvas",
          text: "Prefer Canvas for interactive dashboards built or revised during a chat: run omnyo canvas on to enable the board.",
        },
        {
          pluginId: "inline-vis",
          text: "Use charts for multi-point dashboards.",
        },
        {
          pluginId: "glance",
          text: "Register and restart managed previews via omnyo preview register and omnyo preview restart.",
        },
      ],
      dynamicInstructions: [],
      skillCatalogEntries: [
        {
          provenance: { kind: "plugin", pluginId: "tidy" },
          runtimeSource: {
            kind: "workspace-path",
            sourceType: "project",
            name: "ready-to-archive",
            description:
              "Inspect chats that are ready to archive with omnyo tidy list.",
            sourceRootPath: "/synthetic/skills/ready-to-archive",
            skillFilePath: "/synthetic/skills/ready-to-archive/SKILL.md",
          },
        },
      ],
      skillTreeRegistry: new SkillTreeRegistry(),
      dataDirAgentInstructions: null,
      workspaceAgentInstructions: null,
    });

    setThreadContextCatalog(catalog);

    expect(catalog.instructions).toContain(
      "Omit unknown output paths. Inspect before release.",
    );
    expect(catalog.instructions).toContain(
      "Use managed previews for local dev servers.",
    );
    expect(catalog.instructions).not.toContain(
      "procedure:core-waits-callbacks",
    );
    expect(catalog.instructions).toContain("Canvas for dashboards");

    const previewRes = await handleOmnyoLookupToolCall({
      threadId: "thr-nl-lookup",
      catalogRevision: catalog.revision,
      input: { query: "managed preview register start local dev server" },
      isPluginActive: () => true,
    });

    expect(previewRes.success).toBe(true);

    const previewJson = JSON.parse(
      previewRes.contentItems[0]?.type === "inputText"
        ? previewRes.contentItems[0].text
        : "{}",
    ) as { status: string; id?: string; matches?: Array<{ id: string }> };

    expect(["matched", "ambiguous"]).toContain(previewJson.status);
    expect(previewJson.id ?? previewJson.matches?.[0]?.id).toBe(
      "procedure:plugin:glance",
    );

    const boardRes = await handleOmnyoLookupToolCall({
      threadId: "thr-nl-lookup",
      catalogRevision: catalog.revision,
      input: { query: "interactive dashboard board" },
      isPluginActive: () => true,
    });

    expect(boardRes.success).toBe(true);

    const boardJson = JSON.parse(
      boardRes.contentItems[0]?.type === "inputText"
        ? boardRes.contentItems[0].text
        : "{}",
    ) as { status: string; id?: string };

    expect(boardJson.status).toBe("matched");
    expect(boardJson.id).toBe("procedure:plugin:canvas");

    const archiveRes = await handleOmnyoLookupToolCall({
      threadId: "thr-nl-lookup",
      catalogRevision: catalog.revision,
      input: { query: "archive ready chats CLI command" },
      isPluginActive: () => true,
    });

    expect(archiveRes.success).toBe(true);

    const archiveJson = JSON.parse(
      archiveRes.contentItems[0]?.type === "inputText"
        ? archiveRes.contentItems[0].text
        : "{}",
    ) as { status: string; id?: string; matches?: Array<{ id: string }> };

    expect(["matched", "ambiguous"]).toContain(archiveJson.status);
    expect(archiveJson.id ?? archiveJson.matches?.[0]?.id).toBe(
      "skill:ready-to-archive",
    );

    const onlyBoardRes = await handleOmnyoLookupToolCall({
      threadId: "thr-nl-lookup",
      catalogRevision: catalog.revision,
      input: { query: "board" },
      isPluginActive: () => true,
    });

    expect(onlyBoardRes.success).toBe(true);

    const onlyBoardJson = JSON.parse(
      onlyBoardRes.contentItems[0]?.type === "inputText"
        ? onlyBoardRes.contentItems[0].text
        : "{}",
    ) as { status: string; id?: string };

    expect(onlyBoardJson.status).toBe("matched");
    expect(onlyBoardJson.id).toBe("procedure:plugin:canvas");
  });

  it("caps live catalogs at 48 with LRU eviction and supports targeted and idle trimming", () => {
    const makeCatalog = (threadId: string) =>
      deriveThreadContextCatalog({
        sessionId: null,
        threadId,
        environmentId: "env-lru",
        workspacePath: "/synthetic/ws",
        providerId: "codex",
        model: "test",
        actorUserId: "local-owner",
        discoveryStrategy: "native-tool-search",
        supportsNativeUserQuestion: false,
        questionOwnerThreadId: null,
        interactiveOnly: false,
        explicitWaits: false,
        coreWaitInstructions: "Wait rules",
        selectedTools: [
          {
            tool: {
              name: "sample_tool",
              description: "Sample tool",
              inputSchema: { type: "object" },
            },
            instructions: "Tool note",
            pluginId: "glance",
            registeredInputSchema: { type: "object" },
          },
        ],
        staticInstructions: [
          {
            pluginId: "glance",
            text: "Repeated plugin instruction text for memoized tokenization.",
          },
        ],
        dynamicInstructions: [],
        skillCatalogEntries: [],
        skillTreeRegistry: new SkillTreeRegistry(),
        dataDirAgentInstructions: null,
        workspaceAgentInstructions: null,
      });

    setThreadContextCatalog(makeCatalog("thr-0"));
    expect(getThreadContextCatalog("thr-0")).toBeDefined();

    for (let index = 1; index < 48; index += 1) {
      setThreadContextCatalog(makeCatalog(`thr-${index}`));
    }

    expect(getThreadContextCatalog("thr-0")).toBeDefined();
    setThreadContextCatalog(makeCatalog("thr-48"));

    expect(getThreadContextCatalog("thr-0")).toBeDefined();
    expect(getThreadContextCatalog("thr-1")).toBeUndefined();

    expect(evictThreadContextCatalog("thr-2")).toBe(true);
    expect(evictThreadContextCatalog("thr-2")).toBe(false);
    expect(getThreadContextCatalog("thr-2")).toBeUndefined();

    invalidateThreadContextCatalogs("thr-3");
    expect(trimThreadContextCatalogs({ maxEntries: 10 })).toBeGreaterThan(0);
    expect(getThreadContextCatalog("thr-3")).toBeUndefined();

    const retained = getThreadContextCatalog("thr-48");
    expect(retained).toBeDefined();
    expect(
      retained?.entries
        .find((entry) => entry.id === "tool:sample_tool")
        ?.loadContent(),
    ).toContain('"name": "sample_tool"');
  });
});
