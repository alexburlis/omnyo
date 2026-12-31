import {
  excluded,
  fileSessionId,
  protectedRoot,
  sessionHash,
} from "./exclusions.js";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { ExperimentalHostRpcContext } from "@omnyo/plugin-sdk";
import { experimental_defineHostEntry } from "@omnyo/plugin-sdk/host";
import {
  chatImporterHostContract,
  chatImporterHostSignals,
  LIVE_WINDOW_MS,
  readChatOutputSchema,
  type FileScanInput,
  type NativeChatSummary,
  type NativeProviderId,
  type ReadChatInput,
  type ReadChatOutput,
  type ScanInput,
  type ScanOutput,
} from "./host-contract.js";
import { LiveDiscovery, type LiveStore, type ScanEntry } from "./live-watch.js";
import {
  claudeProjectsDir,
  listClaudeSessions,
  readClaudeTranscript,
  summarizeClaudeSession,
} from "./native/claude.js";
import {
  codexSessionsDir,
  isCodexRolloutName,
  listCodexRollouts,
  readCodexTitleIndex,
  readCodexTranscript,
  summarizeCodexRollout,
} from "./native/codex.js";
import {
  chatTitle,
  finalizeTurns,
  fitTurnsToBudget,
  type NativeChatCore,
  type NativeSummaryResult,
} from "./native/normalize.js";
import {
  isDirectory,
  isPathInside,
  resolveNativeRoots,
  type NativeHostEnvironment,
  type NativeRoots,
} from "./native/paths.js";
import { mainRepositoryPaths } from "./service.js";
import { describeCwd } from "./native/project-root.js";

const DAY_MS = 86_400_000;

const SCAN_CONCURRENCY = 8;

async function mapWithConcurrency<Input, Output>(
  inputs: readonly Input[],
  limit: number,
  task: (input: Input) => Promise<Output>,
): Promise<Output[]> {
  const results: Output[] = Array.from({ length: inputs.length });
  let next = 0;

  async function worker(): Promise<void> {
    while (next < inputs.length) {
      const index = next;

      next += 1;
      results[index] = await task(inputs[index] as Input);
    }
  }

  await Promise.all(
    Array.from({ length: Math.min(limit, inputs.length) }, () => worker()),
  );

  return results;
}

async function completeSummary(
  chat: NativeChatCore,
): Promise<NativeChatSummary> {
  const description = await describeCwd(chat.cwd);

  return { ...chat, ...description };
}

async function availableRoot(pathname: string): Promise<string | null> {
  if (protectedRoot(pathname)) return null;
  const canonical = await realpathOrNull(pathname);

  return canonical !== null &&
    !protectedRoot(canonical) &&
    (await isDirectory(canonical))
    ? canonical
    : null;
}

async function listStoreFiles(
  providerId: NativeProviderId,
  storePath: string,
  signal?: AbortSignal,
): Promise<string[]> {
  if (providerId === "codex") return listCodexRollouts(storePath, signal);

  return (await listClaudeSessions(storePath, signal)).map(
    ({ filePath }) => filePath,
  );
}

