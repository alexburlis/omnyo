import { useEffect, useRef } from "react";
import type { PluginSidebarThread } from "@omnyo/plugin-sdk/app";

const QUIET_MS = 4_000;

interface ChatSpinnerProps {
  thread?: PluginSidebarThread;
}

export function ProjectOrbit() {
  return (
    <span
      aria-hidden
      className="ctf-orbit"
      onAnimationStart={(event) => {
        for (const animation of event.currentTarget.getAnimations({ subtree: true })) {
          if (animation instanceof CSSAnimation && animation.animationName === "ct-status-spin")
            animation.startTime = 0;
        }
      }}
    />
  );
}

/** CSS runs at 90%. Only observed advances temporarily change playback rate. */
export function ChatSpinner({ thread }: ChatSpinnerProps) {
  const ref = useRef<HTMLSpanElement>(null);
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

    if (!advanced || !ref.current?.getAnimations) return;

    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");

    if (motion.matches) return;
    const at = performance.now();
    const repeated = boost.current && at - boost.current.at < QUIET_MS;
    boost.current?.stop();

    const ring = ref.current;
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
  }, [thread]);

  return <span ref={ref} aria-hidden className="ct-dot-ring omnyo-spinner" />;
}
