import {
  startTransition,
  useMemo,
  useSyncExternalStore,
  type ComponentType,
} from "react";
import { QueryClient } from "@tanstack/react-query";
import { assertNever } from "@omnyo/domain/core-ui";
import type { AppCreateThreadRequest } from "@omnyo/client-core";
import type { z } from "zod";
import {
  pendingChatDescriptorsSchema as descriptorsSchema,
  assertBrowserStorageMigrationV1,
} from "./legacy-browser-storage-v1";
import { createRandomUuid } from "./random-uuid";
import {
  projectInboxFamily,
  type InboxEntry,
  type InboxFamilyFacts,
  type PromptInput,
  type ThreadQueuedMessage,
} from "@omnyo/domain";
import type {
  CreateThreadRequest,
  ThreadResponse,
} from "@omnyo/server-contract";
import type { PromptDraftScope } from "@/hooks/usePromptDraftStorage";
import type { NewThreadComposerSubmission } from "@/components/promptbox/NewThreadComposer";
import type { SendThreadMessageMutationRequest } from "@/hooks/mutations/mutation-request-types";
import {
  aliasComposerSendThread,
  reserveComposerSend,
  type ComposerSendSlot,
} from "./composer-send-queue";
import {
  cancelVoiceTranscriptionJob,
  combineCapturedVoiceTranscriptions,
  createCapturedVoiceForJob,
  retryVoiceTranscriptionJob,
  VoiceTranscriptionCancelledError,
  VoiceTranscriptionFailedError,
  type OptimisticVoiceMeta,
} from "./voice-transcription-store";

import { pendingThreadDraftDestinationV1 } from "./prompt-draft-recovery-v1";
import {
  predictInboxSnapshot,
  type InboxPrediction,
} from "@/hooks/cache-owners/inbox-snapshot-cache-owner";
import { withInboxEntry, type InboxPredict } from "./inbox-predictions";
import { getCachedSidebarNavigationThreads } from "@/hooks/cache-owners/query-cache";

const STORAGE_KEY = "omnyo.pending-chats.v1";

const preservingDescriptorsSchema = descriptorsSchema.element
  .passthrough()
  .array();

const storedDescriptors = new Map<
  string,
  z.infer<typeof preservingDescriptorsSchema>[number]
>();

export interface PendingChatMessage {
  id: string;
  input: readonly PromptInput[];
  hasAttachments: boolean;
  pendingVoice?: OptimisticVoiceMeta;
  status: "waiting" | "accepted" | "failed";
}

export interface PendingChatVoiceFailure {
  jobIds: readonly string[];
  durationMs: number;
  reason: string;
}

export type PendingChatRequest = NewThreadComposerSubmission &
  Pick<CreateThreadRequest, "sectionId" | "pinned"> &
  Partial<Pick<CreateThreadRequest, "originKind" | "sourceThreadId">>;

interface PendingChatHandoff {
  sourceThreadId: string;
  previousHandoffIds: ReadonlySet<string>;
}

export interface PendingChatSnapshot {
  id: string;
  projectId: string;
  realThreadId: string | null;
  request: PendingChatRequest | null;
  createdAt: number | null;
  handoff: PendingChatHandoff | null;
  voiceFailure: PendingChatVoiceFailure | null;
  status:
    | "creating"
    | "opening"
    | "open-failed"
    | "ready"
    | "failed"
    | "cancelled"
    | "interrupted";
  messages: readonly PendingChatMessage[];
}

type CreatedChat = Pick<ThreadResponse, "id">;

type PrepareChat = (
  threadId: string,
  pendingDetails?: AppCreateThreadRequest,
) => Promise<void>;

type PendingChatInboxPredictor = ReturnType<typeof predictPendingChatInbox>;

type PendingChatLifecycle =
  | {
      kind: "creating";
      attemptId: number;
      request: PendingChatRequest;
      createdAt: number;
      handoff: PendingChatHandoff | null;
      messages: readonly PendingChatMessage[];
      creation: Promise<CreatedChat> | null;
      retryCreation: (() => Promise<CreatedChat>) | null;
      inbox: PendingChatInboxPredictor | null;
    }
  | {
      kind: "failed";
      request: PendingChatRequest;
      createdAt: number;
      handoff: PendingChatHandoff | null;
      messages: readonly PendingChatMessage[];
      voiceFailure: PendingChatVoiceFailure | null;
      creation: Promise<CreatedChat> | null;
      retryCreation: (() => Promise<CreatedChat>) | null;
    }
  | {
      kind: "cancelled";
      request: PendingChatRequest | null;
      createdAt: number | null;
      handoff: PendingChatHandoff | null;
      creation: Promise<CreatedChat> | null;
    }
  | { kind: "interrupted" }
  | {
      kind: "opening";
      realThreadId: string;
      request: PendingChatRequest | null;
      createdAt: number | null;
      handoff: PendingChatHandoff | null;
      messages: readonly PendingChatMessage[];
      creation: Promise<CreatedChat> | null;
    }
  | {
      kind: "open-failed";
      realThreadId: string;
      request: PendingChatRequest | null;
      createdAt: number | null;
      handoff: PendingChatHandoff | null;
      messages: readonly PendingChatMessage[];
      creation: Promise<CreatedChat> | null;
    }
  | {
      kind: "ready";
      realThreadId: string;
      request: PendingChatRequest | null;
      createdAt: number | null;
      handoff: PendingChatHandoff | null;
      messages: readonly PendingChatMessage[];
      creation: Promise<CreatedChat> | null;
    };

