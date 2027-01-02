import { eq } from "drizzle-orm";
import { threads, getEnvironment, privateEnvironmentPrefix } from "@omnyo/db";
import type { BotIntent } from "@omnyo/domain";
import { botDigest, type BotLedger } from "./bot-ledger.js";
import { createHash } from "node:crypto";
import {
  findSubmissionReceipt,
  getTeamMember,
  type DbConnection,
  insertSubmissionReceipt,
  LOCAL_OWNER_USER_ID,
  PrimaryWriteBusyError,
  readCoordinatorStoreId,
  runImmediateTransactionWithBusyWait,
  type DbTransaction,
  type SubmissionReceiptKey,
  type SubmissionReceiptRow,
} from "@omnyo/db";
import type { PromptInput } from "@omnyo/domain";
import {
  SUBMISSION_CONTRACT_VERSION,
  type SubmissionContract,
  type SubmissionReceipt,
  type SubmitRequest,
} from "@omnyo/server-contract";
import { ApiError } from "../../errors.js";
import { activeGrants } from "../authz/active-grants.js";
import type {
  AppDeps,
  LoggedPendingInteractionWorkSessionDeps,
} from "../../types.js";
import type { InboxActor } from "../inbox/actor.js";
import { collectAfterCommit } from "../lib/after-commit.js";
import {
  requirePublicThread,
  requirePublicThreadEnvironment,
} from "../lib/entity-lookup.js";
import {
  readAttachmentBytes,
  readAttachmentMetadata,
} from "../projects/attachments.js";
import {
  isServerMoveFrozen,
  serverMovingError,
} from "../server-move/freeze-state.js";
import { prepareQueuedMessageAcceptance } from "./queued-messages.js";
import { createThreadFromRequest } from "./thread-create.js";

const SUBMISSION_WRITE_BUSY_WAIT_MS = 125;

interface ProtectedAcceptance {
  onAccept?: ((threadId: string) => void) | undefined;
  ledger: BotLedger;
  actor: string;
  intent: BotIntent;
}

interface AcceptSubmissionArgs {
  createThread?: typeof createThreadFromRequest;
  /** Checked inside the receipt transaction, only for a new launch. */
  beforeNewThread?: (tx: DbTransaction) => void;
  protection?: ProtectedAcceptance;
  actor: InboxActor;
  launchedByThreadId: string | null;
  relayUserId?: string | null;
  ownerUserId?: string;
  request: SubmitRequest;
}

interface AcceptedSubmissionEffect {
  queuedMessageId: string;
  threadId: string;
}

interface CommittedSubmission {
  created: boolean;
  row: SubmissionReceiptRow;
}

function requireCoordinatorStoreId(deps: Pick<AppDeps, "db">): string {
  const storeId = readCoordinatorStoreId(deps.db);

  if (storeId === null) {
    throw new Error("The coordinator store has no identity");
  }

  return storeId;
}

function reviewIdentity(
  db: DbConnection | DbTransaction,
  userId: string,
  relayUserId?: string | null,
): SubmissionContract["reviewer"] {
  const member = getTeamMember(db, userId);

  if (!member && userId !== LOCAL_OWNER_USER_ID) return undefined;

  if (relayUserId && member?.relayUserId && relayUserId !== member.relayUserId)
    return undefined;

  return {
    authorId: userId,
    relayUserId: member?.relayUserId ?? relayUserId ?? null,
    membershipGeneration: member?.membershipGeneration ?? 0,
  };
}

export function readSubmissionContract(
  deps: Pick<AppDeps, "db">,
  principal?: { userId: string; relayUserId?: string | null },
): SubmissionContract {
  const reviewer = principal
    ? reviewIdentity(deps.db, principal.userId, principal.relayUserId)
    : undefined;

  return {
    version: SUBMISSION_CONTRACT_VERSION,
    storeId: requireCoordinatorStoreId(deps),
    ...(reviewer ? { reviewer } : {}),
  };
}

export function submissionActorKey(
  actor: InboxActor,
  ownerUserId?: string,
): string {
  const userPrefix =
    ownerUserId === undefined || ownerUserId === LOCAL_OWNER_USER_ID
      ? ""
      : `user:${ownerUserId}:`;

  switch (actor.kind) {
    case "owner":
      return userPrefix === "" ? "owner" : `${userPrefix}owner`;
    case "thread":
      return `${userPrefix}thread:${actor.threadId}`;
    case "automation":
      return `${userPrefix}automation:${actor.automationId}`;
    case "plugin":
      return `${userPrefix}plugin:${actor.pluginId}`;
  }
}

