import {
  parseGoalPrompt,
  type PromptInput,
  type ProviderInfo,
} from "@omnyo/domain";
import { ApiError } from "../../errors.js";

export function nativeGoalInput(
  provider: Pick<ProviderInfo, "id" | "family" | "composerActions"> | undefined,
  {
    input,
    inputGroups,
  }: { input: PromptInput[]; inputGroups?: PromptInput[][] },
) {
  const unchanged = { input, ...(inputGroups ? { inputGroups } : {}) };
  const first = input[0];

  if (first?.type !== "text") return unchanged;

  const goal = parseGoalPrompt(first.text, first.mentions);

  if (!goal) return unchanged;

  const text = first.text.trim();
  const resource = goal.conflict?.resource;

  if (resource) {
    throw new ApiError(
      400,
      "invalid_request",
      resource.kind === "command"
        ? `Send ${resource.trigger}${resource.name} separately. Only plain text can follow /goal.`
        : "Remove mentions from the goal and send them in a follow-up message.",
    );
  }

  if (input.length !== 1 || (inputGroups?.length ?? 0) > 1) {
    throw new ApiError(
      400,
      "invalid_request",
      input.some((item) => item.type !== "text")
        ? "Remove attachments from the goal and send them in a follow-up message."
        : "Send the goal by itself as one message, with the objective after /goal.",
    );
  }

  if (
    provider?.id !== "pi" &&
    provider?.family !== "acp" &&
    !provider?.composerActions.some((action) => action.kind === "goal")
  ) {
    throw new ApiError(
      400,
      "invalid_request",
      "This provider does not support native goals in Omnyo.",
    );
  }

  if (
    provider.id === "claude-code" &&
    /^\/goal\s+(pause|resume)$/u.test(text)
  ) {
    throw new ApiError(
      400,
      "invalid_request",
      "Claude Code supports /goal and /goal clear. It cannot pause or resume a goal by command.",
    );
  }

  const normalized: PromptInput[] = [{ type: "text", mentions: [], text }];

  return {
    input: normalized,
    ...(inputGroups ? { inputGroups: [normalized] } : {}),
  };
}
