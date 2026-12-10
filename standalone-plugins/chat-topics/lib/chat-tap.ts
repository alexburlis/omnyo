import type { ExperimentalAppOpenIntent } from "@omnyo/plugin-sdk/app";

export function chatTapOptions(open: boolean | ExperimentalAppOpenIntent = false) {
  const intent: ExperimentalAppOpenIntent =
    open === true ? "beside" : open === false ? "here" : open;

  return {
    split: intent === "beside",
    open: intent,
    experimental_userInitiated: true,
  } as const;
}
