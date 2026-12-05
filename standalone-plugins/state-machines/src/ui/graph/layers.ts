import type { GraphDefinition } from "../data/contract.js";
import type { FlowAnalysis } from "./flow.js";
import type { Rect } from "./geometry.js";
import { canvasEdgeLabel } from "./labels.js";
import { type EdgeInput, type RoutedEdge, routeEdges } from "./route.js";

/**
 * The canvas routes a machine in two layers. The main path is routed on its own,
 * so it looks the same whether or not exception paths are shown; exception paths
 * are routed afterwards around the main path's lines and labels, which they treat
 * as fixed. Showing or hiding exception paths is then pure render filtering.
 */
export interface EdgeLayerInputs {
  primary: EdgeInput[];
  secondary: EdgeInput[];
}

export interface EdgeLayers {
  primary: RoutedEdge[];
  secondary: RoutedEdge[];
}

export function edgeLayerInputs(definition: GraphDefinition, flow: FlowAnalysis): EdgeLayerInputs {
  const primary: EdgeInput[] = [];
  const secondary: EdgeInput[] = [];

  for (const edge of definition.transitions) {
    if (edge.to === null) continue;

    const saved = definition.layout.edges[edge.id];

    const input: EdgeInput = {
      id: edge.id,
      from: edge.from,
      to: edge.to,
      label: canvasEdgeLabel(edge, definition.layout.edgeLabels),
      guarded: edge.guard !== null,
      sourceSide: saved?.sourceSide ?? null,
      targetSide: saved?.targetSide ?? null,
      waypoints: saved?.waypoints ?? [],
      labelAt: saved?.labelAt ?? null,
    };

    if (flow.tier.get(edge.id) === "secondary") secondary.push(input);
    else primary.push(input);
  }

  return { primary, secondary };
}

export function routePrimaryLayer(
  inputs: EdgeLayerInputs,
  rects: ReadonlyMap<string, Rect>,
  options: { fast?: boolean } = {},
): RoutedEdge[] {
  return routeEdges(inputs.primary, rects, options);
}

export function routeSecondaryLayer(
  inputs: EdgeLayerInputs,
  rects: ReadonlyMap<string, Rect>,
  primary: readonly RoutedEdge[],
  options: { fast?: boolean } = {},
): RoutedEdge[] {
  if (inputs.secondary.length === 0) return [];

  return routeEdges(inputs.secondary, rects, { ...options, fixed: primary });
}

export function routeLayers(
  inputs: EdgeLayerInputs,
  rects: ReadonlyMap<string, Rect>,
  options: { fast?: boolean } = {},
): EdgeLayers {
  const primary = routePrimaryLayer(inputs, rects, options);

  return { primary, secondary: routeSecondaryLayer(inputs, rects, primary, options) };
}

export interface RevealContext {
  /** The toolbar's "Error paths" toggle is on. */
  showAll: boolean;
  /** States whose exception paths show: hovered, focused or selected. */
  anchors: ReadonlySet<string>;
  /** Exception transitions that show on their own: selected, focused, last taken, marked. */
  pinned: ReadonlySet<string>;
}

/** The exception transitions to draw right now. */
export function revealedSecondary(
  secondary: readonly Pick<RoutedEdge, "id" | "from" | "to">[],
  context: RevealContext,
): Set<string> {
  if (context.showAll) return new Set(secondary.map((edge) => edge.id));

  return new Set(
    secondary.flatMap((edge) =>
      context.pinned.has(edge.id) || context.anchors.has(edge.from) || context.anchors.has(edge.to)
        ? [edge.id]
        : [],
    ),
  );
}
