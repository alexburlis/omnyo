import type { PromptInput } from "@omnyo/domain";
import {
  SUBMISSION_CONTRACT_VERSION,
  type SubmissionReceipt,
  type SubmitRequest,
} from "@omnyo/server-contract";
import { createRandomUuid } from "../random-uuid";
import {
  outboxConversationKey,
  resolveOutboxAlias,
  type OutboxEntry,
} from "./send-outbox-entry";
import type { SendOutboxStore } from "./send-outbox-store";

const RETRY_DELAYS_MS = [1_000, 2_000, 4_000, 8_000, 16_000, 30_000];

export interface SendOutboxTransport {
  readStoreId(): Promise<string | null>;
  submit(request: SubmitRequest): Promise<SubmissionReceipt>;
  upload(args: {
    blob: Blob;
    mimeType: string | undefined;
    name: string;
    projectId: string;
  }): Promise<string>;
}

export type OutboxDeliveryFailure =
  | { kind: "retry" }
  | { kind: "terminal"; code: string; message: string };

export interface DeliveredOutboxEntry {
  entry: OutboxEntry;
  receipt: SubmissionReceipt;
}

export interface SendOutboxDrainResult {
  delivered: DeliveredOutboxEntry[];
  outcome: "idle" | "retry" | "unsupported";
}

interface SendOutboxDrainDeps {
  suspended?: () => boolean;
  onHeld?: (storeId: string) => void;
  classify: (error: unknown) => OutboxDeliveryFailure;
  onDelivered?: (delivered: DeliveredOutboxEntry) => void;
  store: SendOutboxStore;
  transport: SendOutboxTransport;
}

function withUploadedPaths(
  input: PromptInput[],
  pathByToken: ReadonlyMap<string, string>,
): PromptInput[] {
  return input.map((item) => {
    if (item.type !== "localFile" && item.type !== "localImage") {
      return item;
    }

    const path = pathByToken.get(item.path);

    return path === undefined ? item : { ...item, path };
  });
}

class AuthHold extends Error {}

async function assertCanSend(deps: SendOutboxDrainDeps, storeId: string) {
  if (
    deps.suspended?.() ||
    (await deps.store.authHeld?.(storeId)) ||
    deps.suspended?.()
  )
    throw new AuthHold();
}

async function uploadMissingAttachments(
  deps: SendOutboxDrainDeps,
  entry: OutboxEntry,
): Promise<Map<string, string>> {
  const pathByToken = new Map<string, string>();

  const projectId =
    entry.action.kind === "new-thread"
      ? entry.action.thread.projectId
      : entry.action.projectId;

  for (const attachment of entry.attachments) {
    if (attachment.uploadedPath !== null) {
      pathByToken.set(attachment.token, attachment.uploadedPath);
      continue;
    }

    await assertCanSend(deps, entry.storeId);

    const path = await deps.transport.upload({
      blob: attachment.blob,
      mimeType: attachment.mimeType,
      name: attachment.name,
      projectId,
    });

    await deps.store.recordUpload({
      path,
      submissionId: entry.submissionId,
      token: attachment.token,
    });
    pathByToken.set(attachment.token, path);
  }

  return pathByToken;
}

