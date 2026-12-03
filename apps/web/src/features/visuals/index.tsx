import "../../components/app-mock/app-mock.css";
import "./styles.css";

import { memo, type ComponentType } from "react";

import { VisualArtwork, type VisualModule } from "./visual-frame";

export type { VisualModule };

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

export const FeatureVisual = memo(function FeatureVisual({
  id,
}: {
  id: string;
}) {
  const entry = VISUALS.get(id);

  if (!entry) throw new Error(`Feature visual ${id} is not registered`);

  return <VisualArtwork entry={entry} />;
});
