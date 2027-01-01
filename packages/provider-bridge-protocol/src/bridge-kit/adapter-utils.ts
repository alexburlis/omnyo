import { z } from "zod";
import { sanitizeInheritedChildProcessEnv } from "@omnyo/process-utils";
import type {
  ProviderErrorCategory,
  ThreadEventItem,
  ThreadEventTokenUsageBreakdown,
} from "@omnyo/domain";
import { withoutBridgeRuntimeEnv } from "./bridge-runtime-env.js";
import { textBlockSchema } from "./tool-arg-schemas.js";
import { getStringProperty, isRecord } from "./provider-visibility-helpers.js";

const contentWrapperSchema = z
  .object({
    content: z.array(z.unknown()),
  })
  .passthrough();

const shellEnvironmentVariableKeySchema = z
  .string()
  .regex(/^[A-Z_][A-Z0-9_]*$/i);

type LineDiffOperation =
  | { type: "add"; line: string }
  | { type: "remove"; line: string };

const MAX_EXACT_LINE_DIFF_CELLS = 1_000_000;

function splitComparableLines(text: string): string[] {
  const normalized = text.replace(/\r\n?/gu, "\n");

  if (normalized.length === 0) {
    return [];
  }

  const lines = normalized.split("\n");

  if (lines[lines.length - 1] === "") {
    lines.pop();
  }

  return lines;
}

function commonPrefixLength(
  oldLines: readonly string[],
  newLines: readonly string[],
): number {
  const limit = Math.min(oldLines.length, newLines.length);
  let index = 0;

  while (index < limit && oldLines[index] === newLines[index]) {
    index += 1;
  }

  return index;
}

function commonSuffixLength(args: {
  newLines: readonly string[];
  oldLines: readonly string[];
  prefixLength: number;
}): number {
  let oldIndex = args.oldLines.length - 1;
  let newIndex = args.newLines.length - 1;
  let length = 0;

  while (
    oldIndex >= args.prefixLength &&
    newIndex >= args.prefixLength &&
    args.oldLines[oldIndex] === args.newLines[newIndex]
  ) {
    length += 1;
    oldIndex -= 1;
    newIndex -= 1;
  }

  return length;
}

function buildReplacementLineDiff(
  oldLines: readonly string[],
  newLines: readonly string[],
): LineDiffOperation[] {
  return [
    ...oldLines.map((line) => ({ type: "remove" as const, line })),
    ...newLines.map((line) => ({ type: "add" as const, line })),
  ];
}

function buildExactLineDiff(
  oldLines: readonly string[],
  newLines: readonly string[],
): LineDiffOperation[] {
  if (oldLines.length === 0) {
    return newLines.map((line) => ({ type: "add" as const, line }));
  }

  if (newLines.length === 0) {
    return oldLines.map((line) => ({ type: "remove" as const, line }));
  }

  const columnCount = newLines.length + 1;
  const cellCount = (oldLines.length + 1) * columnCount;

  if (cellCount > MAX_EXACT_LINE_DIFF_CELLS) {
    return buildReplacementLineDiff(oldLines, newLines);
  }

  const lcs = new Uint32Array(cellCount);

  for (let oldIndex = oldLines.length - 1; oldIndex >= 0; oldIndex -= 1) {
    const rowOffset = oldIndex * columnCount;
    const nextRowOffset = (oldIndex + 1) * columnCount;

    for (let newIndex = newLines.length - 1; newIndex >= 0; newIndex -= 1) {
      lcs[rowOffset + newIndex] =
        oldLines[oldIndex] === newLines[newIndex]
          ? lcs[nextRowOffset + newIndex + 1] + 1
          : Math.max(
              lcs[nextRowOffset + newIndex],
              lcs[rowOffset + newIndex + 1],
            );
    }
  }

  const operations: LineDiffOperation[] = [];
  let oldIndex = 0;
  let newIndex = 0;

  while (oldIndex < oldLines.length && newIndex < newLines.length) {
    if (oldLines[oldIndex] === newLines[newIndex]) {
      oldIndex += 1;
      newIndex += 1;
      continue;
    }

    const removeScore = lcs[(oldIndex + 1) * columnCount + newIndex];
    const addScore = lcs[oldIndex * columnCount + newIndex + 1];

    if (removeScore >= addScore) {
      operations.push({ type: "remove", line: oldLines[oldIndex] ?? "" });
      oldIndex += 1;
    } else {
      operations.push({ type: "add", line: newLines[newIndex] ?? "" });
      newIndex += 1;
    }
  }

  while (oldIndex < oldLines.length) {
    operations.push({ type: "remove", line: oldLines[oldIndex] ?? "" });
    oldIndex += 1;
  }

  while (newIndex < newLines.length) {
    operations.push({ type: "add", line: newLines[newIndex] ?? "" });
    newIndex += 1;
  }

  return operations;
}

