import { memo, startTransition, useEffect, useRef, useState } from "react";

import { HOME_VISUAL_LABELS } from "./home-visual-labels";

type HomeVisualsModule = typeof import("./home-visuals");

let modulePromise: Promise<HomeVisualsModule> | null = null;

let loadedModule: HomeVisualsModule | null = null;

const listeners = new Set<(mod: HomeVisualsModule) => void>();

let warmObserver: IntersectionObserver | null = null;

function loadHomeVisuals(): Promise<HomeVisualsModule> {
  if (loadedModule) return Promise.resolve(loadedModule);

  modulePromise ??= import("./home-visuals").then((mod) => {
    loadedModule = mod;

    for (const notify of listeners) notify(mod);

    listeners.clear();

    return mod;
  });

  return modulePromise;
}

function watchWarm(element: HTMLElement) {
  if (modulePromise) return () => {};

  warmObserver ??= new IntersectionObserver(
    (entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return;

      warmObserver?.disconnect();
      warmObserver = null;
      void loadHomeVisuals();
    },
    { rootMargin: "2400px 0px" },
  );

  const observer = warmObserver;
  observer.observe(element);

  return () => {
    observer.unobserve(element);
  };
}

function useDeferredHomeVisuals() {
  const slotRef = useRef<HTMLDivElement>(null);

  const [VisualMod, setVisualMod] = useState<HomeVisualsModule | null>(
    () => loadedModule,
  );

  useEffect(() => {
    if (loadedModule) {
      setVisualMod(loadedModule);

      return;
    }

    const element = slotRef.current;

    if (!element) return;

    let active = true;

    const onLoaded = (mod: HomeVisualsModule) => {
      if (!active) return;

      startTransition(() => {
        setVisualMod(mod);
      });
    };

    listeners.add(onLoaded);

    const unwarm = watchWarm(element);

    return () => {
      active = false;
      listeners.delete(onLoaded);
      unwarm();
    };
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
