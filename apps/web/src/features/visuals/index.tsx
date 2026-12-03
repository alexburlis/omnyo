import "../../components/app-mock/app-mock.css";
import "./styles.css";

import {
  memo,
  useEffect,
  useRef,
  type ComponentType,
} from "react";

export interface VisualModule {
  label: string;
  Visual: ComponentType;
  Demo?: ComponentType;
}

const MODULES = import.meta.glob<VisualModule>("./*.visual.tsx", {
  eager: true,
});

const VISUALS = new Map<string, VisualModule>(
  Object.entries(MODULES).map(([path, entry]) => [
    path.slice(2, -".visual.tsx".length),
    entry,
  ]),
);

export const visualIds = () => [...VISUALS.keys()];

const terminalDemo = MODULES["./terminal.visual.tsx"]?.Demo;

const DEMOS = new Map<string, ComponentType>(
  terminalDemo ? [["terminal", terminalDemo]] : [],
);

export const getFeatureDemo = (id: string) => DEMOS.get(id);

let liveObserver: IntersectionObserver | null = null;

const observeLive = (element: HTMLElement) => {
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
};

function VisualArtwork({ entry }: { entry: VisualModule }) {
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

export const FeatureVisual = memo(function FeatureVisual({
  id,
}: {
  id: string;
}) {
  const entry = VISUALS.get(id);

  if (!entry) throw new Error(`Feature visual ${id} is not registered`);

  return <VisualArtwork entry={entry} />;
});
