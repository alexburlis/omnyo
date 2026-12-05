import { describe, expect, test } from "vitest";

import type { GraphDefinition } from "../../src/ui/data/contract.js";
import { compactRecoveryRows } from "../../src/ui/graph/compact.js";
import { analyzeFlow } from "../../src/ui/graph/flow.js";
import { initialPoint, nodeRects, type Point } from "../../src/ui/graph/geometry.js";
import { canvasEdgeLabel, guardSummary } from "../../src/ui/graph/labels.js";
import {
  edgeLayerInputs,
  revealedSecondary,
  routeLayers,
  routePrimaryLayer,
} from "../../src/ui/graph/layers.js";
import { routeDiagnostics, segmentCrossesBox } from "../../src/ui/graph/route-check.js";
import {
  BUNDLE_COUNT_WIDTH,
  type EdgeInput,
  GUARD_MARKER_WIDTH,
  LABEL_MAX_WIDTH,
  labelWidth,
  pathData,
  type RoutedEdge,
  routeEdges,
} from "../../src/ui/graph/route.js";
import {
  createGithubAutoSolveDraft,
  createGithubWatcherDraft,
  createReleaseLoopDraft,
  createSentryAutoSolveDraft,
} from "../../templates/index.js";

const templates: [string, GraphDefinition][] = [
  ["GitHub watcher", createGithubWatcherDraft({ machineId: "mch_graph" })],
  ["release loop", createReleaseLoopDraft({ machineId: "mch_graph" })],
  ["Sentry auto-solve", createSentryAutoSolveDraft({ machineId: "mch_graph" })],
  ["GitHub auto-solve", createGithubAutoSolveDraft({ machineId: "mch_graph" })],
];

/** The same pipeline the canvas runs: classify, route the main path, then the rest around it. */
function pipeline(definition: GraphDefinition) {
  const flow = analyzeFlow(definition);
  const rects = nodeRects(definition, false);
  const inputs = edgeLayerInputs(definition, flow);

  return { flow, rects, inputs, layers: routeLayers(inputs, rects) };
}

function crossings(routes: readonly RoutedEdge[]): number {
  const paths = [...new Map(routes.map((edge) => [edge.bundle, edge.points])).values()];
  let count = 0;

  const segments = (points: readonly Point[]) =>
    points.slice(1).map((point, index) => [points[index]!, point] as const);

  for (const [index, a] of paths.entries())
    for (const b of paths.slice(index + 1))
      for (const [a1, a2] of segments(a))
        for (const [b1, b2] of segments(b)) {
          const aHorizontal = a1.y === a2.y;

          if (aHorizontal === (b1.y === b2.y)) continue;

          const [h1, h2, v1, v2] = aHorizontal ? [a1, a2, b1, b2] : [b1, b2, a1, a2];

          if (
            v1.x > Math.min(h1.x, h2.x) &&
            v1.x < Math.max(h1.x, h2.x) &&
            h1.y > Math.min(v1.y, v2.y) &&
            h1.y < Math.max(v1.y, v2.y)
          )
            count += 1;
        }

  return count;
}