interface PendingChatEntry {
  id: string;
  projectId: string;
  lifecycle: PendingChatLifecycle;
  nextAttemptId: number;
  snapshot: PendingChatSnapshot;
  send:
    | ((request: SendThreadMessageMutationRequest) => Promise<unknown>)
    | null;
  renderer: ComponentType<{ pendingId: string }> | null;
  prepare: PrepareChat | null;
  queueOwner: object | null;
  handoffPending: boolean;
  retirement: PendingChatRetirement | null;
}

function getEntryRealThreadId(lifecycle: PendingChatLifecycle): string | null {
  switch (lifecycle.kind) {
    case "opening":
    case "open-failed":
    case "ready":
      return lifecycle.realThreadId;
    case "creating":
    case "failed":
    case "cancelled":
    case "interrupted":
      return null;
    default:
      return assertNever(lifecycle);
  }
}

function getEntryCreation(
  lifecycle: PendingChatLifecycle,
): Promise<CreatedChat> | null {
  return lifecycle.kind === "interrupted" ? null : lifecycle.creation;
}

function getEntryMessages(
  lifecycle: PendingChatLifecycle,
): readonly PendingChatMessage[] {
  return lifecycle.kind === "cancelled" || lifecycle.kind === "interrupted"
    ? []
    : lifecycle.messages;
}

function withEntryMessages(
  lifecycle: PendingChatLifecycle,
  messages: readonly PendingChatMessage[],
): PendingChatLifecycle {
  if (lifecycle.kind === "cancelled" || lifecycle.kind === "interrupted") {
    return lifecycle;
  }

  return { ...lifecycle, messages };
}

function deriveSnapshot(entry: PendingChatEntry): PendingChatSnapshot {
  const { lifecycle } = entry;
  const descriptor = storedDescriptors.get(entry.id);

  return {
    ...descriptor,
    id: entry.id,
    projectId: entry.projectId,
    realThreadId: getEntryRealThreadId(lifecycle),
    request: lifecycle.kind === "interrupted" ? null : lifecycle.request,
    createdAt: lifecycle.kind === "interrupted" ? null : lifecycle.createdAt,
    handoff: lifecycle.kind === "interrupted" ? null : lifecycle.handoff,
    voiceFailure: lifecycle.kind === "failed" ? lifecycle.voiceFailure : null,
    status: lifecycle.kind,
    messages: getEntryMessages(lifecycle),
  };
}

interface PendingChatRetirement {
  at: number;
  composerHeight: number | null;
}

const RECENT_HANDOFF_WINDOW_MS = 1_000;

const PENDING_CHAT_TITLE_LENGTH = 200;

