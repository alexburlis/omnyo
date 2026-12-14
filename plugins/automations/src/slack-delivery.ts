import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import type { PluginApi } from "@omnyo/plugin-sdk";
import {
  connectorIds,
  type Attempt,
  type ReplyRecord,
} from "./bot-connector-contract.js";
import type { DeliveryEvidence } from "./bot-connectors.js";
import {
  claim,
  slackReceipt,
  slackRoute,
  type VerifiedSlack,
} from "./slack-contract.js";

type Claim = z.infer<typeof claim>;

type Handoff = { expected: Claim; authorize: () => void };

function evidence(
  attempt: Attempt,
  result: z.infer<typeof slackReceipt>,
  now: number,
): DeliveryEvidence {
  switch (result.state) {
    case "delivered":
      return { outcome: "delivered", key: attempt.key, receipt: result.ts };
    case "known-failure": {
      const after = result.retryAfterSeconds;

      if (after && !Number.isSafeInteger(now + after * 1000))
        return { outcome: "unknown" };

      return {
        outcome: "known-failure",
        key: attempt.key,
        receipt: result.reason,
        ...(after ? { retryAt: now + after * 1000 } : {}),
      };
    }

    case "uncertain":
    case "blocked":
      return { outcome: "unknown" };
  }
}

export function slackDelivery(api: PluginApi, now: () => number) {
  // INVARIANT: A claim lasts only for the initiating owner command and cannot survive restart.
  const active = new Map<string, Handoff>();
  api.onDispose(() => active.clear());

  function take(input: Claim) {
    const grant = active.get(input.attemptId);

    if (!grant || !isDeepStrictEqual(grant.expected, input)) return false;
    active.delete(input.attemptId);
    grant.authorize();

    return true;
  }

  async function send(
    record: ReplyRecord,
    verified: VerifiedSlack,
    attempt: Attempt,
    authorize: () => void,
  ): Promise<DeliveryEvidence> {
    const { attemptId, replyId, intentDigest } = attempt.key;
    const labels = attempt.intent.destination.slack;

    if (!labels || active.has(attemptId) || record.replyId !== replyId)
      return { outcome: "conflict" };

    const input = {
      ...slackRoute(record.source, record.route),
      replyId,
      attemptId,
      intentDigest,
      audienceRevision: labels.audienceRevision,
      text: attempt.intent.body,
    };

    const expected = claim.parse({
      ...input,
      source: verified.source,
      conversationKey: verified.conversationKey,
    });

    let claimed = false;
    active.set(attemptId, {
      expected,
      authorize() {
        authorize();
        claimed = true;
      },
    });

    try {
      const answer = await api.sdk.plugins.callRpc({
        pluginId: connectorIds.slack,
        method: "slack.deliver",
        input,
        signal: AbortSignal.timeout(22000),
        outputSchema: z.strictObject({
          attemptId: z.literal(attemptId),
          result: slackReceipt,
        }),
      });

      return claimed && answer.attemptId === attemptId
        ? evidence(attempt, answer.result, now())
        : { outcome: "unknown" };
    } finally {
      active.delete(attemptId);
    }
  }

  async function reconcile(
    record: ReplyRecord,
    attempt: Attempt,
  ): Promise<DeliveryEvidence> {
    const { attemptId, replyId, intentDigest } = attempt.key;

    const answer = await api.sdk.plugins.callRpc({
      pluginId: connectorIds.slack,
      method: "slack.reconcile",
      signal: AbortSignal.timeout(5000),
      input: {
        sourceKey: record.source.reference,
        replyId,
        attemptId,
        intentDigest,
      },
      outputSchema: z.strictObject({
        attemptId: z.literal(attemptId),
        intentDigest: z.literal(intentDigest),
        result: slackReceipt,
      }),
    });

    if (answer.attemptId !== attemptId || answer.intentDigest !== intentDigest)
      return { outcome: "conflict" };

    return evidence(attempt, answer.result, now());
  }

  return { take, send, reconcile };
}
