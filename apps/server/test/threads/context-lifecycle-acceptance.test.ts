import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { listBundledPluginRegistrations } from "../../src/services/plugins/builtin-registry.js";
import { setPluginAgentContributions } from "../../src/services/plugins/plugin-agent-contributions.js";
import { SkillTreeRegistry } from "../../src/services/skills/injected-skills.js";
import {
  clearThreadContextCatalogs,
  deriveThreadContextCatalog,
  getThreadContextCatalog,
  handleOmnyoLookupToolCall,
  OMNYO_LOOKUP_TOOL_NAME,
  setThreadContextCatalog,
  validateCompactToolCallDispatch,
} from "../../src/services/threads/context-catalog.js";
import { assertAllBundledPluginsClassified } from "../../src/services/threads/context-classification.js";
import {
  clearThreadPluginInstructionSnapshots,
  resolveAutomaticThreadContextPolicy,
  resolveThreadRuntimeCommandConfig,
} from "../../src/services/threads/thread-runtime-config.js";
import { registerHostRpcResponder } from "../helpers/host-rpc.js";
import { seedThreadFixture } from "../helpers/seed.js";
import { withTestHarness } from "../helpers/test-app.js";

afterEach(() => {
  clearThreadContextCatalogs();
  clearThreadPluginInstructionSnapshots();
  setPluginAgentContributions(undefined);
});

