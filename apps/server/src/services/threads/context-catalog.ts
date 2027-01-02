import { goalSkillTokens, parseGoalPrompt } from "@omnyo/domain";
import { createHash } from "node:crypto";
import type {
  DynamicTool,
  DynamicToolExposure,
  PromptInput,
  ToolCallResponse,
} from "@omnyo/domain";
import type { HostDaemonInjectedSkillSource } from "@omnyo/host-daemon-contract";
import {
  isLoadedPluginActive,
  listLoadedPluginVersions,
} from "../plugins/plugin-agent-contributions.js";
import {
  readServerOwnedSkillContent,
  type ResolvedSkillCatalogEntry,
  type SkillCatalogProvenance,
  type SkillTreeRegistry,
} from "../skills/injected-skills.js";
import {
  classifyPluginId,
  isBundledPluginId,
  type PluginContextClassification,
} from "./context-classification.js";

export const OMNYO_LOOKUP_TOOL_NAME = "omnyo_lookup";

export type ThreadContextMode = "legacy" | "compact";

export type ProviderDiscoveryStrategy =
  | "native-tool-search"
  | "lazy-mcp"
  | "lookup-activation"
  | "static-full";

export interface SelectedToolRecord {
  tool: DynamicTool;
  instructions: string | null;
  pluginId: string | null;
  registeredInputSchema: unknown;
}

export interface SelectedInstructionRecord {
  pluginId: string;
  text: string;
}

export interface DeviceSkillReference {
  id: string;
  name: string;
  description: string;
  load: () => Promise<{ content: string; basePath: string; revision: string }>;
}

export interface ContextCatalogEntry {
  deviceSkill?: DeviceSkillReference;
  id: string;
  kind: "tool" | "procedure" | "skill";
  name: string;
  summary: string;
  pluginId: string | null;
  keywords: readonly string[];
  toolName?: string;
  skillOrigin?: SkillCatalogProvenance["kind"];
  skillBasePath?: string;
  loadContent: () => string;
}

export interface EligibleToolSnapshot {
  name: string;
  pluginId: string | null;
  exposure: DynamicToolExposure;
  effectiveInputSchema: unknown;
  registeredSchemaDigest: string;
  presentation: DynamicTool["presentation"];
}

export interface ThreadContextCatalog {
  revision: string;
  sessionId: string | null;
  threadId: string;
  environmentId: string;
  workspacePath: string;
  providerId: string;
  model: string;
  actorUserId: string;
  contextMode: ThreadContextMode;
  discoveryStrategy: ProviderDiscoveryStrategy;
  pluginVersions: Readonly<Record<string, string>>;
  entries: readonly ContextCatalogEntry[];
  eligibleToolByName: ReadonlyMap<string, EligibleToolSnapshot>;
  dynamicTools: readonly DynamicTool[];
  injectedSkillSources: readonly HostDaemonInjectedSkillSource[];
  instructions: string;
  explicitSkillBlocks: readonly string[];
  invalidated: boolean;
}

export const OMNYO_LOOKUP_TOOL: DynamicTool = {
  name: OMNYO_LOOKUP_TOOL_NAME,
  description:
    "Read Omnyo procedures, schemas, or skills by query/id. Ambiguous: re-call with id; read referenced files. Read-only.",
  inputSchema: {
    type: "object",
    properties: {
      query: {
        type: "string",
        description: "Keywords.",
      },
      id: {
        type: "string",
        description: "Exact id.",
      },
    },
    additionalProperties: false,
  },
  exposure: "eager",
};

const COMPACT_OPENING_CORE = [
  "Deliver the outcome; keep it in goals. Experiments are milestones unless comparison requested. Verify before closing; state blockers and resume path.",
  "Use tools directly; omnyo_lookup features/skills before use. Availability != permission. Protect secrets. Use native questions for gaps; keep working independently.",
  "Reuse waits; verify live producer/return route. Resume without replay. Use managed scratch/previews; follow display directives.",
];

const MAX_AMBIGUOUS_RESULTS = 5;

const MAX_CATALOG_THREADS = 48;

const MAX_CATALOG_BYTES = 16 * 1024 * 1024;

const MAX_TOKENIZE_CACHE_ENTRIES = 128;

const MAX_TOKENIZE_CACHE_TEXT_CHARS = 64 * 1024;

const MAX_SEARCH_HINT_CHARS = 512;

interface CachedCatalogRecord {
  catalog: ThreadContextCatalog;
  approxBytes: number;
  lastAccessedAt: number;
}

const liveCatalogsByThreadId = new Map<string, CachedCatalogRecord>();

let liveCatalogBytes = 0;

const pluginInstructionTokensCache = new Map<string, readonly string[]>();

function canonicalizeValue(value: unknown): unknown {
  if (value === null || typeof value !== "object") {
    return value;
  }

  if (Array.isArray(value)) {
    return value.map((item) => canonicalizeValue(item));
  }

  const record = value as Record<string, unknown>;
  const sorted: Record<string, unknown> = {};

  for (const key of Object.keys(record).sort()) {
    const entry = record[key];

    if (entry !== undefined) {
      sorted[key] = canonicalizeValue(entry);
    }
  }

  return sorted;
}

export function canonicalJson(value: unknown): string {
  return JSON.stringify(canonicalizeValue(value) ?? null);
}

export function hashContent(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function summarizeText(text: string, fallback: string): string {
  const collapsed = text.replace(/\s+/gu, " ").trim();

  if (collapsed.length === 0) {
    return fallback;
  }

  return collapsed.length <= 160 ? collapsed : `${collapsed.slice(0, 157)}...`;
}

function buildSearchHint(
  tool: DynamicTool,
  instructions: string | null,
): string | undefined {
  const base = instructions
    ? `${tool.description} ${instructions}`
    : tool.description;

  const collapsed = base.replace(/\s+/gu, " ").trim();

  if (collapsed.length === 0) {
    return undefined;
  }

  return collapsed.length <= MAX_SEARCH_HINT_CHARS
    ? collapsed
    : collapsed.slice(0, MAX_SEARCH_HINT_CHARS);
}

function tokenizeQuery(raw: string): string[] {
  return raw
    .toLowerCase()
    .split(/[^a-z0-9_-]+/u)
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
}

function tokenizePluginInstruction(text: string): readonly string[] {
  if (text.length > MAX_TOKENIZE_CACHE_TEXT_CHARS) {
    return tokenizeQuery(text);
  }

  const cached = pluginInstructionTokensCache.get(text);

  if (cached !== undefined) {
    pluginInstructionTokensCache.delete(text);
    pluginInstructionTokensCache.set(text, cached);

    return cached;
  }

  const tokens = tokenizeQuery(text);

  if (pluginInstructionTokensCache.size >= MAX_TOKENIZE_CACHE_ENTRIES) {
    const oldest = pluginInstructionTokensCache.keys().next().value;

    if (oldest !== undefined) {
      pluginInstructionTokensCache.delete(oldest);
    }
  }

  pluginInstructionTokensCache.set(text, tokens);

  return tokens;
}

function createStaticContentLoader(text: string): () => string {
  return () => text;
}

function createToolContentLoader(payload: {
  name: string;
  pluginId: string | null;
  description: string;
  instructions: string | null;
  inputSchema: unknown;
}): () => string {
  return () => JSON.stringify(payload, null, 2);
}

function createSkillContentLoader(
  runtimeSource: HostDaemonInjectedSkillSource,
  skillTreeRegistry: SkillTreeRegistry,
): () => string {
  return () => {
    const loaded = readSkillFileContent(runtimeSource, skillTreeRegistry);

    return `Skill: ${runtimeSource.name}\nBase directory: ${loaded.basePath}\n\n${loaded.content}`;
  };
}

function estimateValueBytes(value: unknown, depth = 0): number {
  if (value === null || value === undefined) {
    return 8;
  }

  if (typeof value === "string") {
    return value.length * 2 + 16;
  }

  if (typeof value !== "object") {
    return 16;
  }

  if (depth >= 8) {
    return 64;
  }

  let total = 32;

  if (Array.isArray(value)) {
    for (const item of value) {
      total += estimateValueBytes(item, depth + 1);
    }

    return total;
  }

  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    total += key.length * 2 + 16 + estimateValueBytes(entry, depth + 1);
  }

  return total;
}

