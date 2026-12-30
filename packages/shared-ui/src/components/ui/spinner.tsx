import type { AnimationEvent } from "react";

/**
 * Locks `.omnyo-spinner` animations to document time 0 so every visible
 * spinner steps on the same 12 Hz clock as `.ctf-orbit`.
 */
export function lockSpinnerPhase(event: AnimationEvent<Element>): void {
  const target = event.currentTarget;

  if (typeof target.getAnimations !== "function") {
    return;
  }

  const CssAnimationCtor =
    target.ownerDocument?.defaultView?.CSSAnimation ??
    (typeof CSSAnimation !== "undefined" ? CSSAnimation : undefined);

  if (typeof CssAnimationCtor !== "function") {
    return;
  }

  for (const animation of target.getAnimations()) {
    if (
      animation instanceof CssAnimationCtor &&
      animation.animationName === "omnyo-spinner-turn"
    ) {
      animation.startTime = 0;
    }
  }
}
