import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import type { Server } from "node:http";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { registerTunnelProof } from "../../packages/tunnel-client/src/index.ts";
import {
  createResourceGrant,
  getAppSettings,
  getDisabledProviderIds,
  setAppSettings,
  threads,
  upsertTeamMember,
  type DbConnection,
} from "../../packages/db/src/index.ts";
import {
  defaultFeatureFlags,
  type DynamicTool,
  type Thread,
} from "../../packages/domain/src/index.ts";
import { createApp } from "../../apps/server/src/server.js";
import { initDb } from "../../apps/server/src/db.js";
import { createLifecycleDedupers } from "../../apps/server/src/lifecycle-dedupers.js";
import { createAiServiceRegistry } from "../../apps/server/src/services/ai/ai-service-registry.js";
import { WorkspaceReadCaches } from "../../apps/server/src/services/environments/workspace-read-cache.js";
import { enableExplicitYield } from "../../apps/server/src/services/inbox/yield-boundary.js";
import { PendingInteractionLifecycle } from "../../apps/server/src/services/interactions/pending-interactions.js";
import { createMachineAuthService } from "../../apps/server/src/services/machine-auth.js";
import {
  BUILTIN_PLUGINS,
  OFFICIAL_PLUGINS,
  listBundledPluginRegistrations,
} from "../../apps/server/src/services/plugins/builtin-registry.js";
import { PluginHostArtifactRegistry } from "../../apps/server/src/services/plugins/plugin-host-artifact-registry.js";
import {
  PluginToolCallRegistry,
  setPluginToolCallRegistry,
} from "../../apps/server/src/services/plugins/plugin-tool-calls.js";
import { createProviderNativeRootsCache } from "../../apps/server/src/services/providers/native-roots.js";
import { createProviderRegistryService } from "../../apps/server/src/services/providers/provider-registry.js";
import { openSecretVault } from "../../apps/server/src/services/secret-storage/index.js";
import { resolveBuiltinSkillsRootPath } from "../../apps/server/src/services/skills/builtin-skills-copy.js";
import { ServerCommandMetadata } from "../../apps/server/src/services/skills/command-metadata.js";
import { SkillTreeRegistry } from "../../apps/server/src/services/skills/injected-skills.js";
import { resolveSkillCatalog } from "../../apps/server/src/services/skills/skill-catalog.js";
import { createAppUpdateService } from "../../apps/server/src/services/system/app-update.js";
import { createAppVersionService } from "../../apps/server/src/services/system/app-version.js";
import { createOmnyoAppManagedConfigReloader } from "../../apps/server/src/services/system/managed-app-config.js";
import { createNoopTelemetryService } from "../../apps/server/src/services/system/telemetry.js";
import { TerminalSessionLifecycle } from "../../apps/server/src/services/terminals/terminal-session-lifecycle.js";
import { ProjectCommandCatalogs } from "../../apps/server/src/services/threads/project-command-catalogs.js";
import { countRunningThreadsForAppUpdate } from "../../apps/server/src/services/threads/thread-runtime-display.js";
import {
  clearThreadPluginInstructionSnapshots,
  resolveThreadRuntimeCommandConfig,
} from "../../apps/server/src/services/threads/thread-runtime-config.js";
import { clearAllThreadProvisionSchedules } from "../../apps/server/src/services/threads/thread-startup-store.js";
import { closeThreadTimelinePageBuilders } from "../../apps/server/src/services/threads/timeline-page-builder.js";
import type {
  ServerAppDeps,
  ServerRuntimeConfig,
} from "../../apps/server/src/types.js";
import { OWNER_AUDIENCE } from "../../apps/server/src/ws/audience.js";
import { HostSharedPortCoordinator } from "../../apps/server/src/ws/host-shared-ports.js";
import { NotificationHub } from "../../apps/server/src/ws/hub.js";
import { WatchInterestCoordinator } from "../../apps/server/src/ws/watch-interests.js";
import { registerHostRpcResponder } from "../../apps/server/test/helpers/host-rpc.js";
import {
  registerConfiguredAcpProvider,
  registerFirstPartyProviders,
} from "../../apps/server/test/helpers/provider-registry.js";
import {
  seedThread,
  seedThreadFixture,
} from "../../apps/server/test/helpers/seed.js";
import {
  buildAcpSessionParams,
  type AcpSkillRoot,
} from "../../packages/provider-bridge-acp-next/src/session-params.js";
import { buildClaudeSessionParams } from "../../plugins/provider-claude-code/src/session-params.js";
import { buildSessionOptions } from "../../plugins/provider-claude-code/src/bridge/session-options.js";
import { buildBridgeMcpServer } from "../../plugins/provider-claude-code/src/bridge/tool-proxy-mcp.js";
import {
  resolveCodexInstructionOverrides,
  toCodexDynamicTools,
} from "../../plugins/provider-codex/src/session-params.js";
import { buildPiSessionParams } from "../../plugins/provider-pi/src/session-params.js";

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);

const serverRequire = createRequire(
  path.join(REPO_ROOT, "apps", "server", "package.json"),
);

const claudeRequire = createRequire(
  path.join(REPO_ROOT, "plugins", "provider-claude-code", "package.json"),
);

const { serve } = (await import(
  pathToFileURL(
    serverRequire
      .resolve("@hono/node-server")
      .replace(/index\.cjs$/u, "index.mjs"),
  ).href
)) as {
  serve: (
    options: {
      hostname: string;
      port: number;
      fetch: unknown;
    },
    listeningListener?: (info: AddressInfo) => void,
  ) => Server;
};

const { eq } = (await import(
  pathToFileURL(
    serverRequire.resolve("drizzle-orm").replace(/index\.cjs$/u, "index.js"),
  ).href
)) as {
  eq: (left: unknown, right: unknown) => never;
};

const { Client } = (await import(
  pathToFileURL(
    claudeRequire
      .resolve("@modelcontextprotocol/sdk/client/index.js")
      .replace("/dist/cjs/", "/dist/esm/"),
  ).href
)) as {
  Client: new (info: { name: string; version: string }) => {
    connect(transport: unknown): Promise<void>;
    listTools(): Promise<{
      tools: Array<{
        name: string;
        description?: string;
        inputSchema?: unknown;
        _meta?: unknown;
      }>;
    }>;
    close(): Promise<void>;
  };
};

const { InMemoryTransport } = (await import(
  pathToFileURL(
    claudeRequire
      .resolve("@modelcontextprotocol/sdk/inMemory.js")
      .replace("/dist/cjs/", "/dist/esm/"),
  ).href
)) as {
  InMemoryTransport: { createLinkedPair(): [unknown, unknown] };
};

const TOKENIZER_ID = "tiktoken:o200k_base";

const SENSITIVITY_MARKER =
  "Synthetic sensitivity marker for token measurement verification.";

const SYNTHETIC_CUSTOM_INSTRUCTIONS =
  "Synthetic user custom preference: keep replies concise and structured.";

const SYNTHETIC_DATA_DIR_AGENTS_MD =
  "# Synthetic DataDir Rules\n\nFollow synthetic workspace policy.\n";

const SYNTHETIC_WORKSPACE_AGENTS_MD =
  "# Synthetic Workspace Rules\n\nRun focused verification before reporting.\n";

const SYNTHETIC_WORKSPACE_PATH = "/synthetic/workspace";

const SYNTHETIC_SKILLS_ROOT = "/synthetic/skills";

const ALL_BUNDLED_PLUGIN_IDS = new Set([
  ...BUILTIN_PLUGINS.map((plugin) => plugin.pluginId),
  ...OFFICIAL_PLUGINS.map((plugin) => plugin.pluginId),
]);

const DEFAULT_ENABLED_BUILTIN_NAMES = BUILTIN_PLUGINS.filter(
  (plugin) => plugin.defaultEnabled,
).map((plugin) => plugin.name);

const DEFAULT_PROVIDERS = [
  "codex",
  "claude-code",
  "acp-antigravity",
  "acp-opencode",
  "acp-static",
] as const;

type ProviderKey = (typeof DEFAULT_PROVIDERS)[number] | "pi";

type FixtureKey =
  | "fresh-defaults"
  | "fresh-defaults-pi"
  | "populated-install"
  | "empty"
  | "child"
  | "restricted"
  | "resumed"
  | "explicit-named-skill";

const ALL_FIXTURES: readonly FixtureKey[] = [
  "fresh-defaults",
  "fresh-defaults-pi",
  "populated-install",
  "empty",
  "child",
  "restricted",
  "resumed",
  "explicit-named-skill",
];

const COMPACT_OPENING_CORE = [
  "Work toward the user's requested outcome. Preserve it when setting a goal. Experiments are milestones unless the user requested a comparison. Verify every requirement before closing. If blocked, record what remains and how to resume.",
  "Use ordinary tools directly. Search native tools directly. Use omnyo_lookup for features marked lookup and installed skills. Read the matched procedure before use. Availability grants no permission. Protect secrets. Use native questions for missing decisions. Skipping grants nothing. Continue independent work.",
  "Check for an existing wait before creating one. Verify a live producer and one durable return route. Resume without replay. Use managed scratch and previews. Follow returned display instructions.",
];

const LOOKUP_TOOL_SPEC = {
  name: "omnyo_lookup",
  description:
    "Read eligible Omnyo feature procedures, schemas or installed skill instructions by query or exact id. Read-only; executes no action.",
  inputSchema: {
    type: "object",
    properties: {
      query: {
        type: "string",
        description: "Feature, tool, or skill name or keywords.",
      },
      id: {
        type: "string",
        description: "Exact id from an ambiguous lookup result.",
      },
    },
    additionalProperties: false,
  },
};

