import { replaceEqualDeep, type QueryClient } from "@tanstack/react-query";
import { unstable_batchedUpdates } from "react-dom";
import {
  applyOutboxThreadMessageDelivered,
  beginOutboxThreadMessageTransaction,
} from "@/hooks/cache-owners/outbox-thread-state-cache-owner";
import type { PromptDraftAttachment } from "@omnyo/client-core";
import { pathLooksRuntimeReadable, type PromptInput } from "@omnyo/domain";
import type {
  CreateQueuedMessageRequest,
  CreateThreadRequest,
} from "@omnyo/server-contract";
import { notifyComposerInputAccepted } from "../plugin-composer-handle";
import { removeStagingFollowUp } from "./staging-follow-ups";
import {
  isLocalAuthRequired,
  subscribeLocalAuthRequired,
} from "../local-auth-prompt";
import { wsManager } from "../ws";
import { indexedDbSendOutboxProbe } from "./send-outbox-database";
import {
  createSendOutboxDrainer,
  type SendOutboxDrainer,
} from "./send-outbox-drain";
import {
  createOutboxAttachment,
  createSubmissionId,
  outboxConversationKey,
  resolveOutboxAlias,
  type OutboxAttachment,
  type OutboxEntry,
} from "./send-outbox-entry";
import {
  classifyOutboxFailure,
  sdkSendOutboxTransport,
} from "./send-outbox-failure";
import {
  createIndexedDbSendOutboxStore,
  type SendOutboxStore,
} from "./send-outbox-store";
import {
  clearTurnStartSubmission,
  markTurnStartSubmission,
} from "./turn-start-submissions";

const DRAIN_LOCK = "omnyo-send-outbox-drain-v1";

const EMPTY_ENTRIES: readonly OutboxEntry[] = [];

interface SendOutboxRuntime {
  drainer: SendOutboxDrainer;
  store: SendOutboxStore;
}

let runtime: SendOutboxRuntime | null = null;

let storeId: string | null = null;

let snapshot: readonly OutboxEntry[] = EMPTY_ENTRIES;

let snapshotRevision: symbol | "ready" | undefined;

const snapshotListeners = new Set<() => void>();

const chatAliasListeners = new Set<() => void>();

interface NewChatWaiter {
  pendingChatId: string;
  reject: (error: Error) => void;
  resolve: (accepted: { threadId: string }) => void;
}

const newChatWaiters = new Map<string, NewChatWaiter>();

let outboxQueryClient: QueryClient | null = null;

let wakeListenersAttached = false;

function ensureOutboxWakeListeners(): void {
  if (wakeListenersAttached) {
    return;
  }

  wakeListenersAttached = true;

  const wakeOnRecovery = () => {
    void wakeSendOutboxAfterReconnect();
  };

  wsManager.onConnected(wakeOnRecovery);
  wsManager.onResumed(wakeOnRecovery);

  if (typeof window !== "undefined") {
    window.addEventListener("online", wakeOnRecovery);
  }

  if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") {
        wakeOnRecovery();
      }
    });
  }
}

async function wakeSendOutboxAfterReconnect(): Promise<void> {
  if ((await resolveStoreId()) === null) {
    return;
  }

  const { drainer, store } = ensureRuntime();

  await refreshSnapshot(store);
  drainer.wake();
}

const threadMessagePredictions = new Map<
  string,
  {
    persisted: boolean;
    queryClient: QueryClient;
    settle: () => void;
    discard: () => void;
  }
>();

export function trackOutboxThreadMessage(args: {
  queryClient: QueryClient;
  threadId: string;
  submissionId: string;
}): { discard: () => void } {
  const tx = beginOutboxThreadMessageTransaction({
    ...args,
    connected: wsManager.getConnectionState() === "connected",
  });

  if (tx.startsTurn) markTurnStartSubmission(args.submissionId);

  const prediction = {
    persisted: false,
    queryClient: args.queryClient,
    settle: tx.settle,
    discard() {
      clearTurnStartSubmission(args.submissionId);
      tx.discard();
    },
  };

  threadMessagePredictions.set(args.submissionId, prediction);

  return {
    discard() {
      if (threadMessagePredictions.get(args.submissionId) !== prediction)
        return;
      threadMessagePredictions.delete(args.submissionId);
      prediction.discard();
    },
  };
}

