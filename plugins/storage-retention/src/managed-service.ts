import { createHash } from "node:crypto";
import {
  canPurge,
  canReviewRecovery,
  needsRecovery,
  pendingRecovery,
} from "./managed-recovery-preview.js";
import {
  assessRecovery,
  completeProof,
  type RecoveryFacts,
} from "./managed-assessment.js";
import type { PluginAgentToolContext, PluginApi } from "@omnyo/plugin-sdk";
import { z } from "zod";
import {
  defaultManagedPolicy,
  allocationBudgetBytes,
  budgetedQuarantine,
  countedQuarantine,
  missingQuarantine,
  MANAGED_HOLDING_MS,
  managedAdminRequestSchema,
  managedHostContract,
  managedOwnerRequestSchema,
  managedCloseoutSchema,
  managedProducerProofSchema,
  continuitySchema,
  investigationSchema,
  type ManagedInvestigation,
  type ManagedEvidence,
  type ManagedAdminRequest,
  budgetScopeFields,
  managedPolicySchema,
  managedHoldSchema,
  managedFailureSchema,
  type ManagedAllocation,
  type ManagedPolicy,
  type ManagedPolicyDraft,
  type RevocationCause,
  type ManagedState,
} from "./managed-contract.js";

const POLICY_KEY = "managed-cleanup.policy.v1";

const ENDS_KEY = "managed-cleanup.authoritative-ends.v1";

const HOSTS_KEY = "managed-cleanup.hosts.v1";

const UNARCHIVE_ACKS_KEY = "managed-cleanup.unarchive-acks.v1";

const CURSOR_KEY = "managed-cleanup.reconcile-cursor.v1";

const INVESTIGATIONS_KEY = "managed-cleanup.investigations.v1";

const cacheSchema = z.object({
  cursor: z.string().nullable(),
  entries: z.array(
    z.object({ key: z.string(), investigation: investigationSchema }),
  ),
});

function investigationKey(item: ManagedAllocation) {
  return digest([
    ownerBinding(item),
    item.createdAt,
    item.phase,
    exact(item),
    item.grant,
    item.reviewedAt,
    item.revocation,
    item.consumers,
  ]);
}

const OBSERVATIONS_KEY = "managed-cleanup.observations.v1";

const PARTICIPANTS_KEY = "managed-cleanup.participants.v1";

const CONSUMED_END_KEY = "managed-cleanup.consumed-owner-end.v1:";

const OWNER_END_INTENT_KEY = "managed-cleanup.owner-end-intent.v1:";

const PRODUCER_INTENT_KEY = "managed-cleanup.producer-intent.v1:";

const producerIntentSchema = z
  .object({
    producer: managedProducerProofSchema,
    continuity: continuitySchema.optional(),
    epoch: z.string().regex(/^[0-9a-f]{64}$/),
    snapshotDigest: z.string().regex(/^[0-9a-f]{64}$/),
    reason: z.string().min(1).max(1000),
    closeout: managedCloseoutSchema,
  })
  .strict();

type ProducerIntent = z.infer<typeof producerIntentSchema>;

const LIMIT = 100;

const RECONCILE_MS = 30_000;

const START_WINDOW_MS = RECONCILE_MS - 5_000;

const RETRIES_KEY = "managed-cleanup.scan-retries.v1";

const RETRY_MINUTES = [15, 60, 360] as const;

const LARGE_TREE_ENTRIES = 7_500;

const retriesSchema = z.record(
  z.string(),
  z.object({
    revision: z.number().int().positive(),
    generation: z.string(),
    step: z
      .number()
      .int()
      .min(0)
      .max(RETRY_MINUTES.length - 1),
    until: z.number().int().nonnegative(),
  }),
);

type ReconcileScope =
  | { kind: "scheduled"; hostId?: string }
  | { kind: "participant" | "idle"; threadId: string };

type ScanPass =
  | { kind: "schedule"; deferred: Set<string> }
  | { kind: "large"; keys: Set<string> };

function inScope(item: ManagedAllocation, scope: ReconcileScope) {
  switch (scope.kind) {
    case "scheduled":
      return scope.hostId === undefined || item.hostId === scope.hostId;
    case "participant":
      return (
        item.ownerThreadId === scope.threadId ||
        item.consumers.some(
          (c) => c.threadId === scope.threadId && c.releasedAt === null,
        )
      );
    case "idle":
      return (
        item.ownerThreadId === scope.threadId &&
        item.grant?.kind === "native-release" &&
        (item.phase === "proposed" || item.phase === "approved")
      );
  }
}

function generation(proof?: EndProof) {
  return JSON.stringify([
    proof?.kind,
    proof?.endAt,
    proof?.lastUnarchiveSequence,
    proof?.unarchiveRevision,
  ]);
}

const endsSchema = z.record(
  z.string(),
  z
    .object({
      kind: z.enum(["archived", "deleted", "unarchived"]),
      at: z.number(),
      settled: z.boolean(),
      sequence: z.number().int().nonnegative(),
      endAt: z.number().nonnegative().nullable().optional(),
      lastUnarchiveSequence: z.number().int().nonnegative().optional(),
      unarchiveRevision: z.number().int().nonnegative().optional(),
    })
    .strict(),
);

const endTokenSchema = z
  .object({
    kind: z.enum(["archived", "deleted"]),
    at: z.number().nonnegative(),
    unarchiveSequence: z.number().int().nonnegative(),
  })
  .strict();

const ownerEndIntentSchema = z
  .object({
    token: endTokenSchema,
    replacesProducer: z.string().optional(),
    ownerBinding: z.string(),
    revision: z.number().int().positive(),
    snapshotDigest: z.string(),
  })
  .strict();

type OwnerEndIntent = z.infer<typeof ownerEndIntentSchema>;

type EndProof = z.infer<typeof endsSchema>[string];

type EndToken = z.infer<typeof endTokenSchema>;

const observationsSchema = z
  .object({
    holds: z
      .array(
        z
          .object({
            hostId: z.string(),
            id: z.string(),
            revision: z.number(),
            snapshotDigest: z.string().nullable(),
            hold: managedHoldSchema,
          })
          .strict(),
      )
      .max(1000),
    failures: z.array(managedFailureSchema).max(1000),
  })
  .strict();

function packObservations(
  holds: z.infer<typeof observationsSchema>["holds"],
  failures: ManagedState["failures"],
) {
  const receipt: z.infer<typeof observationsSchema> = {
    holds: [],
    failures: [],
  };

  let remaining = 256 * 1024 - Buffer.byteLength(JSON.stringify(receipt));

  function retain<T>(entries: T[], target: T[]) {
    for (let i = entries.length - 1; i >= 0 && target.length < 1000; i--) {
      const row = entries[i]!;

      const size =
        Buffer.byteLength(JSON.stringify(row)) + (target.length ? 1 : 0);

      if (size > remaining) continue;
      remaining -= size;
      target.push(row);
    }

    target.reverse();
  }

  retain(
    failures.map((failure) => ({
      ...failure,
      message: failure.message.slice(0, 1000),
    })),
    receipt.failures,
  );
  retain(
    holds.sort((a, b) => a.hold.at - b.hold.at),
    receipt.holds,
  );

  return receipt;
}

type Thread = Awaited<ReturnType<PluginApi["sdk"]["threads"]["get"]>>;

type Work = Awaited<
  ReturnType<PluginApi["sdk"]["threads"]["experimental_work"]>
>;

type Exact = Pick<ManagedAllocation, "id" | "revision"> & {
  snapshotDigest: string | null;
};

function exact(item: ManagedAllocation): Exact {
  return {
    id: item.id,
    revision: item.revision,
    snapshotDigest: item.snapshot?.digest ?? null,
  };
}

