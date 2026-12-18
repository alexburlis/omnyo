import type { ExperimentalAppOpenIntent } from "@omnyo/plugin-sdk/app";

interface ClickIntentEvent {
  button: number;
  shiftKey: boolean;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
}

export function openIntentFromClick(event: ClickIntentEvent): ExperimentalAppOpenIntent | null {
  if (event.button !== 0 || event.shiftKey) return null;

  if (event.metaKey || event.ctrlKey) return "beside";

  if (event.altKey) return "tab";

  return "here";
}
