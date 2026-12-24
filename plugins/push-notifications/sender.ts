import { randomUUID } from "node:crypto";
import type { PluginApi, PluginThreadEventPayloads } from "@omnyo/plugin-sdk";
import { EnvHttpProxyAgent, fetch as undiciFetch } from "undici";
import type { Dispatcher } from "undici";
import { z } from "zod";
import {
  notificationSoundSchema,
  type ClientNotification,
  type PushSubscription,
} from "./contract.js";
import { openNativeQuestion } from "./native-question.js";
import { notificationPreviewText, truncate } from "./notification-text.js";
import { DEFAULT_PRESENCE_STALE_MS, type Presence } from "./presence.js";
import {
  NOTIFICATION_KINDS_BY_LEVEL,
  pushNotificationKindSchema,
  type NotificationLevel,
  type PushNotificationKind,
} from "./preferences.js";
import type { PushSubscriptionStore } from "./subscriptions.js";
import {
  isThreadNotificationStale,
  loadThreadNotificationSnapshot,
  staleKindsForSnapshot,
  type AttentionHistoryResult,
  type ThreadNotificationSnapshot,
} from "./thread-notification-state.js";

type PushErrorDiagnostic = NonNullable<
  Parameters<
    PluginApi["experimental_reportError"]
  >[1]["experimental_diagnostic"]
>;

const transportCodeSchema = z.enum([
  "ECONNREFUSED",
  "ECONNRESET",
  "ECONNABORTED",
  "ETIMEDOUT",
  "ENOTFOUND",
  "EAI_AGAIN",
  "ENETUNREACH",
  "EHOSTUNREACH",
  "EPIPE",
  "ERR_TLS_CERT_ALTNAME_INVALID",
  "CERT_HAS_EXPIRED",
  "DEPTH_ZERO_SELF_SIGNED_CERT",
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_HEADERS_TIMEOUT",
  "UND_ERR_BODY_TIMEOUT",
  "UND_ERR_SOCKET",
  "ABORT_ERR",
] satisfies NonNullable<PushErrorDiagnostic["transportCode"]>[]);

type ThreadResponse = PluginThreadEventPayloads["thread.idle"]["thread"];

type ThreadListEntry = Awaited<
  ReturnType<PluginApi["sdk"]["threads"]["list"]>
>[number];

type PendingInteraction =
  PluginThreadEventPayloads["interaction.pending"]["interaction"];

const EXPO_PUSH_BATCH_SIZE = 100;

const QUESTION_FRESH_MS = 60_000;

const DEFAULT_COALESCE_MS = 2_000;

const DEFAULT_DISMISS_COALESCE_MS = 500;

const DELIVERED_MOBILE_TTL_MS = 7 * 24 * 60 * 60 * 1_000;

const DEFAULT_ASSESSMENT_WAIT_MS = 30_000;

const DEFAULT_ASSESSMENT_START_GRACE_MS = 5_000;

const DEFAULT_ASSESSMENT_POLL_MS = 1_000;

const THREAD_ACTIVITY_PAGE_SIZE = 100;

const PUSH_TITLE_MAX_LENGTH = 80;

const PUSH_BODY_MAX_LENGTH = 180;

const NETWORK_WARNING_INTERVAL_MS = 60 * 60 * 1_000;

const DEFAULT_RECEIPT_DELAY_MS = 15 * 60 * 1_000;

const EXPO_RECEIPT_BATCH_SIZE = 1_000;

const EXPO_RECEIPT_MAX_ATTEMPTS = 3;

const ERROR_REPORT_INTERVAL_MS = 60 * 60 * 1_000;

const ERROR_REPORT_KEYS_MAX = 32;

const ERROR_CAUSE_DEPTH_MAX = 4;

const ERROR_CODE_PATTERN = /^[A-Za-z0-9_.:-]{1,64}$/u;

const LAST_OUTCOME_KEY = "last-send-outcome";

const HELD_PUSH_KEY_PREFIX = "held-push:";

const DELIVERED_MOBILE_KEY_PREFIX = "delivered-mobile:";

const INVALIDATING_THREAD_CHANGES = new Set([
  "read-state-changed",
  "archived-changed",
  "thread-deleted",
  "interactions-changed",
  "status-changed",
]);

const deliveredMobileSchema = z
  .object({
    userId: z.string().min(1),
    kinds: z
      .object({
        "pending-interaction": z.number().int().nonnegative().optional(),
        "thread-error": z.number().int().nonnegative().optional(),
        "turn-finished": z.number().int().nonnegative().optional(),
      })
      .strict(),
  })
  .strict();

type DeliveredMobileRecord = z.infer<typeof deliveredMobileSchema>;

const heldPushSchema = z
  .object({
    kinds: z.array(pushNotificationKindSchema),
    bodies: z.array(z.tuple([pushNotificationKindSchema, z.string()])),
    questionIds: z.array(z.string()).optional(),
  })
  .strict();

const FALLBACK_BODIES: Record<PushNotificationKind, string> = {
  "pending-interaction": "Waiting for your input",
  "thread-error": "The thread hit an error",
  "turn-finished": "Finished and waiting for you",
};

const PUSH_KIND_PRIORITY: readonly PushNotificationKind[] = [
  "pending-interaction",
  "thread-error",
  "turn-finished",
];

const expoPushTicketSchema = z.union([
  z.object({ status: z.literal("ok"), id: z.string().optional() }),
  z.object({
    status: z.literal("error"),
    message: z.string().optional(),
    details: z
      .object({ error: z.string().optional() })
      .passthrough()
      .optional(),
  }),
]);

const EXPO_TOO_MANY_EXPERIENCE_IDS_CODE = "PUSH_TOO_MANY_EXPERIENCE_IDS";

const expoPushErrorSchema = z.object({
  code: z.string().optional(),
  message: z.string().optional(),
  details: z.unknown().optional(),
});

const expoRequestErrorsSchema = z.array(expoPushErrorSchema).optional();

const expoPushResponseSchema = z.object({
  data: z.array(expoPushTicketSchema).optional(),
  errors: expoRequestErrorsSchema,
});

const expoPushReceiptSchema = z.union([
  z.object({ status: z.literal("ok") }),
  z.object({
    status: z.literal("error"),
    details: z
      .object({ error: z.string().optional() })
      .passthrough()
      .optional(),
  }),
]);

const expoReceiptsResponseSchema = z.object({
  data: z.record(z.string(), expoPushReceiptSchema).optional(),
  errors: expoRequestErrorsSchema,
});

export const lastSendOutcomeSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("never") }).strict(),
  z
    .object({
      status: z.literal("sent"),
      at: z.number().int().nonnegative(),
      sentCount: z.number().int().nonnegative(),
    })
    .strict(),
  z
    .object({
      status: z.literal("failed"),
      at: z.number().int().nonnegative(),
      reason: z.string().min(1),
    })
    .strict(),
]);

export type LastSendOutcome = z.infer<typeof lastSendOutcomeSchema>;

interface PushNotificationData {
  kind: PushNotificationKind | "custom";
  projectId?: string;
  serverUrl?: string;
  threadId?: string;
  routePath?: string;
}

export interface ExpoAlertPushMessage {
  to: string;
  title: string;
  body: string;
  data: PushNotificationData;
  sound: string | null;
  channelId: "threads";
  priority: "high";
}

export interface ExpoPushDismissTarget {
  threadId: string;
  kinds?: PushNotificationKind[];
}

export interface ExpoPushDismissData {
  kind: "dismiss";
  serverUrl?: string;
  threadIds: string[];
  targets: ExpoPushDismissTarget[];
}

export interface ExpoSilentDismissPushMessage {
  to: string;
  contentAvailable: true;
  priority: "normal";
  data: ExpoPushDismissData;
}

export type ExpoPushMessage =
  | ExpoAlertPushMessage
  | ExpoSilentDismissPushMessage;