function estimateCatalogBytes(catalog: ThreadContextCatalog): number {
  let total =
    256 +
    catalog.threadId.length * 2 +
    catalog.workspacePath.length * 2 +
    catalog.instructions.length * 2;

  for (const block of catalog.explicitSkillBlocks) {
    total += block.length * 2 + 16;
  }

  for (const [pluginId, version] of Object.entries(catalog.pluginVersions)) {
    total += pluginId.length * 2 + version.length * 2 + 32;
  }

  for (const entry of catalog.entries) {
    total +=
      256 +
      entry.id.length * 2 +
      entry.name.length * 2 +
      entry.summary.length * 2 +
      (entry.pluginId?.length ?? 0) * 2 +
      (entry.toolName?.length ?? 0) * 2 +
      (entry.skillBasePath?.length ?? 0) * 2;

    for (const keyword of entry.keywords) {
      total += keyword.length * 2 + 16;
    }
  }

  for (const tool of catalog.dynamicTools) {
    total +=
      128 +
      tool.name.length * 2 +
      tool.description.length * 2 +
      (tool.searchHint?.length ?? 0) * 2 +
      estimateValueBytes(tool.inputSchema);
  }

  for (const source of catalog.injectedSkillSources) {
    total += estimateValueBytes(source);
  }

  return total;
}

function deleteCatalogRecord(threadId: string): boolean {
  const existing = liveCatalogsByThreadId.get(threadId);

  if (existing === undefined) {
    return false;
  }

  liveCatalogsByThreadId.delete(threadId);
  liveCatalogBytes = Math.max(0, liveCatalogBytes - existing.approxBytes);

  return true;
}

function touchCatalogRecord(
  threadId: string,
  record: CachedCatalogRecord,
): ThreadContextCatalog {
  record.lastAccessedAt = Date.now();
  liveCatalogsByThreadId.delete(threadId);
  liveCatalogsByThreadId.set(threadId, record);

  return record.catalog;
}

function appendInstructionEntry(
  item: SelectedInstructionRecord,
  isDynamic: boolean,
  targets: {
    entries: ContextCatalogEntry[];
    userContentSections: string[];
    legacyPluginSections: string[];
    threadStateSections: string[];
  },
): void {
  const classification = classifyPluginId(item.pluginId);
  const label = isDynamic ? "dynamic instructions" : "instructions";

  if (classification === "user-content") {
    targets.userContentSections.push(
      `The following ${label} come from the Omnyo plugin "${item.pluginId}":`,
      item.text,
    );

    return;
  }

  if (classification === "legacy-plugin") {
    targets.legacyPluginSections.push(
      `The following ${label} come from the Omnyo plugin "${item.pluginId}":`,
      item.text,
    );

    return;
  }

  if (classification === "thread-state-notice") {
    targets.threadStateSections.push(
      `The following ${label} come from the Omnyo plugin "${item.pluginId}":`,
      item.text,
    );

    return;
  }

  targets.entries.push({
    id: `procedure:plugin:${item.pluginId}${isDynamic ? ":dynamic" : ""}`,
    kind: "procedure",
    name: item.pluginId,
    summary: summarizeText(item.text, item.pluginId),
    pluginId: item.pluginId,
    keywords: [
      ...new Set([
        item.pluginId,
        item.pluginId.replace(/^omnyo--/u, ""),
        ...tokenizePluginInstruction(item.text),
      ]),
    ],
    loadContent: createStaticContentLoader(item.text),
  });
}

function buildCatalogRevisionInput(fields: {
  sessionId: string | null;
  threadId: string;
  environmentId: string;
  workspacePath: string;
  providerId: string;
  model: string;
  actorUserId: string;
  discoveryStrategy: ProviderDiscoveryStrategy;
  pluginVersions: Readonly<Record<string, string>>;
  eligibleToolByName: ReadonlyMap<string, EligibleToolSnapshot>;
  entries: readonly ContextCatalogEntry[];
  deviceSkills: readonly DeviceSkillReference[] | undefined;
  skillCatalogEntries: readonly ResolvedSkillCatalogEntry[];
}) {
  return {
    sessionId: fields.sessionId,
    threadId: fields.threadId,
    environmentId: fields.environmentId,
    workspacePath: fields.workspacePath,
    providerId: fields.providerId,
    model: fields.model,
    actorUserId: fields.actorUserId,
    contextMode: "compact",
    discoveryStrategy: fields.discoveryStrategy,
    pluginVersions: fields.pluginVersions,
    tools: [...fields.eligibleToolByName.values()]
      .sort((left, right) => left.name.localeCompare(right.name))
      .map((snapshot) => ({
        name: snapshot.name,
        pluginId: snapshot.pluginId,
        exposure: snapshot.exposure,
        effectiveInputSchema: canonicalizeValue(snapshot.effectiveInputSchema),
        registeredSchemaDigest: snapshot.registeredSchemaDigest,
        presentation: canonicalizeValue(snapshot.presentation ?? null),
      })),
    procedures: fields.entries
      .filter((entry) => entry.kind === "procedure")
      .sort((left, right) => left.id.localeCompare(right.id))
      .map((entry) => ({
        id: entry.id,
        pluginId: entry.pluginId,
        contentHash: hashContent(entry.loadContent()),
      })),
    deviceSkills: fields.deviceSkills?.map(({ id, name, description }) => ({
      id,
      name,
      description,
    })),
    skills: fields.skillCatalogEntries
      .map((entry) => ({
        name: entry.runtimeSource.name,
        origin: entry.provenance.kind,
        visibility: isProductSkill(entry) ? "deferred" : "eager",
        identity:
          entry.runtimeSource.kind === "tree"
            ? entry.runtimeSource.treeHash
            : entry.runtimeSource.sourceRootPath,
        description: entry.runtimeSource.description,
      }))
      .sort((left, right) => left.name.localeCompare(right.name)),
  };
}