function reconcileThreadMessagePredictions(
  entries: readonly OutboxEntry[],
): void {
  const byId = new Map(entries.map((entry) => [entry.submissionId, entry]));

  for (const [id, prediction] of threadMessagePredictions) {
    const entry = byId.get(id);

    if (entry?.state.kind === "paused") {
      threadMessagePredictions.delete(id);
      prediction.discard();
    } else if (entry === undefined && prediction.persisted) {
      threadMessagePredictions.delete(id);
      prediction.discard();
    }
  }

  const queryClient = outboxQueryClient;

  if (queryClient === null) return;

  for (const entry of entries) {
    if (
      entry.state.kind !== "waiting" ||
      entry.action.kind !== "thread-message" ||
      !("threadId" in entry.action.target) ||
      threadMessagePredictions.has(entry.submissionId)
    )
      continue;
    trackOutboxThreadMessage({
      queryClient,
      submissionId: entry.submissionId,
      threadId: entry.action.target.threadId,
    });
    const prediction = threadMessagePredictions.get(entry.submissionId);

    if (prediction) prediction.persisted = true;
  }
}

async function withDrainLock<TResult>(
  work: () => Promise<TResult>,
  waitForTurn = false,
): Promise<TResult | null> {
  if (typeof navigator === "undefined" || navigator.locks === undefined) {
    return work();
  }

  return navigator.locks.request(
    DRAIN_LOCK,
    { ifAvailable: !waitForTurn },
    async (lock) => (lock === null ? null : work()),
  );
}

async function settleNewChatWaiters(
  store: SendOutboxStore,
  entries: readonly OutboxEntry[],
): Promise<void> {
  for (const [submissionId, waiter] of newChatWaiters) {
    const entry = entries.find((item) => item.submissionId === submissionId);

    if (entry === undefined) {
      const threadId = await store.readAlias(waiter.pendingChatId);

      newChatWaiters.delete(submissionId);

      if (threadId === null) {
        waiter.reject(
          new Error("The new chat was discarded before it was sent."),
        );
      } else {
        waiter.resolve({ threadId });
      }

      continue;
    }

    if (entry.state.kind === "paused") {
      newChatWaiters.delete(submissionId);
      await store.resolvePause(submissionId, {
        kind: "discard",
        pauseId: entry.state.pauseId,
      });
      waiter.reject(new Error(entry.state.message));
    }
  }
}

async function refreshSnapshot(store: SendOutboxStore): Promise<void> {
  const revision = Symbol();
  snapshotRevision = revision;

  // INVARIANT: A settled chat can leave the entry snapshot unchanged.
  for (const listener of chatAliasListeners) listener();

  const entries = await store.list();

  await settleNewChatWaiters(store, entries);

  for (const [index, entry] of entries.entries()) {
    if (
      entry.storeId === storeId &&
      entry.action.kind === "thread-message" &&
      "pendingChatId" in entry.action.target
    )
      entries[index] = await resolveOutboxAlias(entry, store.readAlias);
  }

  if (revision !== snapshotRevision) return;

  const next =
    storeId === null
      ? EMPTY_ENTRIES
      : entries.filter((entry) => entry.storeId === storeId);

  const previous = snapshot;
  snapshot = replaceEqualDeep(previous, next);
  snapshotRevision = "ready";
  reconcileThreadMessagePredictions(snapshot);

  if (previous !== snapshot) {
    for (const listener of snapshotListeners) listener();
  }
}

