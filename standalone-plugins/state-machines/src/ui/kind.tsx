import { experimental_Icon as Icon } from "@omnyo/plugin-sdk/app";

import type { DraftState, StateKind } from "./data/contract.js";
import { KIND_ICON } from "./graph/labels.js";

/**
 * The one visual marker of a state's kind: its icon on a softly tinted tile.
 * Nodes, inspector headers and outline rows all use it so a kind reads the
 * same everywhere. Colour comes from `--stm-kind-*` in `styles/base.css`.
 */
export function KindGlyph({
  kind,
  failure = false,
  size = "md",
  className,
}: {
  kind: StateKind;
  failure?: boolean;
  size?: "sm" | "md" | "lg";
  className?: string;
}) {
  const classes = [
    "stm-kind",
    `stm-kind--${kind}`,
    failure ? "stm-kind--end-failure" : "",
    size === "md" ? "" : `stm-kind--${size}`,
    className ?? "",
  ]
    .filter((part) => part !== "")
    .join(" ");

  return (
    <span className={classes} aria-hidden="true">
      <Icon name={kind === "end" && failure ? "CircleX" : KIND_ICON[kind]} fallback="Circle" />
    </span>
  );
}

/** True for an end state that finishes the machine as a failure. */
export function isFailureEnd(state: DraftState): boolean {
  return state.kind === "end" && state.outcome === "failure";
}