function isProductSkill(entry: ResolvedSkillCatalogEntry): boolean {
  const { provenance } = entry;

  if (provenance.kind === "builtin" || provenance.kind === "generated") {
    return true;
  }

  if (provenance.kind === "plugin") {
    return isBundledPluginId(provenance.pluginId);
  }

  return false;
}

function skillDirectoryBase(
  source: HostDaemonInjectedSkillSource,
  skillTreeRegistry: SkillTreeRegistry,
): string {
  if (source.kind === "tree") {
    return (
      skillTreeRegistry.resolve(source.treeHash) ??
      `skill-tree:${source.treeHash}`
    );
  }

  return source.sourceRootPath;
}

function readSkillFileContent(
  source: HostDaemonInjectedSkillSource,
  skillTreeRegistry: SkillTreeRegistry,
): { content: string; basePath: string } {
  return readServerOwnedSkillContent(source, skillTreeRegistry);
}

export function extractExplicitSkillNames(
  input: readonly PromptInput[] | undefined,
  knownSkillNames: ReadonlySet<string>,
): string[] {
  if (!input || input.length === 0 || knownSkillNames.size === 0) {
    return [];
  }

  const found: string[] = [];
  const seen = new Set<string>();

  const push = (name: string) => {
    if (knownSkillNames.has(name) && !seen.has(name)) {
      seen.add(name);
      found.push(name);
    }
  };

  for (const chunk of input) {
    if (chunk.type !== "text") {
      continue;
    }

    for (const mention of chunk.mentions) {
      if (
        mention.resource.kind === "command" &&
        mention.resource.source === "skill" &&
        typeof mention.resource.name === "string"
      ) {
        push(mention.resource.name);
      }
    }

    const raw = chunk.mentions.reduce(
      (text, { start, end, resource }) =>
        resource.kind === "command" &&
        (resource.source === "skill" || resource.name !== "goal") &&
        end <= text.length &&
        end > start
          ? text.slice(0, start) + " ".repeat(end - start) + text.slice(end)
          : text,
      chunk.text,
    );

    const goal = parseGoalPrompt(raw, chunk.mentions);

    const matches = goal
      ? goalSkillTokens(goal.objective)
      : raw.matchAll(
          /(?:^|[\s(])([/$])([a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?)(?=[\s,;:!?)\]]|\.(?:\s|$)|$)/gu,
        );

    for (const match of matches) {
      if (match[2]) {
        push(match[2]);
      }
    }
  }

  return found;
}

export function resolveExplicitSkillReferences(args: {
  input: readonly PromptInput[] | undefined;
  catalogEntries: readonly ResolvedSkillCatalogEntry[];
  skillTreeRegistry: SkillTreeRegistry;
}): string[] {
  const byName = new Map<string, ResolvedSkillCatalogEntry>();

  for (const entry of args.catalogEntries) {
    byName.set(entry.runtimeSource.name, entry);
  }

  const matchedNames = extractExplicitSkillNames(
    args.input,
    new Set(byName.keys()),
  );

  const blocks: string[] = [];

  for (const name of matchedNames) {
    const entry = byName.get(name);

    if (!entry) {
      continue;
    }

    const loaded = readSkillFileContent(
      entry.runtimeSource,
      args.skillTreeRegistry,
    );

    blocks.push(
      `The following explicitly referenced skill "${name}" has base directory "${loaded.basePath}" for relative files:\n\n${loaded.content}`,
    );
  }

  return blocks;
}

export function compactLazyMcpOpening(skillCount: number): string[] {
  return [
    "Deliver the requested outcome in goals. Experiments=milestones. Verify; note blockers.",
    `Use tools directly; omnyo_lookup guides${skillCount > 0 ? `/skills(${skillCount})` : ""} first. Tools!=permission. Protect secrets.`,
  ];
}

export function compactClosingInstructions(
  toolNames: ReadonlySet<string>,
  strategy: ProviderDiscoveryStrategy,
): string {
  const steps = [
    "Batch authorized independent reads when supported.",
    "Check Tidy obligations even for trivial edits.",
  ];

  if (toolNames.has("parallel_tasks")) {
    steps.push("Use parallel_tasks when faster.");
  }

  const reports: string[] = [];
  const guidance: string[] = [];

  if (toolNames.has("glance_set")) {
    reports.push("glance_set (status, phase, headline)");
    guidance.push(
      "Reproduced proof: supply the exact command (inspected if >300 chars).",
    );
  }

  if (toolNames.has("report_chat_outcome")) {
    reports.push(
      "report_chat_outcome (actionable user-voice drafts may be null)",
    );
    guidance.push(
      "Nest the outcome inside report; suggestedReply/alternateReply beside it.",
    );
  }

  if (reports.length > 0) {
    if (strategy === "lookup-activation") {
      steps.push("Activate missing reporting tools via omnyo_lookup.");
    }

    steps.push(
      `After checks, ${reports.length > 1 ? "batch" : "call"} ${reports.join(" and ")} with unrelated final reads.`,
      ...guidance,
      "Verify results. Retry failures if safe.",
    );
  }

  steps.push("Then reply with results or blockers.");

  return steps.join("\n");
}

const scratchGuidance =
  "Use ManagedScratch for disposable files. Omit unknown output paths. Inspect before release.";

function linkToolGuides(
  tools: DynamicTool[],
  owners: ReadonlyMap<string, EligibleToolSnapshot>,
  entries: readonly ContextCatalogEntry[],
  deferred: ReadonlySet<string>,
) {
  const skills = new Map<string, ContextCatalogEntry | null>();
  const procedures = new Map<string, ContextCatalogEntry | null>();

  for (const entry of entries) {
    if (
      !entry.pluginId ||
      entry.kind === "tool" ||
      (entry.kind === "skill" && !deferred.has(entry.name))
    )
      continue;
    const guides = entry.kind === "skill" ? skills : procedures;
    guides.set(entry.pluginId, guides.has(entry.pluginId) ? null : entry);
  }

  for (const tool of tools) {
    if (tool.name === OMNYO_LOOKUP_TOOL_NAME) {
      const cli = entries.filter((entry) => entry.id === "skill:omnyo-cli");

      if (cli.length === 1 && cli[0]?.pluginId === "omnyo-guide") {
        tool.description +=
          '\nCLI: call omnyo_lookup({"id":"skill:omnyo-cli"}). Denial: keep checkpoint. Timeout: check original job.';
      }

      continue;
    }

    if (tool.exposure !== "deferred-native") continue;
    const owner = owners.get(tool.name)?.pluginId;

    if (
      !owner ||
      ![
        "omnyo--storage-retention",
        "glance",
        "omnyo--composer-predictions",
        "omnyo-guide",
      ].includes(owner)
    )
      continue;
    const guide = skills.has(owner) ? skills.get(owner) : procedures.get(owner);

    if (guide)
      tool.description += `\nBefore first use, read the ${guide.kind} with omnyo_lookup(${JSON.stringify({ id: guide.id })}). Wait for its result.`;
  }
}