function ensureRuntime(): SendOutboxRuntime {
  if (runtime !== null) {
    return runtime;
  }

  const store = createIndexedDbSendOutboxStore();
  subscribeLocalAuthRequired(() => drainer.wake());

  let prompting: string | undefined;

  async function offerResume(id: string) {
    if (prompting === id || isLocalAuthRequired()) return;
    prompting = id;
    const { appToast } = await import("@/components/ui/app-toast");
    const { sdk } = await import("../sdk");

    const confirmOwner = async () => {
      if (isLocalAuthRequired()) return false;

      const response = await fetch("/_omnyo/auth/browser/v1/session", {
        cache: "no-store",
        redirect: "error",
      });

      if (
        !response.ok ||
        ((await response.json()) as { authorized?: unknown }).authorized !==
          true
      )
        return false;

      return (
        (await sdk.threads.submissions.contract()).storeId === id &&
        !isLocalAuthRequired()
      );
    };

    const failed = () => {
      prompting = undefined;
      appToast.warning("Messages are still paused.", {
        description:
          "Open the original server as its owner and reload to try again.",
      });
    };

    try {
      if (!(await confirmOwner())) {
        failed();

        return;
      }

      appToast.warning("Waiting messages are paused.", {
        description: "Review them before sending from this browser.",
        duration: Infinity,
        id: "outbox-auth-hold",
        action: {
          label: "Resume sending",
          onClick: () => {
            void withDrainLock(async () => {
              if (!(await confirmOwner()) || !store.resumeAfterAuth)
                throw new Error("Cannot verify the original server");
              await store.resumeAfterAuth(id);
              prompting = undefined;

              return true;
            }, true).then((ok) => {
              if (ok) drainer.wake();
              else failed();
            }, failed);
          },
        },
      });
    } catch {
      failed();
    }
  }

  const drainer = createSendOutboxDrainer({
    suspended: isLocalAuthRequired,
    onHeld: (id) => {
      void offerResume(id);
    },
    classify: classifyOutboxFailure,
    onDelivered: ({ entry, receipt }) => {
      if (
        entry.action.kind === "thread-message" &&
        receipt.action === "thread-message" &&
        "threadId" in entry.action.target &&
        entry.action.target.threadId === receipt.threadId &&
        receipt.storeId === entry.storeId &&
        receipt.submissionId === entry.submissionId
      ) {
        notifyComposerInputAccepted(
          { kind: "thread", threadId: receipt.threadId },
          entry.action.message.input,
        );
      }

      const prediction = threadMessagePredictions.get(entry.submissionId);
      threadMessagePredictions.delete(entry.submissionId);
      const queryClient = prediction?.queryClient ?? outboxQueryClient;

      if (queryClient !== null && entry.action.kind === "thread-message") {
        applyOutboxThreadMessageDelivered({
          entry,
          queryClient,
          receipt,
          triggerRefresh: prediction === undefined,
        });
      }

      prediction?.settle();
    },
    store,
    transport: sdkSendOutboxTransport,
    withDrainLock,
  });

  store.subscribe((staged, remoteAcceptance) => {
    if (remoteAcceptance !== undefined) {
      const entry = snapshot.find(
        (item) =>
          item.submissionId === remoteAcceptance &&
          item.storeId === storeId &&
          item.state.kind === "waiting",
      );

      if (
        entry?.action.kind === "thread-message" &&
        "threadId" in entry.action.target
      ) {
        notifyComposerInputAccepted(
          { kind: "thread", threadId: entry.action.target.threadId },
          entry.action.message.input,
        );
      }
    }

    // INVARIANT: Only a local follow-up publishes its own committed row. A pending read must be superseded.
    const publishedBySender =
      staged?.action.kind === "thread-message" &&
      staged.storeId === storeId &&
      threadMessagePredictions.has(staged.submissionId) &&
      snapshotRevision === "ready" &&
      newChatWaiters.size === 0 &&
      chatAliasListeners.size === 0;

    if (!publishedBySender) void refreshSnapshot(store);
    drainer.wake();
  });
  ensureOutboxWakeListeners();
  runtime = { drainer, store };

  return runtime;
}

async function resolveStoreId(): Promise<string | null> {
  if (storeId !== null) {
    return storeId;
  }

  if (typeof indexedDB === "undefined") {
    return null;
  }

  try {
    storeId = await sdkSendOutboxTransport.readStoreId();

    return storeId;
  } catch {
    if (!(await indexedDbSendOutboxProbe.exists())) {
      return null;
    }

    storeId = await ensureRuntime().store.readKnownStoreId();

    return storeId;
  }
}

export async function isSendOutboxAvailable(): Promise<boolean> {
  return (await resolveStoreId()) !== null;
}

export async function startSendOutbox(queryClient: QueryClient): Promise<void> {
  outboxQueryClient = queryClient;
  ensureOutboxWakeListeners();

  if ((await resolveStoreId()) === null) {
    return;
  }

  const { drainer, store } = ensureRuntime();

  await refreshSnapshot(store);
  drainer.wake();
}

export async function buildOutboxMessageInput(args: {
  attachments: readonly PromptDraftAttachment[];
  input: PromptInput[];
  sourceOf: (attachment: PromptDraftAttachment) => File | null;
}): Promise<{ attachments: OutboxAttachment[]; input: PromptInput[] }> {
  const staged = new Map<string, OutboxAttachment>();

  for (const attachment of args.attachments) {
    const source = args.sourceOf(attachment);

    if (source === null || staged.has(attachment.path)) {
      continue;
    }

    staged.set(
      attachment.path,
      await createOutboxAttachment({
        blob: source,
        ...(source.type.length > 0 ? { mimeType: source.type } : {}),
        name: attachment.name,
        uploadedPath: attachment.path,
      }),
    );
  }

  return {
    attachments: [...staged.values()],
    input: args.input.map((item) => {
      if (item.type !== "localFile" && item.type !== "localImage") {
        return item;
      }

      const attachment = staged.get(item.path);

      return attachment === undefined
        ? item
        : { ...item, path: attachment.token };
    }),
  };
}

