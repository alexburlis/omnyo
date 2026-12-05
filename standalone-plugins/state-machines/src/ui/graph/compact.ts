import type { GraphDefinition } from "../data/contract.js";
import type { FlowAnalysis } from "./flow.js";
import type { Rect } from "./geometry.js";

/**
 * Read-only canvases pull a machine's recovery tier closer to its main path.
 *
 * Recovery states (reachable only through error paths) often sit on their own
 * rows below the main path. Those rows were spaced to leave room for error-path
 * lines and labels, which are hidden by default, so they read as dead space and
 * shrink the whole graph when it is fitted. Each trailing row made only of
 * recovery states moves up to leave just enough room for the error paths that
 * touch it. Nothing else moves, the main path keeps its exact geometry, and the
 * saved layout is untouched: the draft editor still shows saved positions.
 */

/** Space left between rows for an error path with no labels of its own. */
export const RECOVERY_BASE_GAP = 56;

/** Extra space per error path entering or leaving a recovery row. */
export const RECOVERY_GAP_PER_PATH = 8;

interface Row {
  ids: string[];
  top: number;
  bottom: number;
}

function rowsOf(rects: ReadonlyMap<string, Rect>): Row[] {
  const sorted = [...rects].sort(([, a], [, b]) => a.y - b.y);
  const rows: Row[] = [];

  for (const [id, rect] of sorted) {
    const row = rows.at(-1);

    // A state belongs to the row above when the two overlap by at least half a node.
    if (row !== undefined && rect.y < row.top + rect.height / 2) {
      row.ids.push(id);
      row.bottom = Math.max(row.bottom, rect.y + rect.height);
    } else {
      rows.push({ ids: [id], top: rect.y, bottom: rect.y + rect.height });
    }
  }

  return rows;
}

export function compactRecoveryRows(
  rects: ReadonlyMap<string, Rect>,
  definition: GraphDefinition,
  flow: FlowAnalysis,
): Map<string, Rect> {
  const result = new Map(rects);

  if (flow.offPath.size === 0) return result;

  const rows = rowsOf(rects);
  const lastMain = rows.findLastIndex((row) => row.ids.some((id) => !flow.offPath.has(id)));

  if (lastMain === -1) return result;

  let above = rows[lastMain]?.bottom ?? 0;
  let shift = 0;

  for (const row of rows.slice(lastMain + 1)) {
    const members = new Set(row.ids);

    const touching = definition.transitions.filter(
      (edge) => edge.to !== null && (members.has(edge.from) || members.has(edge.to)),
    );

    // Saved waypoints are absolute positions; moving their states would bend them.
    if (touching.some((edge) => (definition.layout.edges[edge.id]?.waypoints.length ?? 0) > 0))
      return result;

    const gap = RECOVERY_BASE_GAP + RECOVERY_GAP_PER_PATH * touching.length;
    const top = row.top - shift;

    // Move up by whatever exceeds the gap this row needs; never move down.
    shift += Math.max(0, top - (above + gap));

    for (const id of row.ids) {
      const rect = rects.get(id);

      if (rect !== undefined) result.set(id, { ...rect, y: rect.y - shift });
    }

    above = row.bottom - shift;
  }

  return result;
}