export function pendingChatPreview(
  request: Pick<PendingChatRequest, "input">,
): string | null {
  const text = request.input
    .flatMap((input) => (input.type === "text" ? [input.text] : []))
    .join(" ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, PENDING_CHAT_TITLE_LENGTH);

  return text.length === 0 ? null : text;
}

export type PendingChatHeldMessage = Pick<
  ThreadQueuedMessage,
  "id" | "sendAt" | "waitingOn"
>;

export function pendingChatHeldMessage(
  id: string,
  request: Pick<PendingChatRequest, "expectedPluginWait" | "sendAt">,
  now = Date.now(),
): PendingChatHeldMessage | null {
  if (request.expectedPluginWait !== undefined)
    return {
      id: `${id}:initial`,
      sendAt: null,
      waitingOn: request.expectedPluginWait,
    };

  if (request.sendAt !== undefined && request.sendAt > now)
    return {
      id: `${id}:initial`,
      sendAt: request.sendAt,
      waitingOn: { kind: "time" },
    };

  return null;
}

const UNASSESSED: InboxFamilyFacts["assessment"] = {
  ask: null,
  recap: null,
  fresh: false,
  availability: "missing",
  reason: "",
  suggestion: false,
  archiveReady: false,
  archiveEligible: false,
};

function pendingChatInboxEntry(
  threadId: string,
  projectId: string,
  request: PendingChatRequest,
  createdAt: number,
): InboxEntry | null {
  const held = pendingChatHeldMessage(threadId, request, createdAt);

  if (held?.waitingOn?.kind === "plugin") return null;
  const title = pendingChatPreview(request) ?? "New chat";
  const sendAt = held?.sendAt ?? null;

  return projectInboxFamily({
    rootId: threadId,
    projectId,
    title,
    createdAt,
    archivedAt: null,
    shelvedAt: null,
    automationId: null,
    chats: [
      {
        threadId,
        title,
        isRoot: true,
        running: sendAt === null,
        working: sendAt === null,
        runningLabel: "Starting",
        runningProgress: null,
        waitingLabel: null,
        queuedOwnerWork: false,
        checkingWaitId: null,
        requiredQuestions: [],
        optionalQuestions: [],
        failure: null,
        hostEpisode: null,
        coverageGap: null,
      },
    ],
    receipts: [],
    waits:
      sendAt === null
        ? []
        : [
            {
              id: `${threadId}:send-later`,
              threadId,
              kind: "send-later",
              status: "live",
              forText: "Your message sends",
              createdBy: "owner",
              ownerAccepted: true,
              deadline: sendAt,
              nextCheckAt: null,
              checkCount: 0,
              reminderAt: null,
              readiness: "all",
              conditions: [],
              proposalKind: null,
              proposalReceiptId: null,
              questionId: null,
              behindTitle: null,
            },
          ],
    waiters: [],
    assessment: UNASSESSED,
  });
}

function showPendingChatInInbox(entry: InboxEntry): InboxPredict {
  return (snapshot) => withInboxEntry(snapshot, entry.threadId, entry);
}

function predictPendingChatInbox(
  queueOwner: object,
  id: string,
  request: PendingChatRequest,
  createdAt: number,
): {
  created: (threadId: string) => void;
  failed: () => void;
} {
  const entry = pendingChatInboxEntry(
    id,
    request.projectId,
    request,
    createdAt,
  );

  const prediction: InboxPrediction | null =
    entry === null || !(queueOwner instanceof QueryClient)
      ? null
      : (() => {
          let created: InboxPrediction | null = null;
          startTransition(() => {
            created = predictInboxSnapshot(
              queueOwner,
              showPendingChatInInbox(entry),
            );
          });

          return created;
        })();

  return {
    created(threadId) {
      const real = pendingChatInboxEntry(
        threadId,
        request.projectId,
        request,
        createdAt,
      );

      if (prediction === null || real === null) return;
      prediction.replace(showPendingChatInInbox(real));
      prediction.settle();
    },
    failed() {
      prediction?.discard();
    },
  };
}

const entries = new Map<string, PendingChatEntry>();

const reservedMessages = new WeakMap<
  ComposerSendSlot,
  { id: string; submitted: boolean }
>();

const allListeners = new Set<() => void>();

const listenersById = new Map<string, Set<() => void>>();

let snapshots: readonly PendingChatSnapshot[] = [];

let restored = false;

function restoreDescriptors(): void {
  if (restored || typeof window === "undefined") return;
  assertBrowserStorageMigrationV1();

  try {
    const raw = window.sessionStorage.getItem(STORAGE_KEY);

    const descriptors =
      raw === null ? [] : preservingDescriptorsSchema.parse(JSON.parse(raw));

    for (const descriptor of descriptors) {
      storedDescriptors.set(descriptor.id, descriptor);

      const lifecycle: PendingChatLifecycle =
        descriptor.realThreadId === null
          ? { kind: "interrupted" }
          : {
              kind: "ready",
              realThreadId: descriptor.realThreadId,
              request: null,
              createdAt: null,
              handoff: null,
              messages: [],
              creation: null,
            };

      const entry: PendingChatEntry = {
        id: descriptor.id,
        projectId: descriptor.projectId,
        lifecycle,
        nextAttemptId: 0,
        snapshot: {
          ...descriptor,
          request: null,
          createdAt: null,
          handoff: null,
          voiceFailure: null,
          messages: [],
          status: lifecycle.kind,
        },
        send: null,
        renderer: null,
        prepare: null,
        queueOwner: null,
        handoffPending: false,
        retirement: null,
      };

      entry.snapshot = deriveSnapshot(entry);
      entries.set(descriptor.id, entry);
    }

    snapshots = [...entries.values()].map((entry) => entry.snapshot);
    restored = true;
  } catch {
    throw new Error(
      "Saved pending chat destinations contain unsupported data. Their original bytes were preserved.",
    );
  }
}

let descriptorPersistTimer: ReturnType<typeof setTimeout> | null = null;

let descriptorFlushRegistered = false;

function flushStoredDescriptors(): void {
  if (descriptorPersistTimer !== null) {
    clearTimeout(descriptorPersistTimer);
    descriptorPersistTimer = null;
  }

  if (typeof window === "undefined") return;

  try {
    const persisted = [...entries.values()].map(
      ({ id, projectId, lifecycle }) => ({
        ...storedDescriptors.get(id),
        id,
        projectId,
        realThreadId: getEntryRealThreadId(lifecycle),
      }),
    );

    window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(persisted));
  } catch (error) {
    console.warn(
      "Pending chat destinations are retained in memory only",
      error,
    );
  }
}

