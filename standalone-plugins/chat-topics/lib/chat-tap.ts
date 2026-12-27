import type { ExperimentalAppOpenIntent } from "@omnyo/plugin-sdk/app";

export function chatTapOptions(
  open: boolean | ExperimentalAppOpenIntent = false,
  userInitiated = true,
) {
  const intent: ExperimentalAppOpenIntent =
    open === true ? "beside" : open === false ? "here" : open;

  const options = { split: intent === "beside", open: intent } as const;

  return userInitiated ? { ...options, experimental_userInitiated: true as const } : options;
}