function buildChangedLineDiff(
  oldLines: readonly string[],
  newLines: readonly string[],
): LineDiffOperation[] {
  const prefixLength = commonPrefixLength(oldLines, newLines);

  const suffixLength = commonSuffixLength({
    oldLines,
    newLines,
    prefixLength,
  });

  const oldEnd = oldLines.length - suffixLength;
  const newEnd = newLines.length - suffixLength;

  return buildExactLineDiff(
    oldLines.slice(prefixLength, oldEnd),
    newLines.slice(prefixLength, newEnd),
  );
}

function formatLineDiff(args: {
  headers: readonly string[];
  operations: readonly LineDiffOperation[];
}): string {
  const body = args.operations.map((operation) =>
    operation.type === "add" ? `+${operation.line}` : `-${operation.line}`,
  );

  return [...args.headers, ...body].join("\n") + "\n";
}

export function buildEditDiff(
  filePath: string,
  oldString: string | undefined,
  newString: string | undefined,
): string | undefined {
  const normalizedPath = filePath.replace(/\\/g, "/").replace(/^\/+/, "");

  if (oldString === undefined && newString !== undefined) {
    return formatLineDiff({
      headers: ["--- /dev/null", `+++ b/${normalizedPath}`],
      operations: splitComparableLines(newString).map((line) => ({
        type: "add",
        line,
      })),
    });
  }

  if (oldString !== undefined && newString === undefined) {
    return formatLineDiff({
      headers: [`--- a/${normalizedPath}`, "+++ /dev/null"],
      operations: splitComparableLines(oldString).map((line) => ({
        type: "remove",
        line,
      })),
    });
  }

  if (oldString !== undefined && newString !== undefined) {
    const oldLines = splitComparableLines(oldString);
    const newLines = splitComparableLines(newString);
    const operations = buildChangedLineDiff(oldLines, newLines);

    if (operations.length === 0) {
      return undefined;
    }

    return formatLineDiff({
      headers: [`--- a/${normalizedPath}`, `+++ b/${normalizedPath}`],
      operations,
    });
  }

  return undefined;
}

export function toOptionalString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

export function toOptionalRecord(
  value: unknown,
): Record<string, unknown> | undefined {
  return isRecord(value) ? value : undefined;
}

export function withParentToolCallId<TItem extends ThreadEventItem>(
  item: TItem,
  parentToolCallId?: string,
): TItem {
  if (!parentToolCallId) {
    return item;
  }

  return {
    ...item,
    parentToolCallId,
  };
}

const BLOCKED_BRIDGE_CHILD_ENV_PREFIXES = [
  "LD_",
  "DYLD_",
  "NODE_",
  "SSL_",
  "OPENSSL_",
  "CURL_",
] as const;

const BLOCKED_BRIDGE_CHILD_ENV_EXACT_NAMES = new Set<string>([
  "BASH_ENV",
  "ENV",
  "ZDOTDIR",
  "IFS",
  "PROMPT_COMMAND",
  "PYTHONSTARTUP",
  "PYTHONPATH",
  "RUBYOPT",
  "PERL5OPT",
  "PERL5LIB",
  "ELECTRON_RUN_AS_NODE",
  "OMNYO_HOST_ENROLL_KEY",
  "OMNYO_SERVER_HEADERS",
  "HOST_DAEMON_HOST_KEY",
]);

