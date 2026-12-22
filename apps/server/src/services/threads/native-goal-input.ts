import type { PromptInput, ProviderInfo } from "@omnyo/domain";
import { ApiError } from "../../errors.js";

export function nativeGoalInput(
  provider: Pick<ProviderInfo, "id" | "composerActions"> | undefined,
  {
    input,
    inputGroups,
  }: { input: PromptInput[]; inputGroups?: PromptInput[][] },
) {
  const unchanged = { input, ...(inputGroups ? { inputGroups } : {}) };
  const first = input[0];

  if (first?.type !== "text") return unchanged;

  const text = first.text.trim();
  const slash = /^\/goal(?:\s|$)/u.test(text);
  const request = /^create a goal(?:\s*:\s*|\s+to\s+)([\s\S]+)$/iu.exec(text);

  if (!slash && !request) return unchanged;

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
    if (!slash) return unchanged;
    throw new ApiError(
      400,
      "invalid_request",
      "Send /goal by itself, without attachments or other commands.",
    );
  }

  if (!provider?.composerActions.some((action) => action.kind === "goal")) {
    throw new ApiError(
      400,
      "invalid_request",
      "This provider does not support native goals in Omnyo.",
    );
  }

  const objective = request?.[1]?.trim();

  if (objective && /^(clear|pause|resume)$/iu.test(objective)) {
    throw new ApiError(
      400,
      "invalid_request",
      "Give an objective. To change the current goal, use /goal followed by a command.",
    );
  }

  const command = objective ? "/goal " + objective : text;

  if (
    provider.id === "claude-code" &&
    /^\/goal\s+(pause|resume)$/u.test(command)
  ) {
    throw new ApiError(
      400,
      "invalid_request",
      "Claude Code supports /goal and /goal clear. It cannot pause or resume a goal by command.",
    );
  }

  const normalized: PromptInput[] = [
    { type: "text", mentions: [], text: command },
  ];

  return {
    input: normalized,
    ...(inputGroups ? { inputGroups: [normalized] } : {}),
  };
}