describe("two-layer routing on the shipped templates", () => {
  test.each(templates)("%s: the main path routes clean", (_name, definition) => {
    const { rects, layers } = pipeline(definition);
    const found = routeDiagnostics(layers.primary, rects);

    expect(found.labelOverlaps).toEqual([]);
    expect(found.labelsOnNodes).toEqual([]);
    expect(found.pathsThroughNodes).toEqual([]);
    expect(found.coincidentRuns).toEqual([]);
    expect(found.sharedArrivals).toEqual([]);
  });

  test.each(templates)(
    "%s: revealing every exception path keeps labels off states and each other",
    (_name, definition) => {
      const { rects, layers } = pipeline(definition);
      const found = routeDiagnostics([...layers.primary, ...layers.secondary], rects);

      expect(found.labelOverlaps).toEqual([]);
      expect(found.labelsOnNodes).toEqual([]);
      expect(found.pathsThroughNodes).toEqual([]);
      expect(found.coincidentRuns).toEqual([]);
      expect(found.sharedArrivals).toEqual([]);
    },
  );

  /**
   * Labels touching a line they do not belong to, with every exception path shown, as
   * [exception labels on any other line, lines under main-path labels]. Each entry is
   * one label pill (each pill of an expanded stack) against one transition, so a line
   * shared by a bundle counts once per member. In GitHub auto-solve, one main-path
   * line crosses another main-path pill.
   */
  const labelLineCeiling = new Map([
    ["GitHub watcher", [0, 0]],
    ["release loop", [0, 0]],
    ["Sentry auto-solve", [0, 0]],
    ["GitHub auto-solve", [0, 1]],
  ]);

  test.each(templates)(
    "%s: revealing every exception path keeps labels off other lines",
    (name, definition) => {
      const { rects, layers } = pipeline(definition);
      const found = routeDiagnostics([...layers.primary, ...layers.secondary], rects);
      const exceptions = new Set(layers.secondary.map((edge) => edge.id));

      const onExceptionLabels = found.labelsOnForeignEdges.filter((entry) =>
        exceptions.has(entry.split("/")[0]!),
      );

      const [exceptionCeiling, mainCeiling] = labelLineCeiling.get(name)!;

      expect(onExceptionLabels.length).toBeLessThanOrEqual(exceptionCeiling!);
      expect(found.labelsOnForeignEdges.length - onExceptionLabels.length).toBeLessThanOrEqual(
        mainCeiling!,
      );
    },
  );

  test.each(templates)(
    "%s: revealing every exception path keeps every route out of its own states",
    (_name, definition) => {
      const { rects, layers } = pipeline(definition);
      const inside: string[] = [];

      for (const edge of [...layers.primary, ...layers.secondary])
        for (const id of new Set([edge.from, edge.to])) {
          const rect = rects.get(id)!;

          // Inset by a pixel: a route starts and ends on its states' borders.
          const crosses = edge.points
            .slice(1)
            .some((point, index) => segmentCrossesBox(edge.points[index]!, point, rect, 1));

          if (crosses) inside.push(`${edge.id}@${id}`);
        }

      expect(inside).toEqual([]);
    },
  );

  test.each(templates)(
    "%s: main-path routes are identical with and without the exception pass",
    (_name, definition) => {
      const { rects, inputs, layers } = pipeline(definition);
      const alone = routePrimaryLayer(inputs, rects);

      expect(layers.secondary.length).toBe(inputs.secondary.length);
      expect(layers.primary).toEqual(alone);
      expect(routeLayers(inputs, rects).primary).toEqual(alone);
    },
  );

  test.each(templates)(
    "%s: canvas labels carry no guard text and fit without truncation",
    (_name, definition) => {
      const { inputs, layers } = pipeline(definition);

      for (const edge of definition.transitions) {
        const text = canvasEdgeLabel(edge, definition.layout.edgeLabels);

        if (edge.guard !== null) expect(text).not.toContain(guardSummary(edge.guard));

        expect(labelWidth(text, edge.guard === null ? 0 : GUARD_MARKER_WIDTH)).toBeLessThan(
          LABEL_MAX_WIDTH,
        );
      }

      for (const edge of [...layers.primary, ...layers.secondary]) {
        const input = [...inputs.primary, ...inputs.secondary].find(
          (candidate) => candidate.id === edge.id,
        )!;

        const collapsed =
          labelWidth(input.label, input.guarded === true ? GUARD_MARKER_WIDTH : 0) +
          (edge.bundleSize > 1 ? BUNDLE_COUNT_WIDTH : 0);

        expect(collapsed).toBeLessThan(LABEL_MAX_WIDTH);
        expect(edge.bundleBox.width).toBeGreaterThanOrEqual(edge.labelBox.width);
      }
    },
  );
});

