import type { JsonValue } from "@omnyo/plugin-sdk";
import { z } from "zod";
import { maxZoom } from "../lib/layout";
import { projectMinZoom } from "./project-geometry";

export const projectViewSlot = "project-camera";

export const overviewViewSlot = "overview-camera";

export const storedCamera = z.object({
  x: z.number().finite(),
  y: z.number().finite(),
  zoom: z.number().min(projectMinZoom).max(maxZoom),
});

const overviewCamera = z.object({
  x: z.number().finite(),
  y: z.number().finite(),
  zoom: z.number().positive().max(maxZoom),
});

export type OverviewCamera = z.infer<typeof overviewCamera>;

export function isOverviewCamera(value: JsonValue): value is OverviewCamera {
  return overviewCamera.safeParse(value).success;
}

const savedSelection = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("none") }),
  z.object({ kind: z.literal("section"), sectionId: z.string() }),
  z.object({ kind: z.literal("node"), sectionId: z.string(), nodeId: z.string() }),
  z.object({ kind: z.literal("island"), sectionId: z.string(), islandId: z.string() }),
]);

const projectViewSnapshot = storedCamera.extend({
  projectId: z.string(),
  selection: savedSelection,
});

export type ProjectViewSnapshot = z.infer<typeof projectViewSnapshot>;

export function isProjectViewSnapshot(value: JsonValue): value is ProjectViewSnapshot {
  return projectViewSnapshot.safeParse(value).success;
}

interface ProjectViewSlot {
  read(): ProjectViewSnapshot | null;
  readEntry(): ProjectViewSnapshot | null;
}

/**
 * The snapshot a project canvas should reopen with, or null when the route's
 * own target decides the camera. A return to a history entry (Back, Forward,
 * reload) restores that entry's snapshot. A new visit restores the last
 * position only while the canvas is opening on its plain or view route, so a
 * section or chat link still lands on its target.
 */
export function restorableView(
  slot: ProjectViewSlot,
  entry: { projectId: string; routeKind: string | undefined; opening: boolean },
): ProjectViewSnapshot | null {
  if (entry.routeKind === "h" || entry.routeKind === "u") return null;
  const own = slot.readEntry();

  if (own !== null) return own.projectId === entry.projectId ? own : null;

  if (!entry.opening) return null;

  if (entry.routeKind !== undefined && entry.routeKind !== "v") return null;
  const last = slot.read();

  return last !== null && last.projectId === entry.projectId ? last : null;
}