export async function stageThreadMessageInOutbox(args: {
  submissionId: string;
  attachments: OutboxAttachment[];
  message: CreateQueuedMessageRequest;
  projectId: string;
  threadId: string;
}): Promise<"staged" | "unavailable"> {
  const resolvedStoreId = await resolveStoreId();

  if (resolvedStoreId === null) {
    return "unavailable";
  }

  const { store } = ensureRuntime();

  const staged = await store.stage({
    submissionId: args.submissionId,
    storeId: resolvedStoreId,
    createdAt: Date.now(),
    action: {
      kind: "thread-message",
      projectId: args.projectId,
      target: { threadId: args.threadId },
      message: args.message,
    },
    attachments: args.attachments,
  });

  const prediction = threadMessagePredictions.get(staged.submissionId);

  if (prediction) prediction.persisted = true;

  snapshot = [
    ...snapshot.filter((entry) => entry.submissionId !== staged.submissionId),
    staged,
  ];

  unstable_batchedUpdates(() => {
    removeStagingFollowUp(staged.submissionId);

    for (const listener of snapshotListeners) listener();
  });

  return "staged";
}

export interface NewChatOutboxContext {
  onStaged: (() => void) | undefined;
  pendingChatId: string;
}

export async function createThreadThroughOutbox(args: {
  onStaged: (() => void) | undefined;
  pendingChatId: string;
  thread: CreateThreadRequest;
}): Promise<{ threadId: string; input: CreateThreadRequest["input"] } | null> {
  const resolvedStoreId = await resolveStoreId();

  if (resolvedStoreId === null) {
    return null;
  }

  const { drainer, store } = ensureRuntime();
  const submissionId = createSubmissionId();
  const input = args.thread.input.map((part) => ({ ...part, submissionId }));

  await store.stage({
    submissionId,
    storeId: resolvedStoreId,
    createdAt: Date.now(),
    action: {
      kind: "new-thread",
      pendingChatId: args.pendingChatId,
      thread: { ...args.thread, input },
    },
    attachments: [],
  });

  const accepted = new Promise<{ threadId: string }>((resolve, reject) => {
    newChatWaiters.set(submissionId, {
      pendingChatId: args.pendingChatId,
      reject,
      resolve,
    });
  });

  args.onStaged?.();
  drainer.wake();

  return { ...(await accepted), input };
}

export async function readOutboxChatAlias(
  pendingChatId: string,
): Promise<string | null> {
  if ((await resolveStoreId()) === null) {
    return null;
  }

  return ensureRuntime().store.readAlias(pendingChatId);
}

export function subscribeOutboxChatAliases(listener: () => void): () => void {
  chatAliasListeners.add(listener);

  return () => {
    chatAliasListeners.delete(listener);
  };
}

function hasMachineLocalInput(
  input: PromptInput[],
  attachments: OutboxAttachment[],
) {
  return input.some((item) => {
    if (item.type === "localFile" || item.type === "localImage")
      return (
        pathLooksRuntimeReadable(item.path) &&
        !attachments.some(({ token }) => token === item.path)
      );

    return (
      item.type === "text" &&
      item.mentions.some(
        ({ resource }) =>
          (resource.kind === "path" || resource.kind === "attachment") &&
          pathLooksRuntimeReadable(resource.path),
      )
    );
  });
}

export async function retryOutboxEntry(
  submissionId: string,
  pauseId?: string,
): Promise<void> {
  const { drainer, store } = ensureRuntime();
  const entry = snapshot.find((item) => item.submissionId === submissionId);

  if (entry?.state.kind !== "paused" || entry.state.pauseId !== pauseId) return;

  const { action } = entry;
  let expectedEnvironmentId: string | undefined;

  if (
    entry.state.code === "placement_refused" &&
    action.kind === "thread-message" &&
    "threadId" in action.target
  ) {
    const { sdk } = await import("../sdk");
    const { threadId } = action.target;
    const thread = await sdk.threads.get({ threadId });

    if (
      thread.id !== threadId ||
      thread.projectId !== action.projectId ||
      !thread.environmentId
    )
      throw new Error(
        "Could not verify this chat’s machine. Refresh the chat and try again.",
      );

    if (
      thread.environmentId !== action.message.expectedEnvironmentId &&
      hasMachineLocalInput(action.message.input, entry.attachments)
    )
      throw new Error(
        "This message uses local files. Reattach them on the new machine before sending.",
      );

    expectedEnvironmentId = thread.environmentId;
  }

  await store.resolvePause(submissionId, {
    kind: "retry",
    pauseId,
    expectedEnvironmentId,
  });
  drainer.wake();
}

export async function discardOutboxEntry(
  submissionId: string,
  pauseId?: string,
): Promise<void> {
  await ensureRuntime().store.resolvePause(submissionId, {
    kind: "discard",
    pauseId,
  });
}

export function subscribeSendOutbox(listener: () => void): () => void {
  snapshotListeners.add(listener);

  return () => {
    snapshotListeners.delete(listener);
  };
}

export function readSendOutboxSnapshot(): readonly OutboxEntry[] {
  return snapshot;
}

export function outboxEntriesForConversation(
  entries: readonly OutboxEntry[],
  conversationKey: string,
): OutboxEntry[] {
  return entries.filter(
    (entry) => outboxConversationKey(entry.action) === conversationKey,
  );
}