const COMPACT_ASK_USER_QUESTION_TOOL = {
  name: "AskUserQuestion",
  description:
    "Ask the user 1-4 structured questions (2-4 options each) when blocked on a decision. Include full decision context in context. Required blocks only the dependent action; optional permits a reversible default. In child chats questions route to the parent. Set delegable true only for reversible choices within existing authority.",
  inputSchema: {
    type: "object",
    additionalProperties: false,
    required: ["questions"],
    properties: {
      mode: { type: "string", enum: ["required", "optional"] },
      questions: {
        type: "array",
        minItems: 1,
        maxItems: 4,
        items: {
          type: "object",
          additionalProperties: false,
          required: ["question", "header", "options"],
          properties: {
            question: { type: "string" },
            header: { type: "string" },
            context: { type: "string" },
            multiSelect: { type: "boolean" },
            delegable: { type: "boolean" },
            obsoleteWhen: { type: "array", items: { type: "string" } },
            options: {
              type: "array",
              minItems: 2,
              maxItems: 4,
              items: {
                type: "object",
                additionalProperties: false,
                required: ["label", "description"],
                properties: {
                  label: { type: "string" },
                  description: { type: "string" },
                  preview: { type: "string" },
                },
              },
            },
          },
        },
      },
    },
  },
};

interface PluginLoadFailure {
  pluginId: string;
  status: string;
  detail: string | null;
}

interface InstructionSectionRecord {
  owner: string;
  category: "core" | "bundled-plugin" | "legacy-plugin" | "user-content";
  text: string;
}

interface RenderedBoundary {
  transport: string;
  deliveryMode: string;
  agent: string;
  model: string;
  productInstructionsText: string;
  userContentText: string;
  legacyPluginText: string;
  instructionSections: InstructionSectionRecord[];
  eagerToolsPayload: string;
  deferredToolIndexPayload: string;
  perToolPayloads: Array<{ name: string; payload: string }>;
  productSkillsPayload: string;
  userProjectSkillsPayload: string;
  extraNotes: Record<string, string | number | boolean | null>;
}

const SECTION_HEADER_PATTERN =
  /(?<=^|\n\n)The following (?:\w+ )?instructions come from [^\n]+:(?=\n\n|$)/gu;

function countTokensBatch(texts: readonly string[]): number[] {
  if (texts.length === 0) {
    return [];
  }

  const pyScript = [
    "import json, sys, tiktoken",
    "enc = tiktoken.get_encoding('o200k_base')",
    "items = json.loads(sys.stdin.read())",
    "print(json.dumps([len(enc.encode(s, disallowed_special=())) for s in items]))",
  ].join("\n");

  const stdout = execFileSync("python3", ["-c", pyScript], {
    input: JSON.stringify(texts),
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
    timeout: 180_000,
  });

  const parsed: unknown = JSON.parse(stdout);

  if (
    !Array.isArray(parsed) ||
    parsed.length !== texts.length ||
    !parsed.every((value) => Number.isSafeInteger(value) && value >= 0)
  ) {
    throw new Error("tiktoken subprocess returned invalid token counts");
  }

  return parsed as number[];
}

function resolveGitSha(): string {
  try {
    return execFileSync("git", ["rev-parse", "--short=10", "HEAD"], {
      encoding: "utf8",
      timeout: 5_000,
    }).trim();
  } catch {
    return "unknown";
  }
}

function classifySectionHeader(header: string): {
  owner: string;
  category: InstructionSectionRecord["category"];
} {
  if (header.includes("<dataDir>/AGENTS.md")) {
    return { owner: "data-dir-agents-md", category: "user-content" };
  }

  if (header.includes(".omnyo/AGENTS.md")) {
    return { owner: "workspace-agents-md", category: "user-content" };
  }

  const pluginMatch = /from the Omnyo plugin "([^"]+)"/u.exec(header);

  if (pluginMatch?.[1]) {
    const pluginId = pluginMatch[1];

    if (pluginId === "custom-instructions") {
      return { owner: pluginId, category: "user-content" };
    }

    const toolMatch = /for its tool "([^"]+)"/u.exec(header);
    const owner = toolMatch?.[1] ? `${pluginId}:${toolMatch[1]}` : pluginId;

    return {
      owner,
      category: ALL_BUNDLED_PLUGIN_IDS.has(pluginId)
        ? "bundled-plugin"
        : "legacy-plugin",
    };
  }

  return { owner: "unknown-header", category: "legacy-plugin" };
}

function splitInstructionSections(
  instructions: string,
): InstructionSectionRecord[] {
  const trimmed = instructions.trim();

  if (trimmed.length === 0) {
    return [];
  }

  const headers = [...trimmed.matchAll(SECTION_HEADER_PATTERN)];
  const sections: InstructionSectionRecord[] = [];
  const opening = trimmed.slice(0, headers[0]?.index ?? trimmed.length).trim();

  if (opening.length > 0) {
    sections.push({
      owner: "core",
      category: "core",
      text: opening,
    });
  }

  for (let index = 0; index < headers.length; index += 1) {
    const header = headers[index];

    if (!header || header.index === undefined) {
      continue;
    }

    const end = headers[index + 1]?.index ?? trimmed.length;
    const text = trimmed.slice(header.index, end).trim();
    const { owner, category } = classifySectionHeader(header[0]);
    sections.push({ owner, category, text });
  }

  return sections;
}

function providerModelAndTransport(provider: ProviderKey): {
  providerId: string;
  agent: string;
  model: string;
  transport: string;
  deliveryMode: string;
} {
  switch (provider) {
    case "codex":
      return {
        providerId: "codex",
        agent: "codex-app-server",
        model: "synthetic-codex-model",
        transport: "stdio-jsonrpc",
        deliveryMode: "developer-instructions+dynamic-tools",
      };
    case "claude-code":
      return {
        providerId: "claude-code",
        agent: "claude-agent-sdk",
        model: "synthetic-claude-model",
        transport: "sdk-in-process-mcp",
        deliveryMode: "system-prompt-append+mcp-tools",
      };
    case "pi":
      return {
        providerId: "pi",
        agent: "pi-coding-agent",
        model: "synthetic-pi-model",
        transport: "rpc-extension",
        deliveryMode: "append-system-prompt+extension-tools",
      };
    case "acp-antigravity":
      return {
        providerId: "acp-antigravity",
        agent: "antigravity",
        model: "synthetic-acp-model",
        transport: "http-mcp",
        deliveryMode: "prompt-prelude+lazy-mcp",
      };
    case "acp-opencode":
      return {
        providerId: "acp-opencode",
        agent: "opencode",
        model: "synthetic-acp-model",
        transport: "http-mcp",
        deliveryMode: "prompt-prelude+http-mcp",
      };
    case "acp-static":
      return {
        providerId: "acp-static",
        agent: "static-acp-client",
        model: "synthetic-acp-model",
        transport: "stdio-mcp",
        deliveryMode: "prompt-prelude+stdio-mcp",
      };
  }
}

function createSilentLogger() {
  return {
    debug(): void {},
    error(): void {},
    info(): void {},
    warn(): void {},
  };
}

function formatSyntheticSkillCatalogLines(
  skills: ReadonlyArray<{ name: string; description: string }>,
): string {
  if (skills.length === 0) {
    return "";
  }

  return skills
    .map(
      (skill) =>
        `- ${skill.name}: ${skill.description.replace(/\s+/gu, " ").trim()} (file: ${SYNTHETIC_SKILLS_ROOT}/${skill.name}/SKILL.md)`,
    )
    .join("\n");
}

function sanitizeAcpPath(raw: string, realRoot: string): string {
  return raw.replaceAll(realRoot, SYNTHETIC_SKILLS_ROOT);
}

async function renderClaudeMcpToolsPayload(
  dynamicTools: readonly DynamicTool[],
  options?: { toolSearchEnabled?: boolean; splitDeferred?: boolean },
): Promise<{
  payload: string;
  deferredPayload: string;
  perToolPayloads: Array<{ name: string; payload: string }>;
}> {
  if (dynamicTools.length === 0) {
    return { payload: "", deferredPayload: "", perToolPayloads: [] };
  }

  const server = buildBridgeMcpServer(
    [...dynamicTools],
    async () => ({
      content: "unused",
    }),
    options?.toolSearchEnabled === undefined
      ? undefined
      : { toolSearchEnabled: options.toolSearchEnabled },
  );

  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();

  await server.instance.connect(serverTransport);
  const client = new Client({ name: "measure", version: "1.0.0" });
  await client.connect(clientTransport);

  try {
    const listed = await client.listTools();

    if (options?.splitDeferred) {
      const eagerListed = listed.tools.filter(
        (tool) =>
          (tool._meta as Record<string, unknown> | undefined)?.[
            "anthropic/alwaysLoad"
          ] === true,
      );

      const deferredNames = listed.tools
        .filter(
          (tool) =>
            (tool._meta as Record<string, unknown> | undefined)?.[
              "anthropic/alwaysLoad"
            ] !== true,
        )
        .map((tool) => tool.name)
        .sort();

      return {
        payload:
          eagerListed.length > 0 ? JSON.stringify({ tools: eagerListed }) : "",
        deferredPayload:
          deferredNames.length > 0
            ? `Deferred tools: ${deferredNames.join(", ")}`
            : "",
        perToolPayloads: [
          ...eagerListed.map((tool) => ({
            name: tool.name,
            payload: JSON.stringify(tool),
          })),
          ...deferredNames.map((name) => ({ name, payload: name })),
        ],
      };
    }

    const payload = JSON.stringify({ tools: listed.tools });

    const perToolPayloads = listed.tools.map((tool) => ({
      name: tool.name,
      payload: JSON.stringify(tool),
    }));

    return { payload, deferredPayload: "", perToolPayloads };
  } finally {
    await client.close();
  }
}

function buildPiToolRegistrations(dynamicTools: readonly DynamicTool[]): Array<{
  name: string;
  label: string;
  description: string;
  parameters: unknown;
}> {
  return dynamicTools.map((tool) => ({
    name: tool.name,
    label: tool.name,
    description: tool.description,
    parameters: tool.inputSchema,
  }));
}