async function scanStoreFiles(
  environment: NativeHostEnvironment,
  providerId: NativeProviderId,
  storePath: string,
  files: readonly string[],
  cutoffMs: number,
  denied: ReadonlySet<string>,
  signal?: AbortSignal,
  canonicalStore?: string,
  includeTitles = true,
): Promise<ScanEntry[]> {
  if (files.length === 0) return [];
  const emptyTitles = new Map<string, string>();
  let titles: Promise<Map<string, string>> | undefined;

  const results = await mapWithConcurrency(
    files,
    SCAN_CONCURRENCY,
    async (sourcePath): Promise<ScanEntry | null> => {
      signal?.throwIfAborted();
      const sessionId = fileSessionId(providerId, sourcePath);

      if (
        !sessionId ||
        protectedRoot(sourcePath) ||
        denied.has(sessionHash(providerId, sessionId))
      )
        return null;

      const realSource = await realpathOrNull(sourcePath);

      if (
        realSource === null ||
        protectedRoot(realSource) ||
        fileSessionId(providerId, realSource) !== sessionId ||
        (canonicalStore !== undefined &&
          realSource !==
            path.join(canonicalStore, path.relative(storePath, sourcePath)))
      )
        return null;

      try {
        const stats = await fs.lstat(
          canonicalStore === undefined ? realSource : sourcePath,
        );

        if (!stats.isFile() || stats.nlink !== 1 || stats.mtimeMs < cutoffMs)
          return null;
        const options = { cutoffMs, denied, signal };

        const result =
          providerId === "codex"
            ? await summarizeCodexRollout(sourcePath, stats, {
                ...options,
                titles: emptyTitles,
              })
            : await summarizeClaudeSession(
                {
                  filePath: sourcePath,
                  projectDirName: path.basename(path.dirname(sourcePath)),
                  sessionId,
                },
                stats,
                { ...options, platform: environment.platform },
              );

        if (result.kind === "dropped" && result.reason === "unreadable")
          return null;

        if (result.kind === "dropped")
          return {
            providerId,
            sourcePath,
            mtimeMs: stats.mtimeMs,
            outcome: result,
          };

        if (canonicalStore !== undefined && result.chat.client !== "cli")
          return null;

        let chat = result.chat;

        if (providerId === "codex" && includeTitles) {
          titles ??= readCodexTitleIndex(path.dirname(storePath), signal);
          const title = (await titles).get(chat.sourceProviderThreadId);

          if (title !== undefined) chat = { ...chat, title: chatTitle(title) };
        }

        const summary = await completeSummary(chat);

        return {
          providerId,
          sourcePath,
          mtimeMs: stats.mtimeMs,
          outcome: { kind: "chat", chat: summary },
        };
      } catch {
        signal?.throwIfAborted();

        return null;
      }
    },
  );

  return results.filter((entry) => entry !== null);
}

function scanResult(
  roots: NativeRoots,
  available: ScanOutput["roots"],
  entries: readonly ScanEntry[],
  denied: ReadonlySet<string>,
  resolvedPaths: ScanOutput["resolvedPaths"],
): ScanOutput {
  const chats: NativeChatSummary[] = [];
  const dropped = new Map<string, ScanOutput["dropped"][number]>();

  for (const { providerId, outcome } of entries) {
    if (outcome.kind === "chat") {
      if (!excluded(denied, outcome.chat)) chats.push(outcome.chat);
      continue;
    }

    const key = `${providerId}:${outcome.reason}`;
    const count = dropped.get(key);

    if (count === undefined)
      dropped.set(key, { providerId, reason: outcome.reason, count: 1 });
    else count.count += 1;
  }

  chats.sort(
    (left, right) =>
      right.lastMessageAt - left.lastMessageAt ||
      left.sourcePath.localeCompare(right.sourcePath),
  );

  return {
    roots: available,
    homeDir: roots.homeDir,
    chats,
    dropped: [...dropped.values()].sort(
      (left, right) =>
        left.providerId.localeCompare(right.providerId) ||
        left.reason.localeCompare(right.reason),
    ),
    resolvedPaths,
  };
}

export async function scanNativeChats(
  environment: NativeHostEnvironment,
  input: ScanInput,
  signal?: AbortSignal,
): Promise<ScanOutput> {
  const roots = resolveNativeRoots(environment);
  const cutoffMs = input.nowMs - input.days * DAY_MS;
  const denied = new Set(input.exclusions);

  async function scan(
    providerId: NativeProviderId,
    configRoot: string,
    storePath: string,
  ) {
    const available = await availableRoot(configRoot);

    const files =
      available === null
        ? []
        : await listStoreFiles(providerId, storePath, signal);

    const entries = await scanStoreFiles(
      environment,
      providerId,
      storePath,
      files,
      cutoffMs,
      denied,
      signal,
    );

    return { available: available === null ? null : configRoot, entries };
  }

  const [codex, claude, resolvedPaths] = await Promise.all([
    scan("codex", roots.codexHome, codexSessionsDir(roots.codexHome)),
    scan(
      "claude-code",
      roots.claudeConfigDir,
      claudeProjectsDir(roots.claudeConfigDir),
    ),
    resolveRequestedPaths(input.resolvePaths),
  ]);

  return scanResult(
    roots,
    { codex: codex.available, claude: claude.available },
    [...codex.entries, ...claude.entries],
    denied,
    resolvedPaths,
  );
}

