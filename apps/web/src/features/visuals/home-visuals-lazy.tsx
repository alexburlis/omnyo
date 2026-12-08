import { memo, startTransition, useEffect, useRef, useState } from "react";

import { HOME_VISUAL_LABELS } from "./home-visual-labels";

type HomeVisualsModule = typeof import("./home-visuals");

interface QueuedMount {
  element: HTMLElement;
  mount: (mod: HomeVisualsModule) => void;
}

let modulePromise: Promise<HomeVisualsModule> | null = null;

let loadedModule: HomeVisualsModule | null = null;

let mountObserver: IntersectionObserver | null = null;

let warmed = false;

const pendingMounts = new Map<HTMLElement, (mod: HomeVisualsModule) => void>();

const readyQueue: QueuedMount[] = [];

let drainRaf = 0;

function drainQueue() {
  drainRaf = 0;

  const mod = loadedModule;

  if (!mod || readyQueue.length === 0) return;

  const nearBottom = window.innerHeight + 400;
  const nearMounts: ((m: HomeVisualsModule) => void)[] = [];

  for (let index = readyQueue.length - 1; index >= 0; index -= 1) {
    const item = readyQueue[index];

    if (!item) continue;

    if (!item.element.isConnected) {
      readyQueue.splice(index, 1);
      continue;
    }

    const rect = item.element.getBoundingClientRect();

    if (rect.top < nearBottom && rect.bottom > -400) {
      readyQueue.splice(index, 1);
      nearMounts.push(item.mount);
    }
  }

  if (nearMounts.length > 0) {
    startTransition(() => {
      for (const mount of nearMounts) mount(mod);
    });
  } else {
    while (readyQueue.length > 0) {
      const next = readyQueue.shift();

      if (!next || !next.element.isConnected) continue;

      startTransition(() => {
        next.mount(mod);
      });
      break;
    }
  }

  if (readyQueue.length > 0) scheduleDrain();
}

function scheduleDrain() {
  if (!loadedModule || readyQueue.length === 0 || drainRaf !== 0) return;

  drainRaf = requestAnimationFrame(drainQueue);
}

function loadHomeVisuals(): Promise<HomeVisualsModule> {
  if (loadedModule) return Promise.resolve(loadedModule);

  modulePromise ??= import("./home-visuals").then((mod) => {
    loadedModule = mod;
    scheduleDrain();

    return mod;
  });

  return modulePromise;
}

function watchMount(
  element: HTMLElement,
  mount: (mod: HomeVisualsModule) => void,
) {
  if (warmed) {
    readyQueue.push({ element, mount });
    void loadHomeVisuals();
    scheduleDrain();

    return () => {
      const index = readyQueue.findIndex((item) => item.element === element);

      if (index !== -1) readyQueue.splice(index, 1);
    };
  }

  mountObserver ??= new IntersectionObserver(
    (entries) => {
      if (
        !entries.some(
          (entry) => entry.isIntersecting || entry.boundingClientRect.top < 0,
        )
      ) {
        return;
      }

      warmed = true;
      mountObserver?.disconnect();
      mountObserver = null;

      for (const [pendingElement, pendingMount] of pendingMounts) {
        readyQueue.push({ element: pendingElement, mount: pendingMount });
      }

      pendingMounts.clear();
      void loadHomeVisuals();
      scheduleDrain();
    },
    { rootMargin: "2400px 0px" },
  );

  const observer = mountObserver;
  pendingMounts.set(element, mount);
  observer.observe(element);

  return () => {
    observer.unobserve(element);
    pendingMounts.delete(element);

    const index = readyQueue.findIndex((item) => item.element === element);

    if (index !== -1) readyQueue.splice(index, 1);
  };
}

function useDeferredHomeVisuals() {
  const slotRef = useRef<HTMLDivElement>(null);

  const [VisualMod, setVisualMod] = useState<HomeVisualsModule | null>(null);

  useEffect(() => {
    const element = slotRef.current;

    if (!element) return;

    let active = true;

    return watchMount(element, (mod) => {
      if (!active) return;

      setVisualMod(mod);
    });
  }, []);

  return { slotRef, VisualMod };
}

/** Defer mounting below-the-fold visual artwork and its CSS until approaching the viewport. */
export const DeferredHomeVisual = memo(function DeferredHomeVisual({
  id,
}: {
  id: string;
}) {
  const { slotRef, VisualMod } = useDeferredHomeVisuals();

  if (VisualMod) return <VisualMod.HomeFeatureVisual id={id} />;

  return (
    <div
      ref={slotRef}
      className="fv-box"
      role="img"
      aria-label={HOME_VISUAL_LABELS[id]}
    />
  );
});

/** Defer mounting the interactive terminal demo and its CSS until approaching Bento. */
export const DeferredHomeTerminalDemo = memo(
  function DeferredHomeTerminalDemo() {
    const { slotRef, VisualMod } = useDeferredHomeVisuals();

    if (VisualMod) return <VisualMod.HomeTerminalDemo />;

    return (
      <div
        ref={slotRef}
        className="terminal-demo-slot"
        aria-label="Interactive terminal demo"
      />
    );
  },
);