export const BRIDGE_PROCESS_CONTROL_ENV_NAMES: ReadonlySet<string> = new Set([
  "PATH",
  "PATHEXT",
  "HOME",
  "USERPROFILE",
  "HOMEDRIVE",
  "HOMEPATH",
  "SYSTEMROOT",
  "WINDIR",
  "COMSPEC",
  "SHELL",
  "ENV",
  "BASH_ENV",
  "ZDOTDIR",
  "SHELLOPTS",
  "BASHOPTS",
  "ELECTRON_RUN_AS_NODE",
  "PYTHONHOME",
  "PYTHONPATH",
  "PYTHONSTARTUP",
  "RUBYOPT",
  "RUBYLIB",
  "PERL5OPT",
  "PERL5LIB",
  "JAVA_TOOL_OPTIONS",
  "JDK_JAVA_OPTIONS",
  "_JAVA_OPTIONS",
  "SSLKEYLOGFILE",
  "REQUESTS_CA_BUNDLE",
  "GRPC_DEFAULT_SSL_ROOTS_FILE_PATH",
  "AWS_CA_BUNDLE",
]);

export interface FilterBridgeChildEnvOverridesOptions {
  allowNames?: ReadonlySet<string>;
  blockProcessControl?: boolean;
  extraBlockedNames?: ReadonlySet<string>;
  extraBlockedPrefixes?: readonly string[];
}

export function isBlockedBridgeChildEnvKey(
  key: string,
  options?: FilterBridgeChildEnvOverridesOptions,
): boolean {
  const normalized = key.toUpperCase();

  if (options?.allowNames?.has(normalized)) {
    return false;
  }

  if (
    BLOCKED_BRIDGE_CHILD_ENV_EXACT_NAMES.has(normalized) ||
    (options?.blockProcessControl &&
      BRIDGE_PROCESS_CONTROL_ENV_NAMES.has(normalized)) ||
    options?.extraBlockedNames?.has(normalized) ||
    normalized.endsWith("_PROXY")
  ) {
    return true;
  }

  for (const prefix of BLOCKED_BRIDGE_CHILD_ENV_PREFIXES) {
    if (normalized.startsWith(prefix)) {
      return true;
    }
  }

  if (options?.extraBlockedPrefixes) {
    for (const prefix of options.extraBlockedPrefixes) {
      if (normalized.startsWith(prefix)) {
        return true;
      }
    }
  }

  return false;
}

export function filterBridgeChildEnvOverrides(
  envVars?: Readonly<Record<string, string>>,
  options?: FilterBridgeChildEnvOverridesOptions,
): Record<string, string> {
  const filtered: Record<string, string> = {};

  for (const [key, value] of Object.entries(buildShellEnvOverrides(envVars))) {
    if (isBlockedBridgeChildEnvKey(key, options)) {
      continue;
    }

    filtered[key] = value;
  }

  return filtered;
}

export const SESSION_CONTEXT_KEYS = [
  "OMNYO_PROJECT_ID",
  "OMNYO_ENVIRONMENT_ID",
  "OMNYO_THREAD_STORAGE",
  "OMNYO_CLI",
  "OMNYO_SERVER_URL",
  "OMNYO_HOST_DAEMON_PORT",
  "OMNYO_DATA_DIR",
] as const;

export function sessionContextEnv(
  env: Readonly<Record<string, string>> | undefined,
  threadId: string | undefined,
): Record<string, string> {
  const result: Record<string, string> = {};

  for (const key of SESSION_CONTEXT_KEYS) {
    const value = env?.[key];

    if (value) result[key] = value;
  }

  if (threadId) result.OMNYO_THREAD_ID = threadId;

  return result;
}

export interface BuildBridgeChildEnvArgs extends FilterBridgeChildEnvOverridesOptions {
  sessionThreadId?: string;
  baseEnv?: NodeJS.ProcessEnv;
  envVars?: Readonly<Record<string, string>>;
  trustedOverrides?: Readonly<Record<string, string | undefined>>;
}