function buildCompactOpening(args: {
  discoveryStrategy: ProviderDiscoveryStrategy;
  supportsNativeUserQuestion: boolean;
  questionOwnerThreadId: string | null;
  interactiveOnly: boolean;
  explicitWaits: boolean;
  includeLookup: boolean;
  minimalCoreOnly: boolean;
  toolNames: ReadonlySet<string>;
  skillNames: ReadonlySet<string>;
  procedureNames: ReadonlySet<string>;
}): string {
  const { toolNames, skillNames, procedureNames } = args;

  if (args.minimalCoreOnly && !args.includeLookup) {
    const minimalParts = [
      "Verify requirements before closing. Protect secrets.",
    ];

    if (args.questionOwnerThreadId !== null) {
      minimalParts.push(`Route questions to ${args.questionOwnerThreadId}.`);
    }

    if (toolNames.size > 0) {
      minimalParts.push("Search native tools when needed.");
    }

    return minimalParts.join(" ");
  }

  const isLazyNoNativeQuestion =
    args.discoveryStrategy === "lazy-mcp" && args.supportsNativeUserQuestion;

  if (isLazyNoNativeQuestion) {
    const agyLines = compactLazyMcpOpening(skillNames.size);

    const workflowParts = [
      args.interactiveOnly
        ? "User message needed to resume; note blockers."
        : "Reuse waits; verify producer/return; no replay.",
    ];

    if (toolNames.has("ManagedScratch")) {
      workflowParts.push(
        scratchGuidance,
        "Use managed previews for local dev servers.",
      );
    }

    if (
      skillNames.has("browser-automation") ||
      toolNames.has("omnyo_workflow_run")
    ) {
      workflowParts.push("Follow preview directives.");
    }

    if (args.includeLookup && procedureNames.has("waits-callbacks")) {
      workflowParts.push("Callbacks: procedure:core-waits-callbacks.");
    }

    const visualParts: string[] = [];

    if (skillNames.has("canvas") || procedureNames.has("canvas")) {
      visualParts.push("Canvas for dashboards");
    }

    const validators = [
      toolNames.has("inline_ui_validate") ? "inline_ui_validate" : null,
      toolNames.has("inline_vis_validate") ? "inline_vis_validate" : null,
    ].filter((item): item is string => item !== null);

    if (validators.length > 0) {
      visualParts.push(`${validators.join("/")} for visuals`);
    }

    if (visualParts.length > 0) {
      workflowParts.push(`Use ${visualParts.join(" and ")}.`);
    }

    agyLines.push(workflowParts.join(" "));

    const closingParts: string[] = [];

    if (args.questionOwnerThreadId !== null) {
      closingParts.push(`Decisions -> ${args.questionOwnerThreadId}.`);
    }

    if (toolNames.has("chat_topics_set_name")) {
      closingParts.push("Name chats: chat_topics_set_name.");
    }

    closingParts.push(
      compactClosingInstructions(toolNames, args.discoveryStrategy),
    );
    agyLines.push(closingParts.join("\n\n"));

    return agyLines.join("\n\n");
  }

  const lines = [
    COMPACT_OPENING_CORE[0],
    args.questionOwnerThreadId === null
      ? toolNames.has("AskUserQuestion")
        ? "Use tools directly; omnyo_lookup features/skills before use. Availability != permission. Protect secrets. Use AskUserQuestion only for missing authority, judgment or personal input. Never duplicate approvals. Keep working independently."
        : COMPACT_OPENING_CORE[1]
      : `Use tools directly; omnyo_lookup features/skills before use. Availability != permission. Protect secrets. Route questions to ${args.questionOwnerThreadId}${toolNames.has("AskUserQuestion") ? " with AskUserQuestion" : ""}; owner never sees them. Keep working independently.`,
    args.interactiveOnly
      ? "Direct user message required to resume. Finish checks now; name blockers."
      : args.explicitWaits
        ? "Reuse waits; yieldUntil when blocked on handles. Verify live producer/return route. Resume without replay. Use managed scratch/previews; follow display directives."
        : COMPACT_OPENING_CORE[2],
  ];

  const triggerParts: string[] = [];

  if (toolNames.has("chat_topics_set_name")) {
    triggerParts.push("First turn: name chat via chat_topics_set_name.");
  }

  if (toolNames.has("ManagedScratch")) {
    triggerParts.push(scratchGuidance);
  }

  if (skillNames.has("canvas") || procedureNames.has("canvas")) {
    triggerParts.push("Dashboards: Canvas.");
  }

  if (
    toolNames.has("inline_vis_validate") ||
    toolNames.has("inline_ui_validate")
  ) {
    triggerParts.push("Validate visual replies.");
  }

  if (
    skillNames.has("browser-automation") ||
    toolNames.has("omnyo_workflow_run")
  ) {
    triggerParts.push("Show browser/workflow previews as directed.");
  }

  if (triggerParts.length > 0) {
    lines.push(triggerParts.join(" "));
  }

  lines.push(compactClosingInstructions(toolNames, args.discoveryStrategy));

  const lookupItems: string[] = [];

  if (skillNames.has("secrets")) {
    lookupItems.push("secrets");
  }

  if (args.includeLookup && procedureNames.has("waits-callbacks")) {
    lookupItems.push("callbacks (procedure:core-waits-callbacks)");
  } else if (skillNames.has("wait-sources")) {
    lookupItems.push("callbacks");
  }

  lookupItems.push("preview");

  if (skillNames.has("canvas") || procedureNames.has("canvas")) {
    lookupItems.push("Canvas");
  }

  if (skillNames.has("ready-to-archive")) {
    lookupItems.push("Tidy");
  }

  lookupItems.push("goals");

  if (skillNames.size > 0) {
    lookupItems.push(`skills (${skillNames.size})`);
  }

  lines.push(`Lookup: ${lookupItems.join(", ")}.`);

  return lines.join("\n\n");
}

function classifyToolExposure(
  classification: PluginContextClassification | null,
  strategy: ProviderDiscoveryStrategy,
): DynamicToolExposure {
  if (classification === "legacy-plugin") {
    return "eager";
  }

  switch (strategy) {
    case "native-tool-search":
    case "lazy-mcp":
      return "deferred-native";
    case "lookup-activation":
      return "deferred-lookup";
    case "static-full":
      return "eager";
  }
}