async function deliverEntry(
  deps: SendOutboxDrainDeps,
  args: { entry: OutboxEntry; storeId: string; threadId: string | null },
): Promise<DeliveredOutboxEntry> {
  const { entry } = args;
  const pathByToken = await uploadMissingAttachments(deps, entry);

  const deliveredEntry: OutboxEntry =
    entry.attachments.length === 0
      ? entry
      : {
          ...entry,
          attachments: entry.attachments.map((attachment) => ({
            ...attachment,
            uploadedPath:
              pathByToken.get(attachment.token) ?? attachment.uploadedPath,
          })),
        };

  const attachments = entry.attachments.flatMap((attachment) => {
    const path = pathByToken.get(attachment.token);

    return path === undefined
      ? []
      : [{ path, sha256: attachment.sha256, sizeBytes: attachment.sizeBytes }];
  });

  await assertCanSend(deps, args.storeId);

  if (entry.action.kind === "new-thread") {
    const receipt = await deps.transport.submit({
      version: SUBMISSION_CONTRACT_VERSION,
      submissionId: entry.submissionId,
      storeId: args.storeId,
      action: {
        kind: "new-thread",
        thread: {
          ...entry.action.thread,
          input: withUploadedPaths(entry.action.thread.input, pathByToken),
        },
      },
      attachments,
    });

    return { entry: deliveredEntry, receipt };
  }

  if (args.threadId === null) {
    throw new Error("A waiting message has no chat to go to");
  }

  const message = {
    ...entry.action.message,
    input: withUploadedPaths(entry.action.message.input, pathByToken),
  };

  const receipt = await deps.transport.submit({
    version: SUBMISSION_CONTRACT_VERSION,
    submissionId: entry.submissionId,
    storeId: args.storeId,
    action: { kind: "thread-message", threadId: args.threadId, message },
    attachments,
  });

  return {
    entry: { ...deliveredEntry, action: { ...entry.action, message } },
    receipt,
  };
}

export async function drainSendOutbox(
  deps: SendOutboxDrainDeps,
): Promise<SendOutboxDrainResult> {
  if (deps.suspended?.()) return { delivered: [], outcome: "idle" };
  let storeId: string | null;

  try {
    storeId = await deps.transport.readStoreId();
  } catch {
    return { delivered: [], outcome: "retry" };
  }

  if (storeId === null) {
    return { delivered: [], outcome: "unsupported" };
  }

  const [knownStoreId, pending] = await Promise.all([
    deps.store.readKnownStoreId(),
    deps.store.list(),
  ]);

  if (knownStoreId !== storeId) {
    await deps.store.rememberStoreId(storeId);
  }

  const entries = pending.filter((entry) => entry.storeId === storeId);

  const pendingCreations = new Set(
    entries.flatMap((entry) =>
      entry.action.kind === "new-thread" ? [entry.action.pendingChatId] : [],
    ),
  );

  const blocked = new Set<string>();
  const delivered: DeliveredOutboxEntry[] = [];

  for (const pendingEntry of entries) {
    const entry = await resolveOutboxAlias(pendingEntry, deps.store.readAlias);
    const conversation = outboxConversationKey(entry.action);

    if (blocked.has(conversation)) continue;

    if (entry.state.kind === "paused") {
      blocked.add(conversation);
      continue;
    }

    let threadId: string | null = null;

    if (entry.action.kind === "thread-message") {
      if ("pendingChatId" in entry.action.target) {
        blocked.add(conversation);

        if (!pendingCreations.has(conversation)) {
          await deps.store.setState(entry.submissionId, {
            kind: "paused",
            pauseId: createRandomUuid(),
            code: "chat_not_created",
            message: "The chat this message was written for was not created.",
          });
        }

        continue;
      }

      threadId = entry.action.target.threadId;
    }

    try {
      const delivery = await deliverEntry(deps, { entry, storeId, threadId });
      deps.onDelivered?.(delivery);

      await deps.store.settle({
        alias:
          entry.action.kind === "new-thread"
            ? {
                pendingChatId: entry.action.pendingChatId,
                threadId: delivery.receipt.threadId,
              }
            : null,
        submissionId: entry.submissionId,
      });
      pendingCreations.delete(conversation);
      delivered.push(delivery);
    } catch (error) {
      if (deps.suspended?.()) return { delivered, outcome: "idle" };

      if (error instanceof AuthHold) {
        deps.onHeld?.(storeId);

        return { delivered, outcome: "idle" };
      }

      const failure = deps.classify(error);

      if (failure.kind === "retry") {
        return { delivered, outcome: "retry" };
      }

      await deps.store.setState(entry.submissionId, {
        kind: "paused",
        pauseId: createRandomUuid(),
        code: failure.code,
        message: failure.message,
      });
      blocked.add(conversation);
    }
  }

  return { delivered, outcome: "idle" };
}