export function buildBridgeChildEnv(
  args: BuildBridgeChildEnvArgs,
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...(args.baseEnv ?? process.env),
    ...filterBridgeChildEnvOverrides(args.envVars, {
      allowNames: args.allowNames,
      blockProcessControl: args.blockProcessControl,
      extraBlockedNames: args.extraBlockedNames,
      extraBlockedPrefixes: args.extraBlockedPrefixes,
    }),
  };

  if (args.trustedOverrides !== undefined) {
    for (const [name, value] of Object.entries(args.trustedOverrides)) {
      if (value !== undefined) {
        env[name] = value;
      }
    }
  }

  const clean = withoutBridgeRuntimeEnv(
    sanitizeInheritedChildProcessEnv({ env }),
  );

  if (args.sessionThreadId)
    Object.assign(clean, sessionContextEnv(args.envVars, args.sessionThreadId));

  return clean;
}

export function buildShellEnvOverrides(
  envVars?: Readonly<Record<string, string>>,
): Record<string, string> {
  const overrides: Record<string, string> = {};

  for (const [key, value] of Object.entries(envVars ?? {})) {
    if (!shellEnvironmentVariableKeySchema.safeParse(key).success) {
      continue;
    }

    overrides[key] = value;
  }

  return overrides;
}

export function toNonNegativeNumber(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? value
    : 0;
}

export function normalizeProviderCommandOutput(args: {
  emptyPlaceholders: readonly string[];
  text: string;
}): string | undefined {
  const trimmedText = args.text.trim();

  if (
    args.emptyPlaceholders.some((placeholder) => placeholder === trimmedText)
  ) {
    return undefined;
  }

  return args.text.length > 0 ? args.text : undefined;
}

export function extractResultText(content: unknown): string {
  if (content === null || content === undefined) return "";

  if (typeof content === "string") return content;

  if (typeof content === "number" || typeof content === "boolean") {
    return JSON.stringify(content);
  }

  if (content && typeof content === "object" && !Array.isArray(content)) {
    const wrapper = contentWrapperSchema.safeParse(content);

    if (wrapper.success) {
      return extractResultText(wrapper.data.content);
    }

    return JSON.stringify(content);
  }

  if (!Array.isArray(content)) return "";

  const toolReferenceSummary = describeToolReferenceBlocks(content);

  if (toolReferenceSummary) {
    return toolReferenceSummary;
  }

  const chunks: string[] = [];

  for (const block of content) {
    const parsed = textBlockSchema.safeParse(block);

    if (parsed.success) {
      chunks.push(parsed.data.text);
      continue;
    }

    const fallback = describeResultContentBlock(block);

    if (fallback) {
      chunks.push(fallback);
    }
  }

  return chunks.join("\n");
}

function describeToolReferenceBlocks(blocks: unknown[]): string | null {
  const toolNames: string[] = [];

  for (const block of blocks) {
    if (
      !isRecord(block) ||
      getStringProperty(block, "type") !== "tool_reference"
    ) {
      return null;
    }

    const toolName = getStringProperty(block, "tool_name");

    if (!toolName) {
      return null;
    }

    toolNames.push(toolName);
  }

  return toolNames.length > 0 ? `Matched tools: ${toolNames.join(", ")}` : null;
}

function describeResultContentBlock(block: unknown): string | null {
  if (!isRecord(block)) {
    return null;
  }

  const type = getStringProperty(block, "type");

  if (!type) {
    return null;
  }

  const path = getStringProperty(block, "path");
  const toolName = getStringProperty(block, "tool_name");

  const url =
    getStringProperty(block, "url") ?? getStringProperty(block, "imageUrl");

  if (path) {
    return `[${type}: ${path}]`;
  }

  if (toolName) {
    return `[${type}: ${toolName}]`;
  }

  if (url) {
    return `[${type}: ${url}]`;
  }

  return `[${type}]`;
}