export function deriveThreadContextCatalog(args: {
  sessionId: string | null;
  threadId: string;
  environmentId: string;
  workspacePath: string;
  providerId: string;
  model: string;
  actorUserId: string;
  discoveryStrategy: ProviderDiscoveryStrategy;
  supportsNativeUserQuestion: boolean;
  questionOwnerThreadId: string | null;
  interactiveOnly: boolean;
  explicitWaits: boolean;
  coreWaitInstructions: string;
  selectedTools: readonly SelectedToolRecord[];
  staticInstructions: readonly SelectedInstructionRecord[];
  dynamicInstructions: readonly SelectedInstructionRecord[];
  deviceSkills?: readonly DeviceSkillReference[];
  deviceInstructions?: readonly string[];
  skillCatalogEntries: readonly ResolvedSkillCatalogEntry[];
  skillTreeRegistry: SkillTreeRegistry;
  dataDirAgentInstructions: string | null;
  workspaceAgentInstructions: string | null;
  input?: readonly PromptInput[];
  pluginVersions?: ReadonlyMap<string, string>;
}): ThreadContextCatalog {
  const pluginVersionsMap = args.pluginVersions ?? listLoadedPluginVersions();
  const pluginVersions: Record<string, string> = {};

  for (const pluginId of [...pluginVersionsMap.keys()].sort()) {
    const version = pluginVersionsMap.get(pluginId);

    if (version !== undefined) {
      pluginVersions[pluginId] = version;
    }
  }

  const entries: ContextCatalogEntry[] = [];
  const eligibleToolByName = new Map<string, EligibleToolSnapshot>();
  const projectedTools: DynamicTool[] = [];

  let hasDeferredLookupTool = false;

  const hasPluginTool = args.selectedTools.some(
    (record) => record.pluginId !== null,
  );

  const sortedTools = [...args.selectedTools].sort((left, right) =>
    left.tool.name.localeCompare(right.tool.name),
  );

  for (const record of sortedTools) {
    const classification =
      record.pluginId === null ? null : classifyPluginId(record.pluginId);

    // INVARIANT: A standalone core tool must remain callable without a plugin catalog.
    const exposure =
      !hasPluginTool &&
      record.pluginId === null &&
      record.tool.name === "parallel_tasks"
        ? "eager"
        : classifyToolExposure(classification, args.discoveryStrategy);

    if (exposure === "deferred-lookup") {
      hasDeferredLookupTool = true;
    }

    const searchHint =
      exposure === "deferred-native"
        ? buildSearchHint(record.tool, record.instructions)
        : undefined;

    const projected: DynamicTool = {
      name: record.tool.name,
      description:
        exposure === "deferred-native" && record.instructions
          ? `${record.tool.description}\n${record.instructions}`.trim()
          : record.tool.description,
      inputSchema: record.tool.inputSchema,
      ...(record.tool.presentation !== undefined
        ? { presentation: record.tool.presentation }
        : {}),
      exposure,
      ...(searchHint !== undefined ? { searchHint } : {}),
    };

    projectedTools.push(projected);

    const registeredSchemaDigest = hashContent(
      canonicalJson(record.registeredInputSchema),
    );

    eligibleToolByName.set(record.tool.name, {
      name: record.tool.name,
      pluginId: record.pluginId,
      exposure,
      effectiveInputSchema: record.tool.inputSchema,
      registeredSchemaDigest,
      presentation: record.tool.presentation,
    });

    entries.push({
      id: `tool:${record.tool.name}`,
      kind: "tool",
      name: record.tool.name,
      summary: summarizeText(record.tool.description, record.tool.name),
      pluginId: record.pluginId,
      keywords: [
        record.tool.name,
        ...(record.pluginId ? [record.pluginId] : []),
      ],
      toolName: record.tool.name,
      loadContent: createToolContentLoader({
        name: record.tool.name,
        pluginId: record.pluginId,
        description: record.tool.description,
        instructions: record.instructions,
        inputSchema: record.tool.inputSchema,
      }),
    });
  }

  const hasPluginInstructions =
    args.staticInstructions.length > 0 || args.dynamicInstructions.length > 0;

  const hasSkills =
    args.skillCatalogEntries.length > 0 || Boolean(args.deviceSkills?.length);

  const includeLookup =
    args.discoveryStrategy === "lookup-activation" ||
    hasDeferredLookupTool ||
    hasPluginTool ||
    hasPluginInstructions ||
    hasSkills;

  const minimalCoreOnly =
    !hasPluginTool && !hasPluginInstructions && !hasSkills;

  if (includeLookup) {
    projectedTools.unshift({ ...OMNYO_LOOKUP_TOOL });
    eligibleToolByName.set(OMNYO_LOOKUP_TOOL_NAME, {
      name: OMNYO_LOOKUP_TOOL_NAME,
      pluginId: null,
      exposure: "eager",
      effectiveInputSchema: OMNYO_LOOKUP_TOOL.inputSchema,
      registeredSchemaDigest: hashContent(
        canonicalJson(OMNYO_LOOKUP_TOOL.inputSchema),
      ),
      presentation: undefined,
    });
  }

  if (args.coreWaitInstructions.trim().length > 0) {
    entries.push({
      id: "procedure:core-waits-callbacks",
      kind: "procedure",
      name: "waits-callbacks",
      summary:
        "Detailed omnyo terminal, wait, callback, and completion-route procedures.",
      pluginId: null,
      keywords: [
        "wait",
        "waits",
        "callback",
        "callbacks",
        "terminal",
        "yield",
        "yieldUntil",
        "completion",
      ],
      loadContent: createStaticContentLoader(args.coreWaitInstructions),
    });
  }

  const threadStateSections: string[] = [];
  const userContentSections: string[] = [];
  const legacyPluginSections: string[] = [];

  const instructionTargets = {
    entries,
    userContentSections,
    legacyPluginSections,
    threadStateSections,
  };

  for (const item of args.staticInstructions) {
    appendInstructionEntry(item, false, instructionTargets);
  }

  for (const item of args.dynamicInstructions) {
    appendInstructionEntry(item, true, instructionTargets);
  }

  const injectedSkillSources: HostDaemonInjectedSkillSource[] = [];
  const productSkillNames = new Set<string>();

  for (const skillEntry of args.skillCatalogEntries) {
    const deferSkill = isProductSkill(skillEntry);
    const { provenance, runtimeSource } = skillEntry;

    if (deferSkill) {
      productSkillNames.add(runtimeSource.name);
      injectedSkillSources.push({
        ...runtimeSource,
        visibility: "deferred",
      });
    } else {
      injectedSkillSources.push({
        ...runtimeSource,
        visibility: "eager",
      });
    }

    const pluginId = provenance.kind === "plugin" ? provenance.pluginId : null;
    const basePath = skillDirectoryBase(runtimeSource, args.skillTreeRegistry);

    entries.push({
      id: `skill:${runtimeSource.name}`,
      kind: "skill",
      name: runtimeSource.name,
      summary: summarizeText(runtimeSource.description, runtimeSource.name),
      pluginId,
      keywords: [
        runtimeSource.name,
        ...(pluginId ? [pluginId, pluginId.replace(/^omnyo--/u, "")] : []),
        ...tokenizePluginInstruction(runtimeSource.description),
      ],
      skillOrigin: provenance.kind,
      skillBasePath: basePath,
      loadContent: createSkillContentLoader(
        runtimeSource,
        args.skillTreeRegistry,
      ),
    });
  }

  for (const skill of args.deviceSkills ?? []) {
    productSkillNames.add(skill.name);
    entries.push({
      kind: "skill",
      id: "skill:" + skill.name,
      name: skill.name,
      summary: summarizeText(skill.description, skill.name),
      pluginId: null,
      skillOrigin: "user",
      keywords: [skill.name, ...tokenizePluginInstruction(skill.description)],
      deviceSkill: skill,
      loadContent: createStaticContentLoader(skill.description),
    });
  }

  linkToolGuides(
    projectedTools,
    eligibleToolByName,
    entries,
    productSkillNames,
  );

  const explicitSkillBlocks = resolveExplicitSkillReferences({
    input: args.input,
    catalogEntries: args.skillCatalogEntries,
    skillTreeRegistry: args.skillTreeRegistry,
  });

  if (args.dataDirAgentInstructions) {
    userContentSections.push(
      "The following user instructions come from <dataDir>/AGENTS.md:",
      args.dataDirAgentInstructions,
    );
  }

  if (args.workspaceAgentInstructions) {
    userContentSections.push(
      "The following workspace instructions come from .omnyo/AGENTS.md:",
      args.workspaceAgentInstructions,
    );
  }

  const compactOpening = buildCompactOpening({
    discoveryStrategy: args.discoveryStrategy,
    supportsNativeUserQuestion: args.supportsNativeUserQuestion,
    questionOwnerThreadId: args.questionOwnerThreadId,
    interactiveOnly: args.interactiveOnly,
    explicitWaits: args.explicitWaits,
    includeLookup,
    minimalCoreOnly,
    toolNames: new Set(args.selectedTools.map((record) => record.tool.name)),
    skillNames: productSkillNames,
    procedureNames: new Set(
      entries
        .filter((entry) => entry.kind === "procedure")
        .map((entry) => entry.name),
    ),
  });

  const instructions = [
    compactOpening,
    ...explicitSkillBlocks,
    ...(args.deviceInstructions ?? []),
    ...threadStateSections,
    ...legacyPluginSections,
    ...userContentSections,
  ]
    .filter((section) => section.trim().length > 0)
    .join("\n\n");

  const revisionInput = buildCatalogRevisionInput({
    sessionId: args.sessionId,
    threadId: args.threadId,
    environmentId: args.environmentId,
    workspacePath: args.workspacePath,
    providerId: args.providerId,
    model: args.model,
    actorUserId: args.actorUserId,
    discoveryStrategy: args.discoveryStrategy,
    pluginVersions,
    eligibleToolByName,
    entries,
    deviceSkills: args.deviceSkills,
    skillCatalogEntries: args.skillCatalogEntries,
  });

  const revision = `cat_${hashContent(canonicalJson(revisionInput)).slice(0, 24)}`;

  return {
    revision,
    sessionId: args.sessionId,
    threadId: args.threadId,
    environmentId: args.environmentId,
    workspacePath: args.workspacePath,
    providerId: args.providerId,
    model: args.model,
    actorUserId: args.actorUserId,
    contextMode: "compact",
    discoveryStrategy: args.discoveryStrategy,
    pluginVersions,
    entries,
    eligibleToolByName,
    dynamicTools: projectedTools,
    injectedSkillSources,
    instructions,
    explicitSkillBlocks,
    invalidated: false,
  };
}

