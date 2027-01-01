import { canYield } from "../services/inbox/yield-boundary.js";
import {
  readExplicitWait,
  cancelExplicitWait,
  inspectExplicitResults,
  subscribeToEvent,
} from "../services/inbox/explicit-dispatch.js";
import { captureActionableProviderFailures } from "../services/threads/provider-error-reporting.js";
import {
  publicApiRoutes,
  typedRoutes,
  type PublicApiSchema,
} from "@omnyo/server-contract";
import type { Hono } from "hono";
import { ApiError } from "../errors.js";
import {
  assertHostAllowedForCaller,
  getRequestPrincipal,
  requireOwnerRole,
} from "../request-context.js";
import { audienceForThread } from "../ws/audience.js";
import type { AppDeps } from "../types.js";
import { requirePublicThread } from "../services/lib/entity-lookup.js";
import { hasRemoteCommandAccess } from "../services/terminals/remote-command-grant.js";
import { syncRetainedExplicitWaitTerminals } from "../services/terminals/terminal-retention.js";
import { interactiveOnlyProviderError } from "../services/threads/interactive-only-provider.js";
import { actOnInbox, undoInboxMove } from "../services/inbox/actions.js";
import {
  inboxActorFromHeaders,
  type InboxActor,
} from "../services/inbox/actor.js";
import { collectInboxSnapshot } from "../services/inbox/collect.js";
import {
  acknowledgeOwnerMessage,
  declineRetry,
  settleProducer,
  startProducer,
} from "../services/inbox/engine.js";
import { createSharedInboxSnapshot } from "../services/inbox/shared-snapshot.js";
import {
  getWait,
  listThreadFailures,
  listConditions,
  listOpenWaits,
  type ProducerRow,
} from "../services/inbox/store.js";
import {
  agentEndWait,
  dispatchWake,
  listPendingEventKeys,
  metWaitCondition,
  rearmWait,
  registerWait,
  reportEvent,
  sweepCoordinatorCommit,
  sweepCoordinatorVersion,
  sweepWebCommit,
  toWaitView,
  waitersOnSource,
} from "../services/inbox/waits.js";
import {
  checkEventKey,
  listEventSourceViews,
} from "../services/inbox/event-source-runner.js";
import { requireEventReporter } from "../services/inbox/event-sources.js";
import { buildThreadStatusChangeMetadata } from "../services/threads/thread-runtime-display.js";

import {
  acknowledgeFailure,
  requireFailureActor,
  toFailureView,
} from "../services/inbox/failure-acknowledgment.js";

export function requestInboxActor(context: {
  req: { header(name: string): string | undefined };
}): InboxActor {
  return inboxActorFromHeaders((name) => context.req.header(name));
}

export function acknowledgeOwnerMessageNow(
  deps: AppDeps,
  threadId: string,
): void {
  const handled = deps.db.transaction(
    (tx) => acknowledgeOwnerMessage(tx, { threadId, now: Date.now() }),
    { behavior: "immediate" },
  );

  if (handled.length > 0) notifyRoot(deps, threadId);
}

function toProducerView(producer: ProducerRow) {
  return {
    id: producer.id,
    threadId: producer.threadId,
    kind: producer.kind,
    label: producer.label,
    status: producer.status,
    heldUntil: producer.heldUntil,
    endedReason: producer.endedReason,
  };
}

function requirePluginActor(actor: InboxActor, what: string): string {
  if (actor.kind !== "plugin")
    throw new ApiError(403, "plugin_required", `Only a plugin can ${what}.`);

  return actor.pluginId;
}

function notifyRoot(deps: AppDeps, threadId: string): void {
  deps.hub.notifyThread(
    threadId,
    ["work-changed"],
    audienceForThread(deps.db, threadId),
  );
}