export const ZERO_TOKEN_USAGE: ThreadEventTokenUsageBreakdown = {
  totalTokens: 0,
  inputTokens: 0,
  cachedInputTokens: 0,
  outputTokens: 0,
  reasoningOutputTokens: 0,
};

export function addTokenUsage(
  total: ThreadEventTokenUsageBreakdown,
  last: ThreadEventTokenUsageBreakdown,
): ThreadEventTokenUsageBreakdown {
  return {
    totalTokens: total.totalTokens + last.totalTokens,
    inputTokens: total.inputTokens + last.inputTokens,
    cachedInputTokens: total.cachedInputTokens + last.cachedInputTokens,
    ...(total.cacheReadInputTokens === undefined &&
    last.cacheReadInputTokens === undefined
      ? {}
      : {
          cacheReadInputTokens:
            (total.cacheReadInputTokens ?? 0) +
            (last.cacheReadInputTokens ?? 0),
        }),
    ...(total.cacheWriteInputTokens === undefined &&
    last.cacheWriteInputTokens === undefined
      ? {}
      : {
          cacheWriteInputTokens:
            (total.cacheWriteInputTokens ?? 0) +
            (last.cacheWriteInputTokens ?? 0),
        }),
    outputTokens: total.outputTokens + last.outputTokens,
    reasoningOutputTokens:
      total.reasoningOutputTokens + last.reasoningOutputTokens,
  };
}

export function extractHttpStatusCode(message: string): number | null {
  const match = message.match(
    /\b(?:HTTP(?:\/[\d.]+)?\s+|status(?:\s+code)?[=:\s]+)([45]\d{2})\b|(?:^|:\s*)([45]\d{2})(?=[\s:]|$)/i,
  );

  return match ? Number(match[1] ?? match[2]) : null;
}

export function classifyHttpErrorCategory(
  httpStatusCode: number,
  options: { treat408AsConnectionFailed?: boolean } = {},
): ProviderErrorCategory {
  if (httpStatusCode === 402) return "billing";

  if (httpStatusCode === 401 || httpStatusCode === 403) return "unauthorized";

  if (httpStatusCode === 429) return "rate-limit";

  if (httpStatusCode === 529) return "overloaded";

  if (options.treat408AsConnectionFailed && httpStatusCode === 408) {
    return "connection-failed";
  }

  if (httpStatusCode >= 400 && httpStatusCode < 500) return "bad-request";

  if (httpStatusCode >= 500 && httpStatusCode < 600) return "internal";

  return "unknown";
}

export function canonicalEnvKey(
  envVars: Readonly<Record<string, string>> | undefined,
): string {
  if (!envVars) return "";

  const entries = Object.entries(envVars).sort(([a], [b]) =>
    a < b ? -1 : a > b ? 1 : 0,
  );

  return JSON.stringify(entries);
}

export interface TtlAsyncCache<T> {
  getOrLoad: (
    key: string,
    loader: () => Promise<T>,
    options?: { forceRefresh?: boolean; shouldCache?: (value: T) => boolean },
  ) => Promise<T>;
  clear: (key?: string) => void;
}

export function createTtlAsyncCache<T>(args: {
  ttlMs: number;
  now?: () => number;
}): TtlAsyncCache<T> {
  const now = args.now ?? Date.now;
  const cached = new Map<string, { value: T; expiresAt: number }>();
  const inFlight = new Map<string, Promise<T>>();

  return {
    async getOrLoad(key, loader, options = {}) {
      if (!options.forceRefresh) {
        const hit = cached.get(key);

        if (hit && hit.expiresAt > now()) {
          return hit.value;
        }
      }

      const existing = inFlight.get(key);

      if (existing) {
        return existing;
      }

      const promise = (async () => {
        try {
          const value = await loader();

          if (options.shouldCache?.(value) ?? true) {
            cached.set(key, { value, expiresAt: now() + args.ttlMs });
          }

          return value;
        } finally {
          inFlight.delete(key);
        }
      })();

      inFlight.set(key, promise);

      return promise;
    },
    clear(key?: string) {
      if (key === undefined) {
        cached.clear();
      } else {
        cached.delete(key);
      }
    },
  };
}
