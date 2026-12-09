import { useEffect, useRef, type ComponentType } from "react";

export interface VisualModule {
  label: string;
  Visual: ComponentType;
  Demo?: ComponentType;
}

const SCROLL_SETTLE_MS = 120;

let liveObserver: IntersectionObserver | null = null;

const pendingLive = new Map<HTMLElement, boolean>();

let liveRaf = 0;

let lastScrollAt = 0;

let scrollListening = false;

function noteScroll() {
  lastScrollAt = performance.now();
}

function drainLive(now: number) {
  liveRaf = 0;

  if (pendingLive.size === 0) return;

  if (lastScrollAt > 0 && now - lastScrollAt < SCROLL_SETTLE_MS) {
    scheduleLive();

    return;
  }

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
  if (!scrollListening) {
    scrollListening = true;
    window.addEventListener("scroll", noteScroll, { passive: true });
  }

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
