import { useEffect, useRef, type ComponentType } from "react";

export interface VisualModule {
  label: string;
  Visual: ComponentType;
  Demo?: ComponentType;
}

let liveObserver: IntersectionObserver | null = null;

const pendingLive = new Map<HTMLElement, boolean>();

let liveRaf = 0;

function drainLive() {
  liveRaf = 0;

  for (const [element, wantLive] of pendingLive) {
    pendingLive.delete(element);

    if (!element.isConnected) continue;

    const isLive = "live" in element.dataset;

    if (isLive === wantLive) continue;

    if (wantLive) element.dataset.live = "";
    else delete element.dataset.live;

    break;
  }

  if (pendingLive.size > 0) scheduleLive();
}

function scheduleLive() {
  if (liveRaf !== 0 || pendingLive.size === 0) return;

  liveRaf = requestAnimationFrame(drainLive);
}

function observeLive(element: HTMLElement) {
  liveObserver ??= new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (!(entry.target instanceof HTMLElement)) continue;

        pendingLive.set(entry.target, entry.isIntersecting);
      }

      scheduleLive();
    },
    { rootMargin: "0px" },
  );

  const observer = liveObserver;
  observer.observe(element);

  return () => {
    pendingLive.delete(element);
    observer.unobserve(element);
    delete element.dataset.live;
  };
}

/** Render a registered feature visual inside the standard live-observed frame. */
export function VisualArtwork({ entry }: { entry: VisualModule }) {
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const element = box.current;

    if (!element) return;

    return observeLive(element);
  }, []);

  return (
    <div ref={box} className="fv-box" role="img" aria-label={entry.label}>
      <entry.Visual />
    </div>
  );
}
