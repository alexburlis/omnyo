import { useEffect, useLayoutEffect, useRef } from "react";
import type { PluginSidebarThread } from "@omnyo/plugin-sdk/app";

const QUIET_MS = 4_000;

interface ChatSpinnerProps {
  thread?: PluginSidebarThread;
}

const slots =
  typeof IntersectionObserver === "undefined"
    ? null
    : new IntersectionObserver((entries) => {
        for (const { target, isIntersecting } of entries)
          target.toggleAttribute("data-ct-offscreen", !isIntersecting);
      });

function useWorkingMark<T extends Element = HTMLSpanElement>() {
  const ref = useRef<T>(null);

  useLayoutEffect(() => {
    const slot = ref.current?.parentElement;

    if (!slot || !slots) return;
    slots.observe(slot);

    return () => {
      slots.unobserve(slot);
      slot.removeAttribute("data-ct-offscreen");
    };
  }, []);

  return ref;
}

export function syncStatusSpinClock(element: Element) {
  const animations = element.getAnimations?.({ subtree: true });

  if (animations === undefined) return;

  for (const animation of animations) {
    if (animation instanceof CSSAnimation && animation.animationName === "ct-status-spin")
      animation.startTime = 0;
  }
}

export function ProjectOrbit() {
  const ref = useWorkingMark();

  return (
    <span
      ref={ref}
      aria-hidden
      className="ctf-orbit"
      onAnimationStart={(event) => syncStatusSpinClock(event.currentTarget)}
    >
      <svg className="ctf-orbit-svg" viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <circle
          cx="12"
          cy="12"
          r="10.75"
          stroke="currentColor"
          strokeOpacity="0.16"
          strokeWidth="1.25"
        />
        <path
          d="M12 1.25a10.75 10.75 0 0 1 10.75 10.75"
          stroke="var(--timeline-accent, currentColor)"
          strokeWidth="1.25"
          strokeLinecap="round"
        />
      </svg>
    </span>
  );
}

/** CSS runs at 90%. Only observed advances temporarily change playback rate. */
export function ChatSpinner({ thread }: ChatSpinnerProps) {
  const ref = useWorkingMark<HTMLSpanElement>();
  const previous = useRef<ChatSpinnerProps | null>(null);
  const boost = useRef<{ at: number; stop: () => void } | null>(null);

  useEffect(() => () => boost.current?.stop(), []);

  useEffect(() => {
    const before = previous.current;
    previous.current = { thread };

    if (!before || thread?.id !== before.thread?.id) {
      boost.current?.stop();

      return;
    }

    const next = thread?.activity;
    const prev = before.thread?.activity;

    const advanced =
      next &&
      prev &&
      (next.backgroundCommands > prev.backgroundCommands ||
        next.workflows > prev.workflows ||
        next.backgroundAgents > prev.backgroundAgents ||
        (next.experimental_subagents ?? 0) > (prev.experimental_subagents ?? 0));

    const ring = ref.current;

    if (
      !advanced ||
      !ring?.getAnimations ||
      ring.ownerDocument.hidden ||
      ring.parentElement?.hasAttribute("data-ct-offscreen")
    )
      return;

    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");

    if (motion.matches) return;
    const at = performance.now();
    const repeated = boost.current && at - boost.current.at < QUIET_MS;
    boost.current?.stop();

    const animations = ring.getAnimations({ subtree: true });

    ring.dataset.boost = "";

    const setPace = (pace: number) => {
      for (const animation of animations) animation.updatePlaybackRate(pace / 90);
    };

    const stop = () => {
      window.clearTimeout(timer);
      motion.removeEventListener("change", stop);
      setPace(90);

      void Promise.allSettled(animations.map((animation) => animation.ready)).then(() => {
        if (!boost.current) delete ring.dataset.boost;
      });
      boost.current = null;
    };

    const timer = window.setTimeout(stop, QUIET_MS);
    motion.addEventListener("change", stop);
    boost.current = { at, stop };
    setPace(repeated ? 120 : 105);
  }, [thread, ref]);

  return (
    <span ref={ref} className="ct-dot-ring omnyo-spinner" aria-hidden>
      <svg viewBox="0 0 10 10" fill="none" aria-hidden="true">
        <circle
          cx="5"
          cy="5"
          r="4.1"
          stroke="currentColor"
          strokeOpacity="0.16"
          strokeWidth="1.3"
        />
        <path
          d="M5 .9A4.1 4.1 0 0 1 9.1 5"
          stroke="var(--timeline-accent, currentColor)"
          strokeWidth="1.3"
          strokeLinecap="round"
        />
      </svg>
    </span>
  );
}
