import { getThread, type DbQueryConnection } from "@omnyo/db";
import type { BotSubmissionApi } from "@omnyo/plugin-sdk";
import type { BotLedger } from "./bot-ledger.js";
import { botIntentSchema } from "@omnyo/domain";
import { ApiError } from "../../errors.js";

export function closedBotSubmissions(
  ledger: BotLedger,
  requireActor: () => string,
): BotSubmissionApi {
  async function closedGate(): Promise<never> {
    requireActor();
    throw new ApiError(
      409,
      "bot_policy_hold",
      "Protected execution requires private conversation access controls.",
    );
  }

  return {
    submit: closedGate,
    reserve: closedGate,
    async lookupReceipt(input) {
      return ledger.lookup(
        requireActor(),
        botIntentSchema.parse(input),
        "inspect",
      );
    },
  };
}

export function assertOrdinaryThread(
  db: DbQueryConnection,
  threadId: string,
  marked = false,
) {
  const thread = getThread(db, threadId);

  if (
    marked ||
    thread?.protectionDigest != null ||
    thread?.protectionScopeJson != null
  )
    throw new ApiError(
      409,
      "bot_policy_hold",
      "Protected execution is unavailable. Review this request in Bots.",
    );
}
