import type { PluginApi } from "@omnyo/plugin-sdk";
import { z } from "zod";
import type { NoticeAction } from "../contract.ts";

const defaultDismissReason = "Dismissed in Glance";

const defaultRetryReason = "Retried from Glance";

const smDismissOutputSchema = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true), value: z.object({ dismissedAt: z.number().nonnegative() }) }),
  z.object({
    ok: z.literal(false),
    error: z.object({ code: z.string(), message: z.string() }),
  }),
]);

export interface DismissWorkFailureInput {
  threadId: string;
  failureId?: string | null;
  turnId?: string | null;
  noticeAction?: NoticeAction | null;
  reason?: string;
}

export interface RetryWorkFailureInput {
  threadId: string;
  reason?: string;
}

type StateMachineRef = {
  instanceId: string;
  invocationId: string;
};

function parseStateMachineRef(refId: string): StateMachineRef | null {
  const separator = refId.indexOf(":");

  if (separator <= 0 || separator >= refId.length - 1) return null;

  return {
    instanceId: refId.slice(0, separator),
    invocationId: refId.slice(separator + 1),
  };
}

/** Dismisses an open thread failure or a state-machine skipped-step notice. */
export async function dismissWorkFailure(api: PluginApi, input: DismissWorkFailureInput) {
  const noticeAction = input.noticeAction;

  if (noticeAction?.pluginId === "state-machines" && noticeAction.kind === "dismiss-skipped") {
    const ref = parseStateMachineRef(noticeAction.refId);

    if (ref === null) {
      throw new Error(`Invalid state-machine dismiss reference: ${noticeAction.refId}`);
    }

    const result = await api.sdk.plugins.callRpc({
      pluginId: "state-machines",
      method: "sm_exception_dismiss",
      input: ref,
      outputSchema: smDismissOutputSchema,
    });

    if (!result.ok) {
      throw new Error(result.error.message);
    }

    return { ok: true as const };
  }

  const reason = input.reason ?? defaultDismissReason;

  if (input.failureId && input.turnId) {
    await api.sdk.experimental_inbox.acknowledgeFailure({
      threadId: input.threadId,
      failureId: input.failureId,
      turnId: input.turnId,
      reason,
    });

    return { ok: true as const };
  }

  const { failures } = await api.sdk.experimental_inbox.failures({
    threadId: input.threadId,
  });

  const targets = input.failureId
    ? failures.filter((failure) => failure.id === input.failureId)
    : failures;

  let unresolvedWithoutTurn = false;

  for (const failure of targets) {
    if (failure.state === "resolved") continue;

    if (failure.turnId === null) {
      unresolvedWithoutTurn = true;
      continue;
    }

    await api.sdk.experimental_inbox.acknowledgeFailure({
      threadId: input.threadId,
      failureId: failure.id,
      turnId: failure.turnId,
      reason,
    });
  }

  if (unresolvedWithoutTurn) {
    throw new Error("Open failure has no turn ID to acknowledge");
  }

  return { ok: true as const };
}

/** Retries the failed run on the specified thread immediately. */
export async function retryWorkFailure(api: PluginApi, input: RetryWorkFailureInput) {
  if (Reflect.has(api.sdk.threads, "experimental_continue")) {
    await api.sdk.threads.experimental_continue({
      threadId: input.threadId,
      now: true,
    });

    return { ok: true as const };
  }

  await api.sdk.threads.retry({
    threadId: input.threadId,
    reason: input.reason ?? defaultRetryReason,
  });

  return { ok: true as const };
}
