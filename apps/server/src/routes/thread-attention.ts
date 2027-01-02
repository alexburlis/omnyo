import { getRequestCallerSurface } from "../caller-surface.js";
import { browserRequestProblem } from "../browser-request-guard.js";
import {
  linkedQuestions,
  requireQuestionLink,
} from "../services/interactions/question-links.js";
import type { DbQueryConnection } from "@omnyo/db";
import {
  PLUGIN_RPC_CALLER_HEADER,
  type PluginRpcCallerResolution,
} from "../services/plugins/plugin-rpc-caller.js";
import { visibleQuestion } from "../services/interactions/bot-worker-questions.js";
import { eq } from "drizzle-orm";
import {
  threads,
  isPrivateBotThread,
  listCallbackWaiterIds,
  listThreadQuestions,
  listThreadCallbacks,
  listThreadCallbacksByThread,
} from "@omnyo/db";
import type { ThreadCallback, ThreadChangeKind } from "@omnyo/domain";
import {
  publicApiRoutes,
  typedRoutes,
  type PublicApiSchema,
} from "@omnyo/server-contract";
import type { Hono } from "hono";
import type { AppDeps } from "../types.js";
import { ApiError } from "../errors.js";
import {
  getRequestAuthSource,
  getRequestPrincipal,
  requireOwnerRole,
} from "../request-context.js";
import { requirePublicThread } from "../services/lib/entity-lookup.js";
import {
  executeAttentionCommand,
  executeChatRequest,
  notifyThreadAttentionChanged,
  threadAttentionSnapshot,
} from "../services/interactions/thread-attention.js";
import { inboxActorFromHeaders } from "../services/inbox/actor.js";
import { humanActionContext } from "../services/system/bot-access.js";
import { adoptLegacyAttention } from "../services/interactions/thread-attention-adoption.js";

function isQuestionViewer(context: {
  get(key: string): unknown;
  req: { header(name: string): string | undefined };
}) {
  const auth = getRequestAuthSource(context);

  return (
    getRequestCallerSurface(context) === "app" &&
    (auth === "local-owner" || auth === "gate-session") &&
    context.req.header(PLUGIN_RPC_CALLER_HEADER) === undefined &&
    inboxActorFromHeaders((name) => context.req.header(name)).kind === "owner"
  );
}

export function registerThreadAttentionRoutes(
  app: Hono,
  deps: AppDeps,
  resolve?: (token: string | undefined) => PluginRpcCallerResolution,
): void {
  const { get, post } = typedRoutes<PublicApiSchema>(app, {
    onValidationError: (message) =>
      new ApiError(400, "invalid_request", message),
  });

  get(publicApiRoutes.attention.snapshot, (context) => {
    const owner = getRequestPrincipal(context).userId;

    const snapshot = threadAttentionSnapshot(
      deps,
      owner,
      humanActionContext(context)?.ownerInteractive === true,
    );

    if (!isQuestionViewer(context)) return context.json(snapshot);

    const links = linkedQuestions(deps.db, owner, snapshot.questions).filter(
      (q) =>
        !deps.workerQuestions?.binding(q.threadId) &&
        !deps.workerQuestions?.binding(q.sourceThreadId),
    );

    return context.json(
      links.length ? { ...snapshot, linkedQuestions: links } : snapshot,
    );
  });

  post(publicApiRoutes.attention.answerLinked, async (context, command) => {
    const threadId = context.req.param("id");
    const owner = getRequestPrincipal(context).userId;

    if (!isQuestionViewer(context))
      throw new ApiError(
        403,
        "forbidden",
        "Answer from the signed-in Omnyo app.",
      );

    const problem = browserRequestProblem(context, deps, {
      requireJsonForMutation: true,
    });

    if (problem)
      throw new ApiError(problem.status, "forbidden_origin", problem.error);

    const checkLink = (db: DbQueryConnection) => {
      if (
        context.req.raw.signal.aborted ||
        deps.workerQuestions?.binding(threadId) ||
        deps.workerQuestions?.binding(command.sourceThreadId)
      )
        throw new ApiError(
          409,
          "invalid_request",
          "This question is no longer available here.",
        );
      requireQuestionLink(
        db,
        owner,
        threadId,
        command,
        command.kind === "provider"
          ? [
              {
                kind: "provider",
                questionId: command.interactionId,
                revision: 1,
              },
            ]
          : command.answers.map((q) => ({
              kind: "native",
              questionId: q.id,
              revision: q.revision,
            })),
      );
    };

    checkLink(deps.db);

    if (command.kind === "provider") {
      const interaction = deps.pendingInteractions.resolvePendingInteraction({
        threadId,
        interactionId: command.interactionId,
        resolution: command.resolution,
        checkLink,
      });

      return context.json({ kind: "provider" as const, interaction });
    }

    const result = await executeAttentionCommand(
      deps,
      threadId,
      { action: "answers", answers: command.answers },
      { kind: "owner" },
      undefined,
      checkLink,
    );

    return context.json({ kind: "native" as const, result });
  });
  get(publicApiRoutes.attention.thread, (context) => {
    const thread = requirePublicThread(deps.db, context.req.param("id"));

    const worker = deps.workerQuestions?.binding(thread.id);

    const actor =
      worker && resolve?.(context.req.header(PLUGIN_RPC_CALLER_HEADER));

    const native = actor?.ok && actor.invokingThreadId === thread.id;

    if (
      (worker &&
        (!worker.current ||
          (!native &&
            humanActionContext(context)?.ownerInteractive !== true))) ||
      thread.ownerUserId !== getRequestPrincipal(context).userId ||
      (!native &&
        isPrivateBotThread(deps.db, thread.id) &&
        humanActionContext(context)?.ownerInteractive !== true)
    )
      throw new ApiError(404, "thread_not_found", "Thread not found");

    return context.json({
      questions: listThreadQuestions(deps.db, thread.id, true).filter((q) =>
        visibleQuestion(deps.workerQuestions, thread.id, q.id),
      ),
      callbacks: native ? [] : listThreadCallbacks(deps.db, thread.id),
    });
  });
  post(publicApiRoutes.attention.chatRequests, async (context, command) => {
    const id = context.req.param("id");
    const actor = inboxActorFromHeaders((name) => context.req.header(name));

    if (
      actor.kind !== "thread" ||
      actor.threadId !== id ||
      context.req.header(PLUGIN_RPC_CALLER_HEADER) !== undefined ||
      deps.workerQuestions?.binding(id)
    )
      throw new ApiError(
        403,
        "invalid_thread_caller",
        "Use the caller's own chat.",
      );

    const caller = requirePublicThread(
      deps.db,
      id,
      getRequestPrincipal(context).userId,
    );

    return context.json(await executeChatRequest(deps, caller, command));
  });

  post(publicApiRoutes.attention.command, async (context, command) => {
    const id = context.req.param("id");
    const thread = requirePublicThread(deps.db, id);

    if (thread.ownerUserId !== getRequestPrincipal(context).userId)
      throw new ApiError(404, "thread_not_found", "Thread not found");

    const invocation = resolve?.(context.req.header(PLUGIN_RPC_CALLER_HEADER));

    const native =
      invocation?.ok &&
      invocation.invokingThreadId === thread.id &&
      (isPrivateBotThread(deps.db, id) || !!deps.workerQuestions?.binding(id));

    return context.json(
      await executeAttentionCommand(
        deps,
        thread.id,
        command,
        native
          ? { kind: "thread", threadId: id }
          : inboxActorFromHeaders((name) => context.req.header(name)),
        native
          ? { kind: "native", invokingThreadId: id }
          : {
              kind: "interactive",
              verified: () =>
                humanActionContext(context)?.ownerInteractive === true,
            },
      ),
    );
  });
  post(publicApiRoutes.attention.adopt, (context, payload) => {
    requireOwnerRole(context, "adopt legacy attention");

    return context.json({
      imported: adoptLegacyAttention(deps, payload.pluginId),
    });
  });
  forwardCallbackSourceChanges(deps);
}