test("Sentry auto-solve: the read-only canvas keeps every label clear with error paths shown", () => {
  const definition = createSentryAutoSolveDraft({ machineId: "mch_graph" });
  const flow = analyzeFlow(definition);
  const rects = compactRecoveryRows(nodeRects(definition, false), definition, flow);
  const { primary, secondary } = routeLayers(edgeLayerInputs(definition, flow), rects);

  expect(routeDiagnostics([...primary, ...secondary], rects)).toEqual({
    labelOverlaps: [],
    labelsOnNodes: [],
    labelsOnForeignEdges: [],
    pathsThroughNodes: [],
    coincidentRuns: [],
    sharedArrivals: [],
  });
});

describe("GitHub watcher main path", () => {
  const definition = createGithubWatcherDraft({ machineId: "mch_graph" });
  const { flow, rects, layers } = pipeline(definition);

  const route = (id: string) => layers.primary.find((edge) => edge.id === id)!;

  test("reads as one loop: check, launch, watch, check, with the no-new-events shortcut", () => {
    const pairs = new Set(layers.primary.map((edge) => `${edge.from}>${edge.to}`));

    expect([...pairs].sort()).toEqual(
      [
        "check-events>dispatch-project",
        "check-events>watch",
        "dispatch-project>watch",
        "watch>check-events",
      ].sort(),
    );
    expect(crossings(layers.primary)).toBe(0);
    expect([...flow.offPath].sort()).toEqual(["handle-error", "needs-person"]);
  });

  test("every main-path route stays clear of the quiet error states", () => {
    for (const id of ["handle-error", "needs-person"]) {
      const quiet = rects.get(id)!;

      for (const edge of layers.primary) {
        expect(
          edge.labelBox.x + edge.labelBox.width <= quiet.x ||
            edge.labelBox.y + edge.labelBox.height <= quiet.y ||
            edge.labelBox.x >= quiet.x + quiet.width ||
            edge.labelBox.y >= quiet.y + quiet.height,
        ).toBe(true);
      }
    }
  });

  test("bundles stay on one line: the three launch outcomes and the two wake triggers", () => {
    const launch = ["tr_dispatched", "tr_unroutable", "tr_already_active"].map(route);
    const wake = ["tr_wake_timer", "tr_wake_manual"].map(route);

    for (const bundle of [launch, wake]) {
      expect(new Set(bundle.map((edge) => edge.bundle)).size).toBe(1);
      expect(new Set(bundle.map((edge) => JSON.stringify(edge.points))).size).toBe(1);
      expect(bundle.map((edge) => edge.bundleIndex)).toEqual(bundle.map((_edge, index) => index));
    }
  });

  test("the start marker drops onto the first state clear of its rounded corners", () => {
    const start = initialPoint(definition, rects)!;
    const check = rects.get("check-events")!;

    expect(start.x).toBeGreaterThanOrEqual(check.x + 24);
    expect(start.x).toBeLessThanOrEqual(check.x + check.width - 24);
  });
});

describe("router fixed obstacles", () => {
  const definition = createGithubWatcherDraft({ machineId: "mch_graph" });
  const { rects, inputs, layers } = pipeline(definition);

  test("a later pass routes only its own edges, deterministically, without touching the fixed ones", () => {
    const fixed = structuredClone(layers.primary);
    const again = routeEdges(inputs.secondary, rects, { fixed });

    expect(fixed).toEqual(layers.primary);
    expect(again).toEqual(layers.secondary);
    expect(again.map((edge) => edge.id).sort()).toEqual(
      inputs.secondary.map((edge) => edge.id).sort(),
    );
  });

  test("later-pass labels avoid earlier labels and lines avoid earlier ports", () => {
    const found = routeDiagnostics([...layers.primary, ...layers.secondary], rects);

    expect(found.labelOverlaps).toEqual([]);
    expect(found.sharedArrivals).toEqual([]);

    const ends = new Set(
      layers.primary
        .flatMap((edge) => [edge.points[0], edge.points.at(-1)])
        .map((point) => JSON.stringify(point)),
    );

    for (const edge of layers.secondary) {
      expect(ends.has(JSON.stringify(edge.points[0]))).toBe(false);
      expect(ends.has(JSON.stringify(edge.points.at(-1)))).toBe(false);
    }
  });
});