function digest(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function ownerBinding(item: ManagedAllocation) {
  return digest([item.hostId, item.projectId, item.ownerThreadId, item.id]);
}

function isOwner(item: ManagedAllocation, thread: Thread) {
  return (
    thread.id === item.ownerThreadId &&
    thread.projectId === item.projectId &&
    "host" in thread &&
    thread.host?.id === item.hostId
  );
}

function hasRetainedOutputs(item: ManagedAllocation) {
  return Boolean(
    item.storage?.expectedOutputs?.length ||
    item.closeout?.retainedOutputs.length ||
    item.outputVerification?.outputs.length,
  );
}

function producerBinding(
  item: ManagedAllocation,
  revision: number,
  epoch: string,
  sequence: number,
  decision: Pick<ManagedAllocation, "reason" | "closeout">,
) {
  return digest([
    ownerBinding(item),
    item.createdAt,
    revision,
    epoch,
    sequence,
    decision.reason,
    decision.closeout,
  ]);
}

function producerReleaseApplied(
  item: ManagedAllocation,
  intent: ProducerIntent,
) {
  return (
    item.revision > intent.producer.revision &&
    item.grant?.kind === "native-release" &&
    item.grant.producer?.binding === intent.producer.binding &&
    item.grant.producer.revision === intent.producer.revision &&
    item.reason === intent.reason &&
    digest(item.closeout) === digest(intent.closeout)
  );
}

function sameEnd(left: EndToken, right: EndToken) {
  return (
    left.kind === right.kind &&
    left.at === right.at &&
    left.unarchiveSequence === right.unarchiveSequence
  );
}

function matchesOwnerEndIntent(
  item: ManagedAllocation,
  intent: OwnerEndIntent,
) {
  return (
    ownerBinding(item) === intent.ownerBinding &&
    item.snapshot?.digest === intent.snapshotDigest &&
    item.disposition === "disposable-when-owner-ends"
  );
}

function ownerEndApplied(item: ManagedAllocation, intent: OwnerEndIntent) {
  return (
    matchesOwnerEndIntent(item, intent) &&
    item.revision === intent.revision + 1 &&
    item.grant?.kind === "owner-ended" &&
    item.reviewedAt === null &&
    (item.phase === "proposed" || item.phase === "quarantined")
  );
}

function archiveChanged(proof: EndProof | undefined, at: number | null) {
  return (
    proof?.kind === "archived" &&
    proof.endAt != null &&
    at !== null &&
    proof.endAt !== at
  );
}

function unarchiveSequence(proof: EndProof | undefined) {
  return proof?.lastUnarchiveSequence ?? proof?.sequence ?? 0;
}

function newerEnd(next: EndToken, previous: EndToken) {
  if (next.unarchiveSequence !== previous.unarchiveSequence)
    return next.unarchiveSequence > previous.unarchiveSequence;

  if (next.at !== previous.at) return next.at > previous.at;

  return next.kind === "deleted" && previous.kind === "archived";
}

function currentEnd(
  thread: Thread,
  proof: EndProof | undefined,
): EndToken | null {
  if (thread.deletedAt !== null)
    return {
      kind: "deleted",
      at: thread.deletedAt,
      unarchiveSequence: unarchiveSequence(proof),
    };

  if (thread.archivedAt !== null)
    return {
      kind: "archived",
      at: thread.archivedAt,
      unarchiveSequence: unarchiveSequence(proof),
    };

  return null;
}

function workHold(thread: Thread, work: Work | null) {
  if (thread.pinnedAt !== null) return "The chat is pinned.";

  if (thread.shelvedAt !== null) return "The chat is on the owner's Shelf.";

  if (
    thread.status !== "idle" &&
    thread.archivedAt === null &&
    thread.deletedAt === null
  )
    return "The chat is not idle or authoritatively ended.";

  if (thread.queuedMessageCount !== 0) return "The chat has queued messages.";

  if (thread.activeBackgroundAgentCount !== 0)
    return "The chat has background agents.";

  if (work === null || work.primary.reason.code === "unverified-work")
    return "The chat's current work is unknown.";

  if (work.primary.label === "blocked")
    return "The chat has an unresolved blocker.";

  if (work.activity.length > 0) return "The chat has active work or producers.";

  if (work.requiredInput.length > 0 || work.optionalInput.length > 0)
    return "The chat has pending input.";

  if (work.waits.length > 0 || work.postponement !== null)
    return "The chat has a wait or dependency.";

  if (work.failures.length > 0) return "The chat's work needs recovery.";

  return null;
}

class ParticipantChanged extends Error {
  constructor() {
    super(
      "Managed cleanup was cancelled because a participating chat changed.",
    );
  }
}

class OwnerDecisionFailure extends Error {
  constructor(
    readonly operation: "owner-ended" | "owner-unarchived",
    cause: unknown,
  ) {
    super("The host could not confirm the owner decision.", { cause });
  }
}

function failureCode(error: unknown) {
  if (error instanceof z.ZodError) return "invalid-record";

  if (error instanceof Error) {
    if (
      error.message.includes(
        "The complete allocation list exceeded its metadata bound",
      )
    )
      return "inventory-metadata-bound";

    if (
      error.message.includes(
        "The complete allocation list exceeded its response bound",
      )
    )
      return "inventory-response-bound";
  }

  if (error instanceof Error && error.name === "AbortError") return "cancelled";

  if (error instanceof Error && error.name === "TimeoutError") return "timeout";

  if (
    error &&
    typeof error === "object" &&
    "code" in error &&
    typeof error.code === "string" &&
    [
      "ENOENT",
      "EIO",
      "EACCES",
      "EPERM",
      "ENOSPC",
      "ETIMEDOUT",
      "ECONNRESET",
      "EBUSY",
      "SQLITE_BUSY",
    ].includes(error.code)
  )
    return error.code;

  return "unknown";
}

function allocationKey(item: Pick<ManagedAllocation, "hostId" | "id">) {
  return `${item.hostId}/${item.id}`;
}

function reservedBytes(item: ManagedAllocation) {
  if (missingQuarantine(item)) return 0;

  switch (item.phase) {
    case "quarantined":
      return budgetedQuarantine(item) ? allocationBudgetBytes(item) : 0;
    case "quarantine-intent":
    case "restore-intent":
    case "purge-intent":
      return allocationBudgetBytes(item);
    default:
      return 0;
  }
}

function quarantineCapacity(
  policy: ManagedPolicy,
  inventory: ManagedAllocation[],
) {
  const used = new Map<string, number>();

  const scope = (item: ManagedAllocation) =>
    policy.budgetScope === "shared" ? "shared" : item.hostId;

  function account(item: ManagedAllocation, previous?: ManagedAllocation) {
    const key = scope(item);
    used.set(
      key,
      (used.get(key) ?? 0) +
        reservedBytes(item) -
        (previous ? reservedBytes(previous) : 0),
    );
  }

  for (const entry of inventory) account(entry);

  function available(item: ManagedAllocation) {
    return policy.quarantineBudgetBytes - (used.get(scope(item)) ?? 0);
  }

  function fits(item: ManagedAllocation) {
    return (
      item.snapshot !== null && allocationBudgetBytes(item) <= available(item)
    );
  }

  function block(item: ManagedAllocation) {
    if (!item.snapshot)
      return held(item, "Quarantine requires a verified allocation snapshot.");
    const remaining = Math.max(0, available(item));
    const needed = allocationBudgetBytes(item);

    const reason =
      needed > policy.quarantineBudgetBytes
        ? "This allocation exceeds the entire limit. Review the quarantine budget."
        : "Admission will retry after capacity becomes available.";

    return held(
      item,
      `The managed quarantine budget is full. This allocation needs ${needed} bytes with ${remaining} bytes available. ${reason} The seven-day recovery period is unchanged.`,
    );
  }

  return { account, fits, block };
}

function held(item: ManagedAllocation, message: string): ManagedAllocation {
  return {
    ...item,
    hold: { code: "coordinator-hold", message, at: Date.now() },
  };
}

function inventoryHold(
  item: ManagedAllocation,
  failures: ManagedState["failures"],
) {
  return held(
    item,
    `The quarantine budget cannot be confirmed. Host inventory: ${failures.map((failure) => `${failure.hostId} (${failure.message})`).join(", ")}. Reconnect or restore inventory access; the same approval will be checked again.`,
  );
}

const participationError =
  "This chat does not own or consume the allocation, or the ID is unavailable. Check this chat's list once and verify the allocation ID. If it is absent, leave it untouched.";

export function createManagedService(
  api: PluginApi,
  now: () => number = Date.now,
) {
  const worker = api.hosts.experimental_client({
    contract: managedHostContract,
  });

  const disposal = new AbortController();
  let disposed = false;
  let queue: Promise<unknown> = Promise.resolve();
  let pendingState: Promise<ManagedState> | null = null;
  const pendingUnarchives = new Map<string, number>();
  const pendingOwnerDecisions = new Map<string, number>();
  const wakeOnIdle = new Set<string>();

  const freshNativeGrants = new Map<
    string,
    { ownerThreadId: string; kind: "native-release"; at: number }
  >();

  const transitions = new Set<{
    id: string;
    ownerThreadId: string;
    threadIds: Set<string>;
    controller: AbortController;
  }>();

  api.onDispose(() => {
    disposed = true;
    disposal.abort();
  });

  function operationSignal(signal?: AbortSignal) {
    return signal === undefined
      ? disposal.signal
      : AbortSignal.any([signal, disposal.signal]);
  }

  const LARGE_TREE_RPC_TIMEOUT_MS = 5 * 60_000;

  const monitorUnavailable =
    "Waiting for managed cleanup to monitor participating chats.";

  let participantWatch: AbortSignal | undefined;

  function startParticipantMonitor(signal: AbortSignal) {
    active(signal);

    if (participantWatch && !participantWatch.aborted) return;

    const unsubscribe = api.sdk.subscribe({
      event: "thread:changed",
      callback: (event) => {
        if (event.id !== undefined) invalidate(event.id);
      },
    });

    participantWatch = operationSignal(signal);
    participantWatch.addEventListener("abort", unsubscribe, { once: true });
  }

  function invalidate(threadId: string, allocationId?: string) {
    for (const transition of transitions)
      if (
        allocationId === undefined
          ? transition.threadIds.has(threadId)
          : transition.id === allocationId &&
            transition.ownerThreadId === threadId
      )
        transition.controller.abort(new ParticipantChanged());
  }

  function forgetFreshNative(ownerThreadId: string, id?: string) {
    for (const [allocationId, grant] of freshNativeGrants)
      if (
        grant.ownerThreadId === ownerThreadId &&
        (id === undefined || allocationId === id)
      )
        freshNativeGrants.delete(allocationId);
  }

  function pending(map: Map<string, number>, key: string) {
    map.set(key, (map.get(key) ?? 0) + 1);

    return () => {
      const count = map.get(key) ?? 0;

      if (count <= 1) map.delete(key);
      else map.set(key, count - 1);
    };
  }

  function active(signal?: AbortSignal) {
    signal?.throwIfAborted();

    if (disposed) throw new Error("Storage & retention plugin is disabled.");
  }

  function serial<T>(run: () => Promise<T>): Promise<T> {
    const result = queue.then(run);
    queue = result.catch(() => undefined);

    return result;
  }

  async function policy(): Promise<ManagedPolicy> {
    const stored = await api.storage.kv.get(POLICY_KEY);

    if (stored == null) return { ...defaultManagedPolicy };

    const parsed = managedPolicySchema.parse(stored);

    return {
      ...parsed,
      budgetScope: parsed.budgetScope ?? defaultManagedPolicy.budgetScope,
    };
  }

  async function ends() {
    return endsSchema.parse((await api.storage.kv.get(ENDS_KEY)) ?? {});
  }

  async function observeOwner(
    thread: Thread,
    settled: boolean,
    revision = thread.work?.unarchiveRevision,
  ) {
    const stored = await ends();
    const previous = stored[thread.id];
    const end = currentEnd(thread, previous);

    if (
      revision !== undefined &&
      previous?.unarchiveRevision !== undefined &&
      revision < previous.unarchiveRevision
    )
      return previous;

    const changed =
      revision !== undefined && previous?.unarchiveRevision !== revision;

    const reopened = changed && previous?.unarchiveRevision !== undefined;

    if (
      end === null &&
      !changed &&
      (previous === undefined || previous.kind === "unarchived")
    )
      return previous;

    if (
      end !== null &&
      !changed &&
      previous?.kind === end.kind &&
      previous.endAt === end.at &&
      previous.settled === settled &&
      previous.lastUnarchiveSequence !== undefined
    )
      return previous;
    const sequence = (previous?.sequence ?? 0) + 1;

    if (end === null) forgetFreshNative(thread.id);

    const observed: EndProof = {
      kind: end?.kind ?? "unarchived",
      at: now(),
      settled,
      sequence,
      endAt: end?.at ?? null,
      lastUnarchiveSequence:
        reopened ||
        (end === null &&
          previous !== undefined &&
          previous.kind !== "unarchived") ||
        (end?.kind === "archived" && archiveChanged(previous, end.at))
          ? sequence
          : unarchiveSequence(previous),
    };

    const knownRevision = revision ?? previous?.unarchiveRevision;

    if (knownRevision !== undefined) observed.unarchiveRevision = knownRevision;
    stored[thread.id] = observed;
    await api.storage.kv.set(ENDS_KEY, stored);

    return observed;
  }

  async function observations() {
    return observationsSchema.parse(
      (await api.storage.kv.get(OBSERVATIONS_KEY)) ?? {
        holds: [],
        failures: [],
      },
    );
  }

  async function investigations() {
    const saved = cacheSchema.safeParse(
      await api.storage.kv.get(INVESTIGATIONS_KEY),
    );

    return saved.success ? saved.data : { cursor: null, entries: [] };
  }

  async function rememberOutcome(
    state: ManagedState,
    replaceFailures = false,
  ): Promise<ManagedState> {
    const previous = await observations();

    const holds = new Map(
      previous.holds.map((item) => [`${item.hostId}/${item.id}`, item]),
    );

    for (const item of state.allocations) {
      const key = `${item.hostId}/${item.id}`;
      holds.delete(key);

      if (item.hold?.code === "coordinator-hold" && item.phase !== "removed")
        holds.set(key, {
          hostId: item.hostId,
          ...exact(item),
          hold: item.hold,
        });
    }

    const failures = replaceFailures ? state.failures : previous.failures;
    const receipt = packObservations([...holds.values()], failures);

    if (
      receipt.holds.length < holds.size ||
      receipt.failures.length < failures.length
    )
      api.log.warn(
        `Managed observation limit omitted ${holds.size - receipt.holds.length} holds and ${failures.length - receipt.failures.length} failure details. Cleanup permissions are unchanged.`,
      );

    await api.storage.kv.set(OBSERVATIONS_KEY, receipt);

    return state;
  }

  async function rememberHost(hostId: string) {
    const previous = z
      .array(z.string())
      .parse((await api.storage.kv.get(HOSTS_KEY)) ?? []);

    if (!previous.includes(hostId))
      await api.storage.kv.set(HOSTS_KEY, [...previous, hostId]);
  }

  async function rememberParticipants(...threadIds: string[]) {
    const previous = z
      .array(z.string())
      .parse((await api.storage.kv.get(PARTICIPANTS_KEY)) ?? []);

    const participants = new Set(previous);
    const count = participants.size;

    for (const id of threadIds) participants.add(id);

    if (participants.size !== count)
      await api.storage.kv.set(PARTICIPANTS_KEY, [...participants]);
  }

  async function threadFacts(threadId: string, signal?: AbortSignal) {
    const [thread, work] = await Promise.all([
      api.sdk.threads.get({ threadId, include: "host,environment", signal }),
      api.sdk.threads.experimental_work({ threadId, signal }),
    ]);

    return { thread, work };
  }

  async function settlement(threadId: string, signal?: AbortSignal) {
    const proof = (await ends())[threadId];

    try {
      const { thread, work } = await threadFacts(threadId, signal);
      const message = workHold(thread, work);
      const revision = work.unarchiveRevision;

      if (
        proof?.unarchiveRevision !== undefined &&
        (revision === undefined || revision < proof.unarchiveRevision)
      )
        return {
          message:
            "The owner's reopen history cannot be verified. Cleanup will retry.",
          ended: false,
          end: null,
          thread: null,
        };

      return {
        message,
        ended: thread.archivedAt !== null || thread.deletedAt !== null,
        end: currentEnd(thread, proof),
        producerEpoch: work.producerEpoch,
        unarchiveRevision: revision,
        thread,
      };
    } catch {
      active(signal);

      if (proof?.kind === "deleted" && proof.settled)
        return {
          message: null,
          ended: true,
          thread: null,
          end:
            proof.endAt == null
              ? null
              : ({
                  kind: "deleted",
                  at: proof.endAt,
                  unarchiveSequence: unarchiveSequence(proof),
                } satisfies EndToken | null),
        };

      return {
        message:
          "The chat's current state is unknown. Cleanup will retry when its lifecycle and work can be verified.",
        ended: false,
        end: null,
        thread: null,
      };
    }
  }

  async function grantIssue(
    item: ManagedAllocation,
    end: EndToken | null,
    revision?: number,
  ) {
    if (item.grant === null)
      return "A current owner grant is required before cleanup.";

    if (item.grant.kind === "admin-override") return null;

    const proof = (await ends())[item.ownerThreadId];
    const continuity = item.grant.continuity;

    if (
      continuity &&
      (revision !== continuity.unarchiveRevision ||
        unarchiveSequence(proof) !== continuity.sequence)
    )
      return "The recorded owner history no longer matches this release.";

    if (
      (proof && proof.kind !== "unarchived" && end === null) ||
      (proof?.unarchiveRevision !== undefined &&
        revision !== undefined &&
        revision !== proof.unarchiveRevision) ||
      (end?.kind === "archived" && archiveChanged(proof, end.at)) ||
      (await acknowledgedSequence(item.id)) !== unarchiveSequence(proof)
    )
      return "The owner lifecycle changed. Reconcile this allocation before cleanup.";

    if (item.grant.kind === "owner-ended") {
      const consumed = endTokenSchema
        .nullish()
        .parse(await api.storage.kv.get(CONSUMED_END_KEY + item.id));

      if (!end || !consumed || !sameEnd(end, consumed))
        return "The owner's end cannot be confirmed. Reconcile this allocation before cleanup.";
    }

    return null;
  }

  async function admission(
    item: ManagedAllocation,
    signal?: AbortSignal,
    expectedEnd?: EndToken | "current-grant",
    continuity?: z.infer<typeof continuitySchema>,
  ) {
    const ids = [
      item.ownerThreadId,
      ...item.consumers
        .filter((consumer) => consumer.releasedAt === null)
        .map((consumer) => consumer.threadId),
    ];

    const facts = await Promise.all(
      [...new Set(ids)].map(async (id) => ({
        id,
        ...(await settlement(id, signal)),
      })),
    );

    for (const fact of facts) {
      if (fact.message !== null) return `${fact.id}: ${fact.message}`;

      if (
        fact.id === item.ownerThreadId &&
        fact.thread !== null &&
        !isOwner(item, fact.thread)
      )
        return "The allocation owner, project or machine could not be verified.";

      if (fact.ended && fact.end === null)
        return "The authoritative end has no known generation timestamp.";

      if (fact.id === item.ownerThreadId && expectedEnd !== undefined) {
        if (
          continuity &&
          (fact.unarchiveRevision !== continuity.unarchiveRevision ||
            fact.producerEpoch !== continuity.epoch ||
            !fact.thread ||
            fact.thread.deletedAt !== null)
        )
          return "The original producer can no longer be confirmed.";

        if (expectedEnd === "current-grant") {
          const issue = await grantIssue(
            item,
            fact.end,
            fact.unarchiveRevision,
          );

          if (issue !== null) return issue;
        } else if (fact.end === null || !sameEnd(fact.end, expectedEnd))
          return "The allocation owner's lifecycle changed before cleanup.";
      }

      if (fact.id !== item.ownerThreadId && !fact.ended)
        return `${fact.id}: This consumer's declared use remains open. It must end authoritatively or release its hold through the native tool.`;
    }

    return null;
  }

  function grantHold(item: ManagedAllocation, signal?: AbortSignal) {
    return admission(item, signal, "current-grant");
  }

  async function collect(
    signal: AbortSignal = disposal.signal,
    includePreviousFailures = true,
    lookup: { id: string } | "recovery-preview" | null = null,
    target?: { kind: "preview" | "scheduled"; hostId: string },
  ): Promise<ManagedState> {
    active(signal);

    const [current, saved, previous] = await Promise.all([
      policy(),
      api.storage.kv.get(HOSTS_KEY),
      observations(),
    ]);

    const knownHosts = new Set(z.array(z.string()).parse(saved ?? []));

    let hostIds = [...knownHosts].sort();

    if (target) {
      if (!knownHosts.has(target.hostId)) {
        if (target.kind === "preview")
          throw new Error("This machine has no registered managed inventory.");
        hostIds = [];
      } else if (
        target.kind === "preview" ||
        current.budgetScope === "machine"
      ) {
        hostIds = [target.hostId];
      }
    }

    const hosts =
      hostIds.length === 0 ? [] : await api.sdk.hosts.list({ signal });

    const online = new Set(
      hosts
        .filter((host) => host.status === "connected")
        .map((host) => host.id),
    );

    const allocations: ManagedAllocation[] = [];
    const failures: ManagedState["failures"] = [];

    for (let offset = 0; offset < hostIds.length; offset += 4) {
      const batch = await Promise.all(
        hostIds.slice(offset, offset + 4).map(async (hostId) => {
          if (!online.has(hostId))
            return { hostId, items: [], error: "offline" };

          try {
            const items = await worker.call("managedList", lookup, {
              hostId,
              signal,
            });

            if (
              items.some((item) => item.hostId !== hostId) ||
              (lookup !== null &&
                lookup !== "recovery-preview" &&
                (items.length > 1 ||
                  items.some((item) => item.id !== lookup.id)))
            )
              throw new Error("The allocation inventory identity changed.");

            const listErrors =
              lookup === null || lookup === "recovery-preview"
                ? await worker.call("managedListErrors", null, {
                    hostId,
                    signal,
                  })
                : [];

            return { hostId, items, listErrors, error: null };
          } catch (error) {
            active(signal);
            api.log.warn(
              `Managed inventory ${hostId} failed (${failureCode(error)})`,
            );

            return {
              hostId,
              items: [],
              listErrors: [],
              error: "inventory-unavailable",
            };
          }
        }),
      );

      for (const result of batch) {
        if (result.error !== null)
          failures.push({ hostId: result.hostId, message: result.error });

        for (const listError of result.listErrors ?? []) {
          const validId = z.uuid().safeParse(listError.id);
          failures.push({
            hostId: result.hostId,
            ...(validId.success ? { allocationId: validId.data } : {}),
            message: `${listError.id}: invalid-record`,
          });
        }

        allocations.push(...result.items);
      }
    }

    active(signal);

    const overlay = new Map(
      previous.holds.map((item) => [`${item.hostId}/${item.id}`, item]),
    );

    const cached =
      lookup === "recovery-preview"
        ? new Map(
            (await investigations()).entries.map((entry) => [
              entry.key,
              entry.investigation,
            ]),
          )
        : null;

    const visible = allocations.map((item) => {
      const investigation = cached?.get(investigationKey(item));

      if (investigation) item = { ...item, investigation };
      const saved = overlay.get(allocationKey(item));

      return item.hold === null &&
        saved?.revision === item.revision &&
        saved.snapshotDigest === (item.snapshot?.digest ?? null)
        ? { ...item, hold: saved.hold }
        : item;
    });

    const mergedFailures = [
      ...failures,
      ...(includePreviousFailures
        ? previous.failures.filter(
            ({ message }) =>
              message !== "offline" && message !== "inventory-unavailable",
          )
        : []),
    ];

    if (includePreviousFailures) {
      for (const { id, hostId, hold } of visible) {
        if (
          hold?.code === "coordinator-hold" &&
          hold.message ===
            `Managed reconciliation on ${hostId} failed (host-operation-failed). The allocation remains held.`
        )
          mergedFailures.push({
            hostId,
            allocationId: id,
            message: `${id}: host-operation-failed`,
          });
      }
    }

    return {
      policy: current,
      allocations: visible,
      failures: [
        ...new Map(
          mergedFailures.map((failure) => [
            `${failure.hostId}/${failure.message}`,
            failure,
          ]),
        ).values(),
      ],
      preview: null,
    };
  }

  async function read(hostId: string, id: string, signal?: AbortSignal) {
    active(signal);

    const item = await worker.call(
      "managedInspect",
      { id },
      { hostId, signal, timeoutMs: LARGE_TREE_RPC_TIMEOUT_MS },
    );

    if (item.hostId !== hostId || item.id !== id)
      throw new Error("The inspected allocation identity changed.");

    return item;
  }

  function requireExact(item: ManagedAllocation, input: Exact) {
    if (
      item.id !== input.id ||
      item.revision !== input.revision ||
      item.snapshot?.digest !== input.snapshotDigest
    )
      throw new Error(
        "The allocation changed. Inspect it again before confirming.",
      );
  }

  async function acknowledgedSequence(id: string) {
    return z
      .record(z.string(), z.number())
      .parse((await api.storage.kv.get(UNARCHIVE_ACKS_KEY)) ?? {})[id];
  }

  async function acknowledgeUnarchive(
    item: ManagedAllocation,
    sequence: number,
  ) {
    const acknowledged = z
      .record(z.string(), z.number())
      .parse((await api.storage.kv.get(UNARCHIVE_ACKS_KEY)) ?? {});

    acknowledged[item.id] = sequence;
    await api.storage.kv.set(UNARCHIVE_ACKS_KEY, acknowledged);
  }

  async function consumeOwnerEnd(item: ManagedAllocation, token: EndToken) {
    const key = CONSUMED_END_KEY + item.id;

    const previous = endTokenSchema
      .nullish()
      .parse(await api.storage.kv.get(key));

    if (previous == null || newerEnd(token, previous))
      await api.storage.kv.set(key, token);
  }

  async function settleOwnerEnd(
    item: ManagedAllocation,
    intent: OwnerEndIntent,
  ) {
    await consumeOwnerEnd(item, intent.token);
    await acknowledgeUnarchive(item, intent.token.unarchiveSequence);

    if (intent.token.kind === "deleted")
      await api.storage.kv.delete(PRODUCER_INTENT_KEY + item.id);
    await api.storage.kv.delete(OWNER_END_INTENT_KEY + item.id);

    return item;
  }

  function revokeGrant(
    item: ManagedAllocation,
    cause: RevocationCause,
    signal?: AbortSignal,
  ) {
    active(signal);
    freshNativeGrants.delete(item.id);

    return worker
      .call(
        "managedOwnerDecision",
        {
          ...exact(item),
          actorThreadId: item.ownerThreadId,
          decision: { action: "owner-unarchived", cause },
        },
        { hostId: item.hostId, signal },
      )
      .catch((error: unknown) => {
        throw new OwnerDecisionFailure("owner-unarchived", error);
      });
  }

  async function revokeStaleGrant(
    item: ManagedAllocation,
    sequence: number,
    signal?: AbortSignal,
  ) {
    if (item.grant === null || item.grant.kind === "admin-override")
      return item;
    const acknowledged = await acknowledgedSequence(item.id);

    if (acknowledged === sequence) return item;

    return revokeGrant(
      item,
      acknowledged === undefined || acknowledged > sequence
        ? "owner-ack-missing"
        : "owner-unarchived",
      signal,
    );
  }

  async function recoverOwnerEnd(
    item: ManagedAllocation,
    intent: OwnerEndIntent,
    signal?: AbortSignal,
  ): Promise<ManagedAllocation> {
    const message = await admission(item, signal, intent.token);

    if (message !== null) return held(item, message);

    function pending(allocation: ManagedAllocation) {
      return (
        matchesOwnerEndIntent(allocation, intent) &&
        allocation.revision === intent.revision &&
        (intent.replacesProducer === undefined
          ? allocation.grant === null
          : intent.token.kind === "deleted" &&
            allocation.grant?.kind === "native-release" &&
            allocation.grant.producer?.binding === intent.replacesProducer)
      );
    }

    if (
      (item.hold === null || item.hold.code === "inspection-bound") &&
      pending(item) &&
      !item.phase.endsWith("-intent")
    )
      return grantOwnerEnd(item, intent, signal, true);

    const observed = await read(item.hostId, item.id, signal);

    if (observed.hold !== null) return observed;

    if (ownerEndApplied(observed, intent))
      return settleOwnerEnd(observed, intent);

    if (!pending(observed)) return discardOwnerEnd(observed, intent, signal);

    return grantOwnerEnd(observed, intent, signal);
  }

  async function discardOwnerEnd(
    item: ManagedAllocation,
    intent: OwnerEndIntent,
    signal?: AbortSignal,
  ) {
    const current =
      item.grant?.kind === "owner-ended"
        ? await revokeGrant(item, "allocation-changed", signal)
        : item;

    await consumeOwnerEnd(current, intent.token);
    await api.storage.kv.delete(OWNER_END_INTENT_KEY + current.id);

    return held(
      current,
      "The allocation changed while its owner-end decision was pending. A fresh native release or a new authoritative owner end is required.",
    );
  }

  async function grantOwnerEnd(
    item: ManagedAllocation,
    intent: OwnerEndIntent,
    signal?: AbortSignal,
    retry = false,
  ): Promise<ManagedAllocation> {
    active(signal);

    if (
      pendingUnarchives.has(item.ownerThreadId) ||
      pendingOwnerDecisions.has(`${item.ownerThreadId}/${item.id}`)
    )
      return held(item, "The native owner is revising its cleanup decision.");

    const granted = await worker
      .call(
        "managedOwnerDecision",
        {
          ...exact(item),
          actorThreadId: item.ownerThreadId,
          decision: {
            action: "owner-ended",
            ...(retry && {
              retry: {
                hostId: item.hostId,
                projectId: item.projectId,
                ...(intent.replacesProducer !== undefined && {
                  replacesProducer: intent.replacesProducer,
                }),
              },
            }),
          },
        },
        {
          hostId: item.hostId,
          signal,
          timeoutMs: LARGE_TREE_RPC_TIMEOUT_MS,
        },
      )
      .catch((error: unknown) => {
        throw new OwnerDecisionFailure("owner-ended", error);
      });

    if (ownerBinding(granted) !== intent.ownerBinding)
      throw new Error("The owner-end allocation identity changed.");

    if (
      granted.revision === intent.revision &&
      granted.hold !== null &&
      (retry || granted.hold.code === "inspection-bound")
    )
      return granted;

    if (
      retry &&
      granted.grant === null &&
      granted.revision === intent.revision + 1 &&
      granted.snapshot?.digest !== intent.snapshotDigest
    )
      return granted.hold !== null
        ? granted
        : discardOwnerEnd(granted, intent, signal);

    if (
      granted.hold !== null &&
      granted.grant === null &&
      granted.revision === intent.revision + 1
    ) {
      await consumeOwnerEnd(granted, intent.token);
      await api.storage.kv.delete(OWNER_END_INTENT_KEY + granted.id);

      return granted;
    }

    if (!ownerEndApplied(granted, intent))
      throw new Error("The host did not confirm the exact owner-end decision.");

    return settleOwnerEnd(granted, intent);
  }

  async function submitProducerRelease(
    item: ManagedAllocation,
    intent: ProducerIntent,
    signal?: AbortSignal,
  ) {
    active(signal);

    const updated = await worker.call(
      "managedOwnerDecision",
      {
        ...exact(item),
        actorThreadId: item.ownerThreadId,
        decision: {
          action: "release",
          reason: intent.reason,
          closeout: intent.closeout,
          producer: intent.producer,
          ...(intent.continuity && { continuity: intent.continuity }),
        },
      },
      { hostId: item.hostId, signal, timeoutMs: LARGE_TREE_RPC_TIMEOUT_MS },
    );

    if (
      ownerBinding(updated) !== ownerBinding(item) ||
      updated.revision !== intent.producer.revision + 1 ||
      !producerReleaseApplied(updated, intent)
    )
      throw new Error("The host did not confirm the exact producer closeout.");

    return updated;
  }

  async function settleProducerRelease(
    item: ManagedAllocation,
    sequence: number,
  ) {
    await acknowledgeUnarchive(item, sequence);
    await api.storage.kv.delete(PRODUCER_INTENT_KEY + item.id);
    wakeOnIdle.add(item.ownerThreadId);
  }

  async function advance(item: ManagedAllocation, signal?: AbortSignal) {
    if (item.phase === "removed") return item;
    const owner = await settlement(item.ownerThreadId, signal);

    if (owner.thread === null && owner.end === null)
      return held(
        item,
        owner.message ??
          "The authoritative owner end has no known generation timestamp. A fresh native release is required.",
      );

    if (owner.thread !== null && !isOwner(item, owner.thread))
      return held(
        item,
        "The allocation owner, project or machine could not be verified.",
      );

    const proof =
      owner.thread === null
        ? (await ends())[item.ownerThreadId]
        : await observeOwner(
            owner.thread,
            owner.message === null,
            owner.unarchiveRevision,
          );

    const sequence = unarchiveSequence(proof);

    const token =
      owner.thread === null ? owner.end : currentEnd(owner.thread, proof);

    const stored = await api.storage.kv.get(CONSUMED_END_KEY + item.id);
    let consumed = stored == null ? null : endTokenSchema.parse(stored);

    if (owner.ended && owner.message !== null) return held(item, owner.message);

    const intent = ownerEndIntentSchema
      .nullish()
      .parse(await api.storage.kv.get(OWNER_END_INTENT_KEY + item.id));

    if (intent != null) {
      if (
        token !== null &&
        sameEnd(token, intent.token) &&
        ownerBinding(item) === intent.ownerBinding &&
        (consumed === null || !newerEnd(consumed, token))
      )
        return recoverOwnerEnd(item, intent, signal);

      if (item.grant?.kind === "owner-ended")
        item = await revokeGrant(item, "owner-end-changed", signal);

      await consumeOwnerEnd(item, intent.token);
      await api.storage.kv.delete(OWNER_END_INTENT_KEY + item.id);

      if (consumed === null || newerEnd(intent.token, consumed))
        consumed = intent.token;
    }

    const pendingRelease = producerIntentSchema
      .nullish()
      .parse(await api.storage.kv.get(PRODUCER_INTENT_KEY + item.id));

    const epoch = owner.producerEpoch;

    if (
      pendingRelease?.closeout.retainedOutputs.length &&
      !producerReleaseApplied(item, pendingRelease)
    )
      return held(
        item,
        "The host did not confirm the retained outputs. Verify them and submit a fresh release.",
      );

    if (pendingRelease || item.grant?.producer) {
      if (
        token?.kind === "deleted" &&
        !item.grant?.recovery &&
        owner.message === null &&
        (consumed === null || newerEnd(token, consumed)) &&
        item.disposition === "disposable-when-owner-ends" &&
        item.storage !== null &&
        !hasRetainedOutputs(item) &&
        item.snapshot !== null
      ) {
        const producer = item.grant?.producer;

        const confirmed =
          producer !== undefined &&
          item.grant?.kind === "native-release" &&
          item.revision > producer.revision &&
          item.closeout !== null &&
          (item.phase === "proposed" ||
            item.phase === "approved" ||
            item.phase === "quarantined") &&
          (pendingRelease
            ? pendingRelease.producer.binding === producer.binding &&
              producerBinding(
                item,
                producer.revision,
                pendingRelease.epoch,
                sequence,
                item,
              ) === producer.binding
            : (await acknowledgedSequence(item.id)) === sequence);

        const interrupted =
          pendingRelease &&
          item.phase === "allocated" &&
          item.grant === null &&
          item.revision === pendingRelease.producer.revision &&
          item.snapshot.digest === pendingRelease.snapshotDigest &&
          pendingRelease.closeout.retainedOutputs.length === 0 &&
          pendingRelease.producer.binding ===
            producerBinding(
              item,
              item.revision,
              pendingRelease.epoch,
              sequence,
              pendingRelease,
            );

        if (confirmed || interrupted) {
          if (item.consumers.some((consumer) => consumer.releasedAt === null)) {
            const message = await admission(item, signal, token);

            if (message !== null) return held(item, message);
          }

          const prepared: OwnerEndIntent = {
            token,
            ownerBinding: ownerBinding(item),
            revision: item.revision,
            snapshotDigest: item.snapshot.digest,
            ...(producer ? { replacesProducer: producer.binding } : {}),
          };

          active(signal);
          await api.storage.kv.set(OWNER_END_INTENT_KEY + item.id, prepared);

          return recoverOwnerEnd(item, prepared, signal);
        }
      }

      const producer = item.grant?.producer;

      if (pendingRelease) {
        if (owner.thread === null || !epoch)
          return held(
            item,
            "The producer's pending closeout cannot be confirmed yet. The allocation remains protected.",
          );

        if (
          pendingUnarchives.has(item.ownerThreadId) ||
          pendingOwnerDecisions.has(`${item.ownerThreadId}/${item.id}`)
        )
          return held(
            item,
            "The native owner is revising its cleanup decision.",
          );

        const alreadyApplied =
          producerReleaseApplied(item, pendingRelease) &&
          item.revision === pendingRelease.producer.revision + 1 &&
          item.snapshot?.digest === pendingRelease.snapshotDigest;

        const matches =
          pendingRelease.producer.binding ===
          producerBinding(
            item,
            pendingRelease.producer.revision,
            alreadyApplied ? pendingRelease.epoch : epoch,
            sequence,
            pendingRelease,
          );

        if (
          matches &&
          item.revision === pendingRelease.producer.revision &&
          item.snapshot?.digest === pendingRelease.snapshotDigest
        ) {
          item = await read(item.hostId, item.id, signal);

          if (item.hold !== null) return item;

          if (
            item.revision === pendingRelease.producer.revision &&
            item.snapshot?.digest === pendingRelease.snapshotDigest
          )
            item = await submitProducerRelease(item, pendingRelease, signal);
        }

        if (matches && producerReleaseApplied(item, pendingRelease)) {
          await settleProducerRelease(item, sequence);
        } else {
          await api.storage.kv.delete(PRODUCER_INTENT_KEY + item.id);

          if (item.grant?.kind === "native-release")
            item = await revokeGrant(item, "producer-changed", signal);

          return held(
            item,
            "The producer or its allocation changed during closeout. A fresh native release is required.",
          );
        }
      }

      if (
        producer &&
        item.grant?.kind === "native-release" &&
        item.revision > producer.revision &&
        owner.message !== null &&
        (item.phase === "proposed" || item.phase === "approved")
      )
        wakeOnIdle.add(item.ownerThreadId);
    }

    item = await revokeStaleGrant(item, sequence, signal);

    const sameArchiveGrant =
      item.grant?.kind === "owner-ended" &&
      item.disposition === "disposable-when-owner-ends" &&
      item.storage !== null &&
      item.snapshot !== null &&
      ((item.phase === "proposed" && item.reviewedAt === null) ||
        ((item.phase === "approved" || item.phase === "quarantined") &&
          item.reviewedAt !== null)) &&
      owner.message === null &&
      consumed?.kind === "archived" &&
      token?.kind === "deleted" &&
      token.unarchiveSequence === consumed.unarchiveSequence &&
      token.at >= consumed.at;

    const unprovenOwnerEnded =
      item.grant?.kind === "owner-ended" &&
      !sameArchiveGrant &&
      !(token !== null && consumed !== null && sameEnd(token, consumed));

    if (unprovenOwnerEnded) {
      item = await revokeGrant(item, "owner-end-changed", signal);

      return held(
        item,
        "The owner's lifecycle history is unavailable after reload. A fresh native release or a later verified disposable owner end is required before cleanup.",
      );
    }

    if (token === null) return item;

    if (item.grant !== null) {
      if (consumed === null || newerEnd(token, consumed))
        await api.storage.kv.set(CONSUMED_END_KEY + item.id, token);

      return item;
    }

    if (
      owner.ended &&
      owner.message === null &&
      item.grant === null &&
      item.disposition === "disposable-when-owner-ends"
    ) {
      if (
        consumed !== null &&
        token.unarchiveSequence <= consumed.unarchiveSequence
      )
        return held(
          item,
          "This owner end has already consumed its advance cleanup permission. A fresh native release or a new authoritative owner end is required.",
        );

      if (hasRetainedOutputs(item))
        return held(
          item,
          "Declared output keepers require explicit producer closeout.",
        );
      const message = await admission(item, signal, token);

      if (message !== null) return held(item, message);
      const observed = await read(item.hostId, item.id, signal);

      if (observed.hold !== null) return observed;

      if (observed.snapshot === null || observed.grant !== null)
        return held(observed, "No unchanged release snapshot is available.");

      const prepared: OwnerEndIntent = {
        token,
        ownerBinding: ownerBinding(observed),
        revision: observed.revision,
        snapshotDigest: observed.snapshot.digest,
      };

      active(signal);
      await api.storage.kv.set(OWNER_END_INTENT_KEY + observed.id, prepared);

      return grantOwnerEnd(observed, prepared, signal);
    }

    return item;
  }

  function watchParticipants(item: ManagedAllocation, caller?: AbortSignal) {
    if (!participantWatch || participantWatch.aborted) return null;

    const controller = new AbortController();

    const transition = {
      id: item.id,
      ownerThreadId: item.ownerThreadId,
      threadIds: new Set([
        item.ownerThreadId,
        ...item.consumers
          .filter((consumer) => consumer.releasedAt === null)
          .map((consumer) => consumer.threadId),
      ]),
      controller,
    };

    transitions.add(transition);

    return {
      signal: AbortSignal.any([
        operationSignal(caller),
        controller.signal,
        participantWatch,
      ]),
      threadIds: transition.threadIds,
      stop() {
        transitions.delete(transition);
      },
    };
  }

  async function perform(
    item: ManagedAllocation,
    action: "quarantine" | "restore" | "purge" | "expire",
    current: ManagedPolicy,
    caller?: AbortSignal,
    preloadedCapacity?: ReturnType<typeof quarantineCapacity>,
    override = false,
  ) {
    const watch = watchParticipants(item, caller);

    if (!watch) return held(item, monitorUnavailable);

    const { signal, stop, threadIds } = watch;

    try {
      active(signal);

      if (!override) {
        if (
          [...threadIds].some((id) => pendingUnarchives.has(id)) ||
          pendingOwnerDecisions.has(`${item.ownerThreadId}/${item.id}`)
        )
          return held(
            item,
            "A participating chat resumed or the native owner is revising its cleanup decision. Nothing was removed.",
          );
        item = await advance(item, signal);

        if (action !== "restore") {
          if (item.hold?.code === "coordinator-hold") return item;

          const message = await grantHold(item, signal);

          if (message !== null) return held(item, message);

          if (item.grant?.recovery && item.reviewedAt === null)
            return held(item, "A recovered release requires explicit review.");
        }
      }

      if (action === "quarantine") {
        let capacity = preloadedCapacity;

        if (!capacity) {
          let inventory: ManagedAllocation[];

          if (current.budgetScope !== "shared") {
            let listErrors: { id: string; message: string }[];

            try {
              inventory = await worker.call("managedList", null, {
                hostId: item.hostId,
                signal,
              });
              listErrors = await worker.call("managedListErrors", null, {
                hostId: item.hostId,
                signal,
              });
            } catch (error) {
              active(signal);

              return inventoryHold(item, [
                {
                  hostId: item.hostId,
                  message:
                    failureCode(error) === "inventory-metadata-bound"
                      ? "inventory-metadata-bound"
                      : "inventory-unavailable",
                },
              ]);
            }

            if (listErrors.length > 0)
              return inventoryHold(
                item,
                listErrors.map((entry) => ({
                  hostId: item.hostId,
                  message: `${entry.id}: invalid-record`,
                })),
              );

            if (
              !inventory.some((entry) => entry.id === item.id) ||
              inventory.some((entry) => entry.hostId !== item.hostId)
            )
              return held(item, "Machine quarantine inventory is incomplete.");
          } else {
            const state = await collect(signal, false);

            if (state.failures.length > 0)
              return inventoryHold(item, state.failures);
            inventory = state.allocations;
          }

          capacity = quarantineCapacity(current, inventory);
        }

        if (!override && !capacity.fits(item)) return capacity.block(item);
      }

      active(signal);

      const result = await worker.call(
        "managedTransition",
        {
          ...exact(item),
          action: action === "expire" ? "purge" : action,
          expiryEnabledAt:
            action === "purge" || override ? null : current.expiryEnabledAt,
          settledConsumerThreadIds: item.consumers
            .filter((consumer) => consumer.releasedAt === null)
            .map((consumer) => consumer.threadId),
          ...(override ? { override: true } : {}),
        },
        { hostId: item.hostId, signal, timeoutMs: 15 * 60_000 },
      );

      if (result.grant === null) freshNativeGrants.delete(item.id);

      return result;
    } catch (error) {
      if (signal.aborted && signal.reason instanceof ParticipantChanged)
        throw signal.reason;
      throw error;
    } finally {
      stop();
    }
  }

  function revising(item: ManagedAllocation) {
    return (
      pendingUnarchives.has(item.ownerThreadId) ||
      pendingOwnerDecisions.has(`${item.ownerThreadId}/${item.id}`)
    );
  }

  async function recoveryFacts(
    item: ManagedAllocation,
    signal: AbortSignal,
  ): Promise<RecoveryFacts> {
    const owner = await settlement(item.ownerThreadId, signal);

    return {
      owner:
        !owner.thread || !isOwner(item, owner.thread)
          ? "unknown"
          : !owner.ended
            ? "open"
            : owner.message !== null || !owner.end || revising(item)
              ? "blocked"
              : "settled",
      consumers: item.consumers.some(
        (consumer) => consumer.releasedAt === null,
      ),
      held: item.hold !== null && item.hold.code !== "coordinator-hold",
      released: pendingRecovery(item),
      ownerRequired:
        item.disposition === "keep-until-released" ||
        item.revocation?.reason === "keep",
    };
  }

  async function investigate(
    item: ManagedAllocation,
    signal: AbortSignal,
    manual = false,
  ) {
    const facts = await recoveryFacts(item, signal);
    let evidence: ManagedEvidence | undefined;

    if (
      manual ||
      (facts.owner === "settled" && !facts.consumers && !facts.held)
    ) {
      try {
        evidence = await worker.call("managedInvestigate", exact(item), {
          hostId: item.hostId,
          signal,
          timeoutMs: LARGE_TREE_RPC_TIMEOUT_MS,
        });
      } catch {
        active(signal);
      }
    }

    return assessRecovery(facts, now(), evidence);
  }

  async function reinstate(
    item: ManagedAllocation,
    investigation: ManagedInvestigation,
    caller: AbortSignal,
  ) {
    const proof = item.revocation?.suspended;

    if (
      investigation.status !== "ready" ||
      !investigation.evidence ||
      !completeProof(investigation.evidence) ||
      item.revocation?.reason !== "owner-ack-missing" ||
      !proof ||
      item.grant ||
      !item.snapshot ||
      revising(item) ||
      item.disposition !== "disposable-when-owner-ends" ||
      !item.closeout?.retainedOutputs.length ||
      !item.closeout.retainedOutputs.every(
        (output) => output.sourceRelativePath,
      )
    )
      return item;

    const watch = watchParticipants(item, caller);

    if (!watch) return held(item, monitorUnavailable);

    const { signal, stop } = watch;

    try {
      const owner = await settlement(item.ownerThreadId, signal);
      const recorded = (await ends())[item.ownerThreadId];

      if (
        !owner.thread ||
        !isOwner(item, owner.thread) ||
        owner.message !== null ||
        owner.end?.kind !== "archived" ||
        owner.thread.deletedAt !== null ||
        recorded?.kind !== "archived" ||
        recorded.endAt !== owner.end.at ||
        recorded.unarchiveRevision !== proof.unarchiveRevision ||
        owner.producerEpoch !== proof.epoch ||
        owner.unarchiveRevision !== proof.unarchiveRevision ||
        unarchiveSequence(recorded) !== proof.sequence ||
        (await acknowledgedSequence(item.id)) !== undefined ||
        (await api.storage.kv.get(PRODUCER_INTENT_KEY + item.id)) != null ||
        (await api.storage.kv.get(OWNER_END_INTENT_KEY + item.id)) != null ||
        revising(item) ||
        (await admission(item, signal, owner.end, proof)) !== null
      )
        return item;

      active(signal);

      const renewed = await worker.call(
        "managedReinstate",
        { ...exact(item), continuity: proof },
        { hostId: item.hostId, signal },
      );

      active(signal);

      if (
        ownerBinding(item) !== ownerBinding(renewed) ||
        !canReviewRecovery(renewed) ||
        renewed.revision !== item.revision + 1 ||
        renewed.snapshot?.digest !== item.snapshot.digest ||
        renewed.grant?.continuity?.epoch !== proof.epoch ||
        renewed.grant?.continuity?.sequence !== proof.sequence ||
        renewed.grant.continuity.unarchiveRevision !== proof.unarchiveRevision
      )
        throw new Error("The host did not confirm the suspended release.");
      await acknowledgeUnarchive(renewed, proof.sequence);

      return renewed;
    } finally {
      stop();
    }
  }

  async function investigatePending(
    state: ManagedState,
    signal: AbortSignal,
    caller: AbortSignal,
    eligible: (item: ManagedAllocation) => boolean,
  ) {
    const candidates = state.allocations
      .filter((item) => eligible(item) && needsRecovery(item))
      .sort((left, right) =>
        allocationKey(left).localeCompare(allocationKey(right)),
      );

    if (!candidates.length) return;
    const saved = await investigations();

    const cache = new Map(
      saved.entries.map((entry) => [entry.key, entry.investigation]),
    );

    let cursor = saved.cursor;

    const index = candidates.findIndex(
      (item) =>
        saved.cursor === null ||
        allocationKey(item).localeCompare(saved.cursor) > 0,
    );

    const offset = index < 0 ? 0 : index;
    const budget = AbortSignal.any([signal, AbortSignal.timeout(6000)]);
    let scans = 0;

    for (
      let i = 0;
      i < candidates.length && scans < 8 && !budget.aborted;
      i++
    ) {
      const item = candidates[(offset + i) % candidates.length]!;
      cursor = allocationKey(item);
      const key = investigationKey(item);
      const previous = cache.get(key);

      if (
        previous &&
        previous.checkedAt <= now() &&
        now() - previous.checkedAt < 30 * 60 * 1000
      )
        continue;
      scans++;

      try {
        const investigation = await investigate(item, budget);

        const updated =
          state.policy.mode === "owner-approved" &&
          !state.failures.some((failure) => failure.hostId === item.hostId)
            ? await reinstate(item, investigation, budget)
            : item;

        const result =
          updated === item
            ? investigation
            : {
                ...investigation,
                status: "review" as const,
                reason:
                  "Original release verified. Explicit review is required.",
              };

        cache.delete(key);
        cache.set(investigationKey(updated), result);
        state.allocations[state.allocations.indexOf(item)] = {
          ...updated,
          investigation: result,
        };
      } catch {
        active(caller);
        cache.delete(key);
        cache.set(key, {
          status: "wait",
          checkedAt: now(),
          reason: "Investigation could not finish. Retry on the next pass.",
        });
      }
    }

    const entries = Array.from(cache, ([key, investigation]) => ({
      key,
      investigation,
    })).slice(-240);

    if (scans)
      await api.storage.kv.set(INVESTIGATIONS_KEY, { cursor, entries });
  }

  type ReceiptRequest = Extract<
    ManagedAdminRequest,
    { action: "receipt-preview" | "receipt-repair" }
  >;

  async function receiptRequest(
    parsed: ReceiptRequest,
    caller: AbortSignal,
  ): Promise<ManagedState> {
    const { hostId, id, revision, snapshotDigest } = parsed;

    const [current, saved, evidence] = await Promise.all([
      policy(),
      api.storage.kv.get(HOSTS_KEY),
      worker.call(
        "managedReceiptPreview",
        { id, revision, snapshotDigest },
        { hostId, signal: caller },
      ),
    ]);

    const { allocation: item, outputs } = evidence;
    requireExact(item, parsed);

    if (
      !z
        .array(z.string())
        .parse(saved ?? [])
        .includes(hostId) ||
      item.hostId !== hostId ||
      item.phase !== "approved" ||
      item.reviewedAt === null ||
      !item.grant ||
      item.grant.kind === "admin-override" ||
      item.grant.recovery ||
      item.outputVerification ||
      item.hold ||
      item.consumers.some((c) => c.releasedAt === null)
    )
      throw new Error(
        "Receipt recovery requires an unchanged reviewed owner grant.",
      );

    const watch = watchParticipants(item, caller);

    if (!watch) throw new Error(monitorUnavailable);
    const { signal, stop } = watch;

    try {
      const [owner, records, consumed, producerIntent, endIntent] =
        await Promise.all([
          settlement(item.ownerThreadId, signal),
          ends(),
          api.storage.kv.get(CONSUMED_END_KEY + item.id),
          api.storage.kv.get(PRODUCER_INTENT_KEY + item.id),
          api.storage.kv.get(OWNER_END_INTENT_KEY + item.id),
        ]);

      const archived = records[item.ownerThreadId];
      const prior = endTokenSchema.nullish().parse(consumed);

      if (
        !owner.thread ||
        !isOwner(item, owner.thread) ||
        owner.thread.status !== "idle" ||
        owner.message !== null ||
        owner.end?.kind !== "archived" ||
        !owner.producerEpoch ||
        owner.unarchiveRevision === undefined ||
        archived?.kind !== "archived" ||
        !archived.settled ||
        archived.endAt !== owner.end.at ||
        archived.unarchiveRevision !== owner.unarchiveRevision ||
        !prior ||
        !sameEnd(prior, owner.end) ||
        producerIntent != null ||
        endIntent != null ||
        (item.grant.continuity &&
          item.grant.continuity.epoch !== owner.producerEpoch) ||
        (await grantIssue(item, owner.end, owner.unarchiveRevision)) !== null ||
        revising(item)
      )
        throw new Error(
          "The archived owner, grant or current work could not be verified.",
        );
      active(signal);

      const preview = {
        digest: digest([
          "legacy-receipt",
          current.revision,
          investigationKey(item),
          owner.end,
          owner.unarchiveRevision,
          owner.producerEpoch,
          evidence.digest,
          outputs,
        ]),
        receiptOutputs: outputs,
        affectedCount: 1,
        eligibleCount: 1,
        quarantinedCount: 0,
      };

      if (parsed.action === "receipt-preview")
        return { policy: current, allocations: [item], preview, failures: [] };

      if (parsed.previewDigest !== preview.digest)
        throw new Error(
          "The receipt preview changed. Preview this allocation again.",
        );

      const result = await worker.call(
        "managedReceiptRepair",
        { ...exact(item), previewDigest: evidence.digest },
        { hostId, signal },
      );

      if (
        ownerBinding(result) !== ownerBinding(item) ||
        result.revision !== revision + 1 ||
        result.phase !== "proposed" ||
        !canReviewRecovery(result) ||
        result.grant?.kind !== item.grant.kind ||
        result.snapshot?.digest !== snapshotDigest ||
        !result.outputVerification ||
        digest(result.outputVerification.outputs) !== digest(outputs)
      )
        throw new Error(
          "Receipt repair could not be confirmed. Refresh the allocation before retrying.",
        );
      api.realtime.publish("managed-changed", null);

      return {
        policy: current,
        allocations: [result],
        failures: [],
        preview: null,
      };
    } finally {
      stop();
    }
  }

  type RecoveryRequest = Extract<
    ManagedAdminRequest,
    {
      action:
        | "investigate"
        | "recovery-review-preview"
        | "recovery-review-batch";
    }
  >;

  async function recoveryRequest(
    parsed: RecoveryRequest,
    signal: AbortSignal,
  ): Promise<ManagedState> {
    const ids = new Set(parsed.items.map(allocationKey));

    if (ids.size !== parsed.items.length)
      throw new Error("Select each allocation only once.");
    const hosts = new Set(parsed.items.map((item) => item.hostId));

    const state = await collect(
      signal,
      false,
      "recovery-preview",
      hosts.size === 1
        ? { kind: "preview", hostId: parsed.items[0]!.hostId }
        : undefined,
    );

    const byId = new Map(
      state.allocations.map((item) => [allocationKey(item), item]),
    );

    const selected = parsed.items.map((input) => {
      const item = byId.get(allocationKey(input));

      if (!item || !needsRecovery(item))
        throw new Error("Recovery selection changed. Refresh the list.");
      requireExact(item, input);

      return item;
    });

    const failures = state.failures.filter((failure) =>
      hosts.has(failure.hostId),
    );

    const allocations: ManagedAllocation[] = [];

    for (const item of selected) {
      active(signal);
      const investigation = await investigate(item, signal, true);
      const inspected = { ...item, investigation };

      if (parsed.action === "investigate") {
        allocations.push(inspected);
        continue;
      }

      const evidence = investigation.evidence;

      const valid =
        canReviewRecovery(item) &&
        evidence?.snapshotMatches &&
        evidence.idle &&
        evidence.protection === "protected" &&
        evidence.receipt === "match" &&
        evidence.integrity === "complete" &&
        !evidence.unsafeEntries &&
        (investigation.status === "review" ||
          (evidence.declared === 0 && investigation.status === "confirm")) &&
        (await grantHold(item, signal)) === null;

      allocations.push(
        valid
          ? inspected
          : held(
              inspected,
              "This release is not eligible for consolidated review.",
            ),
      );
    }

    if (parsed.action === "investigate")
      return { policy: state.policy, allocations, failures, preview: null };

    const preview = {
      digest: digest([
        "recovery-review",
        state.policy.revision,
        allocations.map((item) => [
          investigationKey(item),
          canReviewRecovery(item),
          item.investigation?.status,
          item.investigation?.evidence && {
            ...item.investigation.evidence,
            checkedAt: 0,
          },
        ]),
      ]),
      affectedCount: allocations.length,
      eligibleCount: allocations.filter(canReviewRecovery).length,
      quarantinedCount: allocations.filter(countedQuarantine).length,
    };

    if (parsed.action === "recovery-review-preview")
      return { policy: state.policy, allocations, failures, preview };

    if (
      failures.length ||
      preview.eligibleCount !== allocations.length ||
      parsed.previewDigest !== preview.digest
    )
      throw new Error(
        "Recovery review changed. Preview the selected releases again.",
      );
    const reviewed: ManagedAllocation[] = [];

    for (const item of allocations) {
      const watch = watchParticipants(item, signal);

      if (!watch) throw new Error(monitorUnavailable);

      try {
        const facts = await recoveryFacts(item, watch.signal);

        if (
          facts.owner !== "settled" ||
          revising(item) ||
          (await grantHold(item, watch.signal)) !== null
        )
          throw new ParticipantChanged();
        active(watch.signal);

        const result = await worker.call("managedReview", exact(item), {
          hostId: item.hostId,
          signal: watch.signal,
          timeoutMs: LARGE_TREE_RPC_TIMEOUT_MS,
        });

        if (
          ownerBinding(result) !== ownerBinding(item) ||
          result.revision !== item.revision + 1 ||
          result.reviewedAt === null ||
          !result.grant?.recovery ||
          result.hold !== null
        )
          throw new Error("Review was not confirmed.");
        reviewed.push(result);
      } catch {
        active(signal);
        reviewed.push(item);
        failures.push({
          hostId: item.hostId,
          allocationId: item.id,
          message: "Review could not be confirmed. Refresh before retrying.",
        });
      } finally {
        watch.stop();
      }
    }

    api.realtime.publish("managed-changed", null);

    return { policy: state.policy, allocations: reviewed, failures, preview };
  }

  function preview(state: ManagedState, proposed: ManagedPolicyDraft) {
    const items = [...state.allocations].sort(
      (a, b) => a.hostId.localeCompare(b.hostId) || a.id.localeCompare(b.id),
    );

    return {
      digest: digest({
        revision: state.policy.revision,
        proposed,
        items: items.map((item) => ({
          hostId: item.hostId,
          ...exact(item),
          phase: item.phase,
        })),
        failures: state.failures,
      }),
      affectedCount: items.filter((item) => item.phase !== "removed").length,
      eligibleCount: items.filter(
        (item) =>
          item.grant !== null &&
          !item.grant.recovery &&
          item.phase === "proposed",
      ).length,
      quarantinedCount: items.filter(countedQuarantine).length,
    };
  }

  async function request(
    input: unknown,
    callerSignal?: AbortSignal,
  ): Promise<ManagedState> {
    const parsed = managedAdminRequestSchema.parse(input);
    const signal = operationSignal(callerSignal);

    return serial(async () => {
      active(signal);

      if (parsed.action === "list") return collect(signal);

      if (
        parsed.action === "receipt-preview" ||
        parsed.action === "receipt-repair"
      )
        return receiptRequest(parsed, signal);

      if (parsed.action === "recovery-preview")
        return collect(
          signal,
          false,
          "recovery-preview",
          parsed.hostId === undefined
            ? undefined
            : { kind: "preview", hostId: parsed.hostId },
        );

      if (
        parsed.action === "investigate" ||
        parsed.action === "recovery-review-preview" ||
        parsed.action === "recovery-review-batch"
      )
        return recoveryRequest(parsed, signal);

      if (
        parsed.action === "namespace-preview" ||
        parsed.action === "namespace-reanchor"
      ) {
        const current = await worker.call("managedList", null, {
          hostId: parsed.hostId,
          signal,
        });

        for (const item of current) {
          const message = await admission(item, signal);

          if (message !== null) throw new Error(message);
        }

        const result = await worker.call(
          "managedReanchor",
          {
            previewDigest:
              parsed.action === "namespace-preview"
                ? null
                : parsed.previewDigest,
          },
          { hostId: parsed.hostId, signal },
        );

        const state = await collect(signal);

        return {
          ...state,
          preview: {
            digest: result.digest,
            affectedCount: result.allocationCount,
            eligibleCount: 0,
            quarantinedCount: 0,
          },
        };
      }

      if (parsed.action === "policy-preview" || parsed.action === "configure") {
        const state = await collect(signal);
        const selected = preview(state, parsed.policy);

        if (parsed.action === "policy-preview")
          return { ...state, preview: selected };

        if (
          state.policy.revision !== parsed.expectedRevision ||
          selected.digest !== parsed.previewDigest
        )
          throw new Error(
            "The policy or allocations changed. Preview the policy again.",
          );

        const next: ManagedPolicy = {
          ...parsed.policy,
          ...budgetScopeFields(
            parsed.policy.budgetScope ?? state.policy.budgetScope,
          ),
          revision: state.policy.revision + 1,
          expiryEnabledAt: parsed.policy.automaticExpiry
            ? state.policy.automaticExpiry
              ? state.policy.expiryEnabledAt
              : now()
            : null,
        };

        active(signal);
        await api.storage.kv.set(POLICY_KEY, next);
        api.realtime.publish("managed-changed", null);

        return { ...state, policy: next, preview: selected };
      }

      if (
        parsed.action === "purge-preview" ||
        parsed.action === "purge-batch"
      ) {
        const state = await collect(signal);
        const items: ManagedAllocation[] = [];
        const asOf = now();

        for (const input of parsed.items) {
          const item = await read(input.hostId, input.id, signal);
          requireExact(item, input);

          const message = canPurge(item, asOf)
            ? await grantHold(item, signal)
            : null;

          items.push(message === null ? item : held(item, message));
        }

        const selected = {
          digest: digest({
            revision: state.policy.revision,
            items: items.map((item) => ({
              hostId: item.hostId,
              ...exact(item),
              eligible: canPurge(item, asOf),
            })),
          }),
          affectedCount: items.length,
          eligibleCount: items.filter((item) => canPurge(item, asOf)).length,
          quarantinedCount: items.filter(countedQuarantine).length,
        };

        if (parsed.action === "purge-preview")
          return { ...state, allocations: items, preview: selected };

        if (selected.digest !== parsed.previewDigest)
          throw new Error("The purge preview changed. Preview again.");
        const results: ManagedAllocation[] = [];
        const failures = [...state.failures];

        for (const item of items) {
          if (!canPurge(item, asOf)) {
            results.push(item);
            continue;
          }

          try {
            results.push(await perform(item, "purge", state.policy, signal));
          } catch (error) {
            active(signal);
            results.push(item);
            failures.push({
              hostId: item.hostId,
              message: `${item.id}: ${error instanceof Error ? error.message : String(error)}`,
            });
          }
        }

        api.realtime.publish("managed-changed", null);

        return rememberOutcome({
          ...state,
          allocations: results,
          failures,
          preview: selected,
        });
      }

      let item = await read(parsed.hostId, parsed.id, signal);

      if (parsed.action === "inspect") {
        const message = await admission(item, signal);

        return rememberOutcome({
          policy: await policy(),
          allocations: [message === null ? item : held(item, message)],
          failures: [],
          preview: null,
        });
      }

      requireExact(item, parsed);
      const current = await policy();
      const isOverride = parsed.override === true;

      const overridePurge = parsed.action === "purge" && isOverride;

      const needsQuarantine =
        overridePurge &&
        item.phase !== "quarantined" &&
        item.phase !== "purge-intent" &&
        item.phase !== "removed";

      if (
        parsed.action === "review" ||
        parsed.action === "approve" ||
        needsQuarantine
      ) {
        const message =
          !participantWatch || participantWatch.aborted
            ? monitorUnavailable
            : isOverride
              ? null
              : item.grant === null
                ? await admission(item, signal)
                : await grantHold(item, signal);

        if (message !== null) item = held(item, message);
        else {
          active(signal);
          item = await worker.call(
            "managedReview",
            { ...exact(item), ...(isOverride ? { override: true } : {}) },
            {
              hostId: item.hostId,
              signal,
              timeoutMs: LARGE_TREE_RPC_TIMEOUT_MS,
            },
          );

          if (item.phase === "approved" && item.hold === null)
            item = await perform(
              item,
              "quarantine",
              current,
              signal,
              undefined,
              isOverride,
            );
        }

        if (
          needsQuarantine &&
          item.phase === "quarantined" &&
          item.hold === null
        )
          item = await perform(item, "purge", current, signal, undefined, true);
      } else if (!overridePurge || item.phase !== "removed")
        item = await perform(
          item,
          parsed.action,
          current,
          signal,
          undefined,
          isOverride,
        );
      api.realtime.publish("managed-changed", null);

      return rememberOutcome({
        policy: current,
        allocations: [item],
        failures: [],
        preview: null,
      });
    });
  }

  async function owner(
    input: unknown,
    ctx: PluginAgentToolContext,
  ): Promise<ManagedState> {
    const parsed = managedOwnerRequestSchema.parse(input).request;
    const signal = operationSignal(ctx.signal);
    let clearPending: (() => void) | null = null;

    if (
      parsed.action === "release" ||
      parsed.action === "keep" ||
      parsed.action === "reuse" ||
      parsed.action === "budget-extend" ||
      parsed.action === "consumer-register"
    ) {
      forgetFreshNative(ctx.threadId, parsed.id);
      clearPending = pending(
        pendingOwnerDecisions,
        `${ctx.threadId}/${parsed.id}`,
      );
      invalidate(ctx.threadId, parsed.id);
    }

    return serial(async () => {
      active(signal);

      const thread = await api.sdk.threads.get({
        threadId: ctx.threadId,
        include: "host,environment",
        signal,
      });

      if (thread.id !== ctx.threadId || thread.projectId !== ctx.projectId)
        throw new Error("The native owner context does not match the chat.");

      const work =
        parsed.action === "release" && !thread.work
          ? await api.sdk.threads.experimental_work({
              threadId: ctx.threadId,
              signal,
            })
          : thread.work;

      const proof = await observeOwner(
        thread,
        workHold(thread, work) === null,
        work?.unarchiveRevision,
      );

      if (parsed.action === "allocate") {
        if (!("host" in thread) || thread.host == null)
          throw new Error(
            "The owner's resolved host is unavailable. No allocation was created.",
          );

        const current = await policy();
        const hostId = thread.host.id;
        const consumers = parsed.storage.consumerThreadIds ?? [];
        await Promise.all(
          consumers.map(async (threadId) => {
            const consumer = await api.sdk.threads.get({ threadId, signal });

            if (
              threadId === ctx.threadId ||
              consumer.id !== threadId ||
              consumer.deletedAt !== null
            )
              throw new Error(
                "Every declared consumer must be a different live chat.",
              );
          }),
        );
        active(signal);
        await rememberHost(hostId);

        const item = await worker.call(
          "managedAllocate",
          {
            hostId,
            ownerThreadId: ctx.threadId,
            projectId: ctx.projectId,
            requestKey: parsed.requestKey,
            purpose: parsed.purpose,
            disposition: parsed.disposition,
            storage: parsed.storage,
          },
          { hostId, signal },
        );

        await rememberParticipants(ctx.threadId, ...consumers);
        api.realtime.publish("managed-changed", null);

        return {
          policy: current,
          allocations: [item],
          failures: [],
          preview: null,
        };
      }

      const state =
        "id" in parsed
          ? await collect(signal, false, { id: parsed.id })
          : await collect(signal);

      const participates = (item: ManagedAllocation) =>
        item.ownerThreadId === ctx.threadId ||
        item.consumers.some((consumer) => consumer.threadId === ctx.threadId);

      if (parsed.action === "list")
        return {
          ...state,
          allocations: state.allocations.filter(participates),
        };

      const [found] = state.allocations;

      if (state.allocations.length > 1)
        throw new Error("Multiple machines reported the same allocation ID.");

      if (found === undefined && state.failures.length > 0)
        throw new Error(
          "Allocation inventory is unavailable on one or more machines. Ownership could not be verified.",
        );

      if (found === undefined || !participates(found))
        throw new Error(participationError);

      const item = await read(found.hostId, found.id, signal);

      if (!participates(item)) throw new Error(participationError);

      const sequence = unarchiveSequence(proof);

      if (parsed.action === "inspect") {
        const current =
          isOwner(item, thread) &&
          sequence > 0 &&
          item.phase !== "removed" &&
          !item.phase.endsWith("-intent")
            ? await revokeStaleGrant(item, sequence, signal)
            : item;

        if (current !== item) api.realtime.publish("managed-changed", null);

        return { ...state, allocations: [current] };
      }

      if (
        item.ownerThreadId !== ctx.threadId &&
        parsed.action !== "consumer-release"
      )
        throw new Error(
          "Only the native owner can make this usefulness decision.",
        );

      if (
        item.revision !== parsed.revision ||
        (item.snapshot?.digest ?? null) !== parsed.snapshotDigest
      )
        throw new Error(
          "The allocation changed. Inspect it before recording a decision. Recheck the owner, consumers and outputs. Use the new revision and snapshot.digest, or null when snapshot is null.",
        );

      if (parsed.action === "verify-outputs") {
        if (
          !isOwner(item, thread) ||
          thread.deletedAt !== null ||
          pendingUnarchives.has(ctx.threadId)
        )
          throw new Error(
            "The producer's owner or host changed. Inspect the allocation again.",
          );

        const preview = await worker.call(
          "managedOwnerDecision",
          {
            ...exact(item),
            actorThreadId: ctx.threadId,
            decision: { action: "verify-outputs", closeout: parsed.closeout },
          },
          {
            hostId: item.hostId,
            signal,
            timeoutMs: LARGE_TREE_RPC_TIMEOUT_MS,
          },
        );

        if (
          ownerBinding(item) !== ownerBinding(preview) ||
          preview.revision !== item.revision ||
          preview.snapshot?.digest !== item.snapshot?.digest ||
          !preview.outputPreview ||
          preview.outputPreview.outputs.length !==
            parsed.closeout.retainedOutputs.length ||
          !preview.outputPreview.outputs.every(
            (output, index) =>
              output.sourceRelativePath &&
              output.path === parsed.closeout.retainedOutputs[index]?.path &&
              output.sourceRelativePath ===
                parsed.closeout.retainedOutputs[index]?.sourceRelativePath,
          )
        )
          throw new Error("The host did not verify every requested copy.");

        return { ...state, allocations: [preview] };
      }

      if (parsed.action === "consumer-register") {
        const consumer = await api.sdk.threads.get({
          threadId: parsed.consumerThreadId,
          signal,
        });

        if (
          consumer.id !== parsed.consumerThreadId ||
          consumer.deletedAt !== null
        )
          throw new Error(
            "The named consumer does not exist as a live chat. No hold was registered.",
          );
      }

      const decision =
        parsed.action === "consumer-register"
          ? { action: parsed.action, consumerThreadId: parsed.consumerThreadId }
          : parsed.action === "consumer-release"
            ? { action: parsed.action }
            : parsed.action === "release"
              ? {
                  action: parsed.action,
                  reason: parsed.reason,
                  closeout: parsed.closeout,
                }
              : parsed.action === "budget-extend"
                ? {
                    action: parsed.action,
                    reason: parsed.reason,
                    budgetBytes: parsed.budgetBytes,
                  }
                : { action: parsed.action, reason: parsed.reason };

      active(signal);

      let updated: ManagedAllocation;

      if (
        parsed.action === "release" &&
        (!isOwner(item, thread) || pendingUnarchives.has(ctx.threadId))
      )
        throw new Error(
          "The producer's owner or host changed. Inspect the allocation again.",
        );

      if (parsed.action === "release") {
        if (
          proof?.unarchiveRevision !== undefined &&
          work?.unarchiveRevision !== proof.unarchiveRevision
        )
          throw new Error(
            "The owner's reopen history cannot be verified. Retry the release later.",
          );

        if ((await revokeStaleGrant(item, sequence, signal)) !== item) {
          api.realtime.publish("managed-changed", null);
          throw new Error(
            "The prior grant was revoked. Inspect the allocation again before a fresh release.",
          );
        }
      }

      const epoch = work?.producerEpoch;

      if (
        parsed.action === "release" &&
        epoch &&
        thread.archivedAt === null &&
        thread.deletedAt === null &&
        item.snapshot !== null
      ) {
        const intent: ProducerIntent = {
          epoch,
          ...(work?.unarchiveRevision !== undefined && {
            continuity: {
              epoch,
              sequence,
              unarchiveRevision: work.unarchiveRevision,
            },
          }),
          producer: {
            revision: item.revision,
            binding: producerBinding(
              item,
              item.revision,
              epoch,
              sequence,
              parsed,
            ),
          },
          reason: parsed.reason,
          closeout: parsed.closeout,
          snapshotDigest: item.snapshot.digest,
        };

        await api.storage.kv.set(PRODUCER_INTENT_KEY + item.id, intent);
        updated = await submitProducerRelease(item, intent, signal);
        await settleProducerRelease(updated, sequence);
      } else {
        if (parsed.action !== "consumer-release")
          await api.storage.kv.delete(PRODUCER_INTENT_KEY + item.id);
        active(signal);
        updated = await worker.call(
          "managedOwnerDecision",
          { ...exact(item), actorThreadId: ctx.threadId, decision },
          {
            hostId: item.hostId,
            signal,
            timeoutMs: LARGE_TREE_RPC_TIMEOUT_MS,
          },
        );
      }

      if (parsed.action === "consumer-register")
        await rememberParticipants(parsed.consumerThreadId);

      if (parsed.action === "release" && !updated.grant?.producer) {
        wakeOnIdle.add(updated.ownerThreadId);
        await acknowledgeUnarchive(updated, sequence);
        const token = currentEnd(thread, proof);

        if (token !== null) {
          const stored = await api.storage.kv.get(
            CONSUMED_END_KEY + updated.id,
          );

          const consumed = stored == null ? null : endTokenSchema.parse(stored);

          if (consumed === null || newerEnd(token, consumed))
            await api.storage.kv.set(CONSUMED_END_KEY + updated.id, token);
        }

        freshNativeGrants.delete(updated.id);

        if (updated.grant?.kind === "native-release")
          freshNativeGrants.set(updated.id, {
            ownerThreadId: updated.ownerThreadId,
            kind: "native-release",
            at: updated.grant.at,
          });
      }

      api.realtime.publish("managed-changed", null);

      return { ...state, allocations: [updated] };
    }).finally(() => {
      clearPending?.();
    });
  }

  async function scheduled(
    scope: ReconcileScope,
    signal: AbortSignal,
    run: (scan: () => Promise<ManagedState>) => Promise<ManagedState>,
  ) {
    const deferred = new Set<string>();

    const first = await serial(() =>
      run(() =>
        reconcileUnlocked(signal, scope, { kind: "schedule", deferred }),
      ),
    );

    if (deferred.size === 0) return first;

    await new Promise<void>((resolve) => setImmediate(resolve));

    return serial(async () => {
      const state = await reconcileUnlocked(signal, scope, {
        kind: "large",
        keys: deferred,
      });

      await rememberOutcome(state, true);
      api.realtime.publish("managed-changed", null);

      return state;
    });
  }

  async function reconcileUnlocked(
    callerSignal: AbortSignal,
    scope: ReconcileScope,
    pass: ScanPass,
  ): Promise<ManagedState> {
    active(callerSignal);
    const startUntil = performance.now() + START_WINDOW_MS;

    const deadline = AbortSignal.timeout(
      pass.kind === "large" ? LARGE_TREE_RPC_TIMEOUT_MS : RECONCILE_MS,
    );

    const passSignal = AbortSignal.any([callerSignal, deadline]);
    const host = scope.kind === "scheduled" ? scope.hostId : undefined;

    const [state, savedRetries, proofs] = await Promise.all([
      collect(
        passSignal,
        false,
        null,
        host === undefined ? undefined : { kind: "scheduled", hostId: host },
      ),
      api.storage.kv.get(RETRIES_KEY),
      ends(),
    ]);

    const inventoryFailures = [...state.failures];
    const retries = retriesSchema.parse(savedRetries ?? {});
    let retriesChanged = false;
    const passAt = now();
    const waiting = new Set<string>();
    const results = new Map<string, ManagedAllocation>();

    for (const item of state.allocations) {
      const key = allocationKey(item);
      const retry = retries[key];

      if (!retry || !inScope(item, scope)) continue;

      if (
        item.phase === "removed" ||
        item.phase.endsWith("-intent") ||
        item.revision !== retry.revision ||
        generation(proofs[item.ownerThreadId]) !== retry.generation
      ) {
        delete retries[key];
        retriesChanged = true;
      } else if (passAt < retry.until) {
        waiting.add(key);

        if (!item.hold)
          item.hold = held(
            item,
            "The previous scan timed out. Cleanup is waiting to retry.",
          ).hold;
      }
    }

    const eligible = (item: ManagedAllocation) =>
      inScope(item, scope) &&
      !waiting.has(allocationKey(item)) &&
      (pass.kind === "schedule" || pass.keys.has(allocationKey(item)));

    const candidates = state.allocations
      .filter(
        (item) =>
          item.phase !== "removed" &&
          !missingQuarantine(item) &&
          eligible(item),
      )
      .sort((a, b) =>
        `${a.hostId}/${a.id}`.localeCompare(`${b.hostId}/${b.id}`),
      );

    const cursorKey =
      CURSOR_KEY +
      (host === undefined ? "" : ":" + host) +
      (pass.kind === "large" ? ":large" : "");

    const storedCursor = z
      .string()
      .nullable()
      .parse((await api.storage.kv.get(cursorKey)) ?? null);

    const next =
      storedCursor === null
        ? 0
        : candidates.findIndex(
            (item) => `${item.hostId}/${item.id}` > storedCursor,
          );

    const start = next < 0 ? 0 : next;

    const rotation = [
      ...candidates.slice(start),
      ...candidates.slice(0, start),
    ];

    const dueForExpiry = (item: ManagedAllocation) =>
      item.phase === "quarantined" &&
      item.grant !== null &&
      item.reviewedAt !== null &&
      state.policy.automaticExpiry &&
      state.policy.expiryEnabledAt !== null &&
      item.quarantinedAt !== null &&
      Math.max(item.quarantinedAt, state.policy.expiryEnabledAt) +
        MANAGED_HOLDING_MS <=
        passAt;

    const capacity = quarantineCapacity(state.policy, state.allocations);

    const expiryPriority = rotation
      .filter((item) => item.hold === null && dueForExpiry(item))
      .slice(0, 8);

    const admissionPriority = new Set(
      rotation
        .slice(1)
        .filter((item) => {
          if (item.grant === null || dueForExpiry(item) || !capacity.fits(item))
            return false;

          if (
            item.phase === "approved" &&
            state.policy.budgetScope !== "shared"
          )
            return item.hold === null || item.hold.code === "coordinator-hold";

          return (
            item.hold === null &&
            item.disposition === "disposable-when-owner-ends" &&
            item.storage?.role === "build" &&
            ((item.phase === "proposed" &&
              !item.grant.recovery &&
              state.policy.mode === "owner-approved") ||
              item.phase === "approved")
          );
        })
        .slice(0, 8 - expiryPriority.length),
    );

    const priority = new Set([...expiryPriority, ...admissionPriority]);
    const selected = rotation.filter((item) => !priority.has(item));
    selected.splice(1, 0, ...admissionPriority);
    selected.unshift(...expiryPriority);
    selected.length = Math.min(selected.length, LIMIT);

    let lastKey: string | null = null;
    let lastRotationKey: string | null = null;

    for (const initial of selected) {
      active(callerSignal);

      if (deadline.aborted) {
        state.failures.push({
          hostId: initial.hostId,
          message:
            "Managed reconciliation reached its time bound (reconciliation-deadline). Remaining allocations stay held for a later pass.",
        });
        break;
      }

      if (lastKey !== null && performance.now() >= startUntil) break;
      const key = allocationKey(initial);

      if (!priority.has(initial)) lastRotationKey = key;
      lastKey = lastRotationKey ?? key;

      const retry = retries[key];

      if (
        pass.kind === "schedule" &&
        (retry ||
          (initial.snapshot?.entryCount ?? 0) >= LARGE_TREE_ENTRIES ||
          initial.hold?.code === "inspection-bound")
      ) {
        pass.deferred.add(key);
        continue;
      }

      let item =
        initial.hold?.code === "coordinator-hold"
          ? { ...initial, hold: null }
          : initial;

      let operation = "advance";
      let timedOut = false;
      const watch = watchParticipants(item, passSignal);
      const boundedSignal = watch?.signal ?? passSignal;

      try {
        item = await advance(item, boundedSignal);
        active(boundedSignal);

        if (
          item.hold?.code === "coordinator-hold" ||
          (item.hold?.code === "inspection-bound" &&
            (item.grant === null ||
              (await api.storage.kv.get(OWNER_END_INTENT_KEY + item.id)) !=
                null))
        ) {
          results.set(key, item);
          continue;
        }

        if (
          ["quarantine-intent", "restore-intent", "purge-intent"].includes(
            item.phase,
          )
        ) {
          operation = "recover-transition";

          const recovered = await worker.call(
            "managedReconcile",
            { id: item.id },
            {
              hostId: item.hostId,
              signal: boundedSignal,
              timeoutMs: LARGE_TREE_RPC_TIMEOUT_MS,
            },
          );

          item = recovered.find((entry) => entry.id === item.id) ?? item;
        }

        operation = "admission";

        const message =
          item.phase === "removed"
            ? null
            : await admission(item, boundedSignal);

        if (message !== null) {
          results.set(key, held(item, message));
          continue;
        }

        if (
          (item.phase === "proposed" ||
            (item.phase === "quarantined" && item.reviewedAt === null)) &&
          item.grant !== null &&
          !item.grant.recovery &&
          state.policy.mode === "owner-approved"
        ) {
          operation = "review";
          item = await worker.call("managedReview", exact(item), {
            hostId: item.hostId,
            signal: boundedSignal,
            timeoutMs: LARGE_TREE_RPC_TIMEOUT_MS,
          });

          if (item.hold !== null) {
            results.set(key, item);
            continue;
          }
        }

        if (item.phase === "approved") {
          operation = "quarantine";

          const scopedFailures =
            state.policy.budgetScope === "shared"
              ? inventoryFailures
              : inventoryFailures.filter(
                  (failure) => failure.hostId === item.hostId,
                );

          if (scopedFailures.length > 0)
            item = inventoryHold(item, scopedFailures);
          else if (!capacity.fits(item))
            item = item.hold === null ? capacity.block(item) : item;
          else
            item = await perform(
              item,
              "quarantine",
              state.policy,
              boundedSignal,
              capacity,
            );
        }

        if (dueForExpiry(item)) {
          operation = "purge";
          item = await perform(
            item,
            "expire",
            state.policy,
            boundedSignal,
            capacity,
          );
        }

        capacity.account(item, initial);
        results.set(key, item);
      } catch (error) {
        active(callerSignal);

        const cancellation = boundedSignal.reason ?? error;

        if (cancellation instanceof ParticipantChanged) {
          results.set(key, held(item, cancellation.message));
          continue;
        }

        const reason = deadline.aborted
          ? "reconciliation-deadline"
          : "host-operation-failed";

        if (error instanceof OwnerDecisionFailure) operation = error.operation;

        const code = failureCode(
          error instanceof OwnerDecisionFailure ? error.cause : error,
        );

        timedOut =
          deadline.aborted || code === "timeout" || code === "ETIMEDOUT";
        const detail = `${reason} during ${operation} (${code}, ${item.phase}, revision ${item.revision})`;
        api.log.warn(
          `Managed reconciliation ${initial.hostId}/${initial.id} ${detail}`,
        );
        state.failures.push({
          hostId: initial.hostId,
          allocationId: initial.id,
          message: `${initial.id}: ${detail}`,
        });
        results.set(
          key,
          held(
            item,
            `Managed reconciliation on ${initial.hostId} failed (${reason}). Operation ${operation} (${code}). The allocation remains held.`,
          ),
        );

        if (deadline.aborted) break;
      } finally {
        watch?.stop();

        if (
          timedOut ||
          item.hold?.code === "inspection-bound" ||
          (deadline.aborted && item.hold !== null)
        ) {
          const [currentEnds, pendingIntent] = await Promise.all([
            ends(),
            operation === "owner-ended"
              ? api.storage.kv.get(OWNER_END_INTENT_KEY + item.id)
              : null,
          ]);

          const intent = ownerEndIntentSchema.nullish().parse(pendingIntent);

          const step = Math.min(
            (retry?.step ?? -1) + 1,
            RETRY_MINUTES.length - 1,
          );

          retries[key] = {
            revision: intent?.revision ?? item.revision,
            generation: generation(currentEnds[item.ownerThreadId]),
            step,
            until: now() + RETRY_MINUTES[step]! * 60_000,
          };
          retriesChanged = true;
        } else if (retry) {
          delete retries[key];
          retriesChanged = true;
        }
      }
    }

    if (retriesChanged) await api.storage.kv.set(RETRIES_KEY, retries);

    if (scope.kind === "scheduled" && lastKey !== null)
      await api.storage.kv.set(cursorKey, lastKey);

    const previous = await observations();

    const resolved = new Set(results.keys());

    for (const item of state.allocations)
      if (item.phase === "removed" || missingQuarantine(item))
        resolved.add(allocationKey(item));

    const pending = previous.failures.filter(
      ({ hostId, allocationId }) =>
        (allocationId !== undefined &&
          !resolved.has(allocationKey({ hostId, id: allocationId }))) ||
        (allocationId === undefined &&
          host !== undefined &&
          hostId !== host &&
          state.policy.budgetScope === "machine"),
    );

    const reconciled = {
      ...state,
      allocations: state.allocations.map(
        (item) => results.get(allocationKey(item)) ?? item,
      ),
      failures: [...pending, ...state.failures],
    };

    if (scope.kind !== "idle" && !passSignal.aborted)
      await investigatePending(
        reconciled,
        passSignal,
        callerSignal,
        (item) =>
          eligible(item) &&
          !(
            pass.kind === "schedule" && pass.deferred.has(allocationKey(item))
          ) &&
          !retries[allocationKey(item)],
      );

    return reconciled;
  }

  async function lifecycle(
    event:
      | "thread.archived"
      | "thread.deleted"
      | "thread.unarchived"
      | "thread.idle",
    thread: Thread,
  ) {
    if (event === "thread.idle")
      return scheduled(
        { kind: "idle", threadId: thread.id },
        disposal.signal,
        async (scan) => {
          active();

          if (!wakeOnIdle.delete(thread.id))
            return {
              policy: await policy(),
              allocations: [],
              failures: [],
              preview: null,
            };
          const state = await scan();
          await rememberOutcome(state, true);
          api.realtime.publish("managed-changed", null);

          return state;
        },
      );
    wakeOnIdle.delete(thread.id);

    if (event === "thread.unarchived") forgetFreshNative(thread.id);

    const clearPending =
      event === "thread.unarchived"
        ? pending(pendingUnarchives, thread.id)
        : null;

    invalidate(thread.id);

    return scheduled(
      { kind: "participant", threadId: thread.id },
      disposal.signal,
      async (scan) => {
        active();

        const participants = z
          .array(z.string())
          .parse((await api.storage.kv.get(PARTICIPANTS_KEY)) ?? []);

        if (!participants.includes(thread.id))
          return {
            policy: await policy(),
            allocations: [],
            failures: [],
            preview: null,
          };
        const stored = await ends();
        const previous = stored[thread.id];
        const sequence = (previous?.sequence ?? 0) + 1;

        const revision = thread.work?.unarchiveRevision;

        const knownRevision =
          previous?.unarchiveRevision === undefined
            ? revision
            : Math.max(previous.unarchiveRevision, revision ?? 0);

        stored[thread.id] = {
          kind:
            event === "thread.deleted"
              ? "deleted"
              : event === "thread.archived"
                ? "archived"
                : "unarchived",
          at: now(),
          settled: workHold(thread, thread.work) === null,
          sequence,
          ...(knownRevision !== undefined && {
            unarchiveRevision: knownRevision,
          }),
          endAt:
            event === "thread.deleted"
              ? thread.deletedAt
              : event === "thread.archived"
                ? thread.archivedAt
                : null,
          lastUnarchiveSequence:
            event === "thread.unarchived" ||
            (previous?.unarchiveRevision !== undefined &&
              previous.unarchiveRevision !== knownRevision) ||
            (event === "thread.archived" &&
              archiveChanged(previous, thread.archivedAt))
              ? sequence
              : unarchiveSequence(previous),
        };
        await api.storage.kv.set(ENDS_KEY, stored);
        const failures: ManagedState["failures"] = [];

        if (event === "thread.unarchived") {
          const state = await collect(disposal.signal);

          for (const item of state.allocations.filter(
            (item) =>
              item.ownerThreadId === thread.id &&
              item.phase !== "removed" &&
              item.grant !== null,
          )) {
            try {
              active(disposal.signal);
              await worker.call(
                "managedOwnerDecision",
                {
                  ...exact(item),
                  actorThreadId: thread.id,
                  decision: { action: "owner-unarchived" },
                },
                { hostId: item.hostId, signal: disposal.signal },
              );
            } catch (error) {
              active(disposal.signal);
              const message = `${item.id}: host-operation-failed during owner-unarchived (${failureCode(error)}, ${item.phase}, revision ${item.revision})`;
              api.log.warn(`Managed reconciliation ${item.hostId}/${message}`);
              failures.push({
                hostId: item.hostId,
                allocationId: item.id,
                message,
              });
            }
          }
        }

        const state = await scan();

        const result = await rememberOutcome(
          { ...state, failures: [...state.failures, ...failures] },
          true,
        );

        api.realtime.publish("managed-changed", null);

        return result;
      },
    ).finally(() => {
      clearPending?.();
    });
  }

  async function hasKeeperInDirectory(
    hostId: string,
    directory: string,
  ): Promise<boolean> {
    const normalized = directory.replace(/[\\/]+$/u, "");

    let items: ManagedAllocation[];
    let listErrors: { id: string; message: string }[];

    try {
      const bounded = AbortSignal.any([
        disposal.signal,
        AbortSignal.timeout(5_000),
      ]);

      items = await worker.call("managedList", null, {
        hostId,
        signal: bounded,
      });
      listErrors = await worker.call("managedListErrors", null, {
        hostId,
        signal: bounded,
      });
    } catch (error) {
      api.log.warn(
        `Managed keeper check for ${hostId} failed (${failureCode(error)}); keeping directory protected.`,
      );

      return true;
    }

    if (listErrors.length > 0) {
      api.log.warn(
        `Managed keeper check for ${hostId} saw ${listErrors.length} unreadable manifest(s); keeping directory protected.`,
      );

      return true;
    }

    return items.some((item) => {
      if (item.hostId !== hostId || item.phase === "removed") return false;

      const keeperPaths = [
        ...(item.closeout?.retainedOutputs.map((output) => output.path) ?? []),
        ...(item.storage?.expectedOutputs ?? []),
      ];

      return keeperPaths.some(
        (keeper) =>
          keeper === normalized ||
          keeper.startsWith(normalized + "/") ||
          keeper.startsWith(normalized + "\\"),
      );
    });
  }

  const passes = new Map<string | undefined, Promise<ManagedState>>();

  function reconcile(signal?: AbortSignal, hostId?: string) {
    const pending = passes.get(hostId);

    if (pending) return pending;

    const pass = scheduled(
      { kind: "scheduled", hostId },
      operationSignal(signal),
      async (scan) => {
        const state = await scan();
        await rememberOutcome(state, true);
        api.realtime.publish("managed-changed", null);

        return state;
      },
    ).finally(() => passes.delete(hostId));

    passes.set(hostId, pass);

    return pass;
  }

  return {
    state: () => {
      pendingState ??= serial(() => collect()).finally(() => {
        pendingState = null;
      });

      return pendingState;
    },
    hasKeeperInDirectory,
    startParticipantMonitor,
    request,
    owner,
    lifecycle,
    reconcile,
  };
}

export type ManagedService = Omit<
  ReturnType<typeof createManagedService>,
  "startParticipantMonitor"
>;