export function setThreadContextCatalog(catalog: ThreadContextCatalog): void {
  const approxBytes = estimateCatalogBytes(catalog);
  deleteCatalogRecord(catalog.threadId);

  while (
    liveCatalogsByThreadId.size > 0 &&
    (liveCatalogsByThreadId.size >= MAX_CATALOG_THREADS ||
      liveCatalogBytes + approxBytes > MAX_CATALOG_BYTES)
  ) {
    const oldest = liveCatalogsByThreadId.keys().next().value;

    if (oldest === undefined) {
      break;
    }

    deleteCatalogRecord(oldest);
  }

  liveCatalogsByThreadId.set(catalog.threadId, {
    catalog,
    approxBytes,
    lastAccessedAt: Date.now(),
  });
  liveCatalogBytes += approxBytes;
}

export function getThreadContextCatalog(
  threadId: string,
): ThreadContextCatalog | undefined {
  const record = liveCatalogsByThreadId.get(threadId);

  if (record === undefined) {
    return undefined;
  }

  return touchCatalogRecord(threadId, record);
}

export function evictThreadContextCatalog(threadId: string): boolean {
  return deleteCatalogRecord(threadId);
}

export function trimThreadContextCatalogs(
  options: {
    maxAgeMs?: number;
    maxEntries?: number;
    maxBytes?: number;
    now?: number;
  } = {},
): number {
  const now = options.now ?? Date.now();
  const maxEntries = options.maxEntries ?? MAX_CATALOG_THREADS;
  const maxBytes = options.maxBytes ?? MAX_CATALOG_BYTES;
  let evicted = 0;

  for (const [threadId, record] of [...liveCatalogsByThreadId]) {
    const expired =
      options.maxAgeMs !== undefined &&
      now - record.lastAccessedAt >= options.maxAgeMs;

    if (record.catalog.invalidated || expired) {
      if (deleteCatalogRecord(threadId)) {
        evicted += 1;
      }
    }
  }

  while (
    liveCatalogsByThreadId.size > 0 &&
    (liveCatalogsByThreadId.size > maxEntries || liveCatalogBytes > maxBytes)
  ) {
    const oldest = liveCatalogsByThreadId.keys().next().value;

    if (oldest === undefined || !deleteCatalogRecord(oldest)) {
      break;
    }

    evicted += 1;
  }

  if (liveCatalogsByThreadId.size === 0 || options.maxAgeMs === 0) {
    pluginInstructionTokensCache.clear();
  }

  return evicted;
}

export function invalidateThreadContextCatalogs(threadId?: string): void {
  if (threadId !== undefined) {
    const existing = liveCatalogsByThreadId.get(threadId);

    if (existing) {
      existing.catalog.invalidated = true;
    }

    return;
  }

  for (const record of liveCatalogsByThreadId.values()) {
    record.catalog.invalidated = true;
  }
}

export function clearThreadContextCatalogs(threadId?: string): void {
  if (threadId !== undefined) {
    deleteCatalogRecord(threadId);

    return;
  }

  liveCatalogsByThreadId.clear();
  liveCatalogBytes = 0;
  pluginInstructionTokensCache.clear();
}

