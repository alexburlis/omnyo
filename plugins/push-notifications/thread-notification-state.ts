import type { PluginApi, PluginThreadEventPayloads } from "@omnyo/plugin-sdk";
import { openNativeQuestion } from "./native-question.js";
import {
  pushNotificationKindSchema,
  type PushNotificationKind,
} from "./preferences.js";

type ThreadResponse = PluginThreadEventPayloads["thread.idle"]["thread"];

export type ThreadNotificationSnapshot =
  | { status: "gone" }
  | { status: "unknown" }
  | {
      status: "active";
      threadStatus: ThreadResponse["status"];
      lastReadAt: number | null;
      latestAttentionAt: number;
      needsInput: boolean;
      latestOpenInputAt: number | null;
    };

export function isThreadNotFoundError(error: unknown): boolean {
  if (
    typeof error === "object" &&
    error !== null &&
    "status" in error &&
    (error as { status?: unknown }).status === 404
  ) {
    return true;
  }

  return error instanceof Error && /thread not found/iu.test(error.message);
}

export type AttentionHistoryResult = Awaited<
  ReturnType<PluginApi["sdk"]["experimental_attention"]["history"]>
>;

export async function loadThreadNotificationSnapshot(
  api: PluginApi,
  threadId: string,
  preloadedHistory?: AttentionHistoryResult,
): Promise<ThreadNotificationSnapshot> {
  let thread: ThreadResponse;

  try {
    thread = await api.sdk.threads.get({ threadId });
  } catch (error) {
    return isThreadNotFoundError(error)
      ? { status: "gone" }
      : { status: "unknown" };
  }

  if (
    thread.deletedAt !== null ||
    thread.archivedAt !== null ||
    thread.visibility !== "visible" ||
    thread.pluginHome
  ) {
    return { status: "gone" };
  }

  let interactions: Awaited<
    ReturnType<PluginApi["sdk"]["threads"]["interactions"]["list"]>
  >;

  let history: AttentionHistoryResult;

  try {
    [interactions, history] = await Promise.all([
      api.sdk.threads.interactions.list({ threadId }),
      preloadedHistory !== undefined
        ? Promise.resolve(preloadedHistory)
        : api.sdk.experimental_attention.history({ threadId }),
    ]);
  } catch (error) {
    return isThreadNotFoundError(error)
      ? { status: "gone" }
      : { status: "unknown" };
  }

  const pendingInteractions = interactions.filter(
    (candidate) => candidate.status === "pending",
  );

  const openQuestions = history.questions.filter(
    (candidate) => candidate.state === "open",
  );

  const needsInput =
    pendingInteractions.length > 0 ||
    openNativeQuestion(history.questions) !== null;

  let latestOpenInputAt: number | null = null;

  if (needsInput) {
    const timestamps = [
      ...pendingInteractions.map((candidate) => candidate.createdAt),
      ...openQuestions.map((candidate) =>
        Math.max(candidate.createdAt, candidate.updatedAt ?? 0),
      ),
    ];

    latestOpenInputAt = timestamps.length > 0 ? Math.max(...timestamps) : null;
  }

  return {
    status: "active",
    threadStatus: thread.status,
    lastReadAt: thread.lastReadAt,
    latestAttentionAt: thread.latestAttentionAt,
    needsInput,
    latestOpenInputAt,
  };
}

export function isThreadNotificationStale(
  snapshot: ThreadNotificationSnapshot,
  kind: PushNotificationKind | null | undefined,
  since?: number,
): boolean {
  if (snapshot.status === "gone") return true;

  if (snapshot.status === "unknown") return false;

  const isAttentionRead =
    (snapshot.lastReadAt ?? 0) >= snapshot.latestAttentionAt;

  const isInputRead =
    snapshot.lastReadAt !== null &&
    snapshot.latestOpenInputAt !== null &&
    snapshot.lastReadAt >= Math.max(snapshot.latestOpenInputAt, since ?? 0);

  if (kind === "pending-interaction") {
    return !snapshot.needsInput || isInputRead;
  }

  if (kind === "thread-error") {
    return snapshot.threadStatus !== "error" || isAttentionRead;
  }

  if (kind === "turn-finished") {
    return snapshot.threadStatus !== "idle" || isAttentionRead;
  }

  return snapshot.needsInput
    ? isInputRead
    : isAttentionRead ||
        (snapshot.threadStatus !== "idle" && snapshot.threadStatus !== "error");
}

export function staleKindsForSnapshot(
  snapshot: ThreadNotificationSnapshot,
  sinceByKind?: Partial<Record<PushNotificationKind, number>>,
): "all" | PushNotificationKind[] {
  const stale: PushNotificationKind[] = [];

  for (const kind of pushNotificationKindSchema.options) {
    if (isThreadNotificationStale(snapshot, kind, sinceByKind?.[kind])) {
      stale.push(kind);
    }
  }

  return stale.length === pushNotificationKindSchema.options.length
    ? "all"
    : stale;
}
