import {
  CALLBACK_INSTRUCTIONS,
  COMPLETION_ROUTE_INSTRUCTIONS,
} from "../../apps/server/src/services/threads/callback-instructions.ts";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  createFakePluginHost,
  makePluginAgentConfigurationContext,
} from "../../packages/plugin-sdk/src/testing/index.ts";
import {
  deriveThreadContextCatalog,
  handleOmnyoLookupToolCall,
  setThreadContextCatalog,
  clearThreadContextCatalogs,
} from "../../apps/server/src/services/threads/context-catalog.ts";
import { SkillTreeRegistry } from "../../apps/server/src/services/skills/injected-skills.ts";
import glance from "../../standalone-plugins/glance/server.ts";
import {
  registerCompletionReports,
  reportSubmissionSchema,
} from "../../plugins/composer-predictions/completion-report.ts";
import { registerManagedAgent } from "../../plugins/storage-retention/src/managed-agent.ts";
import { cardSchema } from "../../standalone-plugins/glance/contract.ts";
import { managedOwnerRequestSchema } from "../../plugins/storage-retention/src/managed-contract.ts";
import { workspaceTool } from "./workflows.mjs";
import { skills } from "./cases.mjs";

export const validators = {
  glance_set: cardSchema,
  ManagedScratch: managedOwnerRequestSchema,
  report_chat_outcome: reportSubmissionSchema,
};

const register = {
  glance_set: glance,
  ManagedScratch: (api) => registerManagedAgent(api, {}),
  report_chat_outcome: (api) => registerCompletionReports(api, () => true),
};

export const digest = (value) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");

const here = fileURLToPath(new URL(".", import.meta.url));

const layer = (name) => readFileSync(join(here, name), "utf8").trim();

async function capture(toolName) {
  const [pluginId, name, base] = skills[toolName];

  const { api, harness } = createFakePluginHost({
    pluginId,
    agentSkillIds: [name],
    sdk: { plugins: { list: async () => ({ plugins: [] }) } },
  });

  const threadId = "thr_fixture_" + name;

  try {
    register[toolName]?.(api);

    const configuration = await harness.resolveAgentConfiguration(
      makePluginAgentConfigurationContext({
        provider: { id: "claude-code", model: "sonnet" },
      }),
    );

    const tool =
      toolName === "workspace"
        ? workspaceTool
        : configuration.tools.find((t) => t.name === toolName);

    if (!tool) throw new Error("Inactive fixture tool: " + toolName);

    const hasSkill = configuration.skills.includes(name);
    const root = join(here, "../..", base, "skills", name);
    const source = readFileSync(join(root, "SKILL.md"), "utf8");
    const treeHash = digest(source);
    const skillTreeRegistry = new SkillTreeRegistry();
    skillTreeRegistry.register(treeHash, root);

    const catalog = deriveThreadContextCatalog({
      sessionId: null,
      threadId,
      environmentId: "env_fixture",
      workspacePath: "/workspace",
      providerId: "claude-code",
      model: "sonnet",
      actorUserId: "fixture",
      discoveryStrategy: "native-tool-search",
      supportsNativeUserQuestion: false,
      questionOwnerThreadId: null,
      interactiveOnly: false,
      explicitWaits: false,
      coreWaitInstructions: [
        CALLBACK_INSTRUCTIONS,
        COMPLETION_ROUTE_INSTRUCTIONS,
      ].join(" "),
      selectedTools: [
        {
          tool,
          pluginId,
          instructions: tool.instructions ?? null,
          registeredInputSchema: tool.inputSchema,
        },
      ],
      staticInstructions: [],
      dynamicInstructions: configuration.instructions
        ? [{ pluginId, text: configuration.instructions }]
        : [],
      skillCatalogEntries: hasSkill
        ? [
            {
              provenance: { kind: "plugin", pluginId },
              runtimeSource: {
                kind: "tree",
                treeHash,
                entryPath: "SKILL.md",
                name,
                description: source.match(/^description: (.+)$/mu)?.[1] ?? name,
                sourceType: "plugin",
              },
            },
          ]
        : [],
      skillTreeRegistry,
      dataDirAgentInstructions: null,
      workspaceAgentInstructions: layer("AGENTS.md.txt"),
      pluginVersions: new Map(),
    });

    const sanitize = (text) =>
      text
        .replaceAll(root, "/workspace/skills/" + name)
        .replaceAll("/Users/developer/", "/workspace/developer/");

    const entries = catalog.entries.map(({ loadContent, ...entry }) => {
      const content = sanitize(loadContent());

      if (entry.kind === "skill" && !content.includes(sanitize(source)))
        throw new Error("Missing skill content");

      return {
        ...entry,
        ...(entry.skillBasePath
          ? { skillBasePath: "/workspace/skills/" + name }
          : {}),
        content,
      };
    });

    const requiredId = hasSkill
      ? "skill:" + name
      : "procedure:plugin:" + pluginId + ":dynamic";

    if (!entries.some((entry) => entry.id === requiredId))
      throw new Error("Missing required lookup entry");

    const system = [
      catalog.instructions,
      "CLAUDE.md",
      layer("CLAUDE.md.txt"),
      layer("system.md"),
    ].join("\n\n");

    const tools = catalog.dynamicTools.map(
      ({ name: toolId, description, inputSchema }) => ({
        name: toolId,
        description,
        inputSchema,
      }),
    );

    const context = { system, tools, entries, requiredId };

    if (
      JSON.stringify(context).includes(here) ||
      JSON.stringify(context).includes(root)
    )
      throw new Error("Unresolved fixture path");

    return context;
  } finally {
    await harness.dispose();
  }
}

export function lookup(context, input) {
  const threadId = "thr_fixture_lookup";
  const revision = digest(context.entries);
  setThreadContextCatalog({
    threadId,
    revision,
    discoveryStrategy: "native-tool-search",
    entries: context.entries.map(({ content, ...entry }) => ({
      ...entry,
      loadContent: () => content,
    })),
  });

  try {
    const response = handleOmnyoLookupToolCall({
      threadId,
      catalogRevision: revision,
      input,
      isPluginActive: () => true,
    });

    const text = response.contentItems[0].text;

    return response.success ? JSON.parse(text) : { error: text };
  } finally {
    clearThreadContextCatalogs(threadId);
  }
}

export async function profile() {
  const entries = await Promise.all(
    Object.keys(skills).map(async (key) => [key, await capture(key)]),
  );

  return Object.fromEntries(entries);
}