async function liveStore(
  providerId: NativeProviderId,
  storePath: string,
): Promise<LiveStore | null> {
  const [config, canonicalPath] = await Promise.all([
    availableRoot(path.dirname(storePath)),
    availableRoot(storePath),
  ]);

  return config !== null &&
    canonicalPath === path.join(config, path.basename(storePath))
    ? { providerId, storePath, canonicalPath }
    : null;
}

async function scanCodexFile(
  environment: NativeHostEnvironment,
  input: FileScanInput,
  signal?: AbortSignal,
): Promise<ScanOutput> {
  const roots = resolveNativeRoots(environment);
  const storePath = codexSessionsDir(roots.codexHome);
  const source = input.codexFile;

  if (
    !path.isAbsolute(source) ||
    source !== path.resolve(source) ||
    !isPathInside(storePath, source) ||
    !fileSessionId("codex", source)
  )
    throw new Error(
      "Choose an absolute Codex rollout path under CODEX_HOME/sessions.",
    );

  const store = await liveStore("codex", storePath);

  if (!store) throw identityRefusal();

  const denied = new Set(input.exclusions);

  // INVARIANT: A file preview skips directory traversal, title indexing and the recency cutoff.
  const entries = await scanStoreFiles(
    environment,
    "codex",
    storePath,
    [source],
    0,
    denied,
    signal,
    store.canonicalPath,
    false,
  );

  const outcome = entries[0]?.outcome;

  if (outcome?.kind !== "chat") throw identityRefusal();

  return scanResult(
    roots,
    { codex: roots.codexHome, claude: roots.claudeConfigDir },
    entries,
    denied,
    await resolveRequestedPaths([
      ...input.resolvePaths,
      ...mainRepositoryPaths([outcome.chat]),
    ]),
  );
}

async function scanLiveChats(
  environment: NativeHostEnvironment,
  discovery: LiveDiscovery,
  input: ScanInput,
  context: ExperimentalHostRpcContext<typeof chatImporterHostSignals>,
): Promise<ScanOutput> {
  const roots = resolveNativeRoots(environment);
  const cutoffMs = input.nowMs - LIVE_WINDOW_MS;
  const denied = new Set(input.exclusions);

  const [{ stores, entries }, resolvedPaths] = await Promise.all([
    discovery.refresh(
      async () => {
        const candidates = await Promise.all([
          liveStore("codex", codexSessionsDir(roots.codexHome)),
          liveStore("claude-code", claudeProjectsDir(roots.claudeConfigDir)),
        ]);

        return candidates.filter((store) => store !== null);
      },
      input.exclusions,
      cutoffMs,
      context,
      async (store, dirty) => {
        const { providerId, storePath, canonicalPath } = store;

        const files =
          dirty ??
          (await listStoreFiles(providerId, storePath, context.signal));

        return scanStoreFiles(
          environment,
          providerId,
          storePath,
          files,
          cutoffMs,
          denied,
          context.signal,
          canonicalPath,
        );
      },
    ),
    resolveRequestedPaths(input.resolvePaths),
  ]);

  return scanResult(
    roots,
    {
      codex: stores.some(({ providerId }) => providerId === "codex")
        ? roots.codexHome
        : null,
      claude: stores.some(({ providerId }) => providerId === "claude-code")
        ? roots.claudeConfigDir
        : null,
    },
    entries,
    denied,
    resolvedPaths,
  );
}

async function realpathOrNull(target: string): Promise<string | null> {
  try {
    return await fs.realpath(target);
  } catch {
    return null;
  }
}

function resolveRequestedPaths(
  paths: readonly string[],
): Promise<ScanOutput["resolvedPaths"]> {
  return mapWithConcurrency(paths, SCAN_CONCURRENCY, async (requested) => ({
    path: requested,
    realPath: path.isAbsolute(requested)
      ? await realpathOrNull(requested)
      : null,
  }));
}