function discoveryStrategyForProvider(
  provider: ProviderKey,
): "native-tool-search" | "lazy-mcp" | "lookup-activation" | "static-full" {
  switch (provider) {
    case "codex":
    case "claude-code":
      return "native-tool-search";
    case "acp-antigravity":
      return "lazy-mcp";
    case "pi":
    case "acp-opencode":
      return "lookup-activation";
    case "acp-static":
      return "static-full";
  }
}

async function renderAtProviderBoundary(args: {
  provider: ProviderKey;
  profile?: "baseline" | "candidate";
  instructions: string;
  dynamicTools: readonly DynamicTool[];
  productSkills: ReadonlyArray<{ name: string; description: string }>;
  userProjectSkills: ReadonlyArray<{ name: string; description: string }>;
}): Promise<RenderedBoundary> {
  const isCandidate = args.profile === "candidate";
  const meta = providerModelAndTransport(args.provider);
  const sections = splitInstructionSections(args.instructions);

  const productJoined = sections
    .filter(
      (section) =>
        section.category === "core" || section.category === "bundled-plugin",
    )
    .map((section) => section.text)
    .join("\n\n");

  const userJoined = sections
    .filter((section) => section.category === "user-content")
    .map((section) => section.text)
    .join("\n\n");

  const legacyJoined = sections
    .filter((section) => section.category === "legacy-plugin")
    .map((section) => section.text)
    .join("\n\n");

  const isDeferredTool = (tool: DynamicTool) =>
    isCandidate &&
    (tool.exposure === "deferred-native" ||
      tool.exposure === "deferred-lookup");

  const eagerTools = args.dynamicTools.filter((tool) => !isDeferredTool(tool));

  const deferredToolNames = args.dynamicTools
    .filter((tool) => isDeferredTool(tool))
    .map((tool) => tool.name)
    .sort();

  if (args.provider === "codex") {
    const codexOverrides = resolveCodexInstructionOverrides({
      instructionMode: "append",
      options: { instructions: productJoined },
    });

    const codexSpecs =
      toCodexDynamicTools(args.dynamicTools, {
        supportsDeferredNamespace: isCandidate,
      }) ?? [];

    const eagerSpecs = codexSpecs.filter((spec) => spec.type === "function");

    const namespaceSpecs = codexSpecs.filter(
      (spec) => spec.type === "namespace",
    );

    const eagerToolsPayload =
      eagerSpecs.length > 0 ? JSON.stringify(eagerSpecs) : "";

    const namespaceDeferredNames = namespaceSpecs.flatMap((spec) => {
      if (!spec.tools.every((tool) => tool.deferLoading === true)) {
        throw new Error(
          `Codex namespace "${spec.name}" contained a tool without deferLoading: true`,
        );
      }

      return spec.tools.map((tool) => tool.name);
    });

    const sortedNamespaceDeferred = [...namespaceDeferredNames].sort();

    const deferredToolIndexPayload =
      namespaceSpecs.length > 0
        ? JSON.stringify({
            namespace: namespaceSpecs[0]!.name,
            description: namespaceSpecs[0]!.description,
            deferredTools: sortedNamespaceDeferred,
          })
        : "";

    const perToolPayloads = [
      ...eagerSpecs.map((tool) => ({
        name: tool.name,
        payload: JSON.stringify(tool),
      })),
      ...sortedNamespaceDeferred.map((name) => ({ name, payload: name })),
    ];

    return {
      transport: meta.transport,
      deliveryMode: meta.deliveryMode,
      agent: meta.agent,
      model: meta.model,
      productInstructionsText: codexOverrides.developerInstructions ?? "",
      userContentText: userJoined,
      legacyPluginText: legacyJoined,
      instructionSections: sections,
      eagerToolsPayload,
      deferredToolIndexPayload,
      perToolPayloads,
      productSkillsPayload: formatSyntheticSkillCatalogLines(
        args.productSkills,
      ),
      userProjectSkillsPayload: formatSyntheticSkillCatalogLines(
        args.userProjectSkills,
      ),
      extraNotes: {
        codexToolAccounting: "serialized-dynamic-tool-spec",
        codexRequiresNamespace: true,
      },
    };
  }

  if (args.provider === "claude-code") {
    const claudeParams = buildClaudeSessionParams({
      threadId: "thr_synthetic",
      cwd: SYNTHETIC_WORKSPACE_PATH,
      instructionMode: "append",
      dynamicTools: args.dynamicTools,
      options: {
        model: meta.model,
        instructions: productJoined,
        permissionMode: "accept-edits",
        permissionScope: "workspace",
        approvalReviewer: "user",
        permissionEscalation: "ask",
      },
    });

    const sessionOptions = buildSessionOptions(
      {
        cwd: SYNTHETIC_WORKSPACE_PATH,
        instructionMode: "append",
        baseInstructions: String(claudeParams.baseInstructions ?? ""),
        model: meta.model,
        permissionMode: "acceptEdits",
        permissionScope: "workspace",
        serviceTier: "default",
        workflowsEnabled: false,
        chromeEnabled: false,
        disable1MContext: false,
        allowModelFallback: false,
        sandboxEnabled: true,
        codeMode: false,
      },
      { PATH: "/usr/bin:/bin" },
    );

    const promptAppend =
      typeof sessionOptions.systemPrompt === "object" &&
      sessionOptions.systemPrompt !== null &&
      "append" in sessionOptions.systemPrompt &&
      typeof sessionOptions.systemPrompt.append === "string"
        ? sessionOptions.systemPrompt.append
        : "";

    const mcpTools = await renderClaudeMcpToolsPayload(args.dynamicTools, {
      toolSearchEnabled: true,
      splitDeferred: isCandidate,
    });

    const deferredToolIndexPayload = mcpTools.deferredPayload;

    return {
      transport: meta.transport,
      deliveryMode: meta.deliveryMode,
      agent: meta.agent,
      model: meta.model,
      productInstructionsText: promptAppend,
      userContentText: userJoined,
      legacyPluginText: legacyJoined,
      instructionSections: sections,
      eagerToolsPayload: mcpTools.payload,
      deferredToolIndexPayload,
      perToolPayloads: [
        ...mcpTools.perToolPayloads,
        ...deferredToolNames.map((name) => ({ name, payload: name })),
      ],
      productSkillsPayload: formatSyntheticSkillCatalogLines(
        args.productSkills,
      ),
      userProjectSkillsPayload: formatSyntheticSkillCatalogLines(
        args.userProjectSkills,
      ),
      extraNotes: {
        alwaysLoadTools: eagerTools
          .filter((tool) => tool.name === "AskUserQuestion")
          .map((tool) => tool.name)
          .join(","),
      },
    };
  }

  if (args.provider === "pi") {
    const piParams = buildPiSessionParams({
      threadId: "thr_synthetic",
      cwd: SYNTHETIC_WORKSPACE_PATH,
      instructionMode: "append",
      dynamicTools: eagerTools,
      options: {
        model: meta.model,
        instructions: productJoined,
      },
    });

    const piTools = buildPiToolRegistrations(piParams.dynamicTools ?? []);

    const deferredToolIndexPayload =
      deferredToolNames.length > 0
        ? `Deferred tools: ${deferredToolNames.join(", ")}`
        : "";

    return {
      transport: meta.transport,
      deliveryMode: meta.deliveryMode,
      agent: meta.agent,
      model: meta.model,
      productInstructionsText: piParams.appendSystemPrompt ?? "",
      userContentText: userJoined,
      legacyPluginText: legacyJoined,
      instructionSections: sections,
      eagerToolsPayload: piTools.length > 0 ? JSON.stringify(piTools) : "",
      deferredToolIndexPayload,
      perToolPayloads: [
        ...piTools.map((tool) => ({
          name: tool.name,
          payload: JSON.stringify(tool),
        })),
        ...deferredToolNames.map((name) => ({ name, payload: name })),
      ],
      productSkillsPayload: formatSyntheticSkillCatalogLines(
        args.productSkills,
      ),
      userProjectSkillsPayload: formatSyntheticSkillCatalogLines(
        args.userProjectSkills,
      ),
      extraNotes: {
        piSchemaProjection: "json-schema-proxy",
      },
    };
  }

  const productSkillRoot: AcpSkillRoot[] =
    args.productSkills.length > 0
      ? [
          {
            id: "product-skills",
            skillDirectoryRootPath: SYNTHETIC_SKILLS_ROOT,
            skills: args.productSkills,
          },
        ]
      : [];

  const userSkillRoot: AcpSkillRoot[] =
    args.userProjectSkills.length > 0
      ? [
          {
            id: "user-project-skills",
            skillDirectoryRootPath: SYNTHETIC_SKILLS_ROOT,
            skills: args.userProjectSkills,
          },
        ]
      : [];

  const baseParams = buildAcpSessionParams({
    additionalWorkspaceWriteRoots: [],
    cwd: SYNTHETIC_WORKSPACE_PATH,
    launchSpec: {
      displayName: meta.agent,
      command: meta.agent,
      args: ["acp"],
      env: {},
    },
    options: {
      permissionMode: "full",
      instructions: productJoined,
    },
    providerLabel: meta.agent,
    threadId: "thr_synthetic",
    parameterizedModelPicker: false,
    dynamicTools: args.dynamicTools,
  });

  const withProductSkills = buildAcpSessionParams({
    additionalWorkspaceWriteRoots: [],
    cwd: SYNTHETIC_WORKSPACE_PATH,
    launchSpec: {
      displayName: meta.agent,
      command: meta.agent,
      args: ["acp"],
      env: {},
    },
    options: {
      permissionMode: "full",
      instructions: productJoined,
      skillRoots: productSkillRoot,
    },
    providerLabel: meta.agent,
    threadId: "thr_synthetic",
    parameterizedModelPicker: false,
    dynamicTools: args.dynamicTools,
  });

  const withUserSkills = buildAcpSessionParams({
    additionalWorkspaceWriteRoots: [],
    cwd: SYNTHETIC_WORKSPACE_PATH,
    launchSpec: {
      displayName: meta.agent,
      command: meta.agent,
      args: ["acp"],
      env: {},
    },
    options: {
      permissionMode: "full",
      skillRoots: userSkillRoot,
    },
    providerLabel: meta.agent,
    threadId: "thr_synthetic",
    parameterizedModelPicker: false,
  });

  const baseInstructions = baseParams.instructions ?? "";
  const fullWithProduct = withProductSkills.instructions ?? "";

  const productSkillsPayload = fullWithProduct.startsWith(baseInstructions)
    ? sanitizeAcpPath(
        fullWithProduct.slice(baseInstructions.length).trim(),
        SYNTHETIC_SKILLS_ROOT,
      )
    : sanitizeAcpPath(fullWithProduct, SYNTHETIC_SKILLS_ROOT);

  const acpTools = eagerTools.map((tool) => ({
    name: tool.name,
    description: tool.description,
    inputSchema: tool.inputSchema,
  }));

  const isLazyAcp = args.provider === "acp-antigravity";

  const lazyToolNames = isLazyAcp
    ? [...args.dynamicTools.map((tool) => tool.name)].sort()
    : deferredToolNames;

  const lazyNamesPayload = isLazyAcp
    ? lazyToolNames.length > 0
      ? `# omnyo-bridge\nLazy:\n${lazyToolNames.join("\n")}`
      : ""
    : deferredToolNames.length > 0
      ? `Deferred tools: ${deferredToolNames.join(", ")}`
      : "";

  const fullMcpPayload =
    acpTools.length > 0 ? JSON.stringify({ tools: acpTools }) : "";

  return {
    transport: meta.transport,
    deliveryMode: meta.deliveryMode,
    agent: meta.agent,
    model: meta.model,
    productInstructionsText: baseInstructions,
    userContentText: userJoined,
    legacyPluginText: legacyJoined,
    instructionSections: sections,
    eagerToolsPayload: isLazyAcp ? "" : fullMcpPayload,
    deferredToolIndexPayload: lazyNamesPayload,
    perToolPayloads: isLazyAcp
      ? lazyToolNames.map((name) => ({ name, payload: name }))
      : [
          ...acpTools.map((tool) => ({
            name: tool.name,
            payload: JSON.stringify(tool),
          })),
          ...deferredToolNames.map((name) => ({ name, payload: name })),
        ],
    productSkillsPayload,
    userProjectSkillsPayload: sanitizeAcpPath(
      withUserSkills.instructions ?? "",
      SYNTHETIC_SKILLS_ROOT,
    ),
    extraNotes: {
      acpFullMcpSchemaTokensRef: isLazyAcp ? "lazy-name-only" : "eager-full",
    },
  };
}