describe("self-loops", () => {
  const rects = new Map([
    ["work", { x: 0, y: 0, width: 200, height: 60 }],
    ["done", { x: 0, y: 200, width: 200, height: 60 }],
  ]);

  const loop = (id: string, label: string): EdgeInput => ({
    id,
    from: "work",
    to: "work",
    label,
    sourceSide: null,
    targetSide: null,
    waypoints: [],
    labelAt: null,
  });

  const onto = (box: RoutedEdge["labelBox"], rect: RoutedEdge["labelBox"]) =>
    box.x < rect.x + rect.width &&
    box.x + box.width > rect.x &&
    box.y < rect.y + rect.height &&
    box.y + box.height > rect.y;

  test("a main-path loop and an exception loop on one state get separate lanes and labels", () => {
    const layers = routeLayers(
      { primary: [loop("tr_poll", "poll again")], secondary: [loop("tr_retry", "failed")] },
      rects,
    );

    const [main] = layers.primary;
    const [error] = layers.secondary;

    expect(main).toBeDefined();
    expect(error).toBeDefined();
    expect(JSON.stringify(error!.points)).not.toBe(JSON.stringify(main!.points));

    const found = routeDiagnostics([main!, error!], rects);

    expect(found.coincidentRuns).toEqual([]);
    expect(found.labelOverlaps).toEqual([]);
    expect(found.labelsOnNodes).toEqual([]);
    expect(found.labelsOnForeignEdges).toEqual([]);

    // The exception loop nests outside the main loop's line and label.
    const reach = (edge: RoutedEdge) => Math.max(...edge.points.map((point) => point.x));

    expect(reach(error!)).toBeGreaterThan(main!.bundleBox.x + main!.bundleBox.width);
  });

  test("a bundled loop's label stack, taller than the loop, still stays off the state", () => {
    const layers = routeLayers(
      {
        primary: [loop("tr_poll", "poll again"), loop("tr_wait", "waiting")],
        secondary: [loop("tr_retry", "failed")],
      },
      rects,
    );

    const all = [...layers.primary, ...layers.secondary];
    const work = rects.get("work")!;

    expect(layers.primary[0]!.bundleBox.height).toBeGreaterThan(40);

    for (const edge of all) {
      expect(onto(edge.bundleBox, work)).toBe(false);
      expect(onto(edge.labelBox, work)).toBe(false);
    }

    expect(routeDiagnostics(all, rects).labelOverlaps).toEqual([]);
  });
});

describe("progressive disclosure", () => {
  const definition = createGithubWatcherDraft({ machineId: "mch_graph" });
  const { layers } = pipeline(definition);

  const reveal = (context: Partial<Parameters<typeof revealedSecondary>[1]>) =>
    [
      ...revealedSecondary(layers.secondary, {
        showAll: false,
        anchors: new Set(),
        pinned: new Set(),
        ...context,
      }),
    ].sort();

  test("nothing is revealed by default; the toggle reveals everything", () => {
    expect(reveal({})).toEqual([]);
    expect(reveal({ showAll: true })).toHaveLength(layers.secondary.length);
  });

  test("a hovered, focused or selected state reveals its own exception paths in and out", () => {
    expect(reveal({ anchors: new Set(["check-events"]) })).toEqual([
      "tr_check_err",
      "tr_check_timeout",
      "tr_person_retry_check",
    ]);
  });

  test("a selected, last-taken or marked transition shows on its own", () => {
    expect(reveal({ pinned: new Set(["tr_error_skip"]) })).toEqual(["tr_error_skip"]);
  });
});

describe("connector drawing", () => {
  test("corners are circular arcs clamped to half the shorter run", () => {
    const d = pathData([
      { x: 0, y: 0 },
      { x: 100, y: 0 },
      { x: 100, y: 10 },
      { x: 200, y: 10 },
    ]);

    expect(d).toBe("M 0 0 L 95 0 A 5 5 0 0 1 100 5 L 100 5 A 5 5 0 0 0 105 10 L 200 10");
    expect(
      pathData([
        { x: 0, y: 0 },
        { x: 0, y: 40 },
        { x: 40, y: 40 },
      ]),
    ).toContain("A 12 12 0 0 0");
  });
});