export interface SendOutboxDrainer {
  dispose(): void;
  wake(): void;
}

interface SendOutboxDrainerDeps extends SendOutboxDrainDeps {
  onDelivered: (delivered: DeliveredOutboxEntry) => void;
  withDrainLock: <TResult>(
    work: () => Promise<TResult>,
  ) => Promise<TResult | null>;
}

type SendOutboxDrainState =
  | { kind: "idle"; retryAttempt: number }
  | { kind: "draining"; rerunRequested: boolean; retryAttempt: number }
  | {
      kind: "retry-scheduled";
      timer: ReturnType<typeof setTimeout>;
      retryAttempt: number;
    }
  | { kind: "stopped" };

export function createSendOutboxDrainer(
  deps: SendOutboxDrainerDeps,
): SendOutboxDrainer {
  let state: SendOutboxDrainState = { kind: "idle", retryAttempt: 0 };

  const readState = (): SendOutboxDrainState => state;

  const clearScheduledRetry = (): void => {
    if (state.kind === "retry-scheduled") {
      clearTimeout(state.timer);
      state = { kind: "idle", retryAttempt: state.retryAttempt };
    }
  };

  const run = async (): Promise<void> => {
    if (state.kind === "stopped") {
      return;
    }

    if (state.kind === "draining") {
      state.rerunRequested = true;

      return;
    }

    clearScheduledRetry();
    const retryAttempt = state.kind === "idle" ? state.retryAttempt : 0;

    state = {
      kind: "draining",
      rerunRequested: false,
      retryAttempt,
    };

    let outcome: SendOutboxDrainResult["outcome"] | undefined;

    try {
      const result = await deps.withDrainLock(() => drainSendOutbox(deps));
      outcome = result?.outcome ?? "retry";
    } catch {
      // INVARIANT: A rejected lock or storage operation must release the draining state.
      outcome = "retry";

      if (retryAttempt === 0 && readState().kind !== "stopped")
        console.warn("Could not drain the send outbox. Retrying.");
    }

    const currentState = readState();

    if (currentState.kind !== "draining") {
      return;
    }

    const rerunRequested = currentState.rerunRequested;
    const currentRetryAttempt = currentState.retryAttempt;

    if (deps.suspended?.()) {
      state = { kind: "idle", retryAttempt: 0 };

      return;
    }

    if (outcome === "retry") {
      if (rerunRequested) {
        state = { kind: "idle", retryAttempt: 0 };
        await run();

        return;
      }

      const delay =
        RETRY_DELAYS_MS[
          Math.min(currentRetryAttempt, RETRY_DELAYS_MS.length - 1)
        ] ?? RETRY_DELAYS_MS[RETRY_DELAYS_MS.length - 1]!;

      const nextRetryAttempt = currentRetryAttempt + 1;

      const timer = setTimeout(() => {
        if (state.kind !== "retry-scheduled" || state.timer !== timer) {
          return;
        }

        state = { kind: "idle", retryAttempt: nextRetryAttempt };
        void run();
      }, delay);

      state = {
        kind: "retry-scheduled",
        timer,
        retryAttempt: nextRetryAttempt,
      };

      return;
    }

    state = { kind: "idle", retryAttempt: 0 };

    if (rerunRequested) {
      await run();
    }
  };

  return {
    dispose() {
      clearScheduledRetry();
      state = { kind: "stopped" };
    },
    wake() {
      if (state.kind === "stopped") {
        return;
      }

      if (state.kind === "draining") {
        state.rerunRequested = true;

        return;
      }

      clearScheduledRetry();
      state = { kind: "idle", retryAttempt: 0 };

      if (!deps.suspended?.()) void run();
    },
  };
}