function buildCompactOpeningForFixture(args: {
  fixture: FixtureKey;
  provider: ProviderKey;
  toolNames: readonly string[];
  productSkillNames: readonly string[];
}): string {
  if (args.fixture === "empty" || args.fixture === "restricted") {
    return "";
  }

  const tools = new Set(args.toolNames);
  const skills = new Set(args.productSkillNames);

  if (args.provider === "acp-antigravity") {
    const agyLines = [
      "Work toward the user's requested outcome. Preserve it when setting a goal. Experiments are milestones unless a comparison was requested. Verify every requirement before closing; if blocked, state what remains and how to resume.",
      `Use ordinary tools directly. Use omnyo_lookup for procedures${skills.size > 0 ? ` and installed skills (${skills.size})` : ""}; read before use. Availability grants no permission. Protect secrets via protected input. Continue independent work while awaiting decisions.`,
    ];

    const workflowParts = [
      "Check existing waits before creating one; verify one live producer and durable return route; resume without replay.",
    ];

    if (tools.has("ManagedScratch")) {
      workflowParts.push(
        "Use ManagedScratch for disposable files and managed previews.",
      );
    }

    if (skills.has("browser-automation") || tools.has("omnyo_workflow_run")) {
      workflowParts.push(
        "Follow returned preview directives for browser/workflows.",
      );
    }

    const visualParts: string[] = [];

    if (skills.has("canvas") || args.fixture === "populated-install") {
      visualParts.push("Canvas for dashboards");
    }

    if (tools.has("inline_ui_validate") || tools.has("inline_vis_validate")) {
      visualParts.push(
        [
          tools.has("inline_ui_validate") ? "inline_ui_validate" : null,
          tools.has("inline_vis_validate") ? "inline_vis_validate" : null,
        ]
          .filter((entry): entry is string => entry !== null)
          .join("/") + " for visuals",
      );
    }

    if (visualParts.length > 0) {
      workflowParts.push(`Use ${visualParts.join(" and ")}.`);
    }

    agyLines.push(workflowParts.join(" "));

    const closingParts: string[] = [];

    if (tools.has("chat_topics_set_name")) {
      closingParts.push("Name untitled chats with chat_topics_set_name.");
    }

    const finishActions = ["check obligations with Tidy"];

    if (tools.has("glance_set")) {
      finishActions.push("update Glance via glance_set");
    }

    if (tools.has("report_chat_outcome")) {
      finishActions.push("submit report_chat_outcome with reply suggestions");
    }

    closingParts.push(`Before finishing ${finishActions.join(", ")}.`);
    closingParts.push("Separate verified facts from plans and blockers.");
    agyLines.push(closingParts.join(" "));

    return agyLines.join("\n\n");
  }

  const lines = [...COMPACT_OPENING_CORE];
  const triggerParts: string[] = [];

  if (tools.has("chat_topics_set_name")) {
    triggerParts.push(
      "On the first turn name the chat with chat_topics_set_name.",
    );
  }

  if (tools.has("ManagedScratch")) {
    triggerParts.push("Use ManagedScratch for disposable intermediates.");
  }

  if (skills.has("canvas") || args.fixture === "populated-install") {
    triggerParts.push("For dashboards use Canvas.");
  }

  if (tools.has("inline_vis_validate") || tools.has("inline_ui_validate")) {
    triggerParts.push("For visual replies use the appropriate validator.");
  }

  if (skills.has("browser-automation") || tools.has("omnyo_workflow_run")) {
    triggerParts.push(
      "For browser automation and workflows display the returned preview as directed.",
    );
  }

  if (args.fixture === "child") {
    triggerParts.push("Route child decisions to the designated parent.");
  }

  if (triggerParts.length > 0) {
    lines.push(triggerParts.join(" "));
  }

  const finishParts = [
    "Before finishing, check remaining obligations with Tidy.",
  ];

  if (tools.has("glance_set")) {
    finishParts.push("Update Glance with glance_set.");
  }

  if (tools.has("report_chat_outcome")) {
    finishParts.push(
      "Submit the outcome with report_chat_outcome including required reply suggestions.",
    );
  }

  finishParts.push(
    "Report verified results separately from plans and blockers.",
  );
  lines.push(finishParts.join(" "));

  const lookupItems: string[] = [];

  if (skills.has("secrets")) {
    lookupItems.push("secrets");
  }

  if (skills.has("wait-sources")) {
    lookupItems.push("callbacks");
  }

  lookupItems.push("preview");

  if (skills.has("canvas") || args.fixture === "populated-install") {
    lookupItems.push("Canvas");
  }

  if (skills.has("ready-to-archive")) {
    lookupItems.push("Tidy");
  }

  lookupItems.push("goals");

  if (skills.size > 0) {
    lookupItems.push(`skills (${skills.size})`);
  }

  if (lookupItems.length > 0) {
    lines.push(`Lookup: ${lookupItems.join(", ")}.`);
  }

  return lines.join("\n\n");
}

interface FloorVariantSpec {
  variant: string;
  pinnedTools: readonly DynamicTool[];
  deferredNames: readonly string[];
  includeLookup: boolean;
}

function buildFloorVariants(args: {
  fixture: FixtureKey;
  provider: ProviderKey;
  dynamicTools: readonly DynamicTool[];
  productSkillNames: readonly string[];
}): FloorVariantSpec[] {
  if (args.fixture === "empty" || args.fixture === "restricted") {
    return [
      {
        variant: `${args.provider}-zero`,
        pinnedTools: [],
        deferredNames: [],
        includeLookup: false,
      },
    ];
  }

  const byName = new Map(args.dynamicTools.map((tool) => [tool.name, tool]));
  const allNames = args.dynamicTools.map((tool) => tool.name).sort();

  const deferredWithout = (pinned: ReadonlySet<string>) =>
    allNames.filter((name) => !pinned.has(name));

  if (args.provider === "codex") {
    const turn1Names = [
      "chat_topics_set_name",
      "report_chat_outcome",
      "glance_set",
    ].filter((name) => byName.has(name));

    const turn1Tools = turn1Names
      .map((name) => byName.get(name))
      .filter((tool): tool is DynamicTool => tool !== undefined);

    return [
      {
        variant: "codex-defer-all",
        pinnedTools: [LOOKUP_TOOL_SPEC],
        deferredNames: allNames,
        includeLookup: true,
      },
      {
        variant: "codex-pin-turn1",
        pinnedTools: [LOOKUP_TOOL_SPEC, ...turn1Tools],
        deferredNames: deferredWithout(new Set(turn1Names)),
        includeLookup: true,
      },
    ];
  }

  if (args.provider === "claude-code") {
    const askCurrent = byName.get("AskUserQuestion");

    const variants: FloorVariantSpec[] = [
      {
        variant: "claude-defer-ask",
        pinnedTools: [LOOKUP_TOOL_SPEC],
        deferredNames: allNames,
        includeLookup: true,
      },
    ];

    if (askCurrent) {
      variants.unshift(
        {
          variant: "claude-pin-ask-current",
          pinnedTools: [askCurrent, LOOKUP_TOOL_SPEC],
          deferredNames: deferredWithout(new Set(["AskUserQuestion"])),
          includeLookup: true,
        },
        {
          variant: "claude-pin-ask-compact",
          pinnedTools: [COMPACT_ASK_USER_QUESTION_TOOL, LOOKUP_TOOL_SPEC],
          deferredNames: deferredWithout(new Set(["AskUserQuestion"])),
          includeLookup: true,
        },
      );
    }

    return variants;
  }

  if (args.provider === "pi") {
    return [
      {
        variant: "pi-lookup-only",
        pinnedTools: [LOOKUP_TOOL_SPEC],
        deferredNames: allNames,
        includeLookup: true,
      },
    ];
  }

  if (args.provider === "acp-antigravity") {
    return [
      {
        variant: "acp-antigravity-lazy-mcp",
        pinnedTools: [],
        deferredNames: [...allNames, "omnyo_lookup"].sort(),
        includeLookup: true,
      },
    ];
  }

  if (args.provider === "acp-opencode") {
    return [
      {
        variant: "acp-opencode-list-refresh",
        pinnedTools: [LOOKUP_TOOL_SPEC],
        deferredNames: allNames,
        includeLookup: true,
      },
    ];
  }

  return [
    {
      variant: "acp-static-compat",
      pinnedTools: [...args.dynamicTools, LOOKUP_TOOL_SPEC],
      deferredNames: [],
      includeLookup: true,
    },
  ];
}

