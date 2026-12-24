import type { PromptInput, ProviderInfo } from "@omnyo/domain";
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

  const text = first.text.trim();

  if (!/^\/goal(?:\s|$)/u.test(text)) return unchanged;

  if (
    input.length !== 1 ||
    (inputGroups?.length ?? 0) > 1 ||
    first.mentions.some(
      ({ resource }) =>
        resource.kind !== "command" ||
        resource.trigger !== "/" ||
        resource.name !== "goal",
    )
  ) {
    throw new ApiError(
      400,
      "invalid_request",
      "Send /goal by itself, without attachments or other commands.",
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
