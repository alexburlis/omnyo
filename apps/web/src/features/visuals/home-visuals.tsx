import "../../components/app-mock/app-mock.css";
import "./home-styles.css";

import { memo } from "react";

import * as browser from "./browser.visual";
import * as canvas from "./canvas.visual";
import * as github from "./github.visual";
import * as glance from "./glance.visual";
import * as keyboard from "./keyboard.visual";
import * as notifications from "./notifications.visual";
import * as plugins from "./plugins.visual";
import * as stateMachine from "./state-machine.visual";
import * as stats from "./stats.visual";
import * as storage from "./storage.visual";
import * as terminal from "./terminal.visual";
import * as usage from "./usage.visual";
import { VisualArtwork, type VisualModule } from "./visual-frame";
import * as voice from "./voice.visual";
import * as waits from "./waits.visual";
import * as worktrees from "./worktrees.visual";

export const HOME_VISUALS = new Map<string, VisualModule>([
  ["browser", browser],
  ["canvas", canvas],
  ["github", github],
  ["glance", glance],
  ["keyboard", keyboard],
  ["notifications", notifications],
  ["plugins", plugins],
  ["state-machine", stateMachine],
  ["stats", stats],
  ["storage", storage],
  ["terminal", terminal],
  ["usage", usage],
  ["voice", voice],
  ["waits", waits],
  ["worktrees", worktrees],
]);

export const HomeTerminalDemo = terminal.Demo;

/** Render only the visual subset used on the home page without loading all 93 visuals. */
export const HomeFeatureVisual = memo(function HomeFeatureVisual({
  id,
}: {
  id: string;
}) {
  const entry = HOME_VISUALS.get(id);

  if (!entry) throw new Error(`Home feature visual ${id} is not registered`);

  return <VisualArtwork entry={entry} />;
});