function ensureDescriptorFlushListener(): void {
  if (descriptorFlushRegistered || typeof window === "undefined") return;
  descriptorFlushRegistered = true;
  window.addEventListener("beforeunload", flushStoredDescriptors);
  window.addEventListener("pagehide", flushStoredDescriptors);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") {
      flushStoredDescriptors();
    }
  });
}

function persistStoredDescriptors(): void {
  if (typeof window === "undefined") return;
  ensureDescriptorFlushListener();

  if (descriptorPersistTimer !== null) return;
  descriptorPersistTimer = setTimeout(flushStoredDescriptors, 50);
}

function listViewChanged(
  previous: PendingChatSnapshot,
  next: PendingChatSnapshot,
): boolean {
  return (
    previous.status !== next.status ||
    previous.realThreadId !== next.realThreadId ||
    previous.request !== next.request ||
    previous.messages[0]?.pendingVoice !== next.messages[0]?.pendingVoice
  );
}

function publish(
  entryId?: string,
  options: { persistDescriptors?: boolean; isNew?: boolean } = {},
): void {
  const { persistDescriptors = false, isNew = false } = options;
  let notifyAll = isNew || entryId === undefined;

  if (entryId !== undefined) {
    const entry = entries.get(entryId);

    if (entry) {
      const previous = entry.snapshot;
      const next = deriveSnapshot(entry);
      entry.snapshot = next;
      snapshots = [...entries.values()].map((item) => item.snapshot);

      if (!notifyAll && listViewChanged(previous, next)) {
        notifyAll = true;
      }
    }
  } else {
    for (const entry of entries.values()) {
      entry.snapshot = deriveSnapshot(entry);
    }

    snapshots = [...entries.values()].map((entry) => entry.snapshot);
  }

  if (persistDescriptors) {
    persistStoredDescriptors();
  }

  if (entryId !== undefined) {
    const listeners = listenersById.get(entryId);

    if (listeners) {
      for (const listener of [...listeners]) listener();
    }
  } else {
    for (const listeners of listenersById.values()) {
      for (const listener of [...listeners]) listener();
    }
  }

  if (notifyAll) {
    for (const listener of [...allListeners]) listener();
  }
}

function subscribeAll(listener: () => void): () => void {
  allListeners.add(listener);

  return () => allListeners.delete(listener);
}

function subscribeEntry(id: string, listener: () => void): () => void {
  let listeners = listenersById.get(id);

  if (!listeners) {
    listeners = new Set();
    listenersById.set(id, listeners);
  }

  listeners.add(listener);

  return () => {
    const set = listenersById.get(id);

    if (!set) return;
    set.delete(listener);

    if (set.size === 0) listenersById.delete(id);
  };
}

export function isPendingChatId(threadId: string): boolean {
  return threadId.startsWith("pending_");
}

export function getPendingChatSnapshot(id: string): PendingChatSnapshot | null {
  restoreDescriptors();

  return entries.get(id)?.snapshot ?? null;
}

export function getPendingChatRenderer(
  id: string,
): ComponentType<{ pendingId: string }> | null {
  restoreDescriptors();

  return entries.get(id)?.renderer ?? null;
}

export function usePendingChat(id: string): PendingChatSnapshot | null {
  const subscribe = useMemo(
    () => (listener: () => void) => subscribeEntry(id, listener),
    [id],
  );

  return useSyncExternalStore(
    subscribe,
    () => getPendingChatSnapshot(id),
    () => null,
  );
}

export function usePendingChats(): readonly PendingChatSnapshot[] {
  restoreDescriptors();

  return useSyncExternalStore(
    subscribeAll,
    () => snapshots,
    () => snapshots,
  );
}

export function resolvePendingThreadDraftScope(
  scope: PromptDraftScope,
): PromptDraftScope {
  return pendingThreadDraftDestinationV1(
    scope,
    scope.kind === "thread" && isPendingChatId(scope.threadId)
      ? getPendingChatSnapshot(scope.threadId)
      : null,
  );
}

export function getPendingThreadDraftTransfers(): {
  from: PromptDraftScope;
  to: PromptDraftScope;
}[] {
  restoreDescriptors();

  return snapshots.map(({ id, projectId }) => {
    const from: PromptDraftScope = { kind: "thread", projectId, threadId: id };

    return { from, to: resolvePendingThreadDraftScope(from) };
  });
}

function capturePendingChatHandoff(
  request: PendingChatRequest,
  queueOwner: object,
): PendingChatHandoff | null {
  if (request.originKind !== "handoff" || !request.sourceThreadId) return null;

  const previous =
    queueOwner instanceof QueryClient
      ? getCachedSidebarNavigationThreads(queueOwner)
      : [];

  return {
    sourceThreadId: request.sourceThreadId,
    previousHandoffIds: new Set(
      previous
        .filter(
          (thread) =>
            thread.projectId === request.projectId &&
            thread.originKind === "handoff" &&
            thread.sourceThreadId === request.sourceThreadId,
        )
        .map((thread) => thread.id),
    ),
  };
}