describe("context lifecycle, isolation, and rollback acceptance", () => {
  it("keeps bundled fresh-install defaults classified with Pi disabled by default", () => {
    assertAllBundledPluginsClassified();

    const piEntry = listBundledPluginRegistrations().find(
      (plugin) => plugin.name === "provider-pi",
    );

    expect(piEntry).toBeDefined();
    expect(piEntry?.defaultEnabled).toBe(false);
  });

  it("keeps each instruction source once and in order across compact startup and legacy rollback", async () => {
    await withTestHarness(async (harness) => {
      const customRule =
        "UPGRADE_SENTINEL: Always retain exact user-written formatting rules.";

      const dataDirAgents =
        "DATA_DIR_SENTINEL: Personal workspace policy remains verbatim.";

      const workspaceAgents =
        "WORKSPACE_SENTINEL: Check the queued job before retrying.";

      function expectInstructionSources(instructions: string) {
        const sources = [customRule, dataDirAgents, workspaceAgents];
        let previous = -1;

        for (const source of sources) {
          const position = instructions.indexOf(source);

          expect(position).toBeGreaterThan(previous);
          expect(instructions.lastIndexOf(source)).toBe(position);
          previous = position;
        }
      }

      await writeFile(
        path.join(harness.deps.config.dataDir, "AGENTS.md"),
        dataDirAgents,
        "utf8",
      );

      setPluginAgentContributions({
        listSkillRootContributions: () => [],
        listAgentTools: () => [],
        listInstructionContributions: () => [
          {
            pluginId: "custom-instructions",
            provider: () => customRule,
          },
        ],
        findAgentTool: () => undefined,
        invokeAgentTool: async () => ({
          success: false,
          contentItems: [{ type: "inputText", text: "unused" }],
        }),
        resolveMention: async () => ({ ok: false, error: "unused" }),
      });

      const { host, session, environment, thread } = seedThreadFixture(harness);

      const responder = registerHostRpcResponder(harness, {
        hostId: host.id,
        sessionId: session.id,
        handle: ({ command }) => {
          if (command.type === "host.prepare_workspace_identity_v1") {
            return {
              ok: true,
              result: {
                status: "current",
                rootPath: path.posix.join(command.rootPath, ".omnyo"),
              },
            };
          }

          if (command.type === "host.read_workspace_agent_context") {
            return {
              ok: true,
              result: {
                agentInstructions: workspaceAgents,
                projectSkills: [],
                projectSkillsTruncated: false,
                sharedSkills: [],
              },
            };
          }

          throw new Error(`Unexpected command ${command.type}`);
        },
      });

      try {
        const compact = await resolveThreadRuntimeCommandConfig(harness.deps, {
          thread,
          environment,
          model: "gpt-test",
          contextMode: "compact",
          discoveryStrategy: "native-tool-search",
        });

        expectInstructionSources(compact.instructions);
        expect(compact.catalogRevision).toMatch(/^cat_[0-9a-f]{24}$/u);
        expect(getThreadContextCatalog(thread.id)?.revision).toBe(
          compact.catalogRevision,
        );

        const rolledBack = await resolveThreadRuntimeCommandConfig(
          harness.deps,
          {
            thread,
            environment,
            model: "gpt-test",
            contextMode: "legacy",
          },
        );

        expect(rolledBack.catalogRevision).toBeUndefined();
        expectInstructionSources(rolledBack.instructions);
        expect(getThreadContextCatalog(thread.id)).toBeUndefined();

        expect(
          resolveAutomaticThreadContextPolicy({
            providerId: thread.providerId,
            hostSupportsCatalogRevision: false,
          }).contextMode,
        ).toBe("legacy");
      } finally {
        responder.unregister();
      }
    });
  });

  it("isolates simultaneous chats and blocks stale revisions, disabled plugins, and schema drift with zero effect", async () => {
    const skillRoot = await mkdtemp(
      path.join(tmpdir(), "omnyo-lifecycle-skill-"),
    );

    const treeSkillRoot = await mkdtemp(
      path.join(tmpdir(), "omnyo-lifecycle-tree-skill-"),
    );

    try {
      const noteDir = path.join(skillRoot, "references");
      await mkdir(noteDir, { recursive: true });
      await writeFile(
        path.join(skillRoot, "SKILL.md"),
        "---\nname: alpha-skill\ndescription: Alpha skill with reference.\n---\nSee references/note.md\n",
        "utf8",
      );
      await writeFile(
        path.join(noteDir, "note.md"),
        "ALPHA_REFERENCE_MARKER\n",
        "utf8",
      );

      const treeNoteDir = path.join(treeSkillRoot, "references");
      await mkdir(treeNoteDir, { recursive: true });
      await writeFile(
        path.join(treeSkillRoot, "SKILL.md"),
        "---\nname: server-skill\ndescription: Server-owned tree skill.\n---\nSee references/server-note.md\n",
        "utf8",
      );
      await writeFile(
        path.join(treeNoteDir, "server-note.md"),
        "SERVER_REFERENCE_MARKER\n",
        "utf8",
      );

      const registry = new SkillTreeRegistry();
      const treeHash = "b".repeat(64);
      registry.register(treeHash, treeSkillRoot);

      const alphaCatalog = deriveThreadContextCatalog({
        sessionId: "sess-a",
        threadId: "thr_alpha",
        environmentId: "env-a",
        workspacePath: "/ws/alpha",
        providerId: "codex",
        model: "gpt-test",
        actorUserId: "local-owner",
        discoveryStrategy: "lookup-activation",
        supportsNativeUserQuestion: false,
        questionOwnerThreadId: null,
        interactiveOnly: false,
        explicitWaits: false,
        coreWaitInstructions: "",
        selectedTools: [
          {
            tool: {
              name: "alpha_only_tool",
              description: "Alpha tool.",
              inputSchema: {
                type: "object",
                properties: { x: { type: "string" } },
                required: ["x"],
                additionalProperties: false,
              },
            },
            instructions: "Use only in alpha.",
            pluginId: "glance",
            registeredInputSchema: {
              type: "object",
              properties: { x: { type: "string" } },
              required: ["x"],
              additionalProperties: false,
            },
          },
        ],
        staticInstructions: [],
        dynamicInstructions: [],
        skillCatalogEntries: [
          {
            provenance: { kind: "project" },
            runtimeSource: {
              kind: "workspace-path",
              sourceType: "project",
              name: "alpha-skill",
              description: "Alpha skill with reference.",
              sourceRootPath: skillRoot,
              skillFilePath: path.join(skillRoot, "SKILL.md"),
            },
          },
          {
            provenance: { kind: "plugin", pluginId: "glance" },
            runtimeSource: {
              kind: "tree",
              treeHash,
              entryPath: "SKILL.md",
              sourceType: "data-dir",
              name: "server-skill",
              description: "Server-owned tree skill.",
            },
          },
        ],
        skillTreeRegistry: registry,
        dataDirAgentInstructions: null,
        workspaceAgentInstructions: null,
        input: [
          {
            type: "text",
            text: "Use $alpha-skill and $server-skill now.",
            mentions: [],
          },
        ],
      });

      const betaCatalog = deriveThreadContextCatalog({
        sessionId: "sess-b",
        threadId: "thr_beta",
        environmentId: "env-b",
        workspacePath: "/ws/beta",
        providerId: "codex",
        model: "gpt-test",
        actorUserId: "local-owner",
        discoveryStrategy: "lookup-activation",
        supportsNativeUserQuestion: false,
        questionOwnerThreadId: null,
        interactiveOnly: false,
        explicitWaits: false,
        coreWaitInstructions: "",
        selectedTools: [],
        staticInstructions: [],
        dynamicInstructions: [],
        skillCatalogEntries: [],
        skillTreeRegistry: registry,
        dataDirAgentInstructions: null,
        workspaceAgentInstructions: null,
      });

      setThreadContextCatalog(alphaCatalog);
      setThreadContextCatalog(betaCatalog);

      expect(alphaCatalog.revision).not.toBe(betaCatalog.revision);
      expect(alphaCatalog.explicitSkillBlocks).toHaveLength(2);
      expect(alphaCatalog.explicitSkillBlocks[0]).toContain(skillRoot);
      expect(alphaCatalog.explicitSkillBlocks[0]).toContain(
        path.join(skillRoot, "SKILL.md"),
      );
      expect(alphaCatalog.explicitSkillBlocks[0]).toContain(
        "on the owning host",
      );
      expect(alphaCatalog.explicitSkillBlocks[1]).toContain(treeSkillRoot);
      expect(alphaCatalog.explicitSkillBlocks[1]).toContain(
        "See references/server-note.md",
      );

      const crossLookup = await handleOmnyoLookupToolCall({
        threadId: "thr_beta",
        catalogRevision: betaCatalog.revision,
        input: { id: "tool:alpha_only_tool" },
      });

      expect(crossLookup.success).toBe(false);

      const staleCall = validateCompactToolCallDispatch({
        threadId: "thr_alpha",
        catalogRevision: betaCatalog.revision,
        toolName: "alpha_only_tool",
        arguments: { x: "ok" },
        currentRegisteredSchema: {
          type: "object",
          properties: { x: { type: "string" } },
          required: ["x"],
          additionalProperties: false,
        },
        pluginActive: true,
      });

      expect(staleCall).toMatchObject({
        ok: false,
        reason: "refresh-required",
      });

      const disabledCall = validateCompactToolCallDispatch({
        threadId: "thr_alpha",
        catalogRevision: alphaCatalog.revision,
        toolName: "alpha_only_tool",
        arguments: { x: "ok" },
        currentRegisteredSchema: {
          type: "object",
          properties: { x: { type: "string" } },
          required: ["x"],
          additionalProperties: false,
        },
        pluginActive: false,
      });

      expect(disabledCall).toMatchObject({
        ok: false,
        reason: "plugin-disabled",
      });

      const driftCall = validateCompactToolCallDispatch({
        threadId: "thr_alpha",
        catalogRevision: alphaCatalog.revision,
        toolName: "alpha_only_tool",
        arguments: { x: "ok" },
        currentRegisteredSchema: {
          type: "object",
          properties: { x: { type: "number" } },
          required: ["x"],
          additionalProperties: false,
        },
        pluginActive: true,
      });

      expect(driftCall).toMatchObject({
        ok: false,
        reason: "refresh-required",
      });

      const lookupSelf = await handleOmnyoLookupToolCall({
        threadId: "thr_alpha",
        catalogRevision: alphaCatalog.revision,
        input: { id: "tool:alpha_only_tool" },
        isPluginActive: () => true,
      });

      expect(lookupSelf.success).toBe(true);
      expect(alphaCatalog.dynamicTools[0]?.name).toBe(OMNYO_LOOKUP_TOOL_NAME);
    } finally {
      await rm(skillRoot, { recursive: true, force: true });
      await rm(treeSkillRoot, { recursive: true, force: true });
    }
  });
});
