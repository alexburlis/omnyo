import {
  useEffect,
  useRef,
  type ComponentType,
} from "react";

export interface VisualModule {
  label: string;
  Visual: ComponentType;
  Demo?: ComponentType;
}

let liveObserver: IntersectionObserver | null = null;

function observeLive(element: HTMLElement) {
  liveObserver ??= new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (!(entry.target instanceof HTMLElement)) continue;

        if (entry.isIntersecting) entry.target.dataset.live = "";
        else delete entry.target.dataset.live;
      }
    },
    { rootMargin: "-6% 0px" },
  );

  const observer = liveObserver;
  observer.observe(element);

  return () => {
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