export function createPendingChat({
  request,
  create,
  send,
  renderer,
  prepare,
  queueOwner,
  onDurablyStaged,
}: {
  onDurablyStaged?: () => void;
  request: PendingChatRequest;
  create: (
    request: Omit<
      PendingChatRequest,
      | "capturedUploads"
      | "pendingVoice"
      | "prepareInput"
      | "retryPrepareInput"
      | "sendReservation"
      | "expectedPluginWait"
    >,
    context: { onStaged: (() => void) | undefined; pendingChatId: string },
  ) => Promise<
    ThreadResponse | { id: string; pendingDetails: AppCreateThreadRequest }
  >;
  send: (request: SendThreadMessageMutationRequest) => Promise<unknown>;
  renderer: ComponentType<{ pendingId: string }>;
  prepare: PrepareChat;
  queueOwner: object;
}): { id: string; completion: Promise<CreatedChat> } {
  restoreDescriptors();
  const id = `pending_${createRandomUuid()}`;

  const {
    capturedUploads: _uploads,
    pendingVoice,
    prepareInput,
    retryPrepareInput,
    sendReservation: _reservation,
    ...requestFields
  } = request;

  const captured = structuredClone(requestFields);
  const { expectedPluginWait: _expectedWait, ...createFields } = captured;
  const createdAt = Date.now();

  const initialInbox = pendingVoice
    ? null
    : predictPendingChatInbox(queueOwner, id, captured, createdAt);

  const initialMessages: readonly PendingChatMessage[] = [
    {
      id: `${id}:initial`,
      input: captured.input,
      hasAttachments:
        (_uploads?.files.length ?? 0) > 0 ||
        captured.input.some((input) => input.type !== "text"),
      ...(pendingVoice === undefined ? {} : { pendingVoice }),
      status: "waiting",
    },
  ];

  const initialLifecycle: PendingChatLifecycle = {
    kind: "creating",
    attemptId: 1,
    request: captured,
    createdAt,
    handoff: capturePendingChatHandoff(captured, queueOwner),
    messages: initialMessages,
    creation: null,
    retryCreation: null,
    inbox: initialInbox,
  };

  const entry: PendingChatEntry = {
    id,
    projectId: captured.projectId,
    lifecycle: initialLifecycle,
    nextAttemptId: 1,
    snapshot: {
      id,
      projectId: captured.projectId,
      realThreadId: null,
      request: captured,
      createdAt,
      handoff: initialLifecycle.handoff,
      voiceFailure: null,
      status: "creating",
      messages: initialMessages,
    },
    send,
    renderer,
    prepare,
    queueOwner,
    handoffPending: false,
    retirement: null,
  };

  entries.set(id, entry);
  publish(id, { persistDescriptors: true, isNew: true });

  const runAttempt = (
    attemptId: number,
    attemptPrepareInput: (() => Promise<PromptInput[]>) | undefined,
  ): Promise<CreatedChat> =>
    Promise.resolve()
      .then(async () => {
        const input =
          attemptPrepareInput === undefined
            ? captured.input
            : await attemptPrepareInput();

        if (
          entry.lifecycle.kind !== "creating" ||
          entry.lifecycle.attemptId !== attemptId
        ) {
          throw new VoiceTranscriptionCancelledError();
        }

        const inbox =
          entry.lifecycle.inbox ??
          predictPendingChatInbox(
            queueOwner,
            id,
            { ...captured, input },
            createdAt,
          );

        entry.lifecycle = {
          ...entry.lifecycle,
          inbox,
          request: { ...entry.lifecycle.request, input },
          messages: entry.lifecycle.messages.map((message) =>
            message.id === `${id}:initial`
              ? {
                  ...message,
                  input,
                  pendingVoice: undefined,
                  status: "waiting",
                }
              : message,
          ),
        };
        publish(id, { persistDescriptors: false });

        return create(
          { ...createFields, input },
          { onStaged: onDurablyStaged, pendingChatId: id },
        );
      })
      .then(
        (thread) => {
          if (
            entry.lifecycle.kind !== "creating" ||
            entry.lifecycle.attemptId !== attemptId
          ) {
            throw new VoiceTranscriptionCancelledError();
          }

          aliasComposerSendThread(queueOwner, id, thread.id);
          entry.lifecycle.inbox?.created(thread.id);
          entry.lifecycle = {
            kind: "opening",
            realThreadId: thread.id,
            request: entry.lifecycle.request,
            createdAt: entry.lifecycle.createdAt,
            handoff: entry.lifecycle.handoff,
            messages: entry.lifecycle.messages.map((message) =>
              message.id === `${id}:initial`
                ? { ...message, pendingVoice: undefined, status: "accepted" }
                : message,
            ),
            creation: entry.lifecycle.creation,
          };
          publish(id, { persistDescriptors: true });
          void preparePendingChatRoute(
            id,
            "pendingDetails" in thread ? thread.pendingDetails : undefined,
          ).catch(() => {});

          return { id: thread.id };
        },
        (error: unknown) => {
          if (entry.lifecycle.kind === "cancelled") {
            throw new VoiceTranscriptionCancelledError();
          }

          if (
            entry.lifecycle.kind !== "creating" ||
            entry.lifecycle.attemptId !== attemptId
          ) {
            throw error;
          }

          entry.lifecycle.inbox?.failed();

          if (error instanceof VoiceTranscriptionCancelledError) {
            entry.lifecycle = {
              kind: "cancelled",
              request: entry.lifecycle.request,
              createdAt: entry.lifecycle.createdAt,
              handoff: entry.lifecycle.handoff,
              creation: entry.lifecycle.creation,
            };
            publish(id, { persistDescriptors: false });
            throw error;
          }

          const voiceFailure: PendingChatVoiceFailure | null =
            error instanceof VoiceTranscriptionFailedError
              ? {
                  jobIds: error.jobIds,
                  durationMs: pendingVoice?.durationMs ?? 0,
                  reason: error.reason,
                }
              : null;

          entry.lifecycle = {
            kind: "failed",
            request: entry.lifecycle.request,
            createdAt: entry.lifecycle.createdAt,
            handoff: entry.lifecycle.handoff,
            voiceFailure,
            messages: entry.lifecycle.messages.map((message) =>
              message.id === `${id}:initial`
                ? {
                    ...message,
                    pendingVoice: undefined,
                    status: "failed",
                  }
                : { ...message, status: "failed" },
            ),
            creation: entry.lifecycle.creation,
            retryCreation: entry.lifecycle.retryCreation,
          };
          publish(id, { persistDescriptors: false });
          throw error;
        },
      );

  if (pendingVoice) {
    const retryCreation = (): Promise<CreatedChat> => {
      if (entry.lifecycle.kind !== "failed") {
        return (
          getEntryCreation(entry.lifecycle) ??
          Promise.reject(new VoiceTranscriptionCancelledError())
        );
      }

      for (const jobId of pendingVoice.jobIds)
        retryVoiceTranscriptionJob(jobId);

      const retried = combineCapturedVoiceTranscriptions(
        pendingVoice.jobIds.map((jobId) => createCapturedVoiceForJob(jobId)),
      );

      if (!retried) {
        return (
          entry.lifecycle.creation ??
          Promise.reject(new Error("Missing voice recording."))
        );
      }

      const attemptId = ++entry.nextAttemptId;

      const nextMessages = entry.lifecycle.messages.map((message) =>
        message.id === `${id}:initial`
          ? { ...message, pendingVoice, status: "waiting" as const }
          : message,
      );

      entry.lifecycle = {
        kind: "creating",
        attemptId,
        request: entry.lifecycle.request,
        createdAt: entry.lifecycle.createdAt,
        handoff: entry.lifecycle.handoff,
        messages: nextMessages,
        creation: null,
        retryCreation,
        inbox: null,
      };

      const next = runAttempt(attemptId, async () => {
        if (retryPrepareInput) {
          return retryPrepareInput(retried);
        }

        const text = await retried.wait();
        const merged = [...captured.input];

        if (text.length > 0) {
          const last = merged[merged.length - 1];

          if (last?.type === "text") {
            const sep =
              last.text.length > 0 && !/\s$/.test(last.text) ? " " : "";

            merged[merged.length - 1] = {
              ...last,
              text: `${last.text}${sep}${text}`,
            };
          } else {
            merged.push({ type: "text", text, mentions: [] });
          }
        }

        return merged;
      });

      next.catch(() => {});

      if (
        entry.lifecycle.kind === "creating" &&
        entry.lifecycle.attemptId === attemptId
      ) {
        entry.lifecycle = { ...entry.lifecycle, creation: next };
      }

      publish(id, { persistDescriptors: false });

      return next;
    };

    if (entry.lifecycle.kind === "creating") {
      entry.lifecycle = { ...entry.lifecycle, retryCreation };
    }
  }

  const completion = runAttempt(1, prepareInput);

  if (entry.lifecycle.kind === "creating" && entry.lifecycle.attemptId === 1) {
    entry.lifecycle = { ...entry.lifecycle, creation: completion };
  }

  return { id, completion };
}