function validateJsonSchemaValue(
  value: unknown,
  schema: unknown,
  currentPath: string,
): string | null {
  if (schema === null || typeof schema !== "object") {
    return null;
  }

  const spec = schema as Record<string, unknown>;

  if (Array.isArray(spec.enum) && !spec.enum.includes(value)) {
    return `${currentPath} must be one of ${JSON.stringify(spec.enum)}`;
  }

  if (Array.isArray(spec.anyOf)) {
    const matched = spec.anyOf.some(
      (branch) => validateJsonSchemaValue(value, branch, currentPath) === null,
    );

    return matched
      ? null
      : `${currentPath} does not match any allowed schema branch`;
  }

  if (Array.isArray(spec.oneOf)) {
    const matchCount = spec.oneOf.filter(
      (branch) => validateJsonSchemaValue(value, branch, currentPath) === null,
    ).length;

    return matchCount === 1
      ? null
      : `${currentPath} must match exactly one allowed schema branch`;
  }

  if (typeof spec.type === "string") {
    const expectedType = spec.type;

    if (expectedType === "null" && value !== null) {
      return `${currentPath} must be null`;
    }

    if (expectedType === "boolean" && typeof value !== "boolean") {
      return `${currentPath} must be a boolean`;
    }

    if (expectedType === "string" && typeof value !== "string") {
      return `${currentPath} must be a string`;
    }

    if (
      expectedType === "number" &&
      (typeof value !== "number" || Number.isNaN(value))
    ) {
      return `${currentPath} must be a number`;
    }

    if (expectedType === "integer" && !Number.isInteger(value)) {
      return `${currentPath} must be an integer`;
    }

    if (expectedType === "array") {
      if (!Array.isArray(value)) {
        return `${currentPath} must be an array`;
      }

      if (typeof spec.minItems === "number" && value.length < spec.minItems) {
        return `${currentPath} must have at least ${spec.minItems} items`;
      }

      if (typeof spec.maxItems === "number" && value.length > spec.maxItems) {
        return `${currentPath} must have at most ${spec.maxItems} items`;
      }

      if (spec.items !== undefined) {
        for (let index = 0; index < value.length; index += 1) {
          const itemError = validateJsonSchemaValue(
            value[index],
            spec.items,
            `${currentPath}[${index}]`,
          );

          if (itemError !== null) {
            return itemError;
          }
        }
      }
    }

    if (expectedType === "object") {
      if (value === null || typeof value !== "object" || Array.isArray(value)) {
        return `${currentPath} must be an object`;
      }

      const record = value as Record<string, unknown>;

      if (Array.isArray(spec.required)) {
        for (const requiredKey of spec.required) {
          if (
            typeof requiredKey === "string" &&
            !Object.hasOwn(record, requiredKey)
          ) {
            return `${currentPath}.${requiredKey} is required`;
          }
        }
      }

      const properties =
        spec.properties !== null && typeof spec.properties === "object"
          ? (spec.properties as Record<string, unknown>)
          : {};

      for (const [key, entryValue] of Object.entries(record)) {
        if (Object.hasOwn(properties, key)) {
          const propertyError = validateJsonSchemaValue(
            entryValue,
            properties[key],
            `${currentPath}.${key}`,
          );

          if (propertyError !== null) {
            return propertyError;
          }
        } else if (spec.additionalProperties === false) {
          return `${currentPath}.${key} is not allowed`;
        } else if (
          spec.additionalProperties !== null &&
          typeof spec.additionalProperties === "object"
        ) {
          const extraError = validateJsonSchemaValue(
            entryValue,
            spec.additionalProperties,
            `${currentPath}.${key}`,
          );

          if (extraError !== null) {
            return extraError;
          }
        }
      }
    }
  }

  return null;
}

export function validateCompactToolCallDispatch(args: {
  threadId: string;
  catalogRevision: string | undefined;
  toolName: string;
  arguments: unknown;
  currentRegisteredSchema: unknown;
  pluginActive?: boolean;
}): { ok: true } | { ok: false; reason: string; error: string } {
  const catalog = getThreadContextCatalog(args.threadId);

  if (!catalog) {
    return { ok: true };
  }

  if (catalog.invalidated) {
    return {
      ok: false,
      reason: "refresh-required",
      error:
        "refresh-required: The thread context catalog was invalidated; refresh before calling this tool.",
    };
  }

  if (args.catalogRevision !== catalog.revision) {
    return {
      ok: false,
      reason: "refresh-required",
      error:
        "refresh-required: Catalog revision mismatch; refresh before calling this tool.",
    };
  }

  const snapshot = catalog.eligibleToolByName.get(args.toolName);

  if (!snapshot) {
    return {
      ok: false,
      reason: "not-eligible",
      error: `Tool "${args.toolName}" is not eligible in the current thread catalog.`,
    };
  }

  if (snapshot.pluginId !== null && args.pluginActive === false) {
    return {
      ok: false,
      reason: "plugin-disabled",
      error: `Plugin "${snapshot.pluginId}" is no longer active for tool "${args.toolName}".`,
    };
  }

  const currentDigest = hashContent(
    canonicalJson(args.currentRegisteredSchema),
  );

  if (currentDigest !== snapshot.registeredSchemaDigest) {
    return {
      ok: false,
      reason: "refresh-required",
      error: `refresh-required: Schema changed for tool "${args.toolName}" since catalog snapshot.`,
    };
  }

  const schemaError = validateJsonSchemaValue(
    args.arguments ?? {},
    snapshot.effectiveInputSchema,
    "$",
  );

  if (schemaError !== null) {
    return {
      ok: false,
      reason: "invalid-arguments",
      error: `Invalid arguments for "${args.toolName}": ${schemaError}`,
    };
  }

  return { ok: true };
}

function isEntryActive(
  entry: ContextCatalogEntry,
  pluginActiveCheck: (pluginId: string) => boolean,
): boolean {
  if (entry.pluginId === null) {
    return true;
  }

  return pluginActiveCheck(entry.pluginId);
}

const LOOKUP_STOPWORDS = new Set([
  "a",
  "an",
  "the",
  "to",
  "for",
  "of",
  "in",
  "on",
  "and",
  "or",
  "is",
  "are",
  "be",
  "by",
  "at",
  "as",
  "with",
  "from",
  "this",
  "that",
  "it",
  "its",
  "how",
  "what",
  "which",
  "who",
  "can",
  "do",
  "my",
  "our",
  "your",
]);

