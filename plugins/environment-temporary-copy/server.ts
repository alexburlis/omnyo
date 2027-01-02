import {
  cliCommand,
  defineCli,
  PluginCliError,
  type PluginApi,
  type PluginCliContext,
} from "@omnyo/plugin-sdk";
import type { PluginEnvironmentProviderRemoveResult } from "@omnyo/plugin-sdk/environment-provider";
import { z } from "zod";
import {
  branchSelectionSchema,
  MAX_CHUNK_BYTES,
  shaSchema,
  temporaryCopyHostContract,
  type CopyRefPayload,
} from "./contract.js";
import { TEMPORARY_COPY_ENVIRONMENT_PROVIDER_ID } from "./provider-id.js";
import {
  retryCache,
  refreshMessage,
  RETENTION_MS,
  type Retry,
} from "./retries.js";

const SNAPSHOT_TIMEOUT_MS = 10 * 60 * 1000;

const CHUNK_TIMEOUT_MS = 2 * 60 * 1000;

const REMOVE_TIMEOUT_MS = 15 * 60 * 1000;

const CAPABILITIES_CACHE_TTL_MS = 5 * 60 * 1000;

const PREREQUISITES_CACHE_TTL_MS = 15_000;

const COPY_KEY_PREFIX = "copy:";

const JSON_OPTION = {
  type: "boolean",
  description: "Emit machine-readable JSON",
} as const;

export const temporaryCopyInputsSchema = z
  .object({
    sourceHostId: z.string().min(1),
    sourcePath: z.string().min(1),
    includeLocalEdits: z.boolean().optional(),
    folderSourceId: z.string().min(1).optional(),
    workerSourceId: z.string().min(1).optional(),
    localSource: z
      .strictObject({ id: z.string().min(1), path: z.string().min(1) })
      .optional(),
    worktree: z
      .object({ branch: branchSelectionSchema.default({ kind: "default" }) })
      .strict()
      .default({ branch: { kind: "default" } }),
  })
  .strict();

const agentWorkspaceSchema = z.strictObject({
  kind: z.literal("agent-workspace"),
  targetHostId: z.string().min(1),
  pathKey: z.string().min(1),
  path: z.string().min(1),
  identity: z.string().min(1),
});

const copyRecordSchema = z.object({
  threadId: z.string().min(1),
  sourceHostId: z.string().min(1),
  sourcePath: z.string().min(1),
  targetHostId: z.string().min(1),
  path: z.string().min(1),
  branch: z.string().min(1),
  baseRef: z.string().min(1),
  baseCommit: z.string().min(1),
  removalConfirmedAt: z.number().int().nonnegative().optional(),
  originCheckout: z.string().min(1).optional(),
  originBase: z.string().min(1).optional(),
  originTerminalId: z.string().min(1).optional(),
});

type CopyRecord = z.infer<typeof copyRecordSchema>;

type CopyHandoff = PluginCliContext["experimental_copyHandoff"];

interface CopyBackResult {
  refs: CopyRefPayload[];
  sideRefs: CopyRefPayload[];
  branchUpdated: boolean;
  unsaved: string | null;
}

interface PullResult {
  pulled: boolean;
  tip: string | null;
  fastForwarded: boolean;
  changes: string[];
}

const NOTHING_PULLED: PullResult = {
  pulled: false,
  tip: null,
  fastForwarded: false,
  changes: [],
};

interface EarlierStep {
  pull: PullResult | null;
  kept: string | null;
}

const BUSY_STEP_STATUSES = new Set(["starting", "running", "disconnected"]);

const RUN_POLL_MS = 2000;

const RUN_LIMIT_MS = 60 * 60 * 1000;

const OUTPUT_TAIL_BYTES = 200 * 1024;

const SAFE_ARGUMENT = /^[A-Za-z0-9_\-./:=@%+,]+$/u;

function shellCommand(parts: readonly string[]): string {
  if (parts.length === 1) return parts[0] ?? "";

  return parts
    .map((part) =>
      SAFE_ARGUMENT.test(part) ? part : `'${part.replaceAll("'", `'\\''`)}'`,
    )
    .join(" ");
}

function describePull(result: PullResult, originName: string): string | null {
  const lines: string[] = [];

  if (result.pulled) {
    lines.push(
      result.fastForwarded
        ? `Brought back the commits it made; this copy is now at ${(result.tip ?? "").slice(0, 12)}.`
        : `${sentenceStart(originName)} has commits this copy could not fast-forward to; they are at refs/omnyo/from-origin in the copy.`,
    );
  }

  if (result.changes.length > 0) {
    lines.push(
      `Uncommitted changes it left on ${originName}, not copied back: ${result.changes.join(", ")}.`,
    );
  }

  return lines.length === 0 ? null : lines.join("\n");
}

function describeEarlier(
  earlier: EarlierStep,
  originName: string,
): string | null {
  const lines: string[] = [];

  if (earlier.pull?.pulled === true) {
    lines.push(
      earlier.pull.fastForwarded
        ? `Brought back the commits the earlier step made; this copy is now at ${(earlier.pull.tip ?? "").slice(0, 12)}.`
        : `${sentenceStart(originName)} has commits from the earlier step that this copy could not fast-forward to; they are at refs/omnyo/from-origin in the copy.`,
    );
  }

  if (earlier.kept !== null) {
    lines.push(
      `Kept commits an earlier step made on ${originName} at ${earlier.kept} before resetting its checkout.`,
    );
  }

  return lines.length === 0 ? null : `Before running: ${lines.join(" ")}`;
}

function withPeriod(text: string): string {
  return /[.!?]$/u.test(text) ? text : `${text}.`;
}

function originCommand(threadId: string, command: string): string {
  if (!/^[A-Za-z0-9_-]+$/u.test(threadId)) {
    throw new PluginCliError(`Thread ${threadId} is not a valid thread id`, {
      code: "invalid_thread",
    });
  }

  const canonicalSetup = ".omnyo-env-setup.sh";
  const legacySetupV1 = ".bb-env-setup.sh";
  const setup = `if [ -e ${canonicalSetup} ] || [ -L ${canonicalSetup} ]; then if [ -e ${legacySetupV1} ] || [ -L ${legacySetupV1} ]; then printf '%s\\n' 'Both setup hook files are present; keep one before running the command.' >&2; exit 1; fi; env bash ${canonicalSetup} || exit "$?"; elif [ -e ${legacySetupV1} ] || [ -L ${legacySetupV1} ]; then env bash ${legacySetupV1} || exit "$?"; fi`;

  return `export OMNYO_THREAD_ID=${threadId}; if [ -L ${canonicalSetup} ] || [ -L ${legacySetupV1} ]; then echo 'Refusing a symlinked setup hook.' >&2; exit 1; fi; ${setup}; ${command}`;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function copyKey(threadId: string): string {
  return `${COPY_KEY_PREFIX}${threadId}`;
}

function sentenceStart(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function copyInstructions(
  target: string,
  origin: string,
  path: string,
): string {
  return [
    `This chat runs in a temporary copy on ${target}; its original checkout is on ${origin}.`,
    `${sentenceStart(target)} may lack tools ${origin} has, such as Xcode, simulators or release access, and the copy has no git remote.`,
    `The isolated Git copy is at ${JSON.stringify(path)}. Commit on its task branch. Only refs in this repository return after each turn. Separate clones and thread storage stay on ${target}.`,
    `If project rules require a fresh remote base, return with --continue before editing instead of using a different repository. Keep authorized pushes and PRs on ${origin}.`,
    `Before handing off committed work, run \`omnyo temporary-copy sync "$OMNYO_THREAD_ID" --expect-commit <full-task-commit> --json\` using the actual task tip. Include verifiedRef.name and its SHA in the continuation. If the commit is missing or sync lacks access, follow the temporary-copy skill. Never treat a move alone as proof of transfer.`,
    `If the project has no setup hook, prepare missing ordinary dependencies here using the project's documented commands within your permissions and spending limits. Verify readiness before using them. Report blocked setup precisely.`,
    `Before a machine-specific step, verify the required tools, runtime and exact device on the intended machine. Stop and report the missing capability or permission if unavailable. Keep project launch guards and approval requirements in force.`,
    `Run portable searches, checks and tests here on the exact inputs, preserving build queues. Batch related origin-only reads. For steps requiring ${origin}, such as an authorized push or a device only available there, run \`omnyo temporary-copy run "$OMNYO_THREAD_ID" -- <command>\`.`,
    `It sends your commits and uncommitted changes, runs the command on ${origin} in a checkout of this chat's branch, prints the output and brings back commits the command made.`,
    `For a job longer than about ten minutes add \`--detach\`, follow it with \`omnyo terminal output <terminal-id>\`, then run \`omnyo temporary-copy pull "$OMNYO_THREAD_ID"\`.`,
    `To move this chat back to ${origin} once your changes are committed, run \`omnyo temporary-copy return "$OMNYO_THREAD_ID"\` (optionally with \`--continue "<next step>"\`) and end your turn.`,
  ].join(" ");
}

