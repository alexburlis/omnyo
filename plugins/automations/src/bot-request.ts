import { createHash, randomUUID } from "node:crypto";
import type { BotSubmissionApi, PluginApi } from "@omnyo/plugin-sdk";

type Submission = Parameters<BotSubmissionApi["submit"]>[0];

type ReviewedRequest = Omit<Submission, "intent"> & {
  intent: Omit<Submission["intent"], "operationKey" | "operationDigest">;
};

export function prepareBotRequest(
  api: Pick<PluginApi, "experimental_botSubmissions">,
  review: ReviewedRequest,
  operationKey: string = randomUUID(),
) {
  const core = api.experimental_botSubmissions;

  if (!core) throw new Error("Update Omnyo to verify protected submissions.");
  const { text, threadId } = review;

  const operationDigest = createHash("sha256")
    .update(JSON.stringify({ text, threadId }))
    .digest("hex");

  const intent = {
    ...structuredClone(review.intent),
    operationKey,
    operationDigest,
  };

  type Reply = ReturnType<BotSubmissionApi["submit"]>;

  let state:
    | { phase: "prepared" | "unknown" }
    | { phase: "sent"; reply: Reply } = { phase: "prepared" };

  const inspect = () => core.lookupReceipt(structuredClone(intent));

  const send = (): Reply => {
    if (state.phase === "sent") return state.reply;
    const recover = state.phase === "unknown";

    const reply = Promise.resolve()
      .then(async () => {
        if (recover) {
          const prior = await inspect();

          if (prior) return prior;
        }

        return core.submit({ text, threadId, intent: structuredClone(intent) });
      })
      .catch((error: unknown) => {
        state = { phase: "unknown" };
        throw error;
      });

    state = { phase: "sent", reply };

    return reply;
  };

  return { operationKey, intent, send, inspect };
}