export function isAllowedExpoPushUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);

    if (parsed.protocol !== "https:") return false;

    if (parsed.username !== "" || parsed.password !== "") return false;
    const host = parsed.hostname.toLowerCase();

    return host === "exp.host" || host.endsWith(".exp.host");
  } catch {
    return false;
  }
}

export const expoPushUrlSchema = z
  .string()
  .url()
  .refine(
    isAllowedExpoPushUrl,
    "Expo push relay URL must use https:// on exp.host",
  );

export type PushSenderFetch = (
  url: string,
  init: {
    method: "POST";
    headers: Record<string, string>;
    body: string;
    dispatcher: Dispatcher;
    redirect: "error";
  },
) => Promise<{ ok: boolean; status: number; text(): Promise<string> }>;

interface ThreadPush {
  bodies: Map<PushNotificationKind, string>;
  kinds: Set<PushNotificationKind>;
  questionIds: Set<string>;
}

interface PendingThreadPush extends ThreadPush {
  eventAt: number;
  timer: ReturnType<typeof setTimeout> | undefined;
}

interface PreparedPush {
  approval: boolean;
  body: string;
  kind: PushNotificationKind;
  thread: ThreadResponse;
  title: string;
}

interface Delivery {
  message: ExpoPushMessage;
  subscription: PushSubscription;
}

interface PendingReceipt {
  ticketId: string;
  subscriptionId: string;
  userId: string;
}

interface ReceiptReadFailure {
  code: string;
  category:
    | "network"
    | "http"
    | "invalid_response"
    | "provider"
    | "receipt_unavailable";
  retryable: boolean;
  status?: number;
}

type ReceiptReadResult =
  | {
      ok: true;
      receipts: Record<string, z.infer<typeof expoPushReceiptSchema>>;
    }
  | { ok: false; failure: ReceiptReadFailure };

interface BatchResult {
  sentCount: number;
  iosSentCount: number;
  failure: string | null;
  receipts: PendingReceipt[];
}

export interface PushThreadChangedEvent {
  id?: string;
  changes: readonly string[];
  metadata?: {
    listEntry?: {
      lastReadAt?: number | null;
    };
  };
}

export interface PushSender {
  getHeldCount(): number;
  getLastOutcome(): LastSendOutcome;
  onAttentionChanged(threadId: string): void;
  onThreadChanged(event: PushThreadChangedEvent): void;
  onInteractionPending(
    payload: PluginThreadEventPayloads["interaction.pending"],
  ): void;
  onThreadFailed(payload: PluginThreadEventPayloads["thread.failed"]): void;
  onThreadIdle(payload: PluginThreadEventPayloads["thread.idle"]): void;
  onPresenceReported(): void;
  sendExplicitPush(args: {
    title: string;
    body: string;
    routePath?: string | null;
    recipientUserIds: readonly string[];
  }): Promise<void>;
  settle(): Promise<void>;
  start(): Promise<void>;
  stop(): Promise<void>;
}

export interface CreatePushSenderArgs {
  api: PluginApi;
  subscriptions: PushSubscriptionStore;
  queueClientNotification(
    message: ClientNotification,
    recipientUserId?: string,
  ): Promise<void>;
  onThreadInvalidated?(
    threadId: string,
    kinds: readonly PushNotificationKind[] | undefined,
    recipientUserId: string,
  ): void | Promise<void>;
  getExpoPushUrl(): Promise<string>;
  getNotificationLevel(thread: {
    id: string;
    parentThreadId: string | null;
  }): Promise<NotificationLevel>;
  getDeliverySettings(): Promise<{
    mobileEnabled: boolean;
    mobileOnlyWhenAway: boolean;
    webEnabled: boolean;
    desktopEnabled: boolean;
  }>;
  presence: Pick<Presence, "activeUntil">;
  presenceForUser?: (userId: string) => Pick<Presence, "activeUntil">;
  restoredHoldMs?: number;
  fetch?: PushSenderFetch;
  coalesceMs?: number;
  dismissCoalesceMs?: number;
  assessmentWaitMs?: number;
  assessmentStartGraceMs?: number;
  assessmentPollMs?: number;
  receiptDelayMs?: number;
  now?: () => number;
}

function errorCode(value: unknown): string {
  return typeof value === "string" && ERROR_CODE_PATTERN.test(value)
    ? value
    : "unknown";
}