function submissionInput(request: SubmitRequest): PromptInput[] {
  return request.action.kind === "thread-message"
    ? request.action.message.input
    : request.action.thread.input;
}

function assertDeclaredAttachments(request: SubmitRequest): void {
  const referenced = new Set(
    submissionInput(request).flatMap((item) =>
      item.type === "localFile" || item.type === "localImage"
        ? [item.path]
        : [],
    ),
  );

  const declared = new Set<string>();

  for (const attachment of request.attachments) {
    if (declared.has(attachment.path) || !referenced.has(attachment.path)) {
      throw new ApiError(
        400,
        "invalid_request",
        "Each declared attachment must match exactly one attachment in the input",
      );
    }

    declared.add(attachment.path);
  }
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalize);
  }

  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([, entry]) => entry !== undefined)
        .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
        .map(([key, entry]) => [key, canonicalize(entry)]),
    );
  }

  return value;
}

function submissionIntentDigest(request: SubmitRequest): string {
  const declared = new Map(
    request.attachments.map((attachment) => [attachment.path, attachment]),
  );

  const input = submissionInput(request).map((item) => {
    if (item.type !== "localFile" && item.type !== "localImage") {
      return item;
    }

    const attachment = declared.get(item.path);

    if (attachment === undefined) {
      return item;
    }

    const { path: _path, ...rest } = item;

    return {
      ...rest,
      content: { sha256: attachment.sha256, sizeBytes: attachment.sizeBytes },
    };
  });

  const action =
    request.action.kind === "thread-message"
      ? {
          kind: request.action.kind,
          threadId: request.action.threadId,
          diffReview: request.action.diffReview,
          message: { ...request.action.message, input },
        }
      : {
          kind: request.action.kind,
          thread: { ...request.action.thread, input },
        };

  return createHash("sha256")
    .update(JSON.stringify(canonicalize({ version: request.version, action })))
    .digest("hex");
}

async function verifyDeclaredAttachments(
  deps: Pick<AppDeps, "config">,
  args: { projectId: string; request: SubmitRequest },
): Promise<void> {
  const sourceProjectByPath = new Map(
    submissionInput(args.request).flatMap((item) =>
      item.type === "localFile" || item.type === "localImage"
        ? [[item.path, item.sourceProjectId ?? args.projectId] as const]
        : [],
    ),
  );

  for (const attachment of args.request.attachments) {
    const metadata = await readAttachmentMetadata(
      deps.config.dataDir,
      sourceProjectByPath.get(attachment.path) ?? args.projectId,
      attachment.path,
    );

    const bytes = await readAttachmentBytes(metadata);

    const sha256 = Buffer.from(
      await crypto.subtle.digest("SHA-256", new Uint8Array(bytes)),
    ).toString("hex");

    if (
      bytes.byteLength !== attachment.sizeBytes ||
      sha256 !== attachment.sha256
    ) {
      throw new ApiError(
        400,
        "attachment_content_mismatch",
        "An uploaded attachment does not match the content this submission declared",
      );
    }
  }
}

function assertSameIntent(row: SubmissionReceiptRow, digest: string): void {
  if (row.intentDigest !== digest) {
    throw new ApiError(
      409,
      "submission_conflict",
      "This submission ID was already accepted with different content",
    );
  }
}

function toSubmissionReceipt(
  row: SubmissionReceiptRow,
  args: { replayed: boolean; storeId: string },
): SubmissionReceipt {
  return {
    version: SUBMISSION_CONTRACT_VERSION,
    submissionId: row.submissionId,
    storeId: args.storeId,
    action: row.action,
    threadId: row.threadId,
    queuedMessageId: row.queuedMessageId,
    acceptedAt: row.acceptedAt,
    replayed: args.replayed,
  };
}