function sanitizeFailureDetail(
  detail: string | null,
  dataDir: string,
): string | null {
  if (detail === null) {
    return null;
  }

  return detail
    .replaceAll(dataDir, "<dataDir>")
    .replaceAll(process.cwd(), "<repo>")
    .replaceAll(homedir(), "<home>");
}

interface MeasurementServer {
  baseUrl: string;
  dataDir: string;
  db: DbConnection;
  deps: ServerAppDeps;
  hub: NotificationHub;
  pluginService: ReturnType<typeof createApp>["pluginService"];
  close(): Promise<void>;
}

async function startMeasurementServer(args: {
  enabledBuiltinNames: ReadonlySet<string>;
  enableAfterStart?: readonly string[];
  seedStaticAcp?: boolean;
}): Promise<MeasurementServer> {
  const logger = createSilentLogger();
  const dataDir = await mkdtemp(path.join(tmpdir(), "omnyo-ctx-measure-"));
  const vault = await openSecretVault(dataDir);
  const db = initDb(":memory:");

  setAppSettings(db, {
    ...getAppSettings(db),
    machineGitCredentialsEnabled: false,
  });

  const hub = new NotificationHub();
  const watchInterests = new WatchInterestCoordinator({ db, hub });
  const sharedPorts = new HostSharedPortCoordinator({ db, hub });
  const workspaceReadCaches = new WorkspaceReadCaches({ hub });

  const providerRegistry = createProviderRegistryService({
    readUserProviderPreferences: () => {
      const settings = getAppSettings(db);

      return {
        providerOrder: settings.providerOrder,
        disabledProviderIds: getDisabledProviderIds(db),
        defaultProviderId: settings.defaultProviderId,
      };
    },
  });

  const pluginHostArtifacts = new PluginHostArtifactRegistry();
  const providerNativeRoots = createProviderNativeRootsCache();
  const enableAfterStartSet = new Set(args.enableAfterStart ?? []);

  const expectedEnabled = new Set([
    ...args.enabledBuiltinNames,
    ...enableAfterStartSet,
  ]);

  const excludePluginIds: string[] = [];

  if (expectedEnabled.has("provider-codex")) {
    excludePluginIds.push("provider-codex");
  }

  if (expectedEnabled.has("provider-claude-code")) {
    excludePluginIds.push("provider-claude-code");
  }

  if (expectedEnabled.has("provider-pi")) {
    excludePluginIds.push("provider-pi");
  }

  if (expectedEnabled.has("provider-acp-next")) {
    excludePluginIds.push("omnyo--provider-acp-next");
  }

  if (excludePluginIds.length < 4) {
    await registerFirstPartyProviders(providerRegistry, {
      artifacts: pluginHostArtifacts,
      excludePluginIds,
    });
  }

  if (args.seedStaticAcp) {
    await registerConfiguredAcpProvider(providerRegistry, {
      id: "static",
      displayName: "Static ACP Client",
      command: "static-acp-client",
      args: ["acp"],
    });
  }

  const lifecycleDedupers = createLifecycleDedupers();
  const machineAuth = await createMachineAuthService({ db, logger, vault });
  await machineAuth.ensureReady();

  const config: ServerRuntimeConfig = {
    appAliasOrigins: [],
    appVersion: "0.0.0-measure",
    builtinSkillsRootPath:
      args.enabledBuiltinNames.size > 0
        ? resolveBuiltinSkillsRootPath()
        : path.join(dataDir, "builtin-skills"),
    customModels: [],
    dataDir,
    featureFlags: defaultFeatureFlags,
    performanceDiagnosticsAvailable: false,
    nativeClaudeProfilesOwnerPilotAvailable: false,
    hostDaemonPort: 3001,
    inheritedSkillsRootPaths: [],
    isDevelopment: true,
    serverPort: 0,
    sharedSkillRoots: { user: [], project: [] },
    appUrl: "https://omnyo.example.test",
  };

  const terminalSessions = new TerminalSessionLifecycle({
    attachTimeoutMs: 10_000,
    config,
    db,
    hub,
    logger,
    openTimeoutMs: 10_000,
    vault,
  });

  const managedAppConfig = await createOmnyoAppManagedConfigReloader({
    config,
    hub,
    logger,
  });

  const telemetry = createNoopTelemetryService();
  const skillTreeRegistry = new SkillTreeRegistry();
  const commandMetadata = new ServerCommandMetadata({ config, logger });
  const aiServices = createAiServiceRegistry();

  const pendingInteractions = new PendingInteractionLifecycle({
    config,
    db,
    hub,
    lifecycleDedupers,
    logger,
    machineAuth,
    providerRegistry,
    pluginHostArtifacts,
    aiServices,
    skillTreeRegistry,
    telemetry,
    terminalSessions,
    vault,
  });

  pendingInteractions.start();
  setPluginToolCallRegistry(new PluginToolCallRegistry({ logger }));

  const appVersion = createAppVersionService({
    sourceCommit: null,
    installKind: null,
    config,
  });

  const appUpdate = createAppUpdateService({
    currentCommit: null,
    appSurface: "web",
    config,
    countRunningThreads: () => countRunningThreadsForAppUpdate({ db, hub }),
    dataDir,
    launcher: null,
    logger,
    mode: null,
    notifyChanged: () =>
      hub.notifySystem(["app-update-changed"], OWNER_AUDIENCE),
    setDraining: () => undefined,
    stopRunningThreads: async () => undefined,
  });

  const baseDeps: Omit<ServerAppDeps, "commandCatalogs"> = {
    appUpdate,
    appVersion,
    managedAppConfig,
    config,
    db,
    hub,
    lifecycleDedupers,
    logger,
    machineAuth,
    pendingInteractions,
    providerRegistry,
    pluginHostArtifacts,
    providerNativeRoots,
    aiServices,
    skillTreeRegistry,
    telemetry,
    terminalSessions,
    vault,
    watchInterests,
    sharedPorts,
    workspaceReadCaches,
    commandMetadata,
  };

  const commandCatalogs = new ProjectCommandCatalogs(baseDeps);
  const deps: ServerAppDeps = { ...baseDeps, commandCatalogs };

  const {
    rawApp,
    closeWebSockets,
    injectWebSocket,
    localAuthToken,
    pluginService,
    tunnelProofToken,
  } = await Promise.resolve(createApp(deps, { botOwnerDialog: null })).then(
    (result) => ({
      rawApp: result.app,
      closeWebSockets: result.closeWebSockets,
      injectWebSocket: result.injectWebSocket,
      localAuthToken: result.localAuthToken,
      pluginService: result.pluginService,
      tunnelProofToken: result.tunnelProofToken,
    }),
  );

  let server!: Server;

  const address = await new Promise<AddressInfo>((resolve, reject) => {
    server = serve(
      {
        hostname: "127.0.0.1",
        port: 0,
        fetch: rawApp.fetch,
      },
      (info) => {
        resolve(info);
      },
    );

    server.once("error", reject);
    injectWebSocket(server);
  });

  config.serverPort = address.port;
  const baseUrl = `http://127.0.0.1:${address.port}`;
  const unregisterTunnelProof = registerTunnelProof(baseUrl, tunnelProofToken);
  pluginService.bindSdk({ baseUrl, localAuthToken });

  enableExplicitYield(db, () => ({
    success: false,
    contentItems: [{ type: "inputText", text: "measure-only" }],
  }));

  const heldSources = listBundledPluginRegistrations()
    .filter((plugin) => !expectedEnabled.has(plugin.name))
    .map((plugin) => `builtin:${plugin.name}`);

  await pluginService.start({
    hold: {
      sources: heldSources,
      detail: "Excluded by context measurement manifest",
      isActive: async () => true,
    },
  });

  return {
    baseUrl,
    dataDir,
    db,
    deps,
    hub,
    pluginService,
    async close(): Promise<void> {
      const closeServer = new Promise<void>((resolve, reject) => {
        server.closeAllConnections?.();
        server.close((error) => {
          if (error) {
            reject(error);

            return;
          }

          resolve();
        });
      });

      unregisterTunnelProof();
      await closeWebSockets();
      await closeServer;
      await commandCatalogs.dispose();
      await commandMetadata.dispose();
      pendingInteractions.dispose();
      clearAllThreadProvisionSchedules();
      await pluginService.stop();
      await closeThreadTimelinePageBuilders(db);
      db.$client.close();
      clearThreadPluginInstructionSnapshots();
      await rm(dataDir, {
        recursive: true,
        force: true,
        maxRetries: 10,
        retryDelay: 50,
      });
    },
  };
}