export function cancelPendingChat(id: string): void {
  const entry = entries.get(id);

  if (!entry) return;

  if (entry.lifecycle.kind === "creating") {
    entry.lifecycle.inbox?.failed();
  } else if (entry.lifecycle.kind !== "failed") {
    return;
  }

  const initialVoice = entry.lifecycle.messages[0]?.pendingVoice;

  const failureVoice =
    entry.lifecycle.kind === "failed" ? entry.lifecycle.voiceFailure : null;

  for (const jobId of initialVoice?.jobIds ?? failureVoice?.jobIds ?? []) {
    cancelVoiceTranscriptionJob(jobId);
  }

  entry.lifecycle = {
    kind: "cancelled",
    request: entry.lifecycle.request,
    createdAt: entry.lifecycle.createdAt,
    handoff: entry.lifecycle.handoff,
    creation: null,
  };
  entry.send = null;
  entry.prepare = null;
  entry.queueOwner = null;
  publish(id, { persistDescriptors: false });
  schedulePendingChatCleanup(id);
}

export function retryPendingChat(id: string): void {
  const entry = entries.get(id);

  if (entry?.lifecycle.kind !== "failed" || !entry.lifecycle.retryCreation) {
    return;
  }

  void entry.lifecycle.retryCreation();
}

export async function preparePendingChatRoute(
  id: string,
  pendingDetails?: AppCreateThreadRequest,
): Promise<void> {
  const entry = entries.get(id);

  if (
    !entry ||
    entry.prepare === null ||
    (entry.lifecycle.kind !== "opening" &&
      entry.lifecycle.kind !== "open-failed" &&
      entry.lifecycle.kind !== "ready")
  ) {
    return;
  }

  const { realThreadId } = entry.lifecycle;

  entry.lifecycle = {
    ...entry.lifecycle,
    kind: "opening",
    realThreadId,
  };
  publish(id, { persistDescriptors: false });

  const readLifecycle = (): PendingChatLifecycle => entry.lifecycle;

  try {
    await entry.prepare(realThreadId, pendingDetails);

    const after = readLifecycle();

    if (
      after.kind === "opening" ||
      after.kind === "open-failed" ||
      after.kind === "ready"
    ) {
      entry.lifecycle = {
        ...after,
        kind: "ready",
        realThreadId: after.realThreadId,
      };
      publish(id, { persistDescriptors: false });
    }
  } catch (error) {
    const after = readLifecycle();

    if (
      after.kind === "opening" ||
      after.kind === "open-failed" ||
      after.kind === "ready"
    ) {
      entry.lifecycle = {
        ...after,
        kind: "open-failed",
        realThreadId: after.realThreadId,
      };
      publish(id, { persistDescriptors: false });
    }

    throw error;
  }
}