async function commitSubmission(
  deps: Pick<AppDeps, "db" | "logger">,
  args: {
    protection?: ProtectedAcceptance | undefined;
    action: SubmissionReceiptRow["action"];
    review?: AcceptSubmissionArgs;
    create: (tx: DbTransaction) => AcceptedSubmissionEffect;
    digest: string;
    key: SubmissionReceiptKey;
  },
): Promise<CommittedSubmission> {
  let collected: ReturnType<typeof collectAfterCommit<CommittedSubmission>>;

  const assertWritable = () => {
    if (isServerMoveFrozen(deps.db)) throw serverMovingError();
  };

  try {
    collected = await runImmediateTransactionWithBusyWait(
      deps.db,
      SUBMISSION_WRITE_BUSY_WAIT_MS,
      (tx) =>
        collectAfterCommit((): CommittedSubmission => {
          assertWritable();

          const existing = findSubmissionReceipt(tx, args.key);

          if (args.review)
            assertReviewTarget(
              deps.db,
              args.review,
              existing === null ? tx : undefined,
            );

          if (existing !== null) {
            assertSameIntent(existing, args.digest);

            return { created: false, row: existing };
          }

          const accepted = args.create(tx);
          const bot = args.protection;

          if (bot) {
            bot.ledger.bind(tx, bot.actor, bot.intent, accepted);
            bot.onAccept?.(accepted.threadId);
          }

          const row: SubmissionReceiptRow = {
            ...args.key,
            action: args.action,
            intentDigest: args.digest,
            threadId: accepted.threadId,
            queuedMessageId: accepted.queuedMessageId,
            acceptedAt: Date.now(),
          };

          insertSubmissionReceipt(tx, row);

          return { created: true, row };
        }),
      assertWritable,
    );
  } catch (error) {
    if (error instanceof PrimaryWriteBusyError) {
      deps.logger.warn(
        { submissionId: args.key.submissionId, waitMs: error.waitMs },
        "Refused a submission while the primary write lock was held",
      );

      throw new ApiError(
        503,
        "coordinator_busy",
        "The coordinator could not take its write lock in time; retry the submission",
        true,
      );
    }

    throw error;
  }

  for (const action of collected.actions) {
    try {
      action();
    } catch (error) {
      deps.logger.error(
        { err: error, submissionId: args.key.submissionId },
        "Submission step failed after its commit",
      );
    }
  }

  return collected.result;
}

function reviewTargetChanged() {
  return new ApiError(
    409,
    "review_target_changed",
    "Check the destination chat and account before sending this review.",
  );
}

function assertReviewTarget(
  db: DbConnection,
  args: AcceptSubmissionArgs,
  insert?: DbTransaction,
) {
  const { action } = args.request;

  if (action.kind !== "thread-message" || !action.diffReview) return;
  const review = action.diffReview;

  const ownerUserId = args.ownerUserId ?? LOCAL_OWNER_USER_ID;
  const reviewer = reviewIdentity(insert ?? db, ownerUserId, args.relayUserId);

  let target;

  try {
    target = requirePublicThreadEnvironment(db, action.threadId, ownerUserId);
  } catch (error) {
    if (
      error instanceof ApiError &&
      (error.status === 404 ||
        error.body.code === "thread_environment_unavailable")
    )
      throw reviewTargetChanged();
    throw error;
  }

  const { thread, environment } = target;

  if (
    args.actor.kind !== "owner" ||
    !reviewer ||
    reviewer.authorId !== review.authorId ||
    reviewer.relayUserId !== review.relayUserId ||
    reviewer.membershipGeneration !== review.membershipGeneration ||
    environment.projectId !== review.projectId ||
    environment.hostId !== review.hostId ||
    environment.path !== review.repository ||
    environment.status !== "ready" ||
    thread.ownerUserId !== review.authorId ||
    thread.environmentId !== review.environmentId ||
    thread.projectId !== review.projectId ||
    thread.providerId !== review.providerId ||
    thread.visibility !== "visible" ||
    thread.archivedAt !== null ||
    thread.deletedAt !== null
  ) {
    throw reviewTargetChanged();
  }

  if (insert) {
    const ids = activeGrants({ db: insert }, { kind: "thread", id: thread.id })
      .map((grant) => grant.id)
      .sort();

    if (
      ids.length !== review.grantIds.length ||
      ids.some((id, i) => review.grantIds[i] !== id)
    ) {
      throw new ApiError(
        409,
        "review_audience_changed",
        "Sharing changed. Review who can read the chat before sending.",
      );
    }
  }

  return thread;
}