async function writeSyntheticSkill(args: {
  rootDir: string;
  name: string;
  description: string;
  assetRelativePath?: string;
}): Promise<string> {
  const skillDir = path.join(args.rootDir, args.name);
  await mkdir(skillDir, { recursive: true });
  await writeFile(
    path.join(skillDir, "SKILL.md"),
    [
      "---",
      `name: ${args.name}`,
      `description: ${args.description}`,
      "---",
      "",
      `# ${args.name}`,
      "",
      args.assetRelativePath
        ? `See ${args.assetRelativePath} for details.`
        : "Synthetic fixture skill.",
      "",
    ].join("\n"),
    "utf8",
  );

  if (args.assetRelativePath) {
    const assetPath = path.join(skillDir, args.assetRelativePath);
    await mkdir(path.dirname(assetPath), { recursive: true });
    await writeFile(assetPath, "# Synthetic reference asset\n", "utf8");
  }

  return skillDir;
}

function registerSyntheticWorkspaceResponder(args: {
  harness: MeasurementServer;
  hostId: string;
  sessionId: string;
  workspacePath: string;
  agentInstructions: string | null;
  projectSkills: ReadonlyArray<{ directoryName: string; content: string }>;
  sharedRunWorkspacePath?: string;
}) {
  return registerHostRpcResponder(
    {
      deps: args.harness.deps,
      hub: args.harness.hub,
    } as never,
    {
      hostId: args.hostId,
      sessionId: args.sessionId,
      handle: ({ command }) => {
        if (
          command.type === "shared.run.prepare" &&
          args.sharedRunWorkspacePath
        ) {
          return {
            ok: true,
            result: {
              workspacePath: args.sharedRunWorkspacePath,
              runId: command.executionContext.runId,
              expiresAt: command.executionContext.expiresAt,
            },
          };
        }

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
              agentInstructions: args.agentInstructions,
              projectSkills: args.projectSkills.map((skill) => ({
                kind: "file" as const,
                directoryName: skill.directoryName,
                content: skill.content,
              })),
              projectSkillsTruncated: false,
              sharedSkills: [],
            },
          };
        }

        throw new Error(`Unexpected host command: ${command.type}`);
      },
    },
  );
}

async function grantFirstTurnNaming(
  harness: MeasurementServer,
  thread: Thread,
): Promise<void> {
  const hooks = harness.pluginService.hooks.listHooks("message.dispatch");

  for (const registration of hooks) {
    if (registration.pluginId !== "chat-topics") {
      continue;
    }

    await harness.pluginService.hooks.invokeHook(
      registration,
      "message.dispatch",
      async () =>
        registration.handler({
          attempt: "start-turn",
          initiator: "user",
          senderThreadId: null,
          thread: {
            ...thread,
            status: "pending",
            title: null,
            visibility: "visible",
          },
          input: {
            text: "Synthetic first-turn message",
            blocks: [
              {
                type: "text",
                text: "Synthetic first-turn message",
                mentions: [],
              },
            ],
          },
        } as never),
    );
  }
}

interface MeasureFixtureResult {
  rows: Array<Record<string, unknown>>;
  floorAnalysis: Array<Record<string, unknown>>;
  sensitivityCheck?: {
    passed: boolean;
    deltaInstructionTokens: number;
    deltaToolTokens: number;
    deltaProductStartupTokens: number;
  };
  pluginLoadFailures: PluginLoadFailure[];
  pluginsNeedingConfiguration: PluginLoadFailure[];
}