const retiredCleanupTimers = new Map<string, ReturnType<typeof setTimeout>>();

function schedulePendingChatCleanup(id: string): void {
  const existing = retiredCleanupTimers.get(id);

  if (existing !== undefined) clearTimeout(existing);

  const timer = setTimeout(() => {
    retiredCleanupTimers.delete(id);
    const current = entries.get(id);

    if (
      current &&
      (current.lifecycle.kind === "cancelled" ||
        (current.renderer === null && !current.handoffPending))
    ) {
      entries.delete(id);
      storedDescriptors.delete(id);
      snapshots = [...entries.values()].map((item) => item.snapshot);
      persistStoredDescriptors();
    }
  }, RECENT_HANDOFF_WINDOW_MS + 50);

  retiredCleanupTimers.set(id, timer);
}

export function retirePendingChatSurface(
  id: string,
  { composerHeight = null }: { composerHeight?: number | null } = {},
): void {
  const entry = entries.get(id);

  if (
    !entry ||
    (entry.lifecycle.kind !== "opening" &&
      entry.lifecycle.kind !== "open-failed" &&
      entry.lifecycle.kind !== "ready")
  ) {
    return;
  }

  entry.lifecycle = {
    ...entry.lifecycle,
    request: null,
    handoff: null,
    messages: [],
    creation: null,
  };

  if (entry.renderer !== null)
    entry.retirement = { at: performance.now(), composerHeight };
  entry.renderer = null;
  entry.send = null;
  entry.prepare = null;
  entry.queueOwner = null;
  entry.handoffPending = true;
  publish(id, { persistDescriptors: false });
  schedulePendingChatCleanup(id);
}

function findRecentPendingChatRetirement(
  threadId: string,
  now: number,
): PendingChatRetirement | null {
  for (const entry of entries.values()) {
    if (
      entry.retirement !== null &&
      entry.snapshot.realThreadId === threadId &&
      now - entry.retirement.at < RECENT_HANDOFF_WINDOW_MS
    )
      return entry.retirement;
  }

  return null;
}

export function isRecentPendingChatHandoff(
  threadId: string,
  now = performance.now(),
): boolean {
  return findRecentPendingChatRetirement(threadId, now) !== null;
}

export function pendingChatHandoffComposerHeight(
  threadId: string,
  now = performance.now(),
): number | null {
  return findRecentPendingChatRetirement(threadId, now)?.composerHeight ?? null;
}

export function takePendingChatHandoff(threadId: string): boolean {
  for (const [id, entry] of entries.entries()) {
    if (!entry.handoffPending || entry.snapshot.realThreadId !== threadId)
      continue;
    entry.handoffPending = false;
    schedulePendingChatCleanup(id);

    return true;
  }

  return false;
}