async function assertNativeSource(
  roots: NativeRoots,
  input: ReadChatInput,
): Promise<string> {
  const storeRoot =
    input.providerId === "codex"
      ? codexSessionsDir(roots.codexHome)
      : claudeProjectsDir(roots.claudeConfigDir);

  const [realRoot, realSource] = await Promise.all([
    realpathOrNull(storeRoot),
    realpathOrNull(input.sourcePath),
  ]);

  if (
    realRoot === null ||
    realSource === null ||
    !path.isAbsolute(input.sourcePath) ||
    !isPathInside(realRoot, realSource)
  )
    throw new Error("The chat file is not inside this agent's chat store.");

  if (
    protectedRoot(realRoot) ||
    protectedRoot(realSource) ||
    excluded(new Set(input.exclusions), input)
  )
    throw identityRefusal();
  const name = path.basename(realSource);
  const relativeSegments = path.relative(realRoot, realSource).split(path.sep);

  const validName =
    input.providerId === "codex"
      ? isCodexRolloutName(name)
      : relativeSegments.length === 2 &&
        name === `${input.sourceProviderThreadId}.jsonl`;

  if (!validName) throw new Error("The chat file is not a chat transcript.");

  if (
    fileSessionId(input.providerId, realSource) !== input.sourceProviderThreadId
  )
    throw identityRefusal();
  const stats = await fs.lstat(realSource);

  if (stats.nlink !== 1) throw identityRefusal();

  if (!stats.isFile()) throw new Error("The chat file is not a regular file.");

  return realSource;
}

function identityRefusal(): Error {
  return new Error(
    "The chat file does not belong to the requested chat. Scan again and retry.",
  );
}

export async function readNativeChat(
  environment: NativeHostEnvironment,
  input: ReadChatInput,
  signal?: AbortSignal,
): Promise<ReadChatOutput> {
  const roots = resolveNativeRoots(environment);
  const realSource = await assertNativeSource(roots, input);
  const stats = await fs.stat(realSource);
  let summaryResult: NativeSummaryResult;

  if (input.providerId === "codex") {
    const titles = await readCodexTitleIndex(roots.codexHome, signal);

    summaryResult = await summarizeCodexRollout(realSource, stats, {
      cutoffMs: 0,
      denied: new Set(input.exclusions),
      titles,
      signal,
    });
  } else {
    summaryResult = await summarizeClaudeSession(
      {
        filePath: realSource,
        projectDirName: path.basename(path.dirname(realSource)),
        sessionId: input.sourceProviderThreadId,
      },
      stats,
      {
        cutoffMs: 0,
        denied: new Set(input.exclusions),
        platform: environment.platform,
        signal,
      },
    );
  }

  if (summaryResult.kind === "dropped" && summaryResult.reason === "unreadable")
    throw identityRefusal();

  if (summaryResult.kind === "dropped")
    throw new Error(`This chat cannot be imported (${summaryResult.reason}).`);

  if (
    excluded(new Set(input.exclusions), summaryResult.chat) ||
    summaryResult.chat.sourceProviderThreadId !== input.sourceProviderThreadId
  )
    throw identityRefusal();

  const transcript =
    input.providerId === "codex"
      ? await readCodexTranscript(
          realSource,
          input.sourceProviderThreadId,
          summaryResult.chat.cwd,
          signal,
        )
      : await readClaudeTranscript(
          realSource,
          input.sourceProviderThreadId,
          signal,
        );

  if (!transcript.identityMatches) throw identityRefusal();

  const summary = await completeSummary({
    ...summaryResult.chat,
    sourcePath: input.sourcePath,
  });

  const turns = finalizeTurns(transcript.turns);

  const envelope = {
    summary,
    turns: [],
    totalTurns: turns.length,
    omittedTurns: turns.length,
    skippedLines: transcript.skippedLines,
  };

  const fitted = fitTurnsToBudget(turns, envelope);

  return readChatOutputSchema.parse({
    summary,
    turns: fitted.turns,
    totalTurns: fitted.totalTurns,
    omittedTurns: fitted.omittedTurns,
    skippedLines: transcript.skippedLines,
  });
}

export function createChatImporterHostEntry(
  environment: NativeHostEnvironment,
) {
  const discovery = new LiveDiscovery();

  return experimental_defineHostEntry({
    contract: chatImporterHostContract,
    experimental_signals: chatImporterHostSignals,
    dispose: () => discovery.stop(),
    handlers: {
      liveScan: (input, context) =>
        scanLiveChats(environment, discovery, input, context),
      stopLive: async () => {
        await discovery.stop();

        return null;
      },
      scan: (input, context) =>
        "codexFile" in input
          ? scanCodexFile(environment, input, context.signal)
          : scanNativeChats(environment, input, context.signal),
      readChat: (input, context) =>
        readNativeChat(environment, input, context.signal),
    },
  });
}

export default createChatImporterHostEntry({
  homeDir: os.homedir(),
  env: process.env,
  platform: process.platform,
});