function scoreEntry(
  entry: ContextCatalogEntry,
  tokens: readonly string[],
): { exact: boolean; matchedTokens: number; score: number } {
  const name = entry.name.toLowerCase();
  const nameTokens = new Set(tokenizeQuery(entry.name));

  const entryTokens = new Set([
    ...tokenizeQuery(entry.id),
    ...nameTokens,
    ...tokenizeQuery(entry.summary),
    ...(entry.pluginId ? tokenizeQuery(entry.pluginId) : []),
    ...entry.keywords.flatMap((keyword) => tokenizeQuery(keyword)),
  ]);

  const entryTokenList = [...entryTokens];

  let matchedTokens = 0;
  let score = 0;

  for (const token of tokens) {
    if (name === token) {
      matchedTokens += 1;
      score += 25;
    } else if (nameTokens.has(token)) {
      matchedTokens += 1;
      score += 16;
    } else if (entryTokens.has(token)) {
      matchedTokens += 1;
      score += 8;
    } else if (
      token.length >= 4 &&
      entryTokenList.some(
        (entryToken) =>
          entryToken.length >= 4 &&
          (entryToken.startsWith(token) || token.startsWith(entryToken)),
      )
    ) {
      matchedTokens += 1;
      score += 5;
    }
  }

  if (matchedTokens === 0) {
    return { exact: false, matchedTokens: 0, score: 0 };
  }

  score += Math.round((matchedTokens / tokens.length) * 30);

  return { exact: false, matchedTokens, score };
}

async function matchedLookup(
  catalogRevision: string,
  matched: ContextCatalogEntry,
): Promise<ToolCallResponse> {
  let attachment;

  if (matched.deviceSkill) {
    try {
      attachment = await matched.deviceSkill.load();
    } catch {
      return {
        success: false,
        contentItems: [
          {
            type: "inputText",
            text:
              "Device skill " +
              matched.name +
              " could not be verified and attached. Check the source device and refresh.",
          },
        ],
      };
    }
  }

  const skillBasePath = attachment?.basePath ?? matched.skillBasePath;

  const content = attachment
    ? "Skill: " +
      matched.name +
      "\nBase directory: " +
      attachment.basePath +
      "\n\n" +
      attachment.content
    : matched.loadContent();

  return {
    success: true,
    contentItems: [
      {
        type: "inputText",
        text: JSON.stringify({
          status: "matched",
          catalogRevision,
          id: matched.id,
          kind: matched.kind,
          name: matched.name,
          ...(matched.toolName !== undefined
            ? { toolName: matched.toolName }
            : {}),
          ...(skillBasePath !== undefined ? { skillBasePath } : {}),
          ...(attachment ? { revision: attachment.revision } : {}),
          content,
        }),
      },
    ],
  };
}

export async function handleOmnyoLookupToolCall(args: {
  threadId: string;
  catalogRevision: string | undefined;
  input: unknown;
  isPluginActive?: (pluginId: string) => boolean;
}): Promise<ToolCallResponse> {
  const catalog = getThreadContextCatalog(args.threadId);

  if (!catalog || catalog.invalidated) {
    return {
      success: false,
      contentItems: [
        {
          type: "inputText",
          text: "refresh-required: No live context catalog is active for this thread.",
        },
      ],
    };
  }

  if (args.catalogRevision !== catalog.revision) {
    return {
      success: false,
      contentItems: [
        {
          type: "inputText",
          text: "refresh-required: Catalog revision mismatch; refresh before running omnyo_lookup.",
        },
      ],
    };
  }

  const parsedInput =
    args.input !== null &&
    typeof args.input === "object" &&
    !Array.isArray(args.input)
      ? (args.input as Record<string, unknown>)
      : {};

  const exactId =
    typeof parsedInput.id === "string" && parsedInput.id.trim().length > 0
      ? parsedInput.id.trim()
      : null;

  const query =
    typeof parsedInput.query === "string" && parsedInput.query.trim().length > 0
      ? parsedInput.query.trim()
      : null;

  if (exactId === null && query === null) {
    return {
      success: false,
      contentItems: [
        {
          type: "inputText",
          text: "Provide either query or id for omnyo_lookup.",
        },
      ],
    };
  }

  const pluginCheck = args.isPluginActive ?? isLoadedPluginActive;

  if (exactId !== null) {
    const matched = catalog.entries.find((entry) => entry.id === exactId);

    if (!matched || !isEntryActive(matched, pluginCheck)) {
      return {
        success: false,
        contentItems: [
          {
            type: "inputText",
            text: `Lookup entry "${exactId}" is unavailable, disabled, or foreign to this thread.`,
          },
        ],
      };
    }

    return matchedLookup(catalog.revision, matched);
  }

  const normalized = query?.toLowerCase() ?? "";
  const rawTokens = tokenizeQuery(normalized);

  const filteredTokens = rawTokens.filter(
    (token) => !LOOKUP_STOPWORDS.has(token),
  );

  const tokens = filteredTokens.length > 0 ? filteredTokens : rawTokens;
  const exactMatches: ContextCatalogEntry[] = [];
  const candidates: ContextCatalogEntry[] = [];

  for (const entry of catalog.entries) {
    if (tokens.length === 0 || !isEntryActive(entry, pluginCheck)) continue;

    if (
      catalog.discoveryStrategy === "native-tool-search" &&
      entry.kind === "tool"
    )
      continue;

    if (
      entry.id.toLowerCase() === normalized ||
      entry.name.toLowerCase() === normalized
    )
      exactMatches.push(entry);
    else candidates.push(entry);
  }

  if (exactMatches.length === 1 && exactMatches[0])
    return matchedLookup(catalog.revision, exactMatches[0]);

  const scored = [
    ...exactMatches.map((entry) => ({
      entry,
      exact: true,
      matchedTokens: tokens.length,
      score: 1000,
    })),
    ...candidates.map((entry) => ({ entry, ...scoreEntry(entry, tokens) })),
  ]
    .filter((item) => item.score > 0)
    .sort(
      (left, right) =>
        Number(right.exact) - Number(left.exact) ||
        right.matchedTokens - left.matchedTokens ||
        right.score - left.score ||
        left.entry.id.localeCompare(right.entry.id),
    );

  if (scored.length === 0) {
    return {
      success: false,
      contentItems: [
        {
          type: "inputText",
          text: `No eligible lookup entry matched "${query}".`,
        },
      ],
    };
  }

  const top = scored[0];
  const second = scored[1];

  const isClearBestMatch =
    top !== undefined &&
    (scored.length === 1 ||
      (top.matchedTokens >= 2 &&
        top.matchedTokens > (second?.matchedTokens ?? 0) &&
        top.score >= (second?.score ?? 0) * 1.35));

  if (top && isClearBestMatch)
    return matchedLookup(catalog.revision, top.entry);

  const filteredMatches =
    top && top.matchedTokens >= 2
      ? scored.filter(
          (item) => item.matchedTokens >= Math.ceil(top.matchedTokens / 2),
        )
      : scored;

  const topMatches = filteredMatches
    .slice(0, MAX_AMBIGUOUS_RESULTS)
    .map(({ entry }) => ({
      id: entry.id,
      kind: entry.kind,
      name: entry.name,
      summary: entry.summary,
    }));

  return {
    success: true,
    contentItems: [
      {
        type: "inputText",
        text: JSON.stringify({
          status: "ambiguous",
          catalogRevision: catalog.revision,
          message:
            "Multiple entries matched. Call omnyo_lookup again with an exact id.",
          matches: topMatches,
        }),
      },
    ],
  };
}