export async function acceptSubmission(
  deps: LoggedPendingInteractionWorkSessionDeps,
  args: AcceptSubmissionArgs,
): Promise<SubmissionReceipt> {
  const { request } = args;
  const storeId = requireCoordinatorStoreId(deps);

  if (request.storeId !== storeId) {
    throw new ApiError(
      409,
      "store_mismatch",
      "This submission was staged for a different Omnyo store",
    );
  }

  assertDeclaredAttachments(request);

  const ownerUserId = args.ownerUserId ?? LOCAL_OWNER_USER_ID;

  const key: SubmissionReceiptKey = {
    actorKey: args.protection
      ? "bot:" + args.protection.actor
      : submissionActorKey(args.actor, ownerUserId),
    submissionId: request.submissionId,
  };

  const reviewedThread = assertReviewTarget(deps.db, args);

  const digest = args.protection
    ? botDigest([args.protection.intent, submissionIntentDigest(request)])
    : submissionIntentDigest(request);

  const existing = findSubmissionReceipt(deps.db, key);

  if (existing !== null) {
    assertSameIntent(existing, digest);

    return toSubmissionReceipt(existing, { replayed: true, storeId });
  }

  const intent = args.protection?.intent;

  const placed =
    intent &&
    getEnvironment(deps.db, privateEnvironmentPrefix + intent.operationKey);

  const privateId = placed?.id;

  if (
    placed &&
    (!intent ||
      placed.path !== intent.route.environment ||
      placed.hostId !== intent.route.hostId ||
      placed.projectId !== intent.projectId ||
      placed.status !== "ready")
  )
    throw new ApiError(409, "bot_policy_hold", "Private workspace changed.");

  if (request.receiptOnly) {
    throw new ApiError(
      404,
      "submission_not_received",
      "No receipt has been recorded for this submission.",
    );
  }

  if (request.action.kind === "thread-message") {
    const thread =
      reviewedThread ??
      requirePublicThread(
        deps.db,
        request.action.threadId,
        args.protection ? undefined : ownerUserId,
      );

    if (
      args.protection &&
      (thread.ownerUserId !== ownerUserId ||
        !thread.protectionDigest ||
        thread.projectId !== args.protection.intent.projectId)
    )
      throw new ApiError(404, "thread_not_found", "Thread not found");

    await verifyDeclaredAttachments(deps, {
      projectId: thread.projectId,
      request,
    });

    const acceptance = await prepareQueuedMessageAcceptance(deps, {
      actor: args.actor,
      protectedResume: !!args.protection,
      // INVARIANT: Keep the signed/replay payload intact. Only the persisted input is stamped, so retries from older clients still match the original digest.
      payload:
        args.actor.kind === "owner" &&
        !args.protection &&
        !request.action.diffReview
          ? {
              ...request.action.message,
              input: request.action.message.input.map((part) => ({
                ...part,
                submissionId: request.submissionId,
              })),
            }
          : request.action.message,
      thread: privateId ? { ...thread, environmentId: privateId } : thread,
    });

    const committed = await commitSubmission(deps, {
      protection: args.protection,
      action: "thread-message",
      review: args,
      create: (tx) => {
        if (privateId) {
          if (placed?.ownerThreadId !== thread.id)
            throw new ApiError(
              409,
              "bot_policy_hold",
              "Private workspace changed.",
            );
          tx.update(threads)
            .set({ environmentId: privateId })
            .where(eq(threads.id, thread.id))
            .run();
        }

        return {
          queuedMessageId: acceptance.insert(tx, { collapseDuplicates: false })
            .row.id,
          threadId: thread.id,
        };
      },
      digest,
      key,
    });

    if (committed.created) {
      acceptance.announce();
    }

    return toSubmissionReceipt(committed.row, {
      replayed: !committed.created,
      storeId,
    });
  }

  const threadRequest = request.action.thread;

  if (
    threadRequest.originKind === "fork" ||
    threadRequest.pluginSubmission !== undefined
  ) {
    throw new ApiError(
      400,
      "unsupported_submission",
      "Forks and plugin submissions are not accepted through submissions yet",
    );
  }

  await verifyDeclaredAttachments(deps, {
    projectId: threadRequest.projectId,
    request,
  });

  let committed: CommittedSubmission | null = null;

  await (args.createThread ?? createThreadFromRequest)(
    deps,
    {
      ...threadRequest,
      ...(args.actor.kind === "owner" &&
      threadRequest.origin === "app" &&
      !args.protection
        ? {
            input: threadRequest.input.map((part) => ({
              ...part,
              submissionId: request.submissionId,
            })),
          }
        : {}),
      actor: args.actor,
      ownerUserId,
      ...(args.actor.kind === "plugin"
        ? { callerPluginId: args.actor.pluginId }
        : {}),
      ...(args.launchedByThreadId === null
        ? {}
        : { launchedByThreadId: args.launchedByThreadId }),
    },
    {
      ...(privateId && { privateId }),
      acceptQueuedFirstPrompt: async (create) => {
        const outcome = await commitSubmission(deps, {
          protection: args.protection,
          action: "new-thread",
          create: (tx) => {
            args.beforeNewThread?.(tx);

            return create(tx);
          },
          digest,
          key,
        });

        committed = outcome;

        return { created: outcome.created, threadId: outcome.row.threadId };
      },
    },
  );

  if (committed === null) {
    throw new Error("New chat creation ended without accepting its submission");
  }

  const outcome: CommittedSubmission = committed;

  return toSubmissionReceipt(outcome.row, {
    replayed: !outcome.created,
    storeId,
  });
}
