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
import { getRequestPrincipal, requireOwnerRole } from "../request-context.js";
import { requirePublicThread } from "../services/lib/entity-lookup.js";
import {
  executeAttentionCommand,
  executeChatRequest,
  notifyThreadAttentionChanged,
  threadAttentionSnapshot,
} from "../services/interactions/thread-attention.js";
import { inboxActorFromHeaders } from "../services/inbox/actor.js";
import { humanActionContext } from "../services/system/bot-access.js";
import { familyIdsOf } from "../services/inbox/family.js";
import { adoptLegacyAttention } from "../services/interactions/thread-attention-adoption.js";

export function registerThreadAttentionRoutes(
  app: Hono,
  deps: AppDeps,
  resolve?: (token: string | undefined) => PluginRpcCallerResolution,
): void {
  const { get, post } = typedRoutes<PublicApiSchema>(app, {
    onValidationError: (message) =>
      new ApiError(400, "invalid_request", message),
  });

  get(publicApiRoutes.attention.snapshot, (context) =>
    context.json(
      threadAttentionSnapshot(
        deps,
        getRequestPrincipal(context).userId,
        humanActionContext(context)?.ownerInteractive === true,
      ),
    ),
  );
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

      const family = changes.includes("work-changed")
        ? familyIdsOf(deps.db, id)
        : [id];

      const sources =
        changed?.originPluginId === "workflows" &&
        changed.lifecycleOwnerThreadId !== null
          ? [...family, changed.lifecycleOwnerThreadId]
          : family;

      const waiters = new Set([
        ...family,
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