async function measureManifest(args: {
  profile: "baseline" | "candidate";
  fixture: FixtureKey;
  enabledBuiltinNames: ReadonlySet<string>;
  enableAfterStart?: readonly string[];
  disabledAfterStart?: readonly string[];
  providers: readonly ProviderKey[];
  populateUserContent?: boolean;
  threadMode?:
    | "root-untitled"
    | "child"
    | "restricted"
    | "resumed"
    | "explicit-skill";
  verifySensitivity?: boolean;
}): Promise<MeasureFixtureResult> {
  const needsStaticAcp = args.providers.includes("acp-static");

  const harness = await startMeasurementServer({
    enabledBuiltinNames: args.enabledBuiltinNames,
    enableAfterStart: args.enableAfterStart,
    seedStaticAcp: needsStaticAcp,
  });

  try {
    for (const pluginId of args.enableAfterStart ?? []) {
      await harness.pluginService.setEnabled(pluginId, true);
    }

    const disabledIds: string[] = [];

    for (const pluginId of args.disabledAfterStart ?? []) {
      await harness.pluginService.setEnabled(pluginId, false);
      disabledIds.push(pluginId);
    }

    const expectedRunningNames = new Set([
      ...args.enabledBuiltinNames,
      ...(args.enableAfterStart ?? []),
    ]);

    const disabledIdSet = new Set(disabledIds);
    const pluginLoadFailures: PluginLoadFailure[] = [];
    const pluginsNeedingConfiguration: PluginLoadFailure[] = [];

    for (const plugin of harness.pluginService.list()) {
      if (!plugin.source.startsWith("builtin:")) {
        continue;
      }

      const builtinName = plugin.source.slice("builtin:".length);

      if (
        !expectedRunningNames.has(builtinName) ||
        disabledIdSet.has(plugin.id) ||
        disabledIdSet.has(builtinName)
      ) {
        continue;
      }

      if (plugin.status === "needs-configuration") {
        pluginsNeedingConfiguration.push({
          pluginId: plugin.id,
          status: plugin.status,
          detail: sanitizeFailureDetail(
            plugin.statusDetail ?? null,
            harness.dataDir,
          ),
        });

        continue;
      }

      if (plugin.status !== "running") {
        pluginLoadFailures.push({
          pluginId: plugin.id,
          status: plugin.status,
          detail: sanitizeFailureDetail(
            plugin.statusDetail ?? null,
            harness.dataDir,
          ),
        });
      }
    }

    if (args.populateUserContent) {
      await harness.pluginService.updateSettings("custom-instructions", {
        instructions: SYNTHETIC_CUSTOM_INSTRUCTIONS,
      });
      await writeFile(
        path.join(harness.dataDir, "AGENTS.md"),
        SYNTHETIC_DATA_DIR_AGENTS_MD,
        "utf8",
      );
      await writeSyntheticSkill({
        rootDir: path.join(harness.dataDir, "skills"),
        name: "synthetic-user-skill",
        description: "Synthetic user skill for populated-install baseline.",
      });
    }

    const enabledPlugins = harness.pluginService
      .list()
      .filter(
        (plugin) =>
          plugin.status === "running" ||
          plugin.status === "needs-configuration",
      )
      .map((plugin) => plugin.id)
      .sort();

    const disabledPlugins = [
      ...new Set([
        ...disabledIds,
        ...harness.pluginService
          .list()
          .filter((plugin) => !plugin.enabled)
          .map((plugin) => plugin.id),
      ]),
    ].sort();

    const rows: Array<Record<string, unknown>> = [];
    const floorAnalysis: Array<Record<string, unknown>> = [];
    let sensitivityCheck: MeasureFixtureResult["sensitivityCheck"];

    const projectSkills =
      args.populateUserContent || args.threadMode === "explicit-skill"
        ? [
            {
              directoryName:
                args.threadMode === "explicit-skill"
                  ? "synthetic-asset-skill"
                  : "synthetic-project-skill",
              content: [
                "---",
                `name: ${args.threadMode === "explicit-skill" ? "synthetic-asset-skill" : "synthetic-project-skill"}`,
                `description: Synthetic project skill for ${args.fixture} measurement.`,
                "---",
                "",
                "# Synthetic Project Skill",
                "",
                args.threadMode === "explicit-skill"
                  ? "See references/guide.md."
                  : "Project skill fixture.",
                "",
              ].join("\n"),
            },
          ]
        : [];

    for (
      let providerIndex = 0;
      providerIndex < args.providers.length;
      providerIndex += 1
    ) {
      const provider = args.providers[providerIndex];

      if (!provider) {
        continue;
      }

      const meta = providerModelAndTransport(provider);

      const workspacePath = path.join(
        harness.dataDir,
        `ws-${args.fixture}-${provider}`,
      );

      await mkdir(workspacePath, { recursive: true });

      if (args.threadMode === "explicit-skill") {
        await writeSyntheticSkill({
          rootDir: path.join(workspacePath, ".omnyo", "skills"),
          name: "synthetic-asset-skill",
          description:
            "Synthetic project skill for explicit-named-skill measurement.",
          assetRelativePath: "references/guide.md",
        });
      }

      const fixtureSeed = seedThreadFixture({ deps: harness.deps } as never, {
        session: { id: `host-${args.fixture}-${provider}` },
        environment: { path: workspacePath },
        thread: {
          providerId: meta.providerId,
          title:
            args.threadMode === "resumed"
              ? "Synthetic existing task"
              : "Synthetic untitled pending",
        },
      });

      let targetThread = fixtureSeed.thread;

      if (
        args.threadMode === "root-untitled" ||
        args.threadMode === "explicit-skill"
      ) {
        harness.db
          .update(threads)
          .set({ title: null, status: "pending" })
          .where(eq(threads.id, targetThread.id))
          .run();
        targetThread = { ...targetThread, title: null, status: "pending" };
      }

      if (args.threadMode === "child") {
        targetThread = seedThread(harness.deps, {
          projectId: fixtureSeed.project.id,
          environmentId: fixtureSeed.environment.id,
          providerId: meta.providerId,
          parentThreadId: fixtureSeed.thread.id,
        });
      }

      if (args.threadMode === "restricted") {
        const actor = "synthetic-member";
        upsertTeamMember(harness.db, {
          userId: actor,
          role: "member",
          handle: "synthetic-peer",
          displayName: "Synthetic Peer",
          membershipGeneration: 1,
        });
        harness.db
          .update(threads)
          .set({ ownerUserId: actor })
          .where(eq(threads.id, targetThread.id))
          .run();
        createResourceGrant(harness.db, {
          resourceKind: "host",
          resourceId: fixtureSeed.host.id,
          grantedByUserId: "local-owner",
          subjectType: "user",
          subjectId: actor,
          membershipGeneration: 1,
          permission: "use",
        });
        createResourceGrant(harness.db, {
          resourceKind: "environment",
          resourceId: fixtureSeed.environment.id,
          grantedByUserId: "local-owner",
          subjectType: "user",
          subjectId: actor,
          membershipGeneration: 1,
          permission: "use",
        });
        harness.hub.recordDaemonSeatbeltVerification(fixtureSeed.session.id);
      }

      const responder = registerSyntheticWorkspaceResponder({
        harness,
        hostId: fixtureSeed.host.id,
        sessionId: fixtureSeed.session.id,
        workspacePath,
        agentInstructions: args.populateUserContent
          ? SYNTHETIC_WORKSPACE_AGENTS_MD
          : null,
        projectSkills,
        sharedRunWorkspacePath: path.join(harness.dataDir, "shared-ws"),
      });

      try {
        if (
          args.threadMode === "root-untitled" ||
          args.threadMode === "explicit-skill"
        ) {
          await grantFirstTurnNaming(harness, targetThread);
        }

        const runtimeConfig = await resolveThreadRuntimeCommandConfig(
          harness.deps,
          {
            thread: targetThread,
            environment: {
              hostId: fixtureSeed.environment.hostId,
              id: fixtureSeed.environment.id,
              path: fixtureSeed.environment.path,
              status: fixtureSeed.environment.status,
            },
            model: meta.model,
            ...(args.profile === "candidate"
              ? {
                  contextMode: "compact" as const,
                  discoveryStrategy: discoveryStrategyForProvider(provider),
                }
              : {}),
          },
        );

        const catalogEntries = resolveSkillCatalog(harness.deps, {
          projectSkillSources: projectSkills.map((skill) => ({
            kind: "workspace-path" as const,
            sourceType: "project" as const,
            name: skill.directoryName,
            description: `Synthetic project skill for ${args.fixture} measurement.`,
            sourceRootPath: path.posix.join(
              SYNTHETIC_WORKSPACE_PATH,
              ".omnyo",
              "skills",
              skill.directoryName,
            ),
            skillFilePath: path.posix.join(
              SYNTHETIC_WORKSPACE_PATH,
              ".omnyo",
              "skills",
              skill.directoryName,
              "SKILL.md",
            ),
          })),
        });

        const provenanceByName = new Map(
          catalogEntries.map((entry) => [
            entry.runtimeSource.name,
            entry.provenance,
          ]),
        );

        const productSkills: Array<{ name: string; description: string }> = [];

        const userProjectSkills: Array<{ name: string; description: string }> =
          [];

        const skillOrigins: Record<string, string> = {};

        const skillCountsByOrigin = {
          builtin: 0,
          plugin: 0,
          generated: 0,
          user: 0,
          project: 0,
          shared: 0,
        };

        const includeInRenderedProductSkills = (
          source: (typeof runtimeConfig.injectedSkillSources)[number],
        ) => args.profile !== "candidate" || source.visibility !== "deferred";

        for (const source of runtimeConfig.injectedSkillSources) {
          const prov = provenanceByName.get(source.name);

          if (source.sourceType === "builtin" || prov?.kind === "builtin") {
            skillCountsByOrigin.builtin += 1;
            skillOrigins[source.name] = "builtin";

            if (includeInRenderedProductSkills(source)) {
              productSkills.push({
                name: source.name,
                description: source.description,
              });
            }
          } else if (prov?.kind === "plugin") {
            skillCountsByOrigin.plugin += 1;
            skillOrigins[source.name] = `plugin:${prov.pluginId}`;

            if (includeInRenderedProductSkills(source)) {
              productSkills.push({
                name: source.name,
                description: source.description,
              });
            }
          } else if (
            prov?.kind === "generated" ||
            source.name === "plugin-commands"
          ) {
            skillCountsByOrigin.generated += 1;
            skillOrigins[source.name] = "generated";

            if (includeInRenderedProductSkills(source)) {
              productSkills.push({
                name: source.name,
                description: source.description,
              });
            }
          } else if (
            source.sourceType === "project" ||
            prov?.kind === "project"
          ) {
            skillCountsByOrigin.project += 1;
            skillOrigins[source.name] = "project";
            userProjectSkills.push({
              name: source.name,
              description: source.description,
            });
          } else if (
            source.sourceType === "shared-user" ||
            source.sourceType === "shared-project"
          ) {
            skillCountsByOrigin.shared += 1;
            skillOrigins[source.name] = source.sourceType;
            userProjectSkills.push({
              name: source.name,
              description: source.description,
            });
          } else {
            skillCountsByOrigin.user += 1;
            skillOrigins[source.name] = "user";
            userProjectSkills.push({
              name: source.name,
              description: source.description,
            });
          }
        }

        const normalizedInstructions =
          args.threadMode === "child"
            ? runtimeConfig.instructions.replaceAll(
                fixtureSeed.thread.id,
                "thr_synthetic_parent",
              )
            : runtimeConfig.instructions;

        const rendered = await renderAtProviderBoundary({
          provider,
          profile: args.profile,
          instructions: normalizedInstructions,
          dynamicTools: runtimeConfig.dynamicTools,
          productSkills,
          userProjectSkills,
        });

        const stringsToTokenize = [
          rendered.productInstructionsText,
          rendered.userContentText,
          rendered.legacyPluginText,
          rendered.eagerToolsPayload,
          rendered.deferredToolIndexPayload,
          rendered.productSkillsPayload,
          rendered.userProjectSkillsPayload,
          ...rendered.instructionSections.map((section) => section.text),
          ...rendered.perToolPayloads.map((tool) => tool.payload),
        ];

        const counts = countTokensBatch(stringsToTokenize);
        const productInstructionsTokens = counts[0] ?? 0;
        const userContentTokens = counts[1] ?? 0;
        const legacyPluginTokens = counts[2] ?? 0;
        const eagerToolsTokens = counts[3] ?? 0;
        const deferredToolIndexTokens = counts[4] ?? 0;
        const productSkillsTokens = counts[5] ?? 0;
        const userProjectSkillsTokens = counts[6] ?? 0;
        const renderedToolsTokens = eagerToolsTokens + deferredToolIndexTokens;

        const productStartupTokens =
          productInstructionsTokens + renderedToolsTokens + productSkillsTokens;

        const sectionStart = 7;

        const instructionBreakdown = rendered.instructionSections.map(
          (section, idx) => ({
            owner: section.owner,
            category: section.category,
            tokens: counts[sectionStart + idx] ?? 0,
          }),
        );

        const toolStart = sectionStart + rendered.instructionSections.length;

        const toolBreakdown = rendered.perToolPayloads.map((tool, idx) => ({
          name: tool.name,
          tokens: counts[toolStart + idx] ?? 0,
        }));

        rows.push({
          schemaVersion: 1,
          fixture: args.fixture,
          provider,
          agent: rendered.agent,
          model: rendered.model,
          transport: rendered.transport,
          deliveryMode: rendered.deliveryMode,
          tokenizer: TOKENIZER_ID,
          cacheState: "offline-boundary",
          enabledPlugins,
          disabledPlugins,
          toolNames: runtimeConfig.dynamicTools.map((tool) => tool.name).sort(),
          skillCountsByOrigin,
          skillOrigins,
          tokens: {
            productInstructionsTokens,
            userContentTokens,
            legacyPluginTokens,
            eagerToolsTokens,
            deferredToolIndexTokens,
            renderedToolsTokens,
            productSkillsTokens,
            userProjectSkillsTokens,
            productStartupTokens,
          },
          instructionBreakdown,
          toolBreakdown,
          extraNotes: {
            ...rendered.extraNotes,
            connectRemoteInstructionsIncluded:
              rendered.instructionSections.some(
                (section) => section.owner === "connect",
              ),
            restrictedEarlyReturn:
              args.threadMode === "restricted"
                ? runtimeConfig.instructions ===
                    "Work in the assigned shared workspace." &&
                  runtimeConfig.dynamicTools.length === 0 &&
                  runtimeConfig.injectedSkillSources.length === 0
                : null,
            accountPoolExcludedInSyntheticRestricted:
              args.threadMode === "restricted" ? true : null,
          },
          live: {
            providerNativeTokens: null,
            wholeTaskInputTokens: null,
            uncachedInputTokens: null,
            billedCostUsd: null,
            lookupCount: null,
            modelSteps: null,
            timeToFirstUsefulActionMs: null,
          },
        });

        if (
          args.verifySensitivity &&
          !sensitivityCheck &&
          provider === "codex"
        ) {
          const mutatedInstructions = `${rendered.productInstructionsText}\n\n${SENSITIVITY_MARKER}`;

          const mutatedTools = runtimeConfig.dynamicTools.map((tool, idx) =>
            idx === 0
              ? {
                  ...tool,
                  description: `${tool.description} ${SENSITIVITY_MARKER}`,
                }
              : tool,
          );

          const mutatedRendered = await renderAtProviderBoundary({
            provider,
            profile: args.profile,
            instructions: mutatedInstructions,
            dynamicTools: mutatedTools,
            productSkills,
            userProjectSkills,
          });

          const [mutInstrTokens, mutEagerTokens, mutDeferredTokens] =
            countTokensBatch([
              mutatedRendered.productInstructionsText,
              mutatedRendered.eagerToolsPayload,
              mutatedRendered.deferredToolIndexPayload,
            ]);

          const deltaInstructionTokens =
            (mutInstrTokens ?? 0) - productInstructionsTokens;

          const deltaToolTokens =
            (mutEagerTokens ?? 0) +
            (mutDeferredTokens ?? 0) -
            renderedToolsTokens;

          const deltaProductStartupTokens =
            deltaInstructionTokens + deltaToolTokens;

          const passed =
            deltaInstructionTokens > 0 &&
            deltaToolTokens > 0 &&
            deltaProductStartupTokens ===
              deltaInstructionTokens + deltaToolTokens;

          sensitivityCheck = {
            passed,
            deltaInstructionTokens,
            deltaToolTokens,
            deltaProductStartupTokens,
          };

          if (!passed) {
            throw new Error(
              `Sensitivity check failed: instr=${deltaInstructionTokens}, tool=${deltaToolTokens}`,
            );
          }
        }

        if (
          args.profile === "baseline" &&
          (args.fixture === "fresh-defaults" ||
            args.fixture === "fresh-defaults-pi" ||
            args.fixture === "populated-install" ||
            args.fixture === "empty" ||
            args.fixture === "restricted")
        ) {
          const variants = buildFloorVariants({
            fixture: args.fixture,
            provider,
            dynamicTools: runtimeConfig.dynamicTools,
            productSkillNames: productSkills.map((skill) => skill.name),
          });

          const opening = buildCompactOpeningForFixture({
            fixture: args.fixture,
            provider,
            toolNames: runtimeConfig.dynamicTools.map((tool) => tool.name),
            productSkillNames: productSkills.map((skill) => skill.name),
          });

          for (const spec of variants) {
            const pinnedPayload =
              spec.pinnedTools.length === 0
                ? ""
                : provider === "claude-code"
                  ? (await renderClaudeMcpToolsPayload(spec.pinnedTools))
                      .payload
                  : provider === "codex"
                    ? JSON.stringify(
                        toCodexDynamicTools(spec.pinnedTools) ?? [],
                      )
                    : provider === "pi"
                      ? JSON.stringify(
                          buildPiToolRegistrations(spec.pinnedTools),
                        )
                      : JSON.stringify({ tools: spec.pinnedTools });

            const deferredPayload =
              spec.deferredNames.length === 0
                ? ""
                : provider === "acp-antigravity"
                  ? `# omnyo-bridge\nLazy:\n${spec.deferredNames.join("\n")}`
                  : provider === "codex"
                    ? JSON.stringify({
                        namespace: "omnyo",
                        description: "Omnyo tools",
                        deferredTools: spec.deferredNames,
                      })
                    : `Deferred tools: ${spec.deferredNames.join(", ")}`;

            const [openingTokens, pinnedTokens, deferredTokens] =
              args.fixture === "restricted"
                ? [productStartupTokens, 0, 0]
                : countTokensBatch([opening, pinnedPayload, deferredPayload]);

            const floorTokens =
              (openingTokens ?? 0) +
              (pinnedTokens ?? 0) +
              (deferredTokens ?? 0);

            const dualLimit =
              args.fixture === "restricted"
                ? productStartupTokens
                : Math.min(500, Math.floor(0.05 * productStartupTokens));

            floorAnalysis.push({
              fixture: args.fixture,
              provider,
              variant: spec.variant,
              baselineTokens: productStartupTokens,
              dualLimit,
              openingTokens: openingTokens ?? 0,
              pinnedToolsTokens: pinnedTokens ?? 0,
              deferredIndexTokens: deferredTokens ?? 0,
              floorTokens,
              passesFloor: floorTokens <= dualLimit,
              shortfallTokens: Math.max(0, floorTokens - dualLimit),
              pinnedToolNames: spec.pinnedTools.map((tool) => tool.name),
              deferredToolCount: spec.deferredNames.length,
            });
          }
        }
      } finally {
        responder.unregister();
      }
    }

    return {
      rows,
      floorAnalysis,
      sensitivityCheck,
      pluginLoadFailures,
      pluginsNeedingConfiguration,
    };
  } finally {
    await harness.close();
  }
}