export default async function temporaryCopyPlugin(
  api: PluginApi,
): Promise<void> {
  const host = api.hosts.experimental_client({
    contract: temporaryCopyHostContract,
  });

  const chains = new Map<string, Promise<void>>();
  const records = new Map<string, CopyRecord>();
  const hostNames = new Map<string, string>();

  type CapabilitiesResponse = Awaited<
    ReturnType<typeof host.call<"capabilities">>
  >;

  type PrerequisitesResponse = Awaited<
    ReturnType<typeof host.call<"checkPrerequisites">>
  >;

  const capabilitiesCache = new Map<
    string,
    { value: CapabilitiesResponse; expiresAt: number }
  >();

  const capabilitiesInFlight = new Map<string, Promise<CapabilitiesResponse>>();

  const prerequisitesCache = new Map<
    string,
    { value: PrerequisitesResponse; expiresAt: number }
  >();

  const prerequisitesInFlight = new Map<
    string,
    Promise<PrerequisitesResponse>
  >();

  if (typeof api.sdk.subscribe === "function") {
    try {
      const unsubscribeHost = api.sdk.subscribe({
        event: "host:changed",
        callback: (event) => {
          if (
            !event.changes.includes("host-connected") &&
            !event.changes.includes("host-disconnected")
          ) {
            return;
          }

          if (event.id === undefined) {
            capabilitiesCache.clear();
            capabilitiesInFlight.clear();
            prerequisitesCache.clear();
            prerequisitesInFlight.clear();

            return;
          }

          const prefix = `${event.id}\0`;

          for (const key of capabilitiesCache.keys()) {
            if (key.startsWith(prefix)) capabilitiesCache.delete(key);
          }

          for (const key of capabilitiesInFlight.keys()) {
            if (key.startsWith(prefix)) capabilitiesInFlight.delete(key);
          }

          for (const key of prerequisitesCache.keys()) {
            if (key.startsWith(prefix)) prerequisitesCache.delete(key);
          }

          for (const key of prerequisitesInFlight.keys()) {
            if (key.startsWith(prefix)) prerequisitesInFlight.delete(key);
          }
        },
      });

      api.onDispose(() => unsubscribeHost());
    } catch {
      void 0;
    }
  }

  function fetchCapabilities(
    hostId: string,
    flags: { simulator: boolean; xcode: boolean },
    signal?: AbortSignal,
  ): Promise<CapabilitiesResponse> {
    const key = `${hostId}\0${flags.simulator ? 1 : 0}\0${flags.xcode ? 1 : 0}`;
    const existing = capabilitiesInFlight.get(key);

    if (existing !== undefined) return existing;

    const pending = host
      .call("capabilities", flags, {
        hostId,
        timeoutMs: 15_000,
        ...(signal ? { signal } : {}),
      })
      .then((value) => {
        if (capabilitiesInFlight.get(key) === pending) {
          capabilitiesCache.set(key, {
            value,
            expiresAt: Date.now() + CAPABILITIES_CACHE_TTL_MS,
          });
        }

        return value;
      })
      .finally(() => {
        if (capabilitiesInFlight.get(key) === pending) {
          capabilitiesInFlight.delete(key);
        }
      });

    capabilitiesInFlight.set(key, pending);

    return pending;
  }

  function checkPrerequisitesCached(
    sourceHostId: string,
    input: {
      sourcePath: string;
      branch: z.infer<typeof branchSelectionSchema>;
      includeLocalEdits: boolean;
    },
  ): Promise<PrerequisitesResponse> {
    const key = `${sourceHostId}\0${JSON.stringify([input.sourcePath, input.branch, input.includeLocalEdits])}`;
    const cached = prerequisitesCache.get(key);

    if (cached !== undefined && cached.expiresAt > Date.now()) {
      return Promise.resolve(cached.value);
    }

    const existing = prerequisitesInFlight.get(key);

    if (existing !== undefined) return existing;

    const pending = host
      .call("checkPrerequisites", input, {
        hostId: sourceHostId,
        timeoutMs: 15_000,
      })
      .then((value) => {
        if (prerequisitesInFlight.get(key) === pending) {
          prerequisitesCache.set(key, {
            value,
            expiresAt: Date.now() + PREREQUISITES_CACHE_TTL_MS,
          });
        }

        return value;
      })
      .finally(() => {
        if (prerequisitesInFlight.get(key) === pending) {
          prerequisitesInFlight.delete(key);
        }
      });

    prerequisitesInFlight.set(key, pending);

    return pending;
  }

  async function capabilities(
    hostId: string,
    command = "",
    signal?: AbortSignal,
  ) {
    const simulator = /\b(?:simctl|iphonesimulator|iOS Simulator)\b/iu.test(
      command,
    );

    const xcode = simulator || /\b(?:xcodebuild|devicectl)\b/iu.test(command);
    const key = `${hostId}\0${simulator ? 1 : 0}\0${xcode ? 1 : 0}`;
    const cached = capabilitiesCache.get(key);
    let response: CapabilitiesResponse;

    try {
      if (cached !== undefined) {
        response = cached.value;

        if (cached.expiresAt <= Date.now() && !capabilitiesInFlight.has(key)) {
          void fetchCapabilities(hostId, { simulator, xcode }).catch(
            () => undefined,
          );
        }
      } else {
        response = await fetchCapabilities(
          hostId,
          { simulator, xcode },
          signal,
        );
      }
    } catch (error) {
      throw new Error(
        `Could not verify temporary copy support on ${hostNames.get(hostId) ?? hostId}. Check the connection and update Omnyo on that machine. ${errorMessage(error)}`,
        { cause: error },
      );
    }

    if (xcode && (response.platform !== "darwin" || !response.xcode)) {
      throw new Error("This step requires Xcode on the original Mac.");
    }

    if (simulator && !response.iosSimulator) {
      throw new Error(
        "The original Mac has no verified iOS Simulator runtime.",
      );
    }

    if (
      /\b(?:msbuild\.exe|powershell\.exe|cmd\.exe|winget)\b/iu.test(command) &&
      response.platform !== "win32"
    ) {
      throw new Error("This step needs a Windows origin.");
    }

    return response;
  }

  async function refreshHostNames(): Promise<void> {
    try {
      for (const available of await api.sdk.hosts.list()) {
        hostNames.set(available.id, available.name);
      }
    } catch (error) {
      api.log.warn(`Could not read machine names: ${errorMessage(error)}`);
    }
  }

  async function saveRecord(record: CopyRecord): Promise<void> {
    await api.storage.kv.set(copyKey(record.threadId), record);
    records.set(record.threadId, record);
  }

  async function dropRecord(threadId: string): Promise<void> {
    await api.storage.kv.delete(copyKey(threadId));
    records.delete(threadId);
  }

  function serialized<T>(threadId: string, run: () => Promise<T>): Promise<T> {
    const previous = chains.get(threadId) ?? Promise.resolve();
    const next = previous.then(run, run);

    chains.set(
      threadId,
      next.then(
        () => undefined,
        () => undefined,
      ),
    );

    return next;
  }

  const retries = await retryCache(api, deleteRelays);

  async function resumeOffset(
    saved: Retry,
    threadId: string,
    signal: AbortSignal,
  ) {
    const { snapshotId, source, target, snapshot } = saved;

    const digest = (hostId: string, length?: number) =>
      host.call(
        "relayDigest",
        { snapshotId, ...(length ? { length } : {}) },
        { hostId, signal, timeoutMs: SNAPSHOT_TIMEOUT_MS },
      );

    const original = await digest(source);

    if (
      !original ||
      original.size !== snapshot.size ||
      original.sha256 !== snapshot.sha256
    )
      throw new Error(
        "The frozen source snapshot is missing or damaged. " +
          refreshMessage(threadId),
      );
    const partial = await digest(target);

    if (!partial || partial.size === 0 || partial.size > snapshot.size)
      return 0;

    const prefix =
      partial.size === snapshot.size
        ? original
        : await digest(source, partial.size);

    return prefix?.size === partial.size && prefix.sha256 === partial.sha256
      ? partial.size
      : 0;
  }

  async function relievePressure(error: unknown, hostId: string) {
    return (
      /ENOSPC|no space left on device|disk full/iu.test(errorMessage(error)) &&
      (await retries.evictOldest(hostId))
    );
  }

  async function relay(args: {
    fromHostId: string;
    toHostId: string;
    snapshotId: string;
    size: number;
    resumeAt?: number;
    signal?: AbortSignal;
    assertCopyAllowed?: () => void;
  }): Promise<void> {
    const signal = args.signal === undefined ? {} : { signal: args.signal };

    // INVARIANT: Leave room for RPC envelopes and concurrent events on the shared connection.
    const chunkSize = Math.min(MAX_CHUNK_BYTES, 1024 * 1024);

    for (
      let offset = args.resumeAt ?? 0;
      offset < args.size;
      offset += chunkSize
    ) {
      const length = Math.min(chunkSize, args.size - offset);

      for (let attempt = 1; ; attempt += 1) {
        args.assertCopyAllowed?.();

        let writing = false;

        try {
          const chunk = await host.call(
            "readRelay",
            { snapshotId: args.snapshotId, offset, length },
            { hostId: args.fromHostId, timeoutMs: CHUNK_TIMEOUT_MS, ...signal },
          );

          args.assertCopyAllowed?.();
          writing = true;
          await host.call(
            "appendRelay",
            { snapshotId: args.snapshotId, offset, ...chunk },
            { hostId: args.toHostId, timeoutMs: CHUNK_TIMEOUT_MS, ...signal },
          );

          break;
        } catch (error) {
          if (attempt >= 2 || args.signal?.aborted === true) throw error;

          if (writing) await relievePressure(error, args.toHostId);

          if (
            /host is not connected|host disconnected/iu.test(
              errorMessage(error),
            )
          ) {
            await new Promise<void>((resolve) => {
              const signal = args.signal;

              const done = () => {
                clearTimeout(timer);
                signal?.removeEventListener("abort", done);
                resolve();
              };

              const timer = setTimeout(done, 2500);
              signal?.addEventListener("abort", done, { once: true });
            });
            args.signal?.throwIfAborted();
          }

          api.log.warn(
            `Retrying chunk ${offset} of ${args.snapshotId}: ${errorMessage(error)}`,
          );
        }
      }
    }
  }

  async function deleteRelays(
    hostIds: readonly string[],
    snapshotId: string,
  ): Promise<void> {
    await Promise.all(
      [...new Set(hostIds)].map(async (hostId) => {
        try {
          await host.call("deleteRelay", { snapshotId }, { hostId });
        } catch (error) {
          api.log.warn(
            `Could not delete relay file ${snapshotId} on ${hostId}; the host will sweep stale files on later transfers: ${errorMessage(error)}`,
          );
        }
      }),
    );
  }

  async function copyBackNow(
    record: CopyRecord,
    options: { recordUnsaved: boolean; expectedCommit?: string },
    handoff?: CopyHandoff,
  ): Promise<CopyBackResult> {
    handoff?.assertAllowed(record);
    const snapshotId = `sync-${record.threadId}-${Date.now()}`;

    try {
      const { shas: haves } = await host.call(
        "listSideRefs",
        { sourcePath: record.sourcePath, threadId: record.threadId },
        { hostId: record.sourceHostId, timeoutMs: SNAPSHOT_TIMEOUT_MS },
      );

      handoff?.assertAllowed(record);

      const prepared = await host.call(
        "prepareCopyBack",
        {
          snapshotId,
          path: record.path,
          baseCommit: record.baseCommit,
          baseRef: record.baseRef,
          haves,
          recordUnsaved: options.recordUnsaved,
        },
        { hostId: record.targetHostId, timeoutMs: SNAPSHOT_TIMEOUT_MS },
      );

      if (
        options.expectedCommit !== undefined &&
        !prepared.refs.some(
          (ref) =>
            (ref.name === "HEAD" || ref.name.startsWith("refs/heads/")) &&
            ref.sha === options.expectedCommit,
        )
      ) {
        throw new PluginCliError(
          `No branch or HEAD in ${record.path} points to ${options.expectedCommit}. If you committed outside this temporary copy, preserve the original and fetch the exact commit into a new branch here before retrying sync.`,
          { code: "missing_commit" },
        );
      }

      await relay({
        fromHostId: record.targetHostId,
        toHostId: record.sourceHostId,
        snapshotId,
        size: prepared.size,
        assertCopyAllowed: () => handoff?.assertAllowed(record),
      });

      handoff?.assertAllowed(record);

      const applied = await host.call(
        "applyCopyBack",
        {
          snapshotId,
          sourcePath: record.sourcePath,
          threadId: record.threadId,
          branch: record.branch,
          baseCommit: record.baseCommit,
          refs: prepared.refs,
          size: prepared.size,
          sha256: prepared.sha256,
        },
        { hostId: record.sourceHostId, timeoutMs: SNAPSHOT_TIMEOUT_MS },
      );

      return { refs: prepared.refs, unsaved: prepared.unsaved, ...applied };
    } finally {
      await deleteRelays(
        [record.targetHostId, record.sourceHostId],
        snapshotId,
      );
    }
  }

  async function confirmOnOrigin(
    record: CopyRecord,
    refs: CopyRefPayload[],
    signal?: AbortSignal,
  ) {
    const { confirmed } = await host.call(
      "confirmCopyBack",
      {
        sourcePath: record.sourcePath,
        threadId: record.threadId,
        baseCommit: record.baseCommit,
        refs,
      },
      { hostId: record.sourceHostId, signal, timeoutMs: SNAPSHOT_TIMEOUT_MS },
    );

    if (!confirmed)
      throw new PluginCliError(
        "Could not confirm this chat's work on its original machine, so the temporary copy stays.",
        { code: "unconfirmed_copy" },
      );
  }

  function copyBack(
    record: CopyRecord,
    options: { recordUnsaved: boolean },
  ): Promise<CopyBackResult> {
    return serialized(record.threadId, () => copyBackNow(record, options));
  }

  async function pullNow(
    record: CopyRecord,
    handoff?: CopyHandoff,
  ): Promise<PullResult> {
    handoff?.assertAllowed(record);

    if (
      record.originCheckout === undefined ||
      record.originBase === undefined
    ) {
      return NOTHING_PULLED;
    }

    const checkout = await host.call(
      "readOriginCheckout",
      {
        sourcePath: record.sourcePath,
        threadId: record.threadId,
        base: record.originBase,
      },
      { hostId: record.sourceHostId, timeoutMs: SNAPSHOT_TIMEOUT_MS },
    );

    if (checkout === null) return NOTHING_PULLED;

    const { head: tip, changes } = checkout;

    if (!checkout.newCommits) {
      return { pulled: false, tip, fastForwarded: false, changes };
    }

    const snapshotId = `pull-${record.threadId}-${Date.now()}`;

    try {
      handoff?.assertAllowed(record);

      const packed = await host.call(
        "writeOriginPack",
        {
          snapshotId,
          sourcePath: record.sourcePath,
          tip,
          base: record.originBase,
        },
        { hostId: record.sourceHostId, timeoutMs: SNAPSHOT_TIMEOUT_MS },
      );

      await relay({
        fromHostId: record.sourceHostId,
        toHostId: record.targetHostId,
        snapshotId,
        size: packed.size,
        assertCopyAllowed: () => handoff?.assertAllowed(record),
      });

      handoff?.assertAllowed(record);

      const { fastForwarded } = await host.call(
        "applyOriginPack",
        {
          snapshotId,
          path: record.path,
          tip,
          expectedHead: record.originBase,
          size: packed.size,
          sha256: packed.sha256,
        },
        { hostId: record.targetHostId, timeoutMs: SNAPSHOT_TIMEOUT_MS },
      );

      if (fastForwarded) await saveRecord({ ...record, originBase: tip });

      return { pulled: true, tip, fastForwarded, changes };
    } catch (error) {
      const kept =
        checkout.keptAt === null
          ? ""
          : ` They are kept at ${checkout.keptAt} in ${record.sourcePath} on ${machineName(record.sourceHostId)}.`;

      throw new Error(`${withPeriod(errorMessage(error))}${kept}`, {
        cause: error,
      });
    } finally {
      await deleteRelays(
        [record.sourceHostId, record.targetHostId],
        snapshotId,
      );
    }
  }

  async function stepTerminals(record: CopyRecord, path: string) {
    const { sessions } = await api.sdk.terminals.list({
      scope: { kind: "host_path", hostId: record.sourceHostId, cwd: path },
    });

    const tracked = record.originTerminalId;

    if (
      tracked !== undefined &&
      !sessions.some((session) => session.id === tracked)
    ) {
      const last = await api.sdk.terminals.output({
        terminalId: tracked,
        sinceSeq: 0,
      });

      if (last.status !== "exited") {
        throw new PluginCliError(
          `The earlier step in terminal ${tracked} has no confirmed exit. The checkout stays until it finishes.`,
          { code: "step_running" },
        );
      }
    }

    refuseBusyStep(record, sessions);

    return sessions;
  }

  async function closeTerminals(
    record: CopyRecord,
    sessions: ReadonlyArray<{ id: string }>,
  ): Promise<void> {
    if (record.originTerminalId !== undefined) {
      await saveRecord({
        ...(await requireRecord(record.threadId)),
        originTerminalId: undefined,
      });
    }

    await Promise.all(
      sessions.map((session) =>
        api.sdk.terminals.close({ terminalId: session.id, mode: "force" }),
      ),
    );
  }

  function refuseBusyStep(
    record: CopyRecord,
    sessions: ReadonlyArray<{ id: string; status: string }>,
  ): void {
    const busy = sessions.find((session) =>
      BUSY_STEP_STATUSES.has(session.status),
    );

    if (busy === undefined) return;

    const origin = machineName(record.sourceHostId);
    const follow = `follow it with \`omnyo terminal output ${busy.id}\`, then run \`omnyo temporary-copy pull ${record.threadId}\`.`;

    throw new PluginCliError(
      busy.status === "disconnected"
        ? `A step on ${origin} lost its connection as terminal ${busy.id} and may still be running. Wait for ${origin} to reconnect, then ${follow}`
        : `A step is still running on ${origin} as terminal ${busy.id}. ${sentenceStart(follow)}`,
      { code: "step_running" },
    );
  }

  function refuseDuringRemoval(record: CopyRecord): void {
    if (record.removalConfirmedAt !== undefined) {
      throw new PluginCliError(
        `Thread ${record.threadId}'s temporary copy is being removed`,
        { code: "removing" },
      );
    }
  }

  async function removeOriginCheckout(
    record: CopyRecord,
    signal: AbortSignal,
  ): Promise<void> {
    const origin = machineName(record.sourceHostId);

    const { kept } = await host.call(
      "removeOriginCheckout",
      { sourcePath: record.sourcePath, threadId: record.threadId },
      { hostId: record.sourceHostId, signal, timeoutMs: REMOVE_TIMEOUT_MS },
    );

    if (kept !== null) {
      api.log.info(
        `Kept commits a step made on ${origin} for ${record.threadId} at ${kept} in ${record.sourcePath}; they never came back to the copy.`,
      );
    }
  }

  function machineName(hostId: string): string {
    return hostNames.get(hostId) ?? "the original machine";
  }

  async function requireRecord(threadId: string): Promise<CopyRecord> {
    const record = await readRecord(threadId);

    if (record === null) {
      throw new PluginCliError(
        `Thread ${threadId} is not running in a temporary copy`,
        { code: "not_a_copy" },
      );
    }

    return record;
  }

  async function stepRecord(threadId: string, ctx: PluginCliContext) {
    const record = await requireRecord(threadId);
    refuseDuringRemoval(record);

    if (ctx.experimental_copyHandoff) {
      if (threadId !== ctx.threadId || threadId !== record.threadId) {
        throw new PluginCliError(
          "The temporary copy belongs to a different chat.",
          { code: "wrong_copy" },
        );
      }

      ctx.experimental_copyHandoff.assertAllowed(record);
    }

    return record;
  }

  async function recoverPreviousStep(
    record: CopyRecord,
    handoff?: CopyHandoff,
  ) {
    const pull = await pullNow(record, handoff);
    handoff?.assertAllowed(record);

    if (pull.changes.length !== 0) {
      throw new PluginCliError(
        `Kept the earlier step's uncommitted changes in ${record.originCheckout} on ${machineName(record.sourceHostId)}. Commit or recover these files before retrying: ${pull.changes.join(", ")}.`,
        { code: "origin_dirty" },
      );
    }

    return pull;
  }

  async function prepareRun(
    current: CopyRecord,
    handoff?: CopyHandoff,
  ): Promise<{
    record: CopyRecord;
    path: string;
    earlier: EarlierStep | null;
  }> {
    let record = current;
    let pull: PullResult | null = null;

    if (record.originCheckout !== undefined) {
      const sessions = await stepTerminals(record, record.originCheckout);
      pull = await recoverPreviousStep(record, handoff);
      await closeTerminals(record, sessions);

      record = (await readRecord(record.threadId)) ?? record;
    }

    const synced = await copyBackNow(record, { recordUnsaved: true }, handoff);
    const head = synced.refs.find((ref) => ref.name === "HEAD")?.sha;

    if (head === undefined) {
      throw new PluginCliError(
        `Thread ${record.threadId}'s copy has no current commit`,
        { code: "no_head" },
      );
    }

    handoff?.assertAllowed(record);

    const { path, kept } = await host.call(
      "prepareOriginCheckout",
      {
        sourcePath: record.sourcePath,
        threadId: record.threadId,
        head,
        unsaved: synced.unsaved,
        baseCommit: record.baseCommit,
      },
      { hostId: record.sourceHostId, timeoutMs: SNAPSHOT_TIMEOUT_MS },
    );

    const prepared = {
      ...record,
      originCheckout: path,
      originBase: head,
      originTerminalId: undefined,
    };

    await saveRecord(prepared);

    const reportable = kept !== null || pull?.pulled === true;

    return {
      record: prepared,
      path,
      earlier: reportable ? { pull, kept } : null,
    };
  }

  async function followTerminal(terminalId: string, check: () => void) {
    const output: Buffer[] = [];
    let bytes = 0;
    let truncated = false;
    let sinceSeq = 0;
    const deadline = Date.now() + RUN_LIMIT_MS;

    for (;;) {
      check();
      const page = await api.sdk.terminals.output({ terminalId, sinceSeq });
      check();

      for (const chunk of page.chunks) {
        const data = Buffer.from(chunk.dataBase64, "base64");
        output.push(data);
        bytes += data.length;

        while (bytes > OUTPUT_TAIL_BYTES && output.length > 1) {
          bytes -= output.shift()?.length ?? 0;
          truncated = true;
        }
      }

      sinceSeq = page.nextSeq;

      if (page.status === "exited" || page.status === "disconnected") {
        return {
          finished: page.status === "exited",
          exitCode: page.exitCode,
          output: Buffer.concat(output).toString("utf8"),
          truncated,
        };
      }

      if (Date.now() > deadline) {
        return {
          finished: false,
          exitCode: null,
          output: Buffer.concat(output).toString("utf8"),
          truncated,
        };
      }

      await new Promise((resolve) => setTimeout(resolve, RUN_POLL_MS));
    }
  }

  async function readRecord(threadId: string): Promise<CopyRecord | null> {
    const stored = await api.storage.kv.get<unknown>(copyKey(threadId));

    if (stored === undefined || stored === null) return null;

    const parsed = copyRecordSchema.safeParse(stored);

    if (!parsed.success) {
      api.log.warn(
        `Ignoring an unreadable temporary copy record for ${threadId}: ${parsed.error.message}`,
      );

      return null;
    }

    return parsed.data;
  }

  async function discardUnusedCopy(
    threadId: string,
    hostId: string,
    path: string,
  ): Promise<void> {
    try {
      await host.call(
        "removeCopy",
        { path },
        { hostId, timeoutMs: REMOVE_TIMEOUT_MS },
      );
      await dropRecord(threadId);
    } catch (error) {
      api.log.warn(
        `Could not delete the unused temporary copy ${path} on ${hostId}: ${errorMessage(error)}`,
      );
    }
  }

  async function copyBackQuietly(threadId: string): Promise<void> {
    const record = await readRecord(threadId);

    if (record === null || record.removalConfirmedAt !== undefined) return;

    try {
      await copyBack(record, { recordUnsaved: false });
    } catch (error) {
      api.log.warn(
        `Could not copy ${threadId}'s commits back yet; the next turn end and removal try again: ${errorMessage(error)}`,
      );
    }
  }

  api.experimental_environments.register({
    id: TEMPORARY_COPY_ENVIRONMENT_PROVIDER_ID,
    displayName: "Temporary copy",
    description:
      "Run on a free machine in a copy of the project; commits return to the original checkout.",
    icon: "Copy",
    requires: {},
    inputs: temporaryCopyInputsSchema,
    policy: { pathKeys: "per-attempt" },
    async validate(context) {
      if (context.inputs.sourceHostId === context.host.id) {
        return {
          action: "refuse",
          message:
            "A temporary copy must run on a different machine than the source checkout.",
        };
      }

      if (context.inputs.folderSourceId) {
        if (context.inputs.includeLocalEdits === undefined)
          return {
            action: "refuse",
            message: "A project folder requires a trusted overflow route.",
          };

        try {
          const receiver = await host.call(
            "capabilities",
            { simulator: false, xcode: false, agentWorkspace: true },
            { hostId: context.host.id, timeoutMs: 15000 },
          );

          if (receiver.agentWorkspace) return { action: "accept" };
        } catch {
          return {
            action: "refuse",
            message:
              "Could not verify agent workspace support on this machine.",
          };
        }

        return {
          action: "refuse",
          message: "This machine needs an update to host the agent workspace.",
        };
      }

      if (context.inputs.includeLocalEdits !== undefined) {
        try {
          const [destination, , prerequisites] = await Promise.all([
            capabilities(context.host.id),
            capabilities(context.inputs.sourceHostId),
            checkPrerequisitesCached(context.inputs.sourceHostId, {
              sourcePath: context.inputs.sourcePath,
              branch: context.inputs.worktree.branch,
              includeLocalEdits: context.inputs.includeLocalEdits,
            }),
          ]);

          if (!prerequisites.ok) {
            return {
              action: "refuse",
              message:
                prerequisites.issues.join(" ") ||
                "Source checkout does not meet temporary copy prerequisites.",
            };
          }

          if (prerequisites.hasSetupHook && destination.setupShell === null) {
            return {
              action: "refuse",
              message:
                destination.platform === "win32"
                  ? "This project's setup hook needs Git Bash from Git for Windows on the destination."
                  : "This project's setup hook needs Bash on the destination.",
            };
          }
        } catch (error) {
          return { action: "refuse", message: errorMessage(error) };
        }
      }

      return { action: "accept" };
    },
    async create(context) {
      const { sourceHostId, sourcePath, worktree, includeLocalEdits } =
        context.inputs;

      if (context.inputs.folderSourceId) {
        const {
          pathKey,
          experimental_assertCopyAllowed: check,
          signal,
        } = context;

        const targetHostId = context.host.id;

        if (
          !check ||
          includeLocalEdits === undefined ||
          targetHostId === sourceHostId
        )
          return {
            status: "failed",
            message: "An authorized overflow route is required.",
          };

        try {
          check();
          context.report.step(
            "Starting the agent here. Project files stay on the original machine.",
          );

          const directory = await host.call(
            "createAgentWorkspace",
            { pathKey },
            { hostId: targetHostId, signal },
          );

          try {
            check();

            return {
              status: "created",
              ownsPath: true,
              path: directory.path,
              mergeBaseBranch: null,
              resource: {
                kind: "agent-workspace",
                targetHostId,
                pathKey,
                ...directory,
              },
            };
          } catch (error) {
            await host.call(
              "removeAgentWorkspace",
              { pathKey, ...directory },
              { hostId: targetHostId },
            );
            throw error;
          }
        } catch (error) {
          if (signal.aborted) throw error;

          return { status: "failed", message: errorMessage(error) };
        }
      }

      const threadId = context.thread.id;
      let snapshotId = `${context.pathKey}-${context.attempt}`;
      let claimed = false;
      let pinned = false;
      let created = false;
      const baseRef = `omnyo-base/${context.thread.id}`;
      let builtPath: string | null = null;
      let relayStarted = false;

      let seed:
        | { hostId: string; sourcePath: string; commit: string }
        | undefined;

      try {
        context.report.step(
          includeLocalEdits === false
            ? "Copying committed files only. Local edits stay on the original machine."
            : "Copying the project to this machine…",
        );

        const assertCopyAllowed = context.experimental_assertCopyAllowed;

        if (includeLocalEdits !== undefined && !assertCopyAllowed)
          throw new Error(
            "Update the coordinator to authorize this temporary copy.",
          );

        const [destination] =
          includeLocalEdits === undefined
            ? []
            : await Promise.all([
                capabilities(context.host.id, "", context.signal),
                capabilities(sourceHostId, "", context.signal),
              ]);

        assertCopyAllowed?.();
        const target = context.host.id;

        const scope = JSON.stringify([
          context.project.id,
          sourceHostId,
          sourcePath,
          target,
          worktree.branch.kind,
          worktree.branch.kind === "named" ? worktree.branch.name : null,
          includeLocalEdits,
        ]);

        const saved = await retries.begin(threadId, scope);
        claimed = true;
        let snapshot: Retry["snapshot"];
        let resumeAt = 0;

        if (saved) {
          pinned = true;
          snapshotId = saved.snapshotId;
          snapshot = saved.snapshot;
          context.report.step(
            "Resuming the original snapshot at " +
              snapshot.commit.slice(0, 12) +
              ". Later edits stay on the source.",
          );
          resumeAt = await resumeOffset(saved, threadId, context.signal);
        } else {
          const local = context.inputs.localSource;
          let seedCommit: string | undefined;

          if (local && includeLocalEdits === false) {
            const base = await host.call(
              "checkPrerequisites",
              {
                sourcePath,
                branch: worktree.branch,
                includeLocalEdits: false,
                reportCommit: true,
              },
              {
                hostId: sourceHostId,
                signal: context.signal,
                timeoutMs: 15000,
              },
            );

            if (!base.ok)
              throw new Error(
                "The source no longer meets the copy requirements.",
              );

            if (base.commit) {
              assertCopyAllowed?.();

              const match = await host.call(
                "checkPrerequisites",
                {
                  sourcePath: local.path,
                  branch: { kind: "named", name: base.commit },
                  includeLocalEdits: false,
                  reportCommit: true,
                },
                {
                  hostId: context.host.id,
                  signal: context.signal,
                  timeoutMs: 15000,
                },
              );

              if (match.ok && match.commit === base.commit)
                seedCommit = base.commit;
            }

            assertCopyAllowed?.();
          }

          seed =
            local && seedCommit
              ? {
                  hostId: context.host.id,
                  sourcePath: local.path,
                  commit: seedCommit,
                }
              : undefined;

          if (seed)
            context.report.step(
              "Building an isolated copy from the verified commit on this machine.",
            );

          relayStarted = true;
          const expiresAt = Date.now() + RETENTION_MS;

          const capture = () =>
            host.call(
              "createSnapshot",
              {
                snapshotId,
                sourcePath: seed?.sourcePath ?? sourcePath,
                branch: seed
                  ? { kind: "named", name: seed.commit }
                  : worktree.branch,
                ...(includeLocalEdits === undefined
                  ? {}
                  : { includeLocalEdits }),
              },
              {
                hostId: seed?.hostId ?? sourceHostId,
                signal: context.signal,
                timeoutMs: SNAPSHOT_TIMEOUT_MS,
              },
            );

          snapshot = await capture().catch(async (error) => {
            if (
              context.signal.aborted ||
              !(await relievePressure(error, seed?.hostId ?? sourceHostId))
            )
              throw error;
            assertCopyAllowed?.();

            return capture();
          });

          if (includeLocalEdits !== undefined && !snapshot.workspace)
            throw new Error(
              "The origin did not confirm the requested workspace snapshot. Update Omnyo there.",
            );

          if (seed && snapshot.commit !== seed.commit)
            throw new Error("The worker returned the wrong commit.");

          // INVARIANT: Check live edits before sealing the snapshot, never against a moving branch after relay.
          assertCopyAllowed?.();

          if (
            (includeLocalEdits || seed) &&
            snapshot.workspace &&
            includeLocalEdits !== undefined
          )
            await host.call(
              "verifySnapshot",
              {
                sourcePath,
                branch: worktree.branch,
                commit: snapshot.commit,
                includeLocalEdits,
                workspace: snapshot.workspace,
              },
              {
                hostId: sourceHostId,
                signal: context.signal,
                timeoutMs: SNAPSHOT_TIMEOUT_MS,
              },
            );
          assertCopyAllowed?.();

          if (!seed) {
            await retries.save(threadId, {
              snapshotId,
              scope,
              source: sourceHostId,
              target,
              snapshot,
              expiresAt,
            });
            pinned = true;
          }
        }

        if (snapshot.workspace?.setup && !destination?.setupShell) {
          throw new Error(
            destination?.platform === "win32"
              ? "This project's setup hook needs Git Bash from Git for Windows on the destination."
              : "This project's setup hook needs Bash on the destination.",
          );
        }

        if (!seed)
          await relay({
            fromHostId: sourceHostId,
            toHostId: context.host.id,
            snapshotId,
            size: snapshot.size,
            resumeAt,
            signal: context.signal,
            ...(assertCopyAllowed ? { assertCopyAllowed } : {}),
          });
        assertCopyAllowed?.();

        const { path, verified } = await host.call(
          "materialize",
          {
            snapshotId,
            pathKey: context.pathKey,
            branch: context.suggestedBranchName,
            baseRef,
            baseCommit: snapshot.commit,
            ...(snapshot.workspace ? { workspace: snapshot.workspace } : {}),
            size: snapshot.size,
            sha256: snapshot.sha256,
          },
          {
            hostId: context.host.id,
            signal: context.signal,
            timeoutMs: SNAPSHOT_TIMEOUT_MS,
          },
        );

        builtPath = path;

        if (includeLocalEdits !== undefined && !verified)
          throw new Error(
            "The destination did not verify both Git trees. Update Omnyo there.",
          );
        assertCopyAllowed?.();

        const record: CopyRecord = {
          threadId: context.thread.id,
          sourceHostId,
          sourcePath,
          targetHostId: context.host.id,
          path,
          branch: context.suggestedBranchName,
          baseRef,
          baseCommit: snapshot.commit,
        };

        await refreshHostNames();
        await saveRecord(record);
        created = true;

        return {
          status: "created",
          path,
          ownsPath: true,
          mergeBaseBranch: baseRef,
          resource: record,
        };
      } catch (error) {
        if (builtPath !== null) {
          await discardUnusedCopy(
            context.thread.id,
            context.host.id,
            builtPath,
          );
        }

        if (context.signal.aborted) throw error;

        return {
          status: "failed",
          message: `Could not copy the project: ${errorMessage(error)}`,
        };
      } finally {
        if (claimed)
          await retries.finish(
            threadId,
            pinned && !created && !context.signal.aborted,
          );

        if (relayStarted && !pinned)
          await deleteRelays(
            seed ? [context.host.id] : [sourceHostId, context.host.id],
            snapshotId,
          );
      }
    },
    async remove(context) {
      const agent = agentWorkspaceSchema.safeParse(context.resource);

      if (agent.success) {
        const { targetHostId, pathKey, path, identity } = agent.data;

        if (
          context.hostId !== targetHostId ||
          context.path !== path ||
          context.pathKey !== pathKey
        )
          return {
            status: "failed",
            message:
              "The agent workspace no longer matches this cleanup request.",
          };

        try {
          await host.call(
            "removeAgentWorkspace",
            { pathKey, path, identity },
            { hostId: targetHostId, signal: context.signal },
          );

          return { status: "removed" };
        } catch (error) {
          if (context.signal.aborted) throw error;

          return {
            status: "failed",
            message: `Kept the agent workspace: ${errorMessage(error)}`,
          };
        }
      }

      const parsed = copyRecordSchema.safeParse(context.resource);

      if (!parsed.success && context.resource !== null) {
        return {
          status: "failed",
          message:
            "Kept the temporary copy because its saved details could not be read.",
        };
      }

      if (!parsed.success) {
        return context.path === null
          ? { status: "removed" }
          : {
              status: "failed",
              message:
                "Kept the temporary copy because its owner and copy-back status could not be verified.",
            };
      }

      const resource = parsed.data;

      return serialized(resource.threadId, () =>
        removeTrackedCopy(resource, context.signal),
      );
    },
  });

  async function removeTrackedCopy(
    resource: CopyRecord,
    signal: AbortSignal,
  ): Promise<PluginEnvironmentProviderRemoveResult> {
    const record = (await readRecord(resource.threadId)) ?? resource;

    if (
      record.path !== resource.path ||
      record.targetHostId !== resource.targetHostId ||
      record.sourceHostId !== resource.sourceHostId ||
      record.sourcePath !== resource.sourcePath
    ) {
      return {
        status: "failed",
        message:
          "The active copy no longer matches this cleanup request. Kept both for recovery.",
      };
    }

    try {
      const { exists } = await host.call(
        "inspectCopy",
        { path: record.path },
        { hostId: record.targetHostId, signal },
      );

      await Promise.all([
        capabilities(record.sourceHostId, "", signal),
        ...(exists ? [capabilities(record.targetHostId, "", signal)] : []),
      ]);

      if (record.originCheckout !== undefined) {
        const sessions = await stepTerminals(record, record.originCheckout);

        if (exists) await recoverPreviousStep(record);

        await closeTerminals(record, sessions);
      }

      let confirmation: CopyBackResult | undefined;

      if (exists) {
        const result = await copyBackNow(record, { recordUnsaved: true });

        await confirmOnOrigin(record, result.refs, signal);
        confirmation = result;
      }

      await removeOriginCheckout(record, signal);

      if (confirmation !== undefined) {
        await host.call(
          "removeCopy",
          {
            path: record.path,
            confirmed: {
              baseRef: record.baseRef,
              baseCommit: record.baseCommit,
              refs: confirmation.refs,
              unsaved: confirmation.unsaved,
            },
          },
          {
            hostId: record.targetHostId,
            signal,
            timeoutMs: REMOVE_TIMEOUT_MS,
          },
        );
      } else if (record.removalConfirmedAt === undefined) {
        api.log.warn(
          `The temporary copy of ${record.threadId} was already gone; its last synced work is under refs/omnyo/temporary-copy/${record.threadId}/ in ${record.sourcePath}.`,
        );
      }

      await dropRecord(record.threadId);

      return { status: "removed" };
    } catch (error) {
      if (signal.aborted) throw error;

      return {
        status: "failed",
        message: `Kept the temporary copy until its work is safe: ${errorMessage(error)}`,
      };
    }
  }

  for (const event of ["thread.idle", "thread.failed"] as const) {
    api.events.on(event, async ({ thread }) => {
      await copyBackQuietly(thread.id);
    });
  }

  await refreshHostNames();

  for (const key of await api.storage.kv.list(COPY_KEY_PREFIX)) {
    const record = await readRecord(key.slice(COPY_KEY_PREFIX.length));

    if (record !== null) records.set(record.threadId, record);
  }

  api.agents.contributeInstructions(({ threadId }) => {
    const record = records.get(threadId);

    return record === undefined
      ? null
      : copyInstructions(
          hostNames.get(record.targetHostId) ?? "this machine",
          hostNames.get(record.sourceHostId) ?? "the original machine",
          record.path,
        );
  });

  api.background.service("copy-back-at-start", {
    async start(signal) {
      for (const key of await api.storage.kv.list(COPY_KEY_PREFIX)) {
        if (signal.aborted) return;
        await copyBackQuietly(key.slice(COPY_KEY_PREFIX.length));
      }
    },
  });

  api.cli.register({
    ...defineCli({
      name: "temporary-copy",
      summary:
        "Work from a temporary copy with its original machine: sync commits, run steps there",
      description:
        "A chat moved to a free machine without the project runs in a temporary copy. Its commits return to the original checkout after every turn and before the copy is deleted; sync does it now. run runs a command on the original machine, such as an Xcode build, git push or a release, and brings back the commits it made; pull brings back commits from a detached run.",
      commands: {
        refresh: cliCommand({
          summary:
            "Discard a failed startup snapshot so Continue captures the latest files",
          positionals: [
            {
              name: "thread-id",
              description: "The failed chat",
              required: true,
            },
          ],
          options: {},
          async run(input, ctx) {
            const threadId = input.positionals["thread-id"];

            if (
              ctx.experimental_copyHandoff ||
              ctx.experimental_callerUser?.role !== "owner"
            )
              throw new PluginCliError(
                "Only the owner can refresh a failed snapshot.",
                { code: "owner_only" },
              );
            const thread = await api.sdk.threads.get({ threadId });

            if (thread.status !== "error" || !(await retries.discard(threadId)))
              throw new PluginCliError(
                "Only a paused, failed chat can refresh its snapshot.",
                { code: "busy" },
              );

            return {
              exitCode: 0,
              stdout: "Continue the chat to capture the latest workspace.",
            };
          },
        }),
        sync: cliCommand({
          summary: "Copy this chat's commits back to its original checkout now",
          positionals: [
            {
              name: "thread-id",
              description:
                'The chat running in a temporary copy, for example "$OMNYO_THREAD_ID"',
              required: true,
            },
          ],
          options: {
            "expect-commit": {
              type: "string",
              description:
                "Verify this full branch tip or HEAD commit ID on the original machine",
            },
            json: JSON_OPTION,
          },
          async run(input, ctx) {
            const threadId = input.positionals["thread-id"];
            const handoff = ctx.experimental_copyHandoff;

            const expectedCommit = input.options["expect-commit"];

            if (
              expectedCommit !== undefined &&
              !shaSchema.safeParse(expectedCommit).success
            )
              throw new PluginCliError(
                "Provide the full commit ID from git rev-parse HEAD.",
                { code: "invalid_commit" },
              );

            const { record, result } = await serialized(threadId, async () => {
              const current = await stepRecord(threadId, ctx);

              const result = await copyBackNow(
                current,
                { recordUnsaved: false, expectedCommit },
                handoff,
              );

              handoff?.assertAllowed(current);

              if (expectedCommit !== undefined) {
                await confirmOnOrigin(current, result.refs);
                handoff?.assertAllowed(current);
              }

              return { record: current, result };
            });

            const verifiedRef = result.sideRefs.find(
              (ref) => ref.sha === expectedCommit,
            );

            if (expectedCommit !== undefined && !verifiedRef)
              throw new PluginCliError(
                "The original machine did not report a ref for the requested commit.",
                { code: "missing_ref" },
              );

            const unchanged = result.refs.every(
              (ref) => ref.sha === record.baseCommit,
            );

            const branchTip = result.refs.find(
              (ref) => ref.name === `refs/heads/${record.branch}`,
            )?.sha;

            let summary = `Copied refs to refs/omnyo/temporary-copy/${threadId}/ in ${record.sourcePath}. Check --json for individual commit IDs.`;

            if (verifiedRef)
              summary = `Verified ${verifiedRef.sha} at ${verifiedRef.name} in ${record.sourcePath} on the original machine.`;
            else if (unchanged)
              summary = `No new commits in ${record.path}. The temporary copy is still at ${record.baseCommit}. Only commits in this repository can return.`;
            else if (result.branchUpdated && branchTip !== record.baseCommit)
              summary = `Copied to ${record.branch} in ${record.sourcePath} on the original machine.`;

            return {
              exitCode: 0,
              stdout: input.options.json
                ? JSON.stringify({
                    sourceHostId: record.sourceHostId,
                    sourcePath: record.sourcePath,
                    branch: record.branch,
                    branchUpdated: result.branchUpdated,
                    sideRefs: result.sideRefs,
                    unchanged,
                    verifiedRef,
                  })
                : summary,
            };
          },
        }),
        run: cliCommand({
          summary:
            "Run a command on the original machine in a checkout of this chat's branch",
          description:
            "Sends this chat's commits and uncommitted changes to the original machine, runs the command there in a checkout of the chat's branch, prints its output and brings back commits it made. Use it for Xcode builds, simulators, git push and releases.",
          positionals: [
            {
              name: "thread-id",
              description:
                'The chat running in a temporary copy, for example "$OMNYO_THREAD_ID"',
              required: true,
            },
          ],
          passthrough: true,
          options: {
            detach: {
              type: "boolean",
              description:
                "Start the command and return its terminal id without waiting",
            },
            json: JSON_OPTION,
          },
          async run(input, ctx) {
            const threadId = input.positionals["thread-id"];
            const handoff = ctx.experimental_copyHandoff;
            const command = shellCommand(input.passthrough);

            if (command.trim() === "") {
              throw new PluginCliError(
                'Give the command after --, for example: omnyo temporary-copy run "$OMNYO_THREAD_ID" -- xcodebuild -version',
                { code: "no_command" },
              );
            }

            return serialized(threadId, async () => {
              const record = await stepRecord(threadId, ctx);
              const origin = await capabilities(record.sourceHostId, command);
              await capabilities(record.targetHostId);

              if (!origin.setupShell) {
                throw new Error(
                  "The original machine needs Bash to run this step. On Windows, install Git for Windows.",
                );
              }

              handoff?.assertAllowed(record);
              const prepared = await prepareRun(record, handoff);
              const originName = machineName(prepared.record.sourceHostId);

              const before =
                prepared.earlier === null
                  ? null
                  : describeEarlier(prepared.earlier, originName);

              const step = originCommand(threadId, command);

              const start =
                origin.platform === "win32"
                  ? {
                      mode: "argv" as const,
                      argv: [origin.setupShell, "-c", step],
                    }
                  : { mode: "command" as const, command: step };

              const check = () => handoff?.assertAllowed(prepared.record);

              check();

              const terminal = handoff
                ? await handoff.launch(prepared.record, start)
                : await api.sdk.terminals.create({
                    cols: 160,
                    rows: 48,
                    title: `Step for ${threadId}`,
                    scope: {
                      kind: "host_path",
                      hostId: prepared.record.sourceHostId,
                      cwd: prepared.path,
                    },
                    start,
                  });

              await saveRecord({
                ...prepared.record,
                originTerminalId: terminal.id,
              });
              // SAFETY: Keep a launched step recoverable even if access was revoked during launch.
              check();

              const lines = (parts: ReadonlyArray<string | null>) =>
                parts.filter((line) => line !== null && line !== "").join("\n");

              const follow = `Follow it with \`omnyo terminal output ${terminal.id}\`, then run \`omnyo temporary-copy pull ${threadId}\`.`;

              if (input.options.detach) {
                return {
                  exitCode: 0,
                  stdout: input.options.json
                    ? JSON.stringify({
                        terminalId: terminal.id,
                        path: prepared.path,
                        earlier: prepared.earlier,
                      })
                    : lines([
                        before,
                        `Started on ${originName} in ${prepared.path} as terminal ${terminal.id}. ${follow}`,
                      ]),
                };
              }

              const followed = await followTerminal(terminal.id, check);

              if (!followed.finished) {
                return {
                  exitCode: 1,
                  stdout: input.options.json
                    ? JSON.stringify({
                        finished: false,
                        terminalId: terminal.id,
                        path: prepared.path,
                        output: followed.output,
                        truncated: followed.truncated,
                        earlier: prepared.earlier,
                      })
                    : lines([
                        before,
                        followed.output,
                        `The command has not finished on ${originName}; it runs as terminal ${terminal.id}. ${follow}`,
                      ]),
                };
              }

              let pulled = NOTHING_PULLED;
              let pullError: string | null = null;

              await saveRecord(prepared.record);

              try {
                pulled = await pullNow(prepared.record, handoff);
              } catch (error) {
                pullError = errorMessage(error);
              }

              check();

              const exitCode = followed.exitCode ?? 1;

              return {
                exitCode,
                stdout: input.options.json
                  ? JSON.stringify({
                      exitCode,
                      path: prepared.path,
                      output: followed.output,
                      truncated: followed.truncated,
                      earlier: prepared.earlier,
                      pullError,
                      ...pulled,
                    })
                  : lines([
                      before,
                      followed.output,
                      followed.truncated
                        ? "(Output shortened to its last 200 KiB.)"
                        : null,
                      `Ran on ${originName} in ${prepared.path}: exit ${exitCode}.`,
                      pullError === null
                        ? describePull(pulled, originName)
                        : `Could not bring back the commits it made: ${pullError}`,
                    ]),
              };
            });
          },
        }),
        pull: cliCommand({
          summary:
            "Bring back commits a detached run made on the original machine",
          positionals: [
            {
              name: "thread-id",
              description:
                'The chat running in a temporary copy, for example "$OMNYO_THREAD_ID"',
              required: true,
            },
          ],
          options: { json: JSON_OPTION },
          async run(input, ctx) {
            const threadId = input.positionals["thread-id"];
            const handoff = ctx.experimental_copyHandoff;

            const { record, result } = await serialized(threadId, async () => {
              const current = await stepRecord(threadId, ctx);

              if (current.originCheckout !== undefined) {
                await capabilities(current.sourceHostId);
                handoff?.assertAllowed(current);
                await stepTerminals(current, current.originCheckout);
              }

              try {
                const result = await pullNow(current, handoff);
                handoff?.assertAllowed(current);

                return { record: current, result };
              } catch (error) {
                throw new PluginCliError(
                  `Could not bring back the commits: ${errorMessage(error)}`,
                  { code: "pull_failed" },
                );
              }
            });

            return {
              exitCode: 0,
              stdout: input.options.json
                ? JSON.stringify(result)
                : (describePull(result, machineName(record.sourceHostId)) ??
                  "Nothing new to bring back."),
            };
          },
        }),
        return: cliCommand({
          summary: "Return this temporary-copy chat to its original machine",
          description:
            "Moves this chat back to its original checkout on the origin machine. If a turn is running, schedules the return as soon as the turn finishes. Optionally queues a follow-up prompt to run automatically on the original machine.",
          positionals: [
            {
              name: "thread-id",
              description:
                'The chat running in a temporary copy, for example "$OMNYO_THREAD_ID"',
              required: true,
            },
          ],
          options: {
            continue: {
              type: "string",
              description:
                "Optional prompt to run automatically on the original machine after returning",
            },
            json: JSON_OPTION,
          },
          async run(input, ctx) {
            const threadId = input.positionals["thread-id"];
            const returnCopy = ctx.experimental_returnTemporaryCopy;

            if (!returnCopy) {
              throw new PluginCliError(
                "This Omnyo coordinator does not support returning temporary copies yet.",
                { code: "unsupported" },
              );
            }

            if (
              ctx.experimental_callerUser?.role !== "owner" ||
              (ctx.threadId !== undefined && ctx.threadId !== threadId)
            ) {
              throw new PluginCliError(
                "Only the owner or this temporary-copy chat can return it.",
                { code: "forbidden" },
              );
            }

            const continuePrompt = input.options.continue;

            const result = await returnCopy({
              threadId,
              ...(continuePrompt === undefined ? {} : { continuePrompt }),
            });

            return {
              exitCode: 0,
              stdout: input.options.json
                ? JSON.stringify(result)
                : result.status === "returned"
                  ? `Returned to ${result.originHostName}.`
                  : `Scheduled return to ${result.originHostName} as soon as this turn finishes. End your turn now.`,
            };
          },
        }),
      },
    }),
    experimental_supportsCopyHandoff: true,
  });
}
