import { describe, expect, test } from "vitest";

import type { GraphDefinition } from "../../src/ui/data/contract.js";
import { compactRecoveryRows, RECOVERY_BASE_GAP } from "../../src/ui/graph/compact.js";
import { analyzeFlow } from "../../src/ui/graph/flow.js";
import { nodeRects } from "../../src/ui/graph/geometry.js";
import {
  createGithubWatcherDraft,
  createReleaseLoopDraft,
  createSentryAutoSolveDraft,
} from "../../templates/index.js";

function compacted(definition: GraphDefinition) {
  const flow = analyzeFlow(definition);
  const saved = nodeRects(definition, false);

  return { flow, saved, rects: compactRecoveryRows(saved, definition, flow) };
}

describe("recovery tier compaction", () => {
  test("a recovery row far below the main path moves up; nothing else moves", () => {
    const definition = createGithubWatcherDraft({ machineId: "mch_compact" });
    const { flow, saved, rects } = compacted(definition);
    const before = saved.get("needs-person");
    const after = rects.get("needs-person");

    expect(flow.offPath.has("needs-person")).toBe(true);
    expect(before).toBeDefined();
    expect(after).toBeDefined();
    expect(after?.y ?? 0).toBeLessThan(before?.y ?? 0);
    expect(after?.x).toBe(before?.x);

    const mainBottom = Math.max(
      ...[...saved].flatMap(([id, rect]) =>
        !flow.offPath.has(id) || id === "handle-error" ? [rect.y + rect.height] : [],
      ),
    );

    expect(after?.y ?? 0).toBeGreaterThanOrEqual(mainBottom + RECOVERY_BASE_GAP);

    for (const [id, rect] of saved) if (id !== "needs-person") expect(rects.get(id)).toEqual(rect);
  });

  test("main-path states never move and no two states overlap", () => {
    for (const definition of [
      createGithubWatcherDraft({ machineId: "mch_compact" }),
      createSentryAutoSolveDraft({ machineId: "mch_compact" }),
      createReleaseLoopDraft({ machineId: "mch_compact" }),
    ]) {
      const { flow, saved, rects } = compacted(definition);

      for (const [id, rect] of saved)
        if (!flow.offPath.has(id)) expect(rects.get(id), id).toEqual(rect);

      const boxes = [...rects.values()];

      for (const [index, a] of boxes.entries())
        for (const b of boxes.slice(index + 1))
          expect(
            a.x < b.x + b.width &&
              b.x < a.x + a.width &&
              a.y < b.y + b.height &&
              b.y < a.y + a.height,
          ).toBe(false);
    }
  });

  test("states with saved waypoints on their paths keep their positions", () => {
    const definition = createGithubWatcherDraft({ machineId: "mch_compact" });
    const edge = definition.transitions.find((item) => item.to === "needs-person");

    expect(edge).toBeDefined();

    const withWaypoint: GraphDefinition = {
      ...definition,
      layout: {
        ...definition.layout,
        edges: {
          ...definition.layout.edges,
          [edge?.id ?? ""]: {
            sourceSide: "bottom",
            targetSide: "top",
            waypoints: [{ x: 0, y: 0 }],
            labelAt: 0.5,
          },
        },
      },
    };

    const { saved, rects } = compacted(withWaypoint);

    expect(rects).toEqual(saved);
  });
});