export function reservePendingChatSubmission(id: string): ComposerSendSlot {
  const entry = entries.get(id);

  if (entry?.queueOwner === undefined || entry.queueOwner === null)
    throw new Error(
      "This chat was interrupted. Review its recovered messages before sending.",
    );

  const slot = reserveComposerSend(
    entry.queueOwner,
    getEntryRealThreadId(entry.lifecycle) ?? id,
  );

  const message = { id: createRandomUuid(), submitted: false };

  const reservation: ComposerSendSlot = {
    run: slot.run,
    cancel() {
      slot.cancel();

      if (message.submitted) return;
      entry.lifecycle = withEntryMessages(
        entry.lifecycle,
        getEntryMessages(entry.lifecycle).filter(
          (row) => row.id !== message.id,
        ),
      );
      publish(id, { persistDescriptors: false });
    },
  };

  reservedMessages.set(reservation, message);

  if (entry.renderer !== null) {
    entry.lifecycle = withEntryMessages(entry.lifecycle, [
      ...getEntryMessages(entry.lifecycle),
      {
        id: message.id,
        input: [],
        hasAttachments: false,
        status: "waiting",
      },
    ]);
    publish(id, { persistDescriptors: false });
  }

  return reservation;
}

export function submitPendingChatMessage(
  id: string,
  request: NewThreadComposerSubmission,
): Promise<void> {
  const entry = entries.get(id);
  const creation = entry ? getEntryCreation(entry.lifecycle) : null;

  if (!entry || !creation || entry.send === null || entry.queueOwner === null) {
    request.sendReservation?.cancel();

    return Promise.reject(
      new Error(
        "This chat was interrupted. Review the recovered messages in New chat.",
      ),
    );
  }

  const {
    capturedUploads: _uploads,
    pendingVoice,
    prepareInput,
    retryPrepareInput: _retryPrepareInput,
    sendReservation,
    ...requestFields
  } = request;

  const reservation =
    sendReservation ??
    reserveComposerSend(
      entry.queueOwner,
      getEntryRealThreadId(entry.lifecycle) ?? id,
    );

  const reservedMessage = reservedMessages.get(reservation);

  if (reservedMessage) reservedMessage.submitted = true;
  const messageId = reservedMessage?.id ?? createRandomUuid();
  const captured = structuredClone(requestFields);

  const message: PendingChatMessage = {
    id: messageId,
    input: captured.input,
    hasAttachments:
      (_uploads?.files.length ?? 0) > 0 ||
      captured.input.some((input) => input.type !== "text"),
    ...(pendingVoice === undefined ? {} : { pendingVoice }),
    status: "waiting",
  };

  const currentMessages = getEntryMessages(entry.lifecycle);

  entry.lifecycle = withEntryMessages(
    entry.lifecycle,
    entry.renderer === null
      ? currentMessages
      : reservedMessage === undefined
        ? [...currentMessages, message]
        : currentMessages.map((row) => (row.id === messageId ? message : row)),
  );
  publish(id, { persistDescriptors: false });
  const send = entry.send;

  const { providerId: _providerId, ...executionInputSources } =
    captured.executionInputSources;

  return creation
    .then(async (thread) => {
      await send({
        id: thread.id,
        sendReservation: reservation,
        input: captured.input,
        ...(pendingVoice === undefined ? {} : { pendingVoice }),
        ...(prepareInput === undefined
          ? {}
          : {
              prepareInput: async () => {
                const input = await prepareInput();
                entry.lifecycle = withEntryMessages(
                  entry.lifecycle,
                  getEntryMessages(entry.lifecycle).map((row) =>
                    row.id === messageId
                      ? { ...row, input, pendingVoice: undefined }
                      : row,
                  ),
                );
                publish(id, { persistDescriptors: false });

                return input;
              },
            }),
        model: captured.model,
        reasoningLevel: captured.reasoningLevel,
        permissionMode: captured.permissionMode,
        ...(captured.serviceTier === undefined
          ? {}
          : { serviceTier: captured.serviceTier }),
        ...(captured.sendAt === undefined ? {} : { sendAt: captured.sendAt }),
        ...(captured.pluginSubmission === undefined
          ? {}
          : { pluginSubmission: captured.pluginSubmission }),
        ...(captured.expectedPluginWait === undefined
          ? {}
          : { expectedPluginWait: captured.expectedPluginWait }),
        executionInputSources,
        mode: "auto",
      });
      entry.lifecycle = withEntryMessages(
        entry.lifecycle,
        getEntryMessages(entry.lifecycle).map((row) =>
          row.id === messageId ? { ...row, status: "accepted" } : row,
        ),
      );
      publish(id, { persistDescriptors: false });
    })
    .catch((error: unknown) => {
      reservation.cancel();
      entry.lifecycle = withEntryMessages(
        entry.lifecycle,
        getEntryMessages(entry.lifecycle).map((row) =>
          row.id === messageId ? { ...row, status: "failed" } : row,
        ),
      );
      publish(id, { persistDescriptors: false });
      throw error;
    });
}