const CALLBACK_STATE_CHANGES: ReadonlySet<ThreadChangeKind> = new Set([
  "thread-created",
  "thread-deleted",
  "interactions-changed",
  "status-changed",
  "title-changed",
  "execution-changed",
  "queue-changed",
  "work-changed",
  "archived-changed",
  "parent-changed",
]);

const fingerprint = (callbacks: readonly ThreadCallback[]): string =>
  callbacks
    .map(
      (callback) =>
        `${callback.id}\0${callback.sourceState}\0${callback.sourceTitle}`,
    )
    .join("\n");

function forwardCallbackSourceChanges(deps: AppDeps): void {
  let notifying = false;
  const forwarded = new Map<string, string>();

  deps.hub.onThreadChanged((id, changes, metadata) => {
    if (notifying) return;
    notifying = true;

    try {
      if (
        !changes.some((change) => CALLBACK_STATE_CHANGES.has(change)) &&
        metadata?.backgroundActivityChanged !== true
      )
        return;

      const pushed = metadata?.attentionItems?.callbacks;

      if (changes.includes("interactions-changed") && pushed !== undefined) {
        const own = pushed.filter((callback) => callback.threadId === id);

        if (own.length > 0) forwarded.set(id, fingerprint(own));
        else forwarded.delete(id);
      }

      const changed = deps.db
        .select({
          lifecycleOwnerThreadId: threads.lifecycleOwnerThreadId,
          originPluginId: threads.originPluginId,
        })
        .from(threads)
        .where(eq(threads.id, id))
        .get();

      const sources =
        changed?.originPluginId === "workflows" &&
        changed.lifecycleOwnerThreadId !== null
          ? [id, changed.lifecycleOwnerThreadId]
          : [id];

      const waiters = new Set([
        ...sources,
        ...listCallbackWaiterIds(deps.db, sources),
      ]);

      for (const [waiterId, callbacks] of listThreadCallbacksByThread(deps.db, [
        ...waiters,
      ])) {
        const next = fingerprint(callbacks);

        if ((forwarded.get(waiterId) ?? "") === next) continue;

        if (next === "") forwarded.delete(waiterId);
        else forwarded.set(waiterId, next);
        notifyThreadAttentionChanged(deps, waiterId);
      }
    } catch (cause) {
      deps.logger.error(
        { err: cause, threadId: id },
        "Native callback forwarding failed",
      );
    } finally {
      notifying = false;
    }
  });
}