function networkErrorCode(error: unknown): string {
  let current: unknown = error;

  for (let depth = 0; depth < ERROR_CAUSE_DEPTH_MAX; depth += 1) {
    if (typeof current !== "object" || current === null) break;

    if ("code" in current && typeof current.code === "string") {
      return errorCode(current.code);
    }

    current = "cause" in current ? current.cause : null;
  }

  return "network";
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

function firstLine(text: string): string {
  for (const line of text.split(/\r?\n/u)) {
    const trimmed = line.trim();

    if (trimmed.length > 0) return trimmed;
  }

  return "";
}

function threadDisplayTitle(thread: ThreadResponse): string {
  const title = thread.title?.trim();

  if (title) return title;
  const fallback = thread.titleFallback?.trim();

  if (fallback) return fallback;

  return `Thread ${thread.id.slice(0, 8)}`;
}

function describePendingInteraction(interaction: PendingInteraction): string {
  const payload = interaction.payload;

  if (payload.kind === "user_question") {
    const prompt = firstLine(payload.questions[0]?.prompt ?? "");

    return prompt || "The agent has a question for you";
  }

  if (payload.kind === "approval") {
    const subject = payload.subject;

    if (subject.kind === "command") {
      return `Approve command: ${firstLine(subject.command)}`;
    }

    if (subject.kind === "file_change") return "Approve file changes";

    if (subject.kind === "permission_grant") {
      return subject.toolName
        ? `Grant permissions to ${subject.toolName}`
        : "Grant additional permissions";
    }

    return "Review the plan before the agent continues";
  }

  if ("title" in payload) return payload.title;

  return "Waiting for your input";
}

function canonicalPluginUrlSignature(data: unknown): string {
  if (typeof data !== "object" || data === null || Array.isArray(data)) {
    return "";
  }

  const record = data as Record<string, unknown>;

  const serverName =
    typeof record.serverName === "string" ? record.serverName.trim() : "";

  const rawUrl = typeof record.url === "string" ? record.url.trim() : "";

  if (!rawUrl && !serverName) return "";

  let normalizedUrl = rawUrl;

  if (rawUrl) {
    try {
      const parsed = new URL(rawUrl);
      parsed.hash = "";
      normalizedUrl = parsed.toString();
    } catch {}
  }

  return `\0${serverName}\0${normalizedUrl}`;
}

function interactionPromptSignature(interaction: PendingInteraction): string {
  const summary = describePendingInteraction(interaction).trim();

  const suffix =
    "data" in interaction.payload
      ? canonicalPluginUrlSignature(interaction.payload.data)
      : "";

  return `${interaction.payload.kind}\0${summary}${suffix}`;
}

function pickKind(
  kinds: ReadonlySet<PushNotificationKind>,
): PushNotificationKind | null {
  for (const kind of PUSH_KIND_PRIORITY) {
    if (kinds.has(kind)) return kind;
  }

  return null;
}

function chunks<T>(items: readonly T[], size: number): T[][] {
  const result: T[][] = [];

  for (let index = 0; index < items.length; index += size) {
    result.push(items.slice(index, index + size));
  }

  return result;
}

function splitBatchByExperience(
  batch: readonly Delivery[],
  errors: readonly z.infer<typeof expoPushErrorSchema>[],
): { subBatches: Delivery[][]; experienceIds: Map<string, string> } {
  const experienceIds = new Map<string, string>();

  for (const error of errors) {
    if (error.code !== EXPO_TOO_MANY_EXPERIENCE_IDS_CODE) continue;

    if (
      typeof error.details !== "object" ||
      error.details === null ||
      Array.isArray(error.details)
    ) {
      continue;
    }

    for (const [experienceId, tokens] of Object.entries(error.details)) {
      if (!Array.isArray(tokens)) continue;

      for (const token of tokens) {
        if (typeof token === "string") {
          experienceIds.set(token, experienceId);
        }
      }
    }
  }

  const grouped = new Map<string, Delivery[]>();
  const unassigned: Delivery[] = [];

  for (const delivery of batch) {
    const experienceId = experienceIds.get(delivery.subscription.expoPushToken);

    if (experienceId === undefined) {
      unassigned.push(delivery);
      continue;
    }

    const group = grouped.get(experienceId);

    if (group) {
      group.push(delivery);
    } else {
      grouped.set(experienceId, [delivery]);
    }
  }

  const subBatches = [...grouped.values()];

  if (unassigned.length > 0 && subBatches.length > 0) {
    subBatches.push(unassigned);
  }

  if (subBatches.length > 1) {
    return { subBatches, experienceIds };
  }

  return {
    subBatches: batch.map((delivery) => [delivery]),
    experienceIds,
  };
}

function hasOpenWork(thread: ThreadListEntry): boolean {
  return (
    thread.status !== "idle" ||
    thread.runtime.displayStatus !== "idle" ||
    thread.hasPendingInteraction ||
    thread.queuedWork !== "none" ||
    thread.attention?.kind === "callback-waiting" ||
    thread.activity.activeWorkflowCount > 0 ||
    thread.activity.activeBackgroundAgentCount > 0 ||
    thread.activity.activeBackgroundCommandCount > 0 ||
    thread.activity.activeGoalCount > 0 ||
    thread.activity.activePlanModeCount > 0
  );
}

function predictionPending(
  thread: ThreadResponse,
  heldMs: number,
  limits: { waitMs: number; startGraceMs: number },
): boolean {
  const availability = thread.work?.assessment.availability;

  if (availability === "checking") return heldMs < limits.waitMs;

  if (availability === "missing" || availability === "stale")
    return heldMs < limits.startGraceMs;

  return false;
}

export function createPushSender(args: CreatePushSenderArgs): PushSender {
  const {
    api,
    subscriptions,
    coalesceMs = DEFAULT_COALESCE_MS,
    dismissCoalesceMs = DEFAULT_DISMISS_COALESCE_MS,
    assessmentWaitMs = DEFAULT_ASSESSMENT_WAIT_MS,
    assessmentStartGraceMs = DEFAULT_ASSESSMENT_START_GRACE_MS,
    assessmentPollMs = DEFAULT_ASSESSMENT_POLL_MS,
    receiptDelayMs = DEFAULT_RECEIPT_DELAY_MS,
    restoredHoldMs = DEFAULT_PRESENCE_STALE_MS,
    now = Date.now,
  } = args;

  const fetchImpl = args.fetch ?? undiciFetch;
  const pending = new Map<string, PendingThreadPush>();
  const openQuestions = new Map<string, ReadonlySet<string>>();
  const activeNotifiedSignatures = new Map<string, Map<string, Set<string>>>();
  const scanningQuestions = new Set<string>();
  const rescanQuestions = new Set<string>();
  const held = new Map<string, ThreadPush>();
  const deliveredMobile = new Map<string, DeliveredMobileRecord>();
  let deliveredMobileReady: Promise<void> = Promise.resolve();

  const pendingDismissesByUser = new Map<
    string,
    {
      timer: ReturnType<typeof setTimeout> | undefined;
      targets: Map<string, "all" | Set<PushNotificationKind>>;
    }
  >();

  let heldTimer: ReturnType<typeof setTimeout> | null = null;
  let heldTimerAt: number | null = null;
  let restoredUntil = 0;
  const inFlight = new Set<Promise<void>>();
  const receiptTimers = new Set<ReturnType<typeof setTimeout>>();
  const lastErrorReportAt = new Map<string, number>();
  const experienceIdsByToken = new Map<string, string>();
  let dispatcher: EnvHttpProxyAgent | null = null;
  let lastNetworkWarningAt = Number.NEGATIVE_INFINITY;
  let lastOutcome: LastSendOutcome = { status: "never" };
  let running = false;

  async function setLastOutcome(outcome: LastSendOutcome): Promise<void> {
    lastOutcome = outcome;
    await api.storage.kv.set(LAST_OUTCOME_KEY, outcome);
  }

  function reportFailure(
    operation: string,
    code: string,
    diagnostic?: PushErrorDiagnostic,
  ): void {
    const key = `${operation}:${code}`;
    const at = now();

    if (
      at - (lastErrorReportAt.get(key) ?? Number.NEGATIVE_INFINITY) <
      ERROR_REPORT_INTERVAL_MS
    ) {
      return;
    }

    if (lastErrorReportAt.size >= ERROR_REPORT_KEYS_MAX)
      lastErrorReportAt.clear();
    lastErrorReportAt.set(key, at);
    api.experimental_reportError(
      new Error(`Expo push ${operation} failed: ${code}`),
      {
        operation: `expo.${operation}`,
        code,
        ...(diagnostic === undefined
          ? {}
          : { experimental_diagnostic: diagnostic }),
      },
    );
  }

  function track(work: Promise<void>, label: string): void {
    const tracked = work.catch((error: unknown) => {
      api.log.error(
        `${label}: ${error instanceof Error ? error.message : String(error)}`,
      );
    });

    inFlight.add(tracked);
    void tracked.finally(() => inFlight.delete(tracked));
  }

  function cancel(threadId: string): void {
    const entry = pending.get(threadId);

    if (!entry) return;
    clearTimeout(entry.timer);
    pending.delete(threadId);
  }

  function schedule(
    threadId: string,
    kind: PushNotificationKind,
    body: string,
    questionIds: readonly string[] = [],
  ): void {
    if (!running) return;
    const eventAt = now();
    const existing = pending.get(threadId);

    if (existing) {
      existing.kinds.add(kind);
      existing.bodies.set(kind, body);
      existing.eventAt = Math.max(existing.eventAt, eventAt);

      for (const id of questionIds) existing.questionIds.add(id);

      return;
    }

    const entry: PendingThreadPush = {
      bodies: new Map([[kind, body]]),
      eventAt,
      kinds: new Set([kind]),
      questionIds: new Set(questionIds),
      timer: undefined,
    };

    pending.set(threadId, entry);
    arm(threadId, entry, coalesceMs);
  }

  function arm(
    threadId: string,
    entry: PendingThreadPush,
    delayMs: number,
  ): void {
    entry.timer = setTimeout(() => {
      if (pending.get(threadId) !== entry) return;
      pending.delete(threadId);

      if (!running) return;

      track(
        flushThread(threadId, entry),
        `Push notification flush failed for thread ${threadId}`,
      );
    }, delayMs);

    entry.timer.unref?.();
  }

  async function scanQuestions(
    threadId: string,
  ): Promise<AttentionHistoryResult | undefined> {
    if (scanningQuestions.has(threadId)) {
      rescanQuestions.add(threadId);

      return undefined;
    }

    scanningQuestions.add(threadId);
    let lastHistory: AttentionHistoryResult | undefined;

    try {
      do {
        rescanQuestions.delete(threadId);

        const history = await api.sdk.experimental_attention.history({
          threadId,
        });

        lastHistory = history;
        const { questions } = history;

        if (!running) return undefined;
        const seen = openQuestions.get(threadId);
        const open = new Set<string>();

        for (const question of questions) {
          if (question.state !== "open" || open.has(question.id)) continue;
          open.add(question.id);

          if (
            seen?.has(question.id) !== true &&
            now() - question.createdAt <= QUESTION_FRESH_MS
          )
            schedule(
              threadId,
              "pending-interaction",
              firstLine(question.question.prompt),
              [question.id],
            );
        }

        if (open.size > 0) openQuestions.set(threadId, open);
        else openQuestions.delete(threadId);
      } while (running && rescanQuestions.has(threadId));
    } finally {
      scanningQuestions.delete(threadId);
    }

    return lastHistory;
  }

  function awaitPrediction(threadId: string, entry: PendingThreadPush): void {
    if (!running) return;
    const newer = pending.get(threadId);

    if (newer === undefined) {
      pending.set(threadId, entry);
      arm(threadId, entry, assessmentPollMs);

      return;
    }

    const merged = mergePush(entry, newer);
    newer.bodies = merged.bodies;
    newer.kinds = merged.kinds;
    newer.questionIds = merged.questionIds;
    newer.eventAt = Math.max(newer.eventAt, entry.eventAt);
  }

  async function isWorkFinished(thread: ThreadResponse): Promise<boolean> {
    let found = false;

    for (let offset = 0; !found; offset += THREAD_ACTIVITY_PAGE_SIZE) {
      const query: Parameters<PluginApi["sdk"]["threads"]["list"]>[0] = {
        projectId: thread.projectId,
        includeHidden: true,
        limit: THREAD_ACTIVITY_PAGE_SIZE,
        offset,
      };

      if (thread.environmentId !== null)
        query.environmentId = thread.environmentId;

      if (thread.parentThreadId === null) query.hasParent = false;
      else query.parentThreadId = thread.parentThreadId;
      const threads = await api.sdk.threads.list(query);
      const current = threads.find((candidate) => candidate.id === thread.id);

      if (current !== undefined) {
        if (hasOpenWork(current)) return false;
        found = true;
      } else if (threads.length < THREAD_ACTIVITY_PAGE_SIZE) {
        api.log.warn(`Completion activity unavailable for thread ${thread.id}`);

        return false;
      }
    }

    const parents = new Set([thread.id]);

    for (const parentThreadId of parents) {
      for (let offset = 0; ; offset += THREAD_ACTIVITY_PAGE_SIZE) {
        const children = await api.sdk.threads.list({
          parentThreadId,
          includeHidden: true,
          limit: THREAD_ACTIVITY_PAGE_SIZE,
          offset,
        });

        for (const child of children) {
          if (child.archivedAt !== null || child.deletedAt !== null) continue;

          if (hasOpenWork(child)) return false;
          parents.add(child.id);
        }

        if (children.length < THREAD_ACTIVITY_PAGE_SIZE) break;
      }
    }

    return true;
  }

  async function resolvePush(
    thread: ThreadResponse,
    entry: ThreadPush,
    allowedKinds: ReadonlySet<PushNotificationKind>,
    options: { allowActiveSignature?: boolean } = {},
  ): Promise<{
    kind: PushNotificationKind;
    body: string;
    approval?: boolean;
  } | null> {
    const kinds = new Set(
      [...entry.kinds].filter((kind) => allowedKinds.has(kind)),
    );

    if (kinds.size === 0) return null;
    let approval = false;
    let waitingFor: string | null = null;

    if (kinds.has("pending-interaction")) {
      const interactions = await api.sdk.threads.interactions.list({
        threadId: thread.id,
      });

      const pendingList = interactions.filter(
        (candidate) => candidate.status === "pending",
      );

      const pendingIds = new Set(pendingList.map((candidate) => candidate.id));
      let activeForThread = activeNotifiedSignatures.get(thread.id);

      if (activeForThread) {
        for (const [signature, ids] of activeForThread.entries()) {
          for (const id of ids) {
            if (!pendingIds.has(id)) ids.delete(id);
          }

          if (ids.size === 0) activeForThread.delete(signature);
        }

        if (activeForThread.size === 0) {
          activeNotifiedSignatures.delete(thread.id);
          activeForThread = undefined;
        }
      }

      if (options.allowActiveSignature) {
        const interaction = pendingList[0] ?? null;

        if (interaction) {
          waitingFor = describePendingInteraction(interaction);
          approval = interaction.payload.kind === "approval";
        }
      } else {
        const freshCandidates: Array<{
          interaction: PendingInteraction;
          signature: string;
        }> = [];

        for (const candidate of pendingList) {
          const signature = interactionPromptSignature(candidate);
          const trackedIds = activeForThread?.get(signature);

          if (trackedIds) {
            trackedIds.add(candidate.id);
            continue;
          }

          freshCandidates.push({ interaction: candidate, signature });
        }

        const chosen = freshCandidates[0];

        if (chosen) {
          waitingFor = describePendingInteraction(chosen.interaction);
          approval = chosen.interaction.payload.kind === "approval";
          const map = activeForThread ?? new Map<string, Set<string>>();

          if (!activeForThread) {
            activeNotifiedSignatures.set(thread.id, map);
          }

          const ids = new Set<string>();

          for (const candidate of pendingList) {
            if (interactionPromptSignature(candidate) === chosen.signature) {
              ids.add(candidate.id);
            }
          }

          map.set(chosen.signature, ids);
        }
      }

      if (waitingFor === null && entry.questionIds.size > 0) {
        const { questions } = await api.sdk.experimental_attention.history({
          threadId: thread.id,
        });

        const question = openNativeQuestion(
          questions.filter((candidate) => entry.questionIds.has(candidate.id)),
        );

        if (question)
          waitingFor =
            firstLine(question.question.prompt) ||
            "The agent has a question for you";
      }

      if (waitingFor === null) kinds.delete("pending-interaction");
    }

    if (kinds.has("turn-finished") && thread.status !== "idle") {
      kinds.delete("turn-finished");
    }

    if (kinds.has("thread-error") && thread.status !== "error") {
      kinds.delete("thread-error");
    }

    const kind = pickKind(kinds);

    if (kind === null) return null;

    if (kind === "pending-interaction")
      return { kind, body: waitingFor ?? "", approval };

    if (kind === "turn-finished" && !(await isWorkFinished(thread)))
      return null;

    return { kind, body: entry.bodies.get(kind) ?? "" };
  }

  async function referencedThreadTitle(
    threadId: string,
  ): Promise<string | null> {
    try {
      return threadDisplayTitle(await api.sdk.threads.get({ threadId }));
    } catch {
      return null;
    }
  }

  async function nativeSound(
    projectId: string,
    kind: PushNotificationKind,
    approval: boolean,
  ) {
    const event =
      kind === "turn-finished"
        ? "completed"
        : kind === "thread-error"
          ? "failed"
          : approval
            ? "approval"
            : "question";

    try {
      const signal = AbortSignal.timeout(2000);
      const { plugins } = await api.sdk.plugins.list({ signal });
      const chime = plugins.find((plugin) => plugin.id === "chime-local");

      if (!chime) return undefined;

      if (!chime.enabled) return null;

      const { sound } = await api.sdk.plugins.callRpc({
        pluginId: chime.id,
        method: "nativeSound",
        input: { projectId, kind: event },
        outputSchema: z.object({ sound: z.string().nullable() }),
        signal,
      });

      return notificationSoundSchema.parse(
        sound === null ? null : sound + ".wav",
      );
    } catch {
      api.log.warn(
        "Could not resolve Chime preferences. Delivering a silent notification.",
      );

      return null;
    }
  }

  async function preparePush(
    threadId: string,
    entry: ThreadPush,
    options: { allowActiveSignature?: boolean } = {},
  ): Promise<PreparedPush | null> {
    let thread: ThreadResponse;

    try {
      thread = await api.sdk.threads.get({ threadId });
    } catch {
      return null;
    }

    if (
      thread.deletedAt !== null ||
      thread.archivedAt !== null ||
      thread.visibility !== "visible" ||
      thread.pluginHome
    ) {
      return null;
    }

    const lastReadAt = thread.lastReadAt ?? 0;

    if (lastReadAt >= thread.latestAttentionAt) {
      for (const kind of entry.kinds)
        if (kind !== "pending-interaction") entry.kinds.delete(kind);

      if (entry.kinds.size === 0) return null;
    }

    const level = await args.getNotificationLevel(thread);

    const resolved = await resolvePush(
      thread,
      entry,
      NOTIFICATION_KINDS_BY_LEVEL[level],
      options,
    );

    if (resolved === null) return null;

    const preview = await notificationPreviewText(
      resolved.body,
      referencedThreadTitle,
    );

    const title = truncate(threadDisplayTitle(thread), PUSH_TITLE_MAX_LENGTH);

    const body = truncate(
      preview || FALLBACK_BODIES[resolved.kind],
      PUSH_BODY_MAX_LENGTH,
    );

    return {
      body,
      kind: resolved.kind,
      thread,
      title,
      approval: resolved.approval === true,
    };
  }

  function clearHeldTimer(): void {
    if (heldTimer !== null) clearTimeout(heldTimer);
    heldTimer = null;
    heldTimerAt = null;
  }

  function resolveThreadOwner(threadId: string): string {
    return (
      api.experimental_team?.getThreadOwnerUserId(threadId) ?? "local-owner"
    );
  }

  function activeUntilForUser(userId: string): number {
    return (args.presenceForUser?.(userId) ?? args.presence).activeUntil() ?? 0;
  }

  function scheduleHeldCheck(): void {
    if (held.size === 0) {
      clearHeldTimer();

      return;
    }

    const currentTime = now();
    const ready: [string, ThreadPush][] = [];
    let earliestPendingUntil: number | null = null;

    for (const [threadId, entry] of held) {
      const until = Math.max(
        activeUntilForUser(resolveThreadOwner(threadId)),
        restoredUntil,
      );

      if (until <= currentTime) {
        ready.push([threadId, entry]);
      } else if (
        earliestPendingUntil === null ||
        until < earliestPendingUntil
      ) {
        earliestPendingUntil = until;
      }
    }

    if (ready.length > 0) {
      for (const [threadId, entry] of ready) {
        held.delete(threadId);
        track(
          releaseThread(threadId, entry),
          `Held push notification release failed for thread ${threadId}`,
        );
      }
    }

    if (earliestPendingUntil === null) {
      clearHeldTimer();

      return;
    }

    if (earliestPendingUntil === heldTimerAt) return;
    clearHeldTimer();
    heldTimerAt = earliestPendingUntil;
    heldTimer = setTimeout(
      () => {
        heldTimer = null;
        heldTimerAt = null;

        if (running) scheduleHeldCheck();
      },
      Math.max(0, earliestPendingUntil - now()),
    );
    heldTimer.unref?.();
  }

  function mergePush(earlier: ThreadPush | undefined, entry: ThreadPush) {
    return {
      bodies: new Map([...(earlier?.bodies ?? []), ...entry.bodies]),
      kinds: new Set([...(earlier?.kinds ?? []), ...entry.kinds]),
      questionIds: new Set([
        ...(earlier?.questionIds ?? []),
        ...entry.questionIds,
      ]),
    };
  }

  async function hold(threadId: string, entry: ThreadPush): Promise<void> {
    const merged = mergePush(held.get(threadId), entry);
    held.set(threadId, merged);
    await api.storage.kv.set(`${HELD_PUSH_KEY_PREFIX}${threadId}`, {
      kinds: [...merged.kinds],
      bodies: [...merged.bodies],
      questionIds: [...merged.questionIds],
    } satisfies z.infer<typeof heldPushSchema>);
    scheduleHeldCheck();
  }

  async function releaseThread(
    threadId: string,
    entry: ThreadPush,
  ): Promise<void> {
    const prepared = (await args.getDeliverySettings()).mobileEnabled
      ? await preparePush(threadId, entry, { allowActiveSignature: true })
      : null;

    if (!running) return;

    if (prepared !== null) await sendMobile(prepared);

    if (!held.has(threadId))
      await api.storage.kv.delete(`${HELD_PUSH_KEY_PREFIX}${threadId}`);
  }

  async function restoreHeld(): Promise<void> {
    for (const key of await api.storage.kv.list(HELD_PUSH_KEY_PREFIX)) {
      const parsed = heldPushSchema.safeParse(
        await api.storage.kv.get<unknown>(key),
      );

      if (!parsed.success) {
        api.log.warn(`Dropped an unreadable held phone notification ${key}`);
        await api.storage.kv.delete(key);
        continue;
      }

      held.set(key.slice(HELD_PUSH_KEY_PREFIX.length), {
        kinds: new Set(parsed.data.kinds),
        bodies: new Map(parsed.data.bodies),
        questionIds: new Set(parsed.data.questionIds ?? []),
      });
    }

    if (held.size === 0) return;
    api.log.info(
      `Holding ${held.size} restored phone notifications until computer activity is known`,
    );
    restoredUntil = now() + restoredHoldMs;
    scheduleHeldCheck();
  }

  async function flushThread(
    threadId: string,
    entry: PendingThreadPush,
  ): Promise<void> {
    const prepared = await preparePush(threadId, entry);

    if (prepared === null) return;

    if (
      prepared.kind === "turn-finished" &&
      predictionPending(prepared.thread, now() - entry.eventAt, {
        waitMs: assessmentWaitMs,
        startGraceMs: assessmentStartGraceMs,
      })
    ) {
      awaitPrediction(threadId, entry);

      return;
    }

    const { body, kind, thread, title } = prepared;
    const ownerUserId = resolveThreadOwner(thread.id);
    const config = await args.getDeliverySettings();
    const channels: ClientNotification["channels"] = [];

    if (config.webEnabled) channels.push("web");

    if (config.desktopEnabled) channels.push("desktop");

    const sound = config.desktopEnabled
      ? await nativeSound(thread.projectId, kind, prepared.approval)
      : undefined;

    if (channels.length > 0) {
      await args.queueClientNotification(
        {
          id: randomUUID(),
          title,
          body,
          threadId: thread.id,
          kind,
          channels,
          ...(sound === undefined ? {} : { sound }),
        },
        ownerUserId,
      );
    }

    if (!config.mobileEnabled) return;

    if (
      config.mobileOnlyWhenAway &&
      config.desktopEnabled &&
      (args.presenceForUser?.(ownerUserId) ?? args.presence).activeUntil() !==
        null
    ) {
      await hold(threadId, entry);

      return;
    }

    const earlier = held.get(threadId);

    if (earlier === undefined) {
      await sendMobile(prepared, sound);

      return;
    }

    held.delete(threadId);
    await releaseThread(threadId, mergePush(earlier, entry));
  }

  function batchesFor(deliveries: readonly Delivery[]): Delivery[][] {
    const groups = new Map<string, Delivery[]>();

    for (const delivery of deliveries) {
      const key =
        experienceIdsByToken.get(delivery.subscription.expoPushToken) ?? "";

      const group = groups.get(key);

      if (group) {
        group.push(delivery);
      } else {
        groups.set(key, [delivery]);
      }
    }

    const batches: Delivery[][] = [];

    for (const group of groups.values()) {
      batches.push(...chunks(group, EXPO_PUSH_BATCH_SIZE));
    }

    return batches;
  }

  async function recordDeliveredMobile(
    threadId: string,
    userId: string,
    kind: PushNotificationKind,
    sentAt: number,
  ): Promise<void> {
    await deliveredMobileReady;

    if (!running) return;
    const existing = deliveredMobile.get(threadId);

    const record: DeliveredMobileRecord = {
      userId,
      kinds: {
        ...(existing?.userId === userId ? existing.kinds : {}),
        [kind]: sentAt,
      },
    };

    deliveredMobile.set(threadId, record);
    await api.storage.kv.set(
      `${DELIVERED_MOBILE_KEY_PREFIX}${threadId}`,
      record,
    );
  }

  async function restoreDeliveredMobile(): Promise<void> {
    const currentTime = now();

    for (const key of await api.storage.kv.list(DELIVERED_MOBILE_KEY_PREFIX)) {
      const parsed = deliveredMobileSchema.safeParse(
        await api.storage.kv.get<unknown>(key),
      );

      if (!parsed.success) {
        api.log.warn(`Dropped an unreadable delivered mobile record ${key}`);
        await api.storage.kv.delete(key);
        continue;
      }

      const freshKinds: DeliveredMobileRecord["kinds"] = {};
      let pruned = false;

      for (const kind of pushNotificationKindSchema.options) {
        const sentAt = parsed.data.kinds[kind];

        if (sentAt === undefined) continue;

        if (currentTime - sentAt > DELIVERED_MOBILE_TTL_MS) {
          pruned = true;
          continue;
        }

        freshKinds[kind] = sentAt;
      }

      if (Object.keys(freshKinds).length === 0) {
        await api.storage.kv.delete(key);
        continue;
      }

      const record: DeliveredMobileRecord = {
        userId: parsed.data.userId,
        kinds: freshKinds,
      };

      deliveredMobile.set(
        key.slice(DELIVERED_MOBILE_KEY_PREFIX.length),
        record,
      );

      if (pruned) {
        await api.storage.kv.set(key, record);
      }
    }
  }

  async function flushSilentDismisses(userId: string): Promise<void> {
    const queued = pendingDismissesByUser.get(userId);
    pendingDismissesByUser.delete(userId);

    if (!queued || queued.targets.size === 0 || !running) return;

    const config = await args.getDeliverySettings();

    if (!running || !config.mobileEnabled) return;

    const rows = (await subscriptions.list([userId])).filter(
      (row) => row.platform === "ios",
    );

    if (rows.length === 0 || !running) return;

    const serverUrl = api.server.experimental_appUrl;
    const targets: ExpoPushDismissTarget[] = [];
    const threadIds: string[] = [];

    for (const [threadId, value] of queued.targets) {
      threadIds.push(threadId);
      targets.push(
        value === "all" ? { threadId } : { threadId, kinds: [...value] },
      );
    }

    const deliveries: Delivery[] = rows.map((subscription) => ({
      subscription,
      message: {
        to: subscription.expoPushToken,
        contentAvailable: true,
        priority: "normal",
        data: {
          kind: "dismiss",
          ...(serverUrl === null ? {} : { serverUrl }),
          threadIds,
          targets,
        },
      },
    }));

    for (const batch of batchesFor(deliveries)) {
      const result = await sendBatch(batch);
      scheduleReceiptCheck(result.receipts);
    }
  }

  function queueSilentDismiss(
    userId: string,
    threadId: string,
    kinds: "all" | readonly PushNotificationKind[],
  ): void {
    if (!running) return;

    let entry = pendingDismissesByUser.get(userId);

    if (!entry) {
      entry = {
        timer: undefined,
        targets: new Map(),
      };
      pendingDismissesByUser.set(userId, entry);
    }

    const existing = entry.targets.get(threadId);

    if (existing === "all" || kinds === "all") {
      entry.targets.set(threadId, "all");
    } else if (existing) {
      for (const kind of kinds) existing.add(kind);
    } else {
      entry.targets.set(threadId, new Set(kinds));
    }

    if (entry.timer === undefined) {
      entry.timer = setTimeout(() => {
        if (pendingDismissesByUser.get(userId) !== entry) return;
        entry.timer = undefined;

        if (!running) return;

        track(
          flushSilentDismisses(userId),
          `Silent push dismissal flush failed for user ${userId}`,
        );
      }, dismissCoalesceMs);

      entry.timer.unref?.();
    }
  }

  async function handleThreadInvalidation(
    threadId: string,
    changes: readonly string[],
    preloadedHistory?: AttentionHistoryResult,
  ): Promise<void> {
    const snapshot: ThreadNotificationSnapshot = changes.includes(
      "thread-deleted",
    )
      ? { status: "gone" }
      : await loadThreadNotificationSnapshot(api, threadId, preloadedHistory);

    if (!running || snapshot.status === "unknown") return;

    const pendingEntry = pending.get(threadId);

    if (pendingEntry) {
      for (const kind of [...pendingEntry.kinds]) {
        if (isThreadNotificationStale(snapshot, kind, pendingEntry.eventAt)) {
          pendingEntry.kinds.delete(kind);
          pendingEntry.bodies.delete(kind);

          if (kind === "pending-interaction") pendingEntry.questionIds.clear();
        }
      }

      if (pendingEntry.kinds.size === 0) cancel(threadId);
    }

    const heldEntry = held.get(threadId);

    if (heldEntry) {
      let changedHeld = false;

      for (const kind of [...heldEntry.kinds]) {
        if (isThreadNotificationStale(snapshot, kind)) {
          heldEntry.kinds.delete(kind);
          heldEntry.bodies.delete(kind);

          if (kind === "pending-interaction") heldEntry.questionIds.clear();
          changedHeld = true;
        }
      }

      if (heldEntry.kinds.size === 0) {
        held.delete(threadId);
        await api.storage.kv.delete(`${HELD_PUSH_KEY_PREFIX}${threadId}`);
        scheduleHeldCheck();
      } else if (changedHeld) {
        await api.storage.kv.set(`${HELD_PUSH_KEY_PREFIX}${threadId}`, {
          kinds: [...heldEntry.kinds],
          bodies: [...heldEntry.bodies],
          questionIds: [...heldEntry.questionIds],
        } satisfies z.infer<typeof heldPushSchema>);
        scheduleHeldCheck();
      }
    }

    const staleAll = staleKindsForSnapshot(snapshot);
    const ownerUserId = resolveThreadOwner(threadId);

    if (staleAll === "all" || staleAll.length > 0) {
      await args.onThreadInvalidated?.(
        threadId,
        staleAll === "all" ? undefined : staleAll,
        ownerUserId,
      );
    }

    await deliveredMobileReady;

    if (!running) return;
    const delivered = deliveredMobile.get(threadId);

    if (!delivered) return;

    const staleMobileKinds: PushNotificationKind[] = [];
    const remainingKinds: DeliveredMobileRecord["kinds"] = {};
    let trackedCount = 0;

    for (const kind of pushNotificationKindSchema.options) {
      const sentAt = delivered.kinds[kind];

      if (sentAt === undefined) continue;
      trackedCount += 1;

      if (isThreadNotificationStale(snapshot, kind, sentAt)) {
        staleMobileKinds.push(kind);
      } else {
        remainingKinds[kind] = sentAt;
      }
    }

    if (staleMobileKinds.length === 0) return;

    if (Object.keys(remainingKinds).length === 0) {
      deliveredMobile.delete(threadId);
      await api.storage.kv.delete(`${DELIVERED_MOBILE_KEY_PREFIX}${threadId}`);
    } else {
      const updated: DeliveredMobileRecord = {
        userId: delivered.userId,
        kinds: remainingKinds,
      };

      deliveredMobile.set(threadId, updated);
      await api.storage.kv.set(
        `${DELIVERED_MOBILE_KEY_PREFIX}${threadId}`,
        updated,
      );
    }

    queueSilentDismiss(
      delivered.userId,
      threadId,
      staleMobileKinds.length === trackedCount ? "all" : staleMobileKinds,
    );
  }

  async function sendMobile(
    { body, kind, thread, title, approval }: PreparedPush,
    selectedSound?: string | null,
  ): Promise<void> {
    const ownerUserId = resolveThreadOwner(thread.id);
    const rows = await subscriptions.list([ownerUserId]);

    if (rows.length === 0) return;
    const serverUrl = api.server.experimental_appUrl;

    const sound =
      selectedSound !== undefined || !rows.some((row) => row.platform === "ios")
        ? selectedSound
        : await nativeSound(thread.projectId, kind, approval);

    const deliveries: Delivery[] = rows.map((subscription) => ({
      subscription,
      message: {
        to: subscription.expoPushToken,
        title,
        body,
        data: {
          kind,
          projectId: thread.projectId,
          ...(serverUrl === null ? {} : { serverUrl }),
          threadId: thread.id,
        },
        sound:
          subscription.platform === "ios" && sound !== undefined
            ? sound
            : "default",
        channelId: "threads",
        priority: "high",
      },
    }));

    const sentAt = now();
    let sentCount = 0;
    let iosSentCount = 0;
    let failure: string | null = null;
    const receipts: PendingReceipt[] = [];

    for (const batch of batchesFor(deliveries)) {
      const result = await sendBatch(batch);
      sentCount += result.sentCount;
      iosSentCount += result.iosSentCount;
      failure ??= result.failure;
      receipts.push(...result.receipts);
    }

    if (iosSentCount > 0) {
      await recordDeliveredMobile(thread.id, ownerUserId, kind, sentAt);
    }

    await setLastOutcome(
      failure === null
        ? { status: "sent", at: now(), sentCount }
        : { status: "failed", at: now(), reason: failure },
    );
    scheduleReceiptCheck(receipts);
  }

  function scheduleReceiptCheck(
    receipts: readonly PendingReceipt[],
    attempt = 1,
  ): void {
    if (!running || receipts.length === 0) return;

    const timer = setTimeout(
      () => {
        receiptTimers.delete(timer);

        if (!running) return;
        track(checkReceipts(receipts, attempt), "Push receipt check failed");
      },
      receiptDelayMs * 2 ** Math.max(0, attempt - 2),
    );

    timer.unref?.();
    receiptTimers.add(timer);
  }

  async function postExpo(
    suffix: string | null,
    payload: unknown,
  ): Promise<
    | { ok: true; status: number; responseText: string }
    | { ok: false; code: string; stopped?: true }
  > {
    const activeDispatcher = dispatcher;

    if (activeDispatcher === null) {
      return { ok: false, code: "sender_stopped", stopped: true };
    }

    try {
      const baseUrl = await args.getExpoPushUrl();

      if (!isAllowedExpoPushUrl(baseUrl)) {
        throw new Error("Disallowed Expo push relay URL");
      }

      const targetUrl =
        suffix === null ? baseUrl : new URL(suffix, baseUrl).toString();

      if (!isAllowedExpoPushUrl(targetUrl)) {
        throw new Error("Disallowed Expo push receipts URL");
      }

      const response = await fetchImpl(targetUrl, {
        method: "POST",
        headers: {
          accept: "application/json",
          "content-type": "application/json",
        },
        body: JSON.stringify(payload),
        dispatcher: activeDispatcher,
        redirect: "error",
      });

      return {
        ok: true,
        status: response.status,
        responseText: await response.text(),
      };
    } catch (error) {
      return { ok: false, code: networkErrorCode(error) };
    }
  }

  async function handleExpoItemError(
    stage: "receipt" | "ticket",
    subscriptionId: string,
    userId: string,
    rawError: string | undefined,
  ): Promise<string | null> {
    const code = errorCode(rawError);

    if (code === "DeviceNotRegistered") {
      await subscriptions.remove(subscriptionId, userId);
      api.log.info(
        `Removed push subscription row ${subscriptionId}: device is not registered`,
      );

      return null;
    }

    api.log.warn(
      `Expo push ${stage} reported ${code} for subscription row ${subscriptionId}`,
    );
    reportFailure(stage, code);

    return code;
  }

  async function fetchReceipts(
    batch: readonly PendingReceipt[],
  ): Promise<ReceiptReadResult> {
    const posted = await postExpo("getReceipts", {
      ids: batch.map((receipt) => receipt.ticketId),
    });

    if (!posted.ok) {
      return {
        ok: false,
        failure: {
          code: posted.code,
          category: "network",
          retryable: !posted.stopped,
        },
      };
    }

    const { status, responseText } = posted;

    if (status < 200 || status >= 300) {
      return {
        ok: false,
        failure: {
          code: `http_${status}`,
          category: "http",
          retryable: status === 429 || status >= 500,
          status,
        },
      };
    }

    const parsed = expoReceiptsResponseSchema.safeParse(
      parseJson(responseText),
    );

    if (
      !parsed.success ||
      parsed.data.data === undefined ||
      parsed.data.errors?.length
    ) {
      return {
        ok: false,
        failure: {
          code: parsed.success
            ? errorCode(parsed.data.errors?.[0]?.code)
            : "invalid_response",
          category: parsed.success ? "provider" : "invalid_response",
          retryable: false,
          status,
        },
      };
    }

    return { ok: true, receipts: parsed.data.data };
  }

  function handleReceiptReadFailure(
    batch: readonly PendingReceipt[],
    attempt: number,
    failure: ReceiptReadFailure,
  ): void {
    if (!running) return;

    if (failure.retryable && attempt < EXPO_RECEIPT_MAX_ATTEMPTS) {
      api.log.warn(
        `Expo push receipt read will retry: ${failure.code}, attempt ${attempt}, tickets ${batch.length}`,
      );
      scheduleReceiptCheck(batch, attempt + 1);

      return;
    }

    const detail = ` (${failure.category}, attempts ${attempt}, tickets ${batch.length}${failure.status === undefined ? "" : `, status ${failure.status}`})`;
    api.log.warn(
      `Expo push receipt confirmation unavailable: ${failure.code}${detail}`,
    );
    const transportCode = transportCodeSchema.safeParse(failure.code);
    reportFailure("receipts", failure.code, {
      ...(failure.category === "network" && transportCode.success
        ? { transportCode: transportCode.data }
        : {}),
      stage: failure.category === "invalid_response" ? "decode" : "receive",
      failureClass:
        failure.category === "network"
          ? "connection"
          : failure.category === "invalid_response"
            ? "invalid-response"
            : failure.category === "provider" || !failure.retryable
              ? "upstream-rejected"
              : "upstream-unavailable",
      outcome: "terminal",
      retryable: failure.retryable,
      attempt,
      itemCount: batch.length,
      ...(failure.status === undefined ? {} : { status: failure.status }),
    });
  }

  async function checkReceipts(
    receipts: readonly PendingReceipt[],
    attempt: number,
  ): Promise<void> {
    let failure: string | null = null;

    for (const batch of chunks(receipts, EXPO_RECEIPT_BATCH_SIZE)) {
      const result = await fetchReceipts(batch);

      if (!result.ok) {
        handleReceiptReadFailure(batch, attempt, result.failure);
        continue;
      }

      const missing: PendingReceipt[] = [];

      for (const pendingReceipt of batch) {
        const { ticketId, subscriptionId, userId } = pendingReceipt;
        const receipt = result.receipts[ticketId];

        if (receipt === undefined) {
          missing.push(pendingReceipt);
          continue;
        }

        if (receipt.status === "ok") continue;

        const code = await handleExpoItemError(
          "receipt",
          subscriptionId,
          userId,
          receipt.details?.error,
        );

        if (code !== null) failure ??= code;
      }

      if (missing.length > 0) {
        handleReceiptReadFailure(missing, attempt, {
          code: "receipt_unavailable",
          category: "receipt_unavailable",
          retryable: true,
        });
      }
    }

    if (failure !== null) {
      await setLastOutcome({
        status: "failed",
        at: now(),
        reason: `delivery failed: ${failure}`,
      });
    }
  }

  async function sendBatch(batch: readonly Delivery[]): Promise<BatchResult> {
    const posted = await postExpo(
      null,
      batch.map((delivery) => delivery.message),
    );

    if (!posted.ok) {
      if (posted.stopped) {
        return {
          sentCount: 0,
          iosSentCount: 0,
          failure: "sender is stopped",
          receipts: [],
        };
      }

      const warningAt = now();

      if (warningAt - lastNetworkWarningAt >= NETWORK_WARNING_INTERVAL_MS) {
        lastNetworkWarningAt = warningAt;
        api.log.warn(
          `Expo push request failed for subscription rows ${batch.map((delivery) => delivery.subscription.id).join(", ")}`,
        );
      }

      reportFailure("send", posted.code);

      return {
        sentCount: 0,
        iosSentCount: 0,
        failure: "network request failed",
        receipts: [],
      };
    }

    const { status, responseText } = posted;

    const parsed = expoPushResponseSchema.safeParse(parseJson(responseText));

    if (!parsed.success) {
      api.log.warn(
        `Expo push response was not understood for ${batch.length} subscription rows with status ${status}`,
      );
      reportFailure("send", `http_${status}`);

      return {
        sentCount: 0,
        iosSentCount: 0,
        failure: "relay returned an invalid response",
        receipts: [],
      };
    }

    if (parsed.data.errors && parsed.data.errors.length > 0) {
      if (
        batch.length > 1 &&
        parsed.data.errors.some(
          (error) => error.code === EXPO_TOO_MANY_EXPERIENCE_IDS_CODE,
        )
      ) {
        const { subBatches, experienceIds } = splitBatchByExperience(
          batch,
          parsed.data.errors,
        );

        for (const [token, experienceId] of experienceIds) {
          experienceIdsByToken.set(token, experienceId);
        }

        let sentCount = 0;
        let iosSentCount = 0;
        let failure: string | null = null;
        const receipts: PendingReceipt[] = [];

        for (const subBatch of subBatches) {
          const result = await sendBatch(subBatch);
          sentCount += result.sentCount;
          iosSentCount += result.iosSentCount;
          failure ??= result.failure;
          receipts.push(...result.receipts);
        }

        return { sentCount, iosSentCount, failure, receipts };
      }

      const codes = parsed.data.errors.map((error) => errorCode(error.code));
      api.log.warn(
        `Expo push request was rejected with codes ${codes.join(", ")}`,
      );
      reportFailure("send", codes[0] ?? "unknown");

      return {
        sentCount: 0,
        iosSentCount: 0,
        failure: "relay rejected the request",
        receipts: [],
      };
    }

    if (parsed.data.data === undefined) {
      api.log.warn(
        `Expo push response returned no tickets with status ${status}`,
      );
      reportFailure("send", "no_tickets");

      return {
        sentCount: 0,
        iosSentCount: 0,
        failure: "relay returned no tickets",
        receipts: [],
      };
    }

    let sentCount = 0;
    let iosSentCount = 0;
    let ticketFailure = false;
    const receipts: PendingReceipt[] = [];

    for (const [index, ticket] of parsed.data.data.entries()) {
      const delivery = batch[index];

      if (!delivery) continue;

      if (ticket.status === "ok") {
        sentCount += 1;

        if (delivery.subscription.platform === "ios") {
          iosSentCount += 1;
        }

        if (ticket.id !== undefined) {
          receipts.push({
            ticketId: ticket.id,
            subscriptionId: delivery.subscription.id,
            userId: delivery.subscription.userId,
          });
        }

        continue;
      }

      if (ticket.details?.error === "DeviceNotRegistered") {
        experienceIdsByToken.delete(delivery.subscription.expoPushToken);
      }

      if (
        (await handleExpoItemError(
          "ticket",
          delivery.subscription.id,
          delivery.subscription.userId,
          ticket.details?.error,
        )) !== null
      ) {
        ticketFailure = true;
      }
    }

    return {
      sentCount,
      iosSentCount,
      failure: ticketFailure ? "relay rejected one or more tickets" : null,
      receipts,
    };
  }

  async function settle(): Promise<void> {
    while (inFlight.size > 0) {
      await Promise.allSettled([...inFlight]);
    }
  }

  return {
    getHeldCount: () => held.size,
    getLastOutcome: () => lastOutcome,
    onAttentionChanged(threadId) {
      if (!running) return;
      track(
        scanQuestions(threadId).then(() => undefined),
        `Question notification scan failed for thread ${threadId}`,
      );
    },
    onThreadChanged(event) {
      if (!running || !event.id) return;
      const threadId = event.id;

      const invalidating = event.changes.filter((change) =>
        INVALIDATING_THREAD_CHANGES.has(change),
      );

      const shouldInvalidate =
        invalidating.length > 0 &&
        !(
          invalidating.length === 1 &&
          invalidating[0] === "read-state-changed" &&
          event.metadata?.listEntry?.lastReadAt === null
        );

      if (event.changes.includes("interactions-changed")) {
        track(
          (async () => {
            const history = await scanQuestions(threadId);

            if (shouldInvalidate && running) {
              await handleThreadInvalidation(threadId, invalidating, history);
            }
          })(),
          `Question notification scan failed for thread ${threadId}`,
        );

        return;
      }

      if (!shouldInvalidate) return;

      track(
        handleThreadInvalidation(threadId, invalidating),
        `Push notification invalidation failed for thread ${threadId}`,
      );
    },
    onInteractionPending(payload) {
      schedule(
        payload.thread.id,
        "pending-interaction",
        describePendingInteraction(payload.interaction),
      );
    },
    onThreadFailed({ thread, error }) {
      schedule(thread.id, "thread-error", firstLine(error ?? ""));
    },
    onThreadIdle({ thread, lastAssistantText }) {
      if (thread.visibility !== "visible") return;
      schedule(thread.id, "turn-finished", lastAssistantText ?? "");
    },
    onPresenceReported() {
      if (running) scheduleHeldCheck();
    },
    async sendExplicitPush({ title, body, routePath, recipientUserIds }) {
      if (!running || recipientUserIds.length === 0) return;
      const config = await args.getDeliverySettings();

      if (!config.mobileEnabled) return;
      const rows = await subscriptions.list(recipientUserIds);

      if (rows.length === 0) return;
      const serverUrl = api.server.experimental_appUrl;

      const deliveries: Delivery[] = rows.map((subscription) => ({
        subscription,
        message: {
          to: subscription.expoPushToken,
          title: truncate(title, PUSH_TITLE_MAX_LENGTH),
          body: truncate(body, PUSH_BODY_MAX_LENGTH),
          data: {
            kind: "custom",
            ...(serverUrl === null ? {} : { serverUrl }),
            ...(routePath ? { routePath } : {}),
          },
          sound: "default",
          channelId: "threads",
          priority: "high",
        },
      }));

      for (const batch of batchesFor(deliveries)) {
        const result = await sendBatch(batch);
        scheduleReceiptCheck(result.receipts);
      }
    },
    settle,
    async start() {
      if (running) return;

      const stored = lastSendOutcomeSchema.safeParse(
        await api.storage.kv.get<unknown>(LAST_OUTCOME_KEY),
      );

      if (stored.success) lastOutcome = stored.data;
      dispatcher = new EnvHttpProxyAgent();
      running = true;
      const restoreDelivered = restoreDeliveredMobile();
      deliveredMobileReady = restoreDelivered;
      await Promise.all([restoreHeld(), restoreDelivered]);
    },
    async stop() {
      if (!running) return;
      running = false;

      for (const threadId of [...pending.keys()]) cancel(threadId);
      openQuestions.clear();
      activeNotifiedSignatures.clear();

      for (const entry of pendingDismissesByUser.values()) {
        if (entry.timer !== undefined) clearTimeout(entry.timer);
      }

      pendingDismissesByUser.clear();
      deliveredMobile.clear();
      deliveredMobileReady = Promise.resolve();

      clearHeldTimer();
      held.clear();
      restoredUntil = 0;

      for (const timer of receiptTimers) clearTimeout(timer);
      receiptTimers.clear();
      await settle();
      const activeDispatcher = dispatcher;
      dispatcher = null;
      await activeDispatcher?.close();
    },
  };
}
