import { cn } from "@omnyo/shared-ui/lib/utils";

export type PromptBoxSurface = "raised" | "flat";

export const DOCKED_PROMPT_SURFACE = "flat";

export function promptBoxFrameClass(
  surface: PromptBoxSurface,
  compact = false,
) {
  return cn(
    "group/promptbox relative w-full rounded-2xl",
    surface === "raised" &&
      "omnyo-glass-panel bg-(--material-raised) shadow-(--material-shadow-raised)",
    compact && "overflow-hidden",
  );
}