function ensureCanvasMediaCodecStaged(): void {
  const canvasRoot = path.join(REPO_ROOT, "standalone-plugins", "canvas");

  const markerPath = path.join(
    canvasRoot,
    "dist",
    "media-codec",
    "platform.json",
  );

  const stageScript = path.join(canvasRoot, "scripts", "stage-assets.mjs");

  if (existsSync(markerPath) || !existsSync(stageScript)) {
    return;
  }

  execFileSync(process.execPath, [stageScript], {
    cwd: canvasRoot,
    stdio: "pipe",
    timeout: 120_000,
  });
}

async function main() {
  ensureCanvasMediaCodecStaged();

  const { values } = parseArgs({
    options: {
      profile: { type: "string", default: "baseline" },
      providers: { type: "string" },
      fixtures: { type: "string" },
      "no-sensitivity": { type: "boolean", default: false },
    },
  });

  if (values.profile !== "baseline" && values.profile !== "candidate") {
    throw new Error(`Unsupported profile "${values.profile}"`);
  }

  const profile = values.profile;

  const selectedProviders = values.providers
    ? (values.providers
        .split(",")
        .map((entry) => entry.trim()) as ProviderKey[])
    : [...DEFAULT_PROVIDERS];

  const selectedFixtures = values.fixtures
    ? (values.fixtures.split(",").map((entry) => entry.trim()) as FixtureKey[])
    : [...ALL_FIXTURES];

  const defaultSet = new Set(DEFAULT_ENABLED_BUILTIN_NAMES);
  const rows: Array<Record<string, unknown>> = [];
  const floorAnalysis: Array<Record<string, unknown>> = [];
  const pluginLoadFailures: PluginLoadFailure[] = [];
  const pluginsNeedingConfiguration: PluginLoadFailure[] = [];
  let sensitivityCheck: MeasureFixtureResult["sensitivityCheck"];

  const recordResult = (result: MeasureFixtureResult) => {
    rows.push(...result.rows);
    floorAnalysis.push(...result.floorAnalysis);
    pluginLoadFailures.push(...result.pluginLoadFailures);
    pluginsNeedingConfiguration.push(...result.pluginsNeedingConfiguration);

    if (result.sensitivityCheck && !sensitivityCheck) {
      sensitivityCheck = result.sensitivityCheck;
    }
  };

  if (selectedFixtures.includes("fresh-defaults")) {
    recordResult(
      await measureManifest({
        profile,
        fixture: "fresh-defaults",
        enabledBuiltinNames: defaultSet,
        providers: selectedProviders.filter((provider) => provider !== "pi"),
        threadMode: "root-untitled",
        verifySensitivity: !values["no-sensitivity"],
      }),
    );
  }

  if (selectedFixtures.includes("fresh-defaults-pi")) {
    recordResult(
      await measureManifest({
        profile,
        fixture: "fresh-defaults-pi",
        enabledBuiltinNames: defaultSet,
        enableAfterStart: ["provider-pi"],
        providers: ["pi"],
        threadMode: "root-untitled",
        verifySensitivity: false,
      }),
    );
  }

  if (selectedFixtures.includes("populated-install")) {
    recordResult(
      await measureManifest({
        profile,
        fixture: "populated-install",
        enabledBuiltinNames: defaultSet,
        disabledAfterStart: ["workflows", "inline-vis", "state-machines"],
        providers: selectedProviders.filter((provider) => provider !== "pi"),
        populateUserContent: true,
        threadMode: "root-untitled",
        verifySensitivity: false,
      }),
    );
  }

  if (selectedFixtures.includes("empty")) {
    recordResult(
      await measureManifest({
        profile,
        fixture: "empty",
        enabledBuiltinNames: new Set(),
        providers: ["codex"],
        threadMode: "resumed",
        verifySensitivity: false,
      }),
    );
  }

  if (selectedFixtures.includes("child")) {
    recordResult(
      await measureManifest({
        profile,
        fixture: "child",
        enabledBuiltinNames: defaultSet,
        providers: ["codex"],
        threadMode: "child",
        verifySensitivity: false,
      }),
    );
  }

  if (selectedFixtures.includes("restricted")) {
    recordResult(
      await measureManifest({
        profile,
        fixture: "restricted",
        enabledBuiltinNames: new Set(
          DEFAULT_ENABLED_BUILTIN_NAMES.filter(
            (name) => name !== "account-pool",
          ),
        ),
        providers: ["codex"],
        threadMode: "restricted",
        verifySensitivity: false,
      }),
    );
  }

  if (selectedFixtures.includes("resumed")) {
    recordResult(
      await measureManifest({
        profile,
        fixture: "resumed",
        enabledBuiltinNames: defaultSet,
        providers: ["codex", "claude-code", "acp-antigravity"],
        threadMode: "resumed",
        verifySensitivity: false,
      }),
    );
  }

  if (selectedFixtures.includes("explicit-named-skill")) {
    recordResult(
      await measureManifest({
        profile,
        fixture: "explicit-named-skill",
        enabledBuiltinNames: defaultSet,
        providers: ["codex"],
        threadMode: "explicit-skill",
        verifySensitivity: false,
      }),
    );
  }

  const dedupedFailures = new Map<string, PluginLoadFailure>();

  for (const failure of pluginLoadFailures) {
    dedupedFailures.set(failure.pluginId, failure);
  }

  const dedupedNeedsConfig = new Map<string, PluginLoadFailure>();

  for (const entry of pluginsNeedingConfiguration) {
    dedupedNeedsConfig.set(entry.pluginId, entry);
  }

  const receipt = {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    gitSha: resolveGitSha(),
    profile: values.profile,
    tokenizer: TOKENIZER_ID,
    sensitivityCheck: sensitivityCheck ?? {
      passed: false,
      deltaInstructionTokens: 0,
      deltaToolTokens: 0,
      deltaProductStartupTokens: 0,
    },
    rows,
    floorAnalysis,
    pluginLoadFailures: [...dedupedFailures.values()],
    pluginsNeedingConfiguration: [...dedupedNeedsConfig.values()],
  };

  await new Promise<void>((resolve, reject) => {
    process.stdout.write(`${JSON.stringify(receipt)}\n`, (error) => {
      if (error) {
        reject(error);

        return;
      }

      resolve();
    });
  });

  process.exit(0);
}

main().catch((error) => {
  process.stderr.write(
    `${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`,
  );
  process.exit(1);
});
