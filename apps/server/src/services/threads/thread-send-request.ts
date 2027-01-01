import {
  isStandaloneBuiltinClearCommand,
  isStandaloneBuiltinCompactCommand,
  INBOX_WAIT_MARKER_PATTERN,
  type Thread,
} from "@omnyo/domain";
import type {
  SendMessageRequest,
  SendMessageResponse,
} from "@omnyo/server-contract";
import { ApiError } from "../../errors.js";
import { audienceForThread } from "../../ws/audience.js";
import type { LoggedPendingInteractionWorkSessionDeps } from "../../types.js";
import { OWNER_ACTOR, type InboxActor } from "../inbox/actor.js";
import { assertIdleDraft } from "./idle-move-state.js";
import { childMessageExecutionInput } from "./thread-execution-plan.js";
import { attemptDispatch } from "./dispatch-attempt.js";
import { assertInteractiveOnlyProviderAllowed } from "./interactive-only-provider.js";
import { requireThreadCommandEnvironment } from "./thread-command-environment.js";
import { assertThreadHostAcceptsWork } from "./thread-host-admission.js";
import { runWithTurnTrace } from "../system/turn-trace.js";
import type { DbQueryConnection } from "@omnyo/db";
import { dispatchWake, routeMarkerDelivery } from "../inbox/waits.js";

interface AcceptThreadSendRequestArgs {
  actor?: InboxActor;
  beforeRequestAppend?: (db: DbQueryConnection, requestId: string) => void;
  payload: SendMessageRequest;
  thread: Thread;
}

export async function acceptThreadSendRequest(
  deps: LoggedPendingInteractionWorkSessionDeps,
  args: AcceptThreadSendRequestArgs,
): Promise<SendMessageResponse> {
  if (args.actor?.kind === "owner")
    assertIdleDraft(deps.db, args.thread, args.payload);
  assertInteractiveOnlyProviderAllowed(deps, {
    providerId: args.thread.providerId,
    actor: args.actor ?? OWNER_ACTOR,
    sendAt: args.payload.sendAt,
    senderThreadId: args.payload.senderThreadId,
  });
  assertThreadHostAcceptsWork(deps.db, args.thread, deps.config, deps.hub);
  const { compactFirst, ...request } = childMessageExecutionInput(deps, args);

  if (
    args.beforeRequestAppend &&
    (isStandaloneBuiltinClearCommand(request.input) ||
      isStandaloneBuiltinCompactCommand(request.input))
  )
    throw new ApiError(
      400,
      "invalid_request",
      "A chat request must contain a message.",
    );

  if (isStandaloneBuiltinClearCommand(request.input)) {
    if (compactFirst) throwInvalidCompactFirst("cannot clear the context");

    const environment = await requireThreadCommandEnvironment(deps, {
      thread: args.thread,
    });

    await attemptDispatch(deps, {
      thread: args.thread,
      payload: request,
      source: { kind: "operation", environment },
      queuePayload: { kind: "inline" },
      pluginSubmission: null,
      systemNotice: null,
      origin: null,
      originPluginId: null,
      startedOnBehalfOf: null,
      trigger: "user",
    });

    return { ok: true, delivery: "sent" };
  }

  if (compactFirst) {
    if (isStandaloneBuiltinCompactCommand(request.input)) {
      throwInvalidCompactFirst("needs a message to send after compacting");
    }

    if (request.sendAt !== undefined) {
      throwInvalidCompactFirst("cannot be scheduled with sendAt");
    }

    if (request.mode === "steer") {
      throwInvalidCompactFirst("cannot steer a turn");
    }
  }

  const payload: SendMessageRequest = compactFirst
    ? { ...request, mode: "queue-if-active", compactFirst }
    : request;

  if (!args.beforeRequestAppend) {
    const delivered = await routeWaitResultDelivery(
      deps,
      args.thread,
      payload,
      args.actor,
    );

    if (delivered !== null) return delivered;
  }

  const outcome = await runWithTurnTrace(
    deps,
    { threadId: args.thread.id },
    () =>
      attemptDispatch(deps, {
        thread: args.thread,
        payload,
        source: {
          kind: "inline",
          ...(args.beforeRequestAppend
            ? { beforeRequestAppend: args.beforeRequestAppend }
            : {}),
        },
        queuePayload: { kind: "inline" },
        pluginSubmission: payload.pluginSubmission ?? null,
        origin: null,
        originPluginId: null,
        systemNotice: null,
        startedOnBehalfOf: null,
        trigger: "user",
      }),
  );

  if (outcome.kind === "dispatched") {
    return { ok: true, delivery: "sent" };
  }

  return {
    ok: true,
    delivery: "queued",
    queuedMessage: outcome.entry,
  };
}

function throwInvalidCompactFirst(reason: string): never {
  throw new ApiError(400, "invalid_request", `compactFirst ${reason}`);
}

async function routeWaitResultDelivery(
  deps: LoggedPendingInteractionWorkSessionDeps,
  thread: Thread,
  payload: SendMessageRequest,
  actor: InboxActor | undefined,
): Promise<SendMessageResponse | null> {
  const text = payload.input
    .flatMap((part) => (part.type === "text" ? [part.text] : []))
    .join("\n");

  if (!INBOX_WAIT_MARKER_PATTERN.test(text)) return null;

  if (actor?.kind !== "thread" || actor.threadId !== payload.senderThreadId)
    throw new ApiError(
      400,
      "invalid_request",
      "Deliver a wait result with omnyo thread tell from the source chat.",
    );

  const now = Date.now();

  const routed = routeMarkerDelivery(deps.db, {
    targetThreadId: thread.id,
    senderThreadId: actor.threadId,
    text,
    now,
  });

  for (const waitId of routed.readyWaitIds)
    await dispatchWake(deps, { waitId, phase: "resume", now });

  deps.hub.notifyThread(
    thread.id,
    ["work-changed"],
    audienceForThread(deps.db, thread.id),
  );

  return { ok: true, delivery: "stored", late: routed.lateWaitId !== null };
}