export function registerInboxRoutes(app: Hono, deps: AppDeps): void {
  const { get, post } = typedRoutes<PublicApiSchema>(app, {
    onValidationError: (message) =>
      new ApiError(400, "invalid_request", message),
  });

  const routes = publicApiRoutes.inbox;

  const sharedSnapshot = createSharedInboxSnapshot({
    hub: deps.hub,
    collect: (now, ownerUserId) => collectInboxSnapshot(deps, now, ownerUserId),
  });

  get(routes.snapshot, (context) =>
    context.json(sharedSnapshot(getRequestPrincipal(context).userId)),
  );

  post(routes.act, async (context, input) => {
    const ownerUserId = getRequestPrincipal(context).userId;

    const result = await actOnInbox(
      deps,
      input,
      requestInboxActor(context),
      Date.now(),
      ownerUserId,
    );

    syncRetainedExplicitWaitTerminals(deps);

    return context.json(result);
  });

  get(routes.pendingEvents, (context, input) => {
    requireOwnerRole(context, "list pending events");
    requirePluginActor(requestInboxActor(context), "list pending events");

    return context.json({
      keys: listPendingEventKeys(deps.db, input.prefix),
    });
  });

  post(routes.reportEvent, async (context, input) => {
    requireOwnerRole(context, "report an event");
    requireEventReporter(
      requirePluginActor(requestInboxActor(context), "report an event"),
      input.key,
    );

    return context.json({
      resumed: await reportEvent(deps, {
        key: input.key,
        result: input.result,
        now: Date.now(),
      }),
    });
  });

  get(routes.eventSources, (context) => {
    requireOwnerRole(context, "view event sources");

    return context.json({ sources: listEventSourceViews(deps.db) });
  });

  post(routes.checkEvent, async (context, input) => {
    requireOwnerRole(context, "check inbox events");

    return context.json(
      await checkEventKey(deps, {
        key: input.key,
        owner: requestInboxActor(context).kind === "owner",
      }),
    );
  });

  post(routes.undo, (context, input) =>
    context.json(
      undoInboxMove(deps, {
        moveId: input.moveId,
        actor: requestInboxActor(context),
        now: Date.now(),
        ownerUserId: getRequestPrincipal(context).userId,
      }),
    ),
  );

  get(routes.failures, (context) => {
    const thread = requirePublicThread(
      deps.db,
      context.req.param("id"),
      getRequestPrincipal(context).userId,
    );

    requireFailureActor(deps.db, thread.id, requestInboxActor(context));

    return context.json({
      failures: listThreadFailures(deps.db, thread.id).map(toFailureView),
    });
  });

  post(routes.acknowledgeFailure, (context, input) => {
    const thread = requirePublicThread(
      deps.db,
      context.req.param("id"),
      getRequestPrincipal(context).userId,
    );

    const { response, settledThread } = acknowledgeFailure(deps, {
      ...input,
      threadId: thread.id,
      failureId: context.req.param("failureId"),
      actor: requestInboxActor(context),
      now: Date.now(),
    });

    if (settledThread !== null)
      deps.hub.notifyThread(
        settledThread.id,
        ["status-changed"],
        audienceForThread(deps.db, settledThread.id),
        buildThreadStatusChangeMetadata(deps, settledThread),
      );

    if (response.acknowledged) notifyRoot(deps, thread.id);

    return context.json(response);
  });

  get(routes.waits, (context) => {
    const thread = requirePublicThread(
      deps.db,
      context.req.param("id"),
      getRequestPrincipal(context).userId,
    );

    const waits = listOpenWaits(deps.db, [thread.id]).filter(
      (wait) => !wait.explicitPhase,
    );

    const conditions = listConditions(
      deps.db,
      waits.map((wait) => wait.id),
    );

    const actor = requestInboxActor(context);

    const canInspect =
      actor.kind === "owner" ||
      (actor.kind === "thread" && actor.threadId === thread.id);

    return context.json({
      ...(canInspect
        ? { explicit: readExplicitWait(deps.db, thread.id, thread.providerId) }
        : {}),
      waitingChatIds: [
        ...new Set(
          waitersOnSource(deps.db, thread.id)
            .filter(
              (wait) => wait.status === "live" || wait.status === "evaluating",
            )
            .map((wait) => wait.threadId),
        ),
      ],
      waits: waits.map((wait) => toWaitView(wait, conditions)),
    });
  });

  get(routes.wait, (context) => {
    const thread = requirePublicThread(
      deps.db,
      context.req.param("id"),
      getRequestPrincipal(context).userId,
    );

    const wait = getWait(deps.db, context.req.param("waitId"));

    if (wait === null || wait.threadId !== thread.id)
      throw new ApiError(404, "wait_not_found", "Wait not found");

    return context.json({
      wait: toWaitView(wait, listConditions(deps.db, [wait.id])),
      closedReason: wait.closedReason,
    });
  });

  post(routes.startProducer, (context, input) => {
    const thread = requirePublicThread(
      deps.db,
      context.req.param("id"),
      getRequestPrincipal(context).userId,
    );

    const pluginId = requirePluginActor(
      requestInboxActor(context),
      "own a producer",
    );

    const producer = deps.db.transaction(
      (tx) =>
        startProducer(tx, {
          threadId: thread.id,
          kind: input.kind,
          pluginId,
          label: input.label,
          now: Date.now(),
        }),
      { behavior: "immediate" },
    );

    notifyRoot(deps, thread.id);

    return context.json({
      producer: toProducerView(producer),
      receiptId: null,
    });
  });

  post(routes.declineRetry, (context, input) => {
    const thread = requirePublicThread(
      deps.db,
      context.req.param("id"),
      getRequestPrincipal(context).userId,
    );

    requirePluginActor(requestInboxActor(context), "decline a retry");

    const state = deps.db.transaction(
      (tx) =>
        declineRetry(tx, {
          threadId: thread.id,
          turnRequestId: input.turnRequestId,
          reason: input.reason,
          incident: input.incident,
          now: Date.now(),
        }),
      { behavior: "immediate" },
    );

    notifyRoot(deps, thread.id);
    captureActionableProviderFailures(deps.db, [thread.id]);

    return context.json({ state });
  });

  post(routes.settleProducer, (context, input) => {
    const thread = requirePublicThread(
      deps.db,
      context.req.param("id"),
      getRequestPrincipal(context).userId,
    );

    const pluginId = requirePluginActor(
      requestInboxActor(context),
      "own a producer",
    );

    const result = deps.db.transaction(
      (tx) =>
        settleProducer(tx, {
          threadId: thread.id,
          producerId: context.req.param("producerId"),
          pluginId,
          verdict: input.verdict,
          summary: input.summary,
          now: Date.now(),
        }),
      { behavior: "immediate" },
    );

    notifyRoot(deps, thread.id);

    return context.json({
      producer: toProducerView(result.producer),
      receiptId: result.receiptId,
    });
  });

  function explicitThread(
    context: Parameters<typeof requestInboxActor>[0] &
      Parameters<typeof getRequestPrincipal>[0],
    id: string,
  ) {
    const thread = requirePublicThread(
      deps.db,
      id,
      getRequestPrincipal(context).userId,
    );

    const actor = requestInboxActor(context);

    if (
      actor.kind !== "owner" &&
      !(actor.kind === "thread" && actor.threadId === id)
    )
      throw new ApiError(403, "invalid_request", "Wait access denied");

    return thread;
  }

  get(routes.explicitCapability, (context) => {
    const thread = explicitThread(context, context.req.param("id"));

    return context.json(
      readExplicitWait(deps.db, thread.id, thread.providerId),
    );
  });
  post(routes.explicitResults, (context, input) => {
    const thread = explicitThread(context, context.req.param("id"));

    return context.json(
      inspectExplicitResults(
        deps.db,
        deps,
        thread.id,
        input.handles,
        (terminal) => {
          if (!hasRemoteCommandAccess(context, deps, terminal))
            assertHostAllowedForCaller(
              context,
              terminal.hostId,
              "read a terminal result",
            );
        },
      ),
    );
  });
  post(routes.explicitSubscribe, (context, input) => {
    const thread = explicitThread(context, context.req.param("id"));

    if (!canYield(deps.db, thread.providerId))
      throw new ApiError(
        409,
        "invalid_request",
        "Confirmed suspension is unavailable.",
      );

    return context.json({
      handle: subscribeToEvent(deps.db, thread.id, input, Date.now()),
    });
  });
  post(routes.explicitCancel, (context, input) => {
    const thread = explicitThread(context, context.req.param("id"));

    const cancelled = cancelExplicitWait(deps.db, {
      threadId: thread.id,
      waitId: context.req.param("waitId"),
      generation: input.generation,
      now: Date.now(),
    });

    if (!cancelled)
      throw new ApiError(
        409,
        "invalid_request",
        "This wait is no longer current.",
      );
    syncRetainedExplicitWaitTerminals(deps);
    notifyRoot(deps, thread.id);

    return context.json({ cancelled });
  });
  post(routes.registerWait, async (context, input) => {
    const thread = requirePublicThread(
      deps.db,
      context.req.param("id"),
      getRequestPrincipal(context).userId,
    );

    if (deps.providerRegistry.isInteractiveOnly(thread.providerId)) {
      throw interactiveOnlyProviderError(
        deps,
        thread.providerId,
        "cannot register waits or scheduled checks",
      );
    }

    const now = Date.now();

    const result = registerWait(
      deps.db,
      {
        threadId: thread.id,
        key: input.key,
        forText: input.for,
        chats: input.chats,
        events: input.events,
        check: input.check,
        report: input.report,
        readiness: input.readiness,
        by: input.by,
        resume: input.resume,
        after: input.after,
        assertTerminalHostAllowed: (terminal) => {
          if (!hasRemoteCommandAccess(context, deps, terminal))
            assertHostAllowedForCaller(
              context,
              terminal.hostId,
              "wait for a terminal",
            );
        },
      },
      requestInboxActor(context),
      now,
    );

    if (result.readyNow) {
      await dispatchWake(deps, {
        waitId: result.wait.id,
        phase: "resume",
        now,
      });
    } else {
      if (input.events.some((key) => key.startsWith("coordinator-version:"))) {
        await sweepCoordinatorVersion(deps, now);
      }

      if (input.events.some((key) => key.startsWith("coordinator-commit:"))) {
        await sweepCoordinatorCommit(deps, now);
      }

      if (input.events.some((key) => key.startsWith("web-commit:"))) {
        await sweepWebCommit(deps, now);
      }
    }

    const latestWait = getWait(deps.db, result.wait.id) ?? result.wait;

    notifyRoot(deps, thread.id);

    return context.json({
      wait: toWaitView(latestWait, listConditions(deps.db, [latestWait.id])),
      existing: result.existing,
    });
  });

  post(routes.rearmWait, (context) => {
    const thread = requirePublicThread(
      deps.db,
      context.req.param("id"),
      getRequestPrincipal(context).userId,
    );

    const wait = rearmWait(
      deps.db,
      { threadId: thread.id, waitId: context.req.param("waitId") },
      Date.now(),
    );

    notifyRoot(deps, thread.id);

    return context.json({
      wait: toWaitView(wait, listConditions(deps.db, [wait.id])),
      proposed: false,
    });
  });

  post(routes.metWait, async (context, input) => {
    const thread = requirePublicThread(
      deps.db,
      context.req.param("id"),
      getRequestPrincipal(context).userId,
    );

    const now = Date.now();

    const { wait, readyNow } = metWaitCondition(
      deps.db,
      {
        threadId: thread.id,
        waitId: context.req.param("waitId"),
        condition: input.condition,
        result: input.result,
      },
      now,
    );

    if (readyNow)
      await dispatchWake(deps, { waitId: wait.id, phase: "resume", now });

    notifyRoot(deps, thread.id);

    return context.json({
      wait: toWaitView(wait, listConditions(deps.db, [wait.id])),
      proposed: false,
    });
  });

  for (const [route, how] of [
    [routes.doneWait, "done"],
    [routes.cancelWait, "cancel"],
  ] as const)
    post(route, (context) => {
      const thread = requirePublicThread(
        deps.db,
        context.req.param("id"),
        getRequestPrincipal(context).userId,
      );

      const { wait, proposed, removedWake } = agentEndWait(
        deps.db,
        { threadId: thread.id, waitId: context.req.param("waitId"), how },
        requestInboxActor(context),
        Date.now(),
      );

      if (removedWake)
        deps.hub.notifyThread(
          thread.id,
          ["queue-changed"],
          audienceForThread(deps.db, thread.id),
        );
      notifyRoot(deps, thread.id);

      return context.json({
        wait: toWaitView(wait, listConditions(deps.db, [wait.id])),
        proposed,
      });
    });
}
