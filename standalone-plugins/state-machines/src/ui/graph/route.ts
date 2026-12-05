import { center, type Point, type Rect, type Side } from "./geometry.js";
import { routeDiagnostics } from "./route-check.js";

export interface EdgeInput {
  id: string;
  from: string;
  to: string;
  label: string;
  sourceSide: Side | null;
  targetSide: Side | null;
  waypoints: readonly Point[];
  labelAt: number | null;
  /** The label carries the inline "if" marker of a guarded transition. */
  guarded?: boolean;
}

export interface RoutedEdge {
  id: string;
  from: string;
  to: string;
  points: Point[];
  label: Point;
  labelBox: Rect;
  labelSegmentHorizontal: boolean;
  overlapsNode: boolean;
  bundleSize: number;
  /** Shared by every member of a same-direction bundle; members share `points`. */
  bundle: string;
  /** Position of this member in its bundle's label stack. */
  bundleIndex: number;
  /** Space reserved for the bundle's whole label stack (or its collapsed pill). */
  bundleBox: Rect;
}

export interface RouteOptions {
  /** Route with the cheapest tuning only, for live dragging. */
  fast?: boolean;
  /**
   * Routes from an earlier pass. This pass treats their lines, ports and labels as
   * fixed obstacles and never moves them, so revealing a later layer cannot
   * disturb an earlier one.
   */
  fixed?: readonly RoutedEdge[];
}

const STUB = 16;

const CLEARANCE = 12;

const PORT_GAP = 20;

const PORT_INSET = 16;

const LANE_GAP = 12;

/**
 * Label pills: `text-xs` (12px) medium on a 20px pill with 8px side padding and a
 * 1px border. `styles/graph.css` (`.stm-edge-label`) must match these numbers so the
 * collision checks measure the box that is actually drawn.
 */
export const LABEL_HEIGHT = 20;

/** Vertical distance between stacked labels of one bundle. */
export const LABEL_PITCH = 24;

export const LABEL_MAX_WIDTH = 240;

/** Width of the inline "if" marker on a guarded transition's pill, gap included. */
export const GUARD_MARKER_WIDTH = 18;

/** Width of the "+N" count on a collapsed bundle's pill, gap included. */
export const BUNDLE_COUNT_WIDTH = 24;

const LABEL_WIDTH_SAFETY = 1.02;

const LABEL_PADDING = 18;

const LABEL_MARGIN = 4;

/** Cost of a route whose label has nowhere to go without covering a state. */
const LABEL_MISFIT = 600;

/**
 * Cost of a later-pass line running underneath an earlier pass's label, by default.
 * Later tunings raise it (see `TUNINGS`).
 */
const FIXED_LABEL_CROSSING = 300;

const END_KEEP = 14;

const CORNER_KEEP = 6;

const NARROW = new Set("ijlI.,·:;'!|/ ");

const SLIM = new Set("frt()[]{}");

const WIDE = new Set("mwMW@%");

const DIGITS = new Set("0123456789");

/** Advance widths of SF Pro Text 12px medium, rounded up. */
function charWidth(char: string): number {
  if (NARROW.has(char)) return 3.9;

  if (SLIM.has(char)) return 5;

  if (WIDE.has(char)) return 11.6;

  if (DIGITS.has(char)) return 7.9;

  if (char !== char.toLowerCase()) return 9;

  return 7.2;
}

/** Estimated pill width for a label, plus `extra` pixels of inline markers. */
export function labelWidth(text: string, extra = 0): number {
  let width = 0;

  for (const char of text) width += charWidth(char);

  return Math.min(LABEL_MAX_WIDTH, Math.ceil(width * LABEL_WIDTH_SAFETY + LABEL_PADDING + extra));
}

function memberWidth(edge: EdgeInput): number {
  return labelWidth(edge.label, edge.guarded === true ? GUARD_MARKER_WIDTH : 0);
}

/** Size of the box a unit's labels need: the stacked pills, or one pill with "+N". */
function stackSize(members: readonly EdgeInput[]): { width: number; height: number } {
  const widest = Math.max(...members.map(memberWidth));

  return members.length > 1
    ? {
        width: Math.min(LABEL_MAX_WIDTH, widest + BUNDLE_COUNT_WIDTH),
        height: LABEL_HEIGHT + (members.length - 1) * LABEL_PITCH,
      }
    : { width: widest, height: LABEL_HEIGHT };
}

function sidePoint(rect: Rect, side: Side, offset: number): Point {
  switch (side) {
    case "top":
      return { x: rect.x + rect.width / 2 + offset, y: rect.y };
    case "bottom":
      return { x: rect.x + rect.width / 2 + offset, y: rect.y + rect.height };
    case "left":
      return { x: rect.x, y: rect.y + rect.height / 2 + offset };
    case "right":
      return { x: rect.x + rect.width, y: rect.y + rect.height / 2 + offset };
  }
}

function step(point: Point, side: Side, distance: number): Point {
  switch (side) {
    case "top":
      return { x: point.x, y: point.y - distance };
    case "bottom":
      return { x: point.x, y: point.y + distance };
    case "left":
      return { x: point.x - distance, y: point.y };
    case "right":
      return { x: point.x + distance, y: point.y };
  }
}

function isHorizontalSide(side: Side): boolean {
  return side === "left" || side === "right";
}

export function chooseSides(source: Rect, target: Rect): [Side, Side] {
  const a = center(source);
  const b = center(target);
  const dx = b.x - a.x;
  const dy = b.y - a.y;

  if (Math.abs(dx) >= Math.abs(dy) * 1.2) return dx >= 0 ? ["right", "left"] : ["left", "right"];

  return dy >= 0 ? ["bottom", "top"] : ["top", "bottom"];
}

function segmentHitsRect(a: Point, b: Point, rect: Rect): boolean {
  const minX = Math.min(a.x, b.x);
  const maxX = Math.max(a.x, b.x);
  const minY = Math.min(a.y, b.y);
  const maxY = Math.max(a.y, b.y);

  return (
    maxX > rect.x - CLEARANCE / 2 &&
    minX < rect.x + rect.width + CLEARANCE / 2 &&
    maxY > rect.y - CLEARANCE / 2 &&
    minY < rect.y + rect.height + CLEARANCE / 2
  );
}

function pathCollides(points: readonly Point[], obstacles: readonly Rect[]): boolean {
  for (let index = 0; index < points.length - 1; index += 1) {
    const a = points[index];
    const b = points[index + 1];

    if (a === undefined || b === undefined) continue;

    if (obstacles.some((rect) => segmentHitsRect(a, b, rect))) return true;
  }

  return false;
}

function orthogonalThrough(
  start: Point,
  end: Point,
  startHorizontal: boolean,
  waypoints: readonly Point[],
): Point[] {
  const points: Point[] = [start];
  let horizontal = startHorizontal;
  let current = start;

  for (const target of [...waypoints, end]) {
    if (current.x !== target.x && current.y !== target.y) {
      const corner = horizontal ? { x: target.x, y: current.y } : { x: current.x, y: target.y };

      points.push(corner);
      horizontal = !horizontal;
    }

    points.push(target);
    current = target;
  }

  return points;
}

function simplify(points: readonly Point[]): Point[] {
  const result: Point[] = [];

  for (const point of points) {
    const last = result.at(-1);

    if (last !== undefined && last.x === point.x && last.y === point.y) continue;

    const before = result.at(-2);

    if (last !== undefined && before !== undefined) {
      const straightThrough =
        (before.x === last.x &&
          last.x === point.x &&
          Math.sign(last.y - before.y) === Math.sign(point.y - last.y)) ||
        (before.y === last.y &&
          last.y === point.y &&
          Math.sign(last.x - before.x) === Math.sign(point.x - last.x));

      if (straightThrough) result.pop();
    }

    result.push({ x: point.x, y: point.y });
  }

  return result;
}

const LOOP_REACH = 40;

const LOOP_HALF_HEIGHT = 20;

/**
 * A loop off the state's right side. `lane` counts the loops already drawn on this
 * state (earlier passes included); each later one nests outside them, clear of
 * `beyond`, the right edge of the earlier loops and their labels.
 */
function selfLoop(rect: Rect, lane: number, beyond: number): Point[] {
  const right = rect.x + rect.width;
  const middle = rect.y + rect.height / 2;
  const x = Math.max(right + LOOP_REACH, beyond + LANE_GAP);

  const half = Math.min(
    LOOP_HALF_HEIGHT + (lane * LANE_GAP) / 2,
    Math.max(LOOP_HALF_HEIGHT, rect.height / 2 - CORNER_KEEP),
  );

  return [
    { x: right, y: middle - half },
    { x, y: middle - half },
    { x, y: middle + half },
    { x: right, y: middle + half },
  ];
}

/** Where the next loop on a state goes: how many it nests outside, and what it must clear. */
interface LoopLane {
  lane: number;
  beyond: number;
}

const NO_LOOP: LoopLane = { lane: 0, beyond: Number.NEGATIVE_INFINITY };

function fixedLoopLanes(fixed: readonly RoutedEdge[]): Map<string, LoopLane> {
  const lanes = new Map<string, LoopLane>();
  const seen = new Set<string>();

  for (const edge of fixed) {
    if (edge.from !== edge.to || seen.has(edge.bundle)) continue;

    seen.add(edge.bundle);

    const previous = lanes.get(edge.from) ?? NO_LOOP;

    lanes.set(edge.from, {
      lane: previous.lane + 1,
      beyond: Math.max(
        previous.beyond,
        ...edge.points.map((point) => point.x),
        edge.bundleBox.x + edge.bundleBox.width,
      ),
    });
  }

  return lanes;
}

/** A self-loop's label stack beside its outer run, so even a tall stack stays off the state. */
function loopLabelCandidate(points: readonly Point[], width: number, height: number): Candidate {
  const outer = Math.max(...points.map((point) => point.x));
  const ys = points.map((point) => point.y);
  const middle = (Math.min(...ys) + Math.max(...ys)) / 2;

  return {
    box: { x: outer + LABEL_MARGIN + 2, y: middle - height / 2, width, height },
    horizontal: false,
    cost: 0.95,
  };
}

function detourRoute(source: Rect, target: Rect, rects: ReadonlyMap<string, Rect>): Point[] | null {
  const all = [...rects.values()];
  const obstacles = all.filter((rect) => rect !== source && rect !== target);
  const top = Math.min(...all.map((rect) => rect.y));
  const bottom = Math.max(...all.map((rect) => rect.y + rect.height));

  for (let lane = 0; lane < 6; lane += 1) {
    for (const side of ["top", "bottom"] as const) {
      const y =
        side === "top"
          ? Math.min(source.y, target.y) - 40 - lane * 16
          : Math.max(source.y + source.height, target.y + target.height) + 40 + lane * 16;

      const clampedY =
        side === "top" ? Math.max(y, top - 40 - lane * 16) : Math.min(y, bottom + 40 + lane * 16);

      const start = sidePoint(source, side, 0);
      const end = sidePoint(target, side, 0);

      const candidate = simplify([
        start,
        { x: start.x, y: clampedY },
        { x: end.x, y: clampedY },
        end,
      ]);

      if (!pathCollides([start, ...candidate, end], obstacles)) return candidate;
    }
  }

  return null;
}

interface Unit {
  key: string;
  members: EdgeInput[];
  from: string;
  to: string;
  manual: boolean;
  points: Point[];
  overlapsNode: boolean;
}

function groupUnits(edges: readonly EdgeInput[], rects: ReadonlyMap<string, Rect>): Unit[] {
  const byKey = new Map<string, Unit>();
  const units: Unit[] = [];

  for (const edge of edges) {
    if (!rects.has(edge.from) || !rects.has(edge.to)) continue;

    const manual =
      edge.sourceSide !== null ||
      edge.targetSide !== null ||
      edge.waypoints.length > 0 ||
      edge.labelAt !== null;

    const key = manual ? `edge:${edge.id}` : `pair:${edge.from}>${edge.to}`;
    const existing = byKey.get(key);

    if (existing !== undefined) {
      existing.members.push(edge);
      continue;
    }

    const unit: Unit = {
      key,
      members: [edge],
      from: edge.from,
      to: edge.to,
      manual,
      points: [],
      overlapsNode: false,
    };

    byKey.set(key, unit);
    units.push(unit);
  }

  return units;
}

interface Ports {
  offsets: Map<string, number>;
  siblings: Map<string, string[]>;
  /** Offsets from the side's middle of earlier-pass endpoints, per `node:side`. */
  fixed: ReadonlyMap<string, readonly number[]>;
}

function sideOf(rect: Rect, point: Point): Side | null {
  if (point.x === rect.x && point.y >= rect.y && point.y <= rect.y + rect.height) return "left";

  if (point.x === rect.x + rect.width && point.y >= rect.y && point.y <= rect.y + rect.height)
    return "right";

  if (point.y === rect.y && point.x >= rect.x && point.x <= rect.x + rect.width) return "top";

  if (point.y === rect.y + rect.height && point.x >= rect.x && point.x <= rect.x + rect.width)
    return "bottom";

  return null;
}

function middleOf(rect: Rect, side: Side): number {
  return isHorizontalSide(side) ? rect.y + rect.height / 2 : rect.x + rect.width / 2;
}

/** Where earlier-pass routes already touch each node side, as offsets from its middle. */
function fixedPortOffsets(
  fixed: readonly RoutedEdge[],
  rects: ReadonlyMap<string, Rect>,
): Map<string, number[]> {
  const result = new Map<string, number[]>();

  for (const edge of fixed) {
    const ends: [string, Point | undefined][] = [
      [edge.from, edge.points[0]],
      [edge.to, edge.points.at(-1)],
    ];

    for (const [node, point] of ends) {
      const rect = rects.get(node);

      if (rect === undefined || point === undefined) continue;

      const side = sideOf(rect, point);

      if (side === null) continue;

      const key = `${node}:${side}`;
      const offset = (isHorizontalSide(side) ? point.y : point.x) - middleOf(rect, side);
      const list = result.get(key) ?? [];

      if (!list.includes(offset)) list.push(offset);

      result.set(key, list);
    }
  }

  for (const [node, rect] of rects)
    for (const edge of fixed)
      for (const [a, b] of segmentsOf(edge.points))
        for (const side of SIDES) {
          const offset = approachOffset(rect, side, a, b);

          if (offset === null) continue;

          const key = `${node}:${side}`;
          const list = result.get(key) ?? [];

          if (!list.includes(offset)) list.push(offset);

          result.set(key, list);
        }

  return result;
}

/** How close an earlier line may run up to a side before its lane counts as taken. */
const APPROACH = 48;

/**
 * The offset of an earlier-pass segment that runs perpendicular towards `side`
 * and stops just short of it. A new port there would put its stub on top of that
 * line, so the lane is treated like a taken port.
 */
function approachOffset(rect: Rect, side: Side, a: Point, b: Point): number | null {
  if (isHorizontalSide(side)) {
    if (a.y !== b.y || a.y <= rect.y || a.y >= rect.y + rect.height) return null;

    const near = side === "left" ? Math.max(a.x, b.x) : Math.min(a.x, b.x);

    const close =
      side === "left"
        ? near <= rect.x && near >= rect.x - APPROACH
        : near >= rect.x + rect.width && near <= rect.x + rect.width + APPROACH;

    return close ? a.y - middleOf(rect, side) : null;
  }

  if (a.x !== b.x || a.x <= rect.x || a.x >= rect.x + rect.width) return null;

  const near = side === "top" ? Math.max(a.y, b.y) : Math.min(a.y, b.y);

  const close =
    side === "top"
      ? near <= rect.y && near >= rect.y - APPROACH
      : near >= rect.y + rect.height && near <= rect.y + rect.height + APPROACH;

  return close ? a.x - middleOf(rect, side) : null;
}

/**
 * Places new ports on a side that already carries fixed ones: each new port takes
 * the free spot nearest to where it wants to be, at least `PORT_GAP` from every
 * port already there when the side has room.
 */
function placeAroundFixed(
  desired: readonly { key: string; want: number }[],
  fixed: readonly number[],
  half: number,
): Map<string, number> {
  const taken = [...fixed];
  const placed = new Map<string, number>();

  for (const entry of desired) {
    let best: { offset: number; score: number } | null = null;

    for (let offset = -half; offset <= half; offset += 2) {
      const clearance = Math.min(...taken.map((other) => Math.abs(other - offset)));
      const crowding = clearance >= PORT_GAP ? 0 : (PORT_GAP - clearance) * 100;
      const score = crowding + Math.abs(offset - entry.want);

      if (best === null || score < best.score) best = { offset, score };
    }

    const offset = Math.round(best?.offset ?? entry.want);

    taken.push(offset);
    placed.set(entry.key, offset);
  }

  return placed;
}

function portOffsets(
  units: readonly Unit[],
  sides: ReadonlyMap<string, [Side, Side]>,
  rects: ReadonlyMap<string, Rect>,
  fixed: ReadonlyMap<string, readonly number[]>,
): Ports {
  const ports = new Map<string, { key: string; along: number; partner: string }[]>();
  const portSides = new Map<string, { node: string; side: Side }>();

  for (const unit of units) {
    const pair = sides.get(unit.key);
    const source = rects.get(unit.from);
    const target = rects.get(unit.to);

    if (pair === undefined || source === undefined || target === undefined) continue;

    const entries: [string, Side, Rect, string][] = [
      [unit.from, pair[0], target, unit.to],
      [unit.to, pair[1], source, unit.from],
    ];

    for (const [node, side, other, partner] of entries) {
      const port = `${node}:${side}`;
      const list = ports.get(port) ?? [];
      const otherCenter = center(other);

      list.push({
        key: `${unit.key}:${node === unit.from ? "out" : "in"}`,
        along: isHorizontalSide(side) ? otherCenter.y : otherCenter.x,
        partner,
      });
      ports.set(port, list);
      portSides.set(port, { node, side });
    }
  }

  const offsets = new Map<string, number>();
  const siblings = new Map<string, string[]>();

  for (const [port, list] of ports) {
    for (const entry of list)
      siblings.set(
        entry.key,
        list.flatMap((other) => (other.key === entry.key ? [] : [other.key])),
      );

    const where = portSides.get(port);

    if (where === undefined) continue;

    const { node, side } = where;
    const rect = rects.get(node);

    if (rect === undefined) continue;

    const length = isHorizontalSide(side) ? rect.height : rect.width;
    const middle = isHorizontalSide(side) ? rect.y + rect.height / 2 : rect.x + rect.width / 2;
    const half = length / 2 - PORT_INSET;

    const pairKey = (key: string): string => key.replace(/:(in|out)$/, "");

    const desired = list
      .map((entry) => {
        const sharing = list
          .filter((other) => other.partner === entry.partner)
          .map((other) => pairKey(other.key))
          .sort();

        const position = sharing.indexOf(pairKey(entry.key));

        const spread = sharing.length > 1 ? (position / (sharing.length - 1) - 0.5) * half : 0;

        return {
          key: entry.key,
          want: Math.max(-half, Math.min(half, entry.along - middle + spread)),
        };
      })
      .sort((a, b) => a.want - b.want || a.key.localeCompare(b.key));

    const pinned = fixed.get(port) ?? [];

    if (pinned.length > 0) {
      for (const [key, offset] of placeAroundFixed(desired, pinned, half)) offsets.set(key, offset);

      continue;
    }

    const gap = desired.length > 1 ? Math.min(PORT_GAP, (half * 2) / (desired.length - 1)) : 0;
    const placed = desired.map((entry) => entry.want);

    for (let index = 1; index < placed.length; index += 1)
      placed[index] = Math.max(placed[index] ?? 0, (placed[index - 1] ?? 0) + gap);

    const overflow = (placed.at(-1) ?? 0) - half;

    if (overflow > 0)
      for (let index = 0; index < placed.length; index += 1)
        placed[index] = (placed[index] ?? 0) - overflow;

    for (let index = placed.length - 2; index >= 0; index -= 1)
      placed[index] = Math.min(placed[index] ?? 0, (placed[index + 1] ?? 0) - gap);

    const underflow = -half - (placed[0] ?? 0);

    if (underflow > 0)
      for (let index = 0; index < placed.length; index += 1)
        placed[index] = (placed[index] ?? 0) + underflow;

    desired.forEach((entry, index) => offsets.set(entry.key, Math.round(placed[index] ?? 0)));
  }

  return { offsets, siblings, fixed };
}

const SIDES: readonly Side[] = ["top", "right", "bottom", "left"];

const OUTER_LANE = 32;

function segmentsOf(points: readonly Point[]): [Point, Point][] {
  const result: [Point, Point][] = [];

  for (let index = 1; index < points.length; index += 1) {
    const a = points[index - 1];
    const b = points[index];

    if (a !== undefined && b !== undefined) result.push([a, b]);
  }

  return result;
}

function crosses(a: [Point, Point], b: [Point, Point]): boolean {
  const [a1, a2] = a;
  const [b1, b2] = b;
  const aHorizontal = a1.y === a2.y;
  const bHorizontal = b1.y === b2.y;

  if (aHorizontal === bHorizontal) return false;

  const [h1, h2, v1, v2] = aHorizontal ? [a1, a2, b1, b2] : [b1, b2, a1, a2];

  return (
    v1.x > Math.min(h1.x, h2.x) &&
    v1.x < Math.max(h1.x, h2.x) &&
    h1.y > Math.min(v1.y, v2.y) &&
    h1.y < Math.max(v1.y, v2.y)
  );
}

/**
 * True when a route runs through the inside of its own source or target. The test
 * is strict, so a first or last segment that merely starts or ends on the border is
 * fine, while one that doubles back across its own state is caught.
 */
function hitsOwnNode(points: readonly Point[], rects: readonly Rect[]): boolean {
  const segments = segmentsOf(points);

  return segments.some(([a, b]) =>
    rects.some((rect) => {
      if (a.y === b.y)
        return (
          a.y > rect.y &&
          a.y < rect.y + rect.height &&
          Math.max(a.x, b.x) > rect.x &&
          Math.min(a.x, b.x) < rect.x + rect.width
        );

      return (
        a.x > rect.x &&
        a.x < rect.x + rect.width &&
        Math.max(a.y, b.y) > rect.y &&
        Math.min(a.y, b.y) < rect.y + rect.height
      );
    }),
  );
}

function outward(side: Side): Point {
  switch (side) {
    case "top":
      return { x: 0, y: -1 };
    case "bottom":
      return { x: 0, y: 1 };
    case "left":
      return { x: -1, y: 0 };
    case "right":
      return { x: 1, y: 0 };
  }
}

const MIN_FIRST = 10;

const MIN_LAST = 14;

function reverses(points: readonly Point[]): boolean {
  for (let index = 2; index < points.length; index += 1) {
    const a = points[index - 2];
    const b = points[index - 1];
    const c = points[index];

    if (a === undefined || b === undefined || c === undefined) continue;

    if (a.x === b.x && b.x === c.x && Math.sign(b.y - a.y) === -Math.sign(c.y - b.y)) return true;

    if (a.y === b.y && b.y === c.y && Math.sign(b.x - a.x) === -Math.sign(c.x - b.x)) return true;
  }

  return false;
}

function endSegments(points: readonly Point[]) {
  const [first, second] = points;
  const last = points.at(-1);
  const beforeLast = points.at(-2);

  if (first === undefined || second === undefined || last === undefined || beforeLast === undefined)
    return null;

  return { first, second, last, beforeLast };
}

function endsLongEnough(points: readonly Point[]): boolean {
  const ends = endSegments(points);

  if (ends === null) return false;

  return (
    Math.abs(ends.first.x - ends.second.x) + Math.abs(ends.first.y - ends.second.y) >= MIN_FIRST &&
    Math.abs(ends.last.x - ends.beforeLast.x) + Math.abs(ends.last.y - ends.beforeLast.y) >=
      MIN_LAST
  );
}

function leavesAndEntersCleanly(
  points: readonly Point[],
  sourceSide: Side,
  targetSide: Side,
): boolean {
  const ends = endSegments(points);

  if (ends === null) return false;

  const out = outward(sourceSide);
  const inward = outward(targetSide);

  if (!endsLongEnough(points) || reverses(points)) return false;

  return (
    Math.sign(ends.second.x - ends.first.x) === out.x &&
    Math.sign(ends.second.y - ends.first.y) === out.y &&
    Math.sign(ends.last.x - ends.beforeLast.x) === -inward.x &&
    Math.sign(ends.last.y - ends.beforeLast.y) === -inward.y
  );
}

function middles(start: Point, end: Point, source: Rect, target: Rect): Point[][] {
  const right = Math.max(source.x + source.width, target.x + target.width) + OUTER_LANE;
  const left = Math.min(source.x, target.x) - OUTER_LANE;
  const bottom = Math.max(source.y + source.height, target.y + target.height) + OUTER_LANE;
  const top = Math.min(source.y, target.y) - OUTER_LANE;
  const xs = [(start.x + end.x) / 2, start.x, end.x, right, left];
  const ys = [(start.y + end.y) / 2, start.y, end.y, bottom, top];

  return [
    ...xs.map((x) => [
      { x, y: start.y },
      { x, y: end.y },
    ]),
    ...ys.map((y) => [
      { x: start.x, y },
      { x: end.x, y },
    ]),
  ];
}

interface PathChoice {
  points: Point[];
  cost: number;
}

const SHORT_SEGMENT = 320;

interface Weights {
  overlap: number;
  crossing: number;
  /** Per earlier-pass label the route runs underneath. */
  label: number;
}

interface Tuning {
  sideOverlap: number;
  crossing: number;
  labelCrossing: number;
}

const LARGE_GRAPH_EDGES = 40;

/**
 * Router tunings, tried in order until one routes cleanly; large graphs use only the
 * first. `labelCrossing` only matters for a pass over fixed edges: the later tunings
 * let an exception path take a longer way round rather than run under a main-path
 * label, and the layout score keeps whichever tuning collides least.
 */
const DEFAULT_TUNING: Tuning = {
  sideOverlap: 0,
  crossing: 60,
  labelCrossing: FIXED_LABEL_CROSSING,
};

const TUNINGS: readonly Tuning[] = [
  DEFAULT_TUNING,
  { sideOverlap: 0, crossing: 160, labelCrossing: 3 * FIXED_LABEL_CROSSING },
  { sideOverlap: 400, crossing: 160, labelCrossing: 3 * FIXED_LABEL_CROSSING },
  { sideOverlap: 400, crossing: 400, labelCrossing: 3 * FIXED_LABEL_CROSSING },
];

interface Segment {
  horizontal: boolean;
  at: number;
  low: number;
  high: number;
  length: number;
}

function toSegments(points: readonly Point[]): Segment[] {
  return segmentsOf(points).map(([a, b]) => {
    const horizontal = a.y === b.y;
    const low = horizontal ? Math.min(a.x, b.x) : Math.min(a.y, b.y);
    const high = horizontal ? Math.max(a.x, b.x) : Math.max(a.y, b.y);

    return { horizontal, at: horizontal ? a.y : a.x, low, high, length: high - low };
  });
}

/** Segments split by direction and sorted by position, so a lookup meets only nearby ones. */
interface SegmentIndex {
  horizontal: Segment[];
  vertical: Segment[];
}

/**
 * Indexes of the segment lists the router reads over and over. A list only ever grows,
 * so an index takes in the segments added since it was last read.
 */
const segmentIndexes = new WeakMap<readonly Segment[], { size: number; index: SegmentIndex }>();

function indexed(segments: readonly Segment[]): SegmentIndex {
  const cached = segmentIndexes.get(segments);

  if (cached !== undefined && cached.size <= segments.length) {
    for (const segment of segments.slice(cached.size)) {
      const sorted = segment.horizontal ? cached.index.horizontal : cached.index.vertical;

      sorted.splice(firstFrom(sorted, segment.at), 0, segment);
    }

    cached.size = segments.length;

    return cached.index;
  }

  const byPosition = (p: Segment, q: Segment) => p.at - q.at;

  const index = {
    horizontal: segments.filter((segment) => segment.horizontal).sort(byPosition),
    vertical: segments.filter((segment) => !segment.horizontal).sort(byPosition),
  };

  segmentIndexes.set(segments, { size: segments.length, index });

  return index;
}

/** Position in `sorted` of the first segment at or past `at`. */
function firstFrom(sorted: readonly Segment[], at: number): number {
  let low = 0;
  let high = sorted.length;

  while (low < high) {
    const middle = (low + high) >> 1;

    if ((sorted[middle]?.at ?? at) < at) low = middle + 1;
    else high = middle;
  }

  return low;
}

/** What a pass knows besides the segments routed so far. */
interface Surroundings {
  /** Every state, the route's own included: no label may cover one. */
  nodes: readonly Rect[];
  /** Label boxes of an earlier pass: lines should not run under them, labels not over them. */
  fixedLabels: readonly Rect[];
}

/** A unit's label box size, when the router must keep room for it on the route. */
type LabelSize = { width: number; height: number } | null;

function pathCost(
  points: readonly Point[],
  clean: boolean,
  own: readonly Rect[],
  obstacles: readonly Rect[],
  routed: readonly Segment[],
  weights: Weights,
  budget: number,
  fixedLabels: readonly Rect[],
): number {
  const mine = toSegments(points);
  let cost = clean ? 0 : 2000;

  for (const segment of mine) cost += segment.length;

  cost += (mine.length - 1) * 40;

  if (cost >= budget) return cost;

  if (pathCollides(points, obstacles)) cost += 2000;

  if (hitsOwnNode(points, own)) cost += 2000;

  const index = indexed(routed);

  for (const a of mine) {
    if (cost >= budget) return cost;

    // Only segments a pixel either side of the ranges the checks accept are looked at.
    const across = a.horizontal ? index.vertical : index.horizontal;

    for (let at = firstFrom(across, a.low - 1); at < across.length; at += 1) {
      const b = across[at];

      if (b === undefined || b.at >= a.high + 1) break;

      if (b.at > a.low && b.at < a.high && a.at > b.low && a.at < b.high)
        cost += weights.crossing * (b.length < SHORT_SEGMENT ? 3 : 1);
    }

    const along = a.horizontal ? index.horizontal : index.vertical;

    for (let at = firstFrom(along, a.at - 5); at < along.length; at += 1) {
      const b = along[at];

      if (b === undefined || b.at >= a.at + 5) break;

      if (Math.abs(a.at - b.at) < 4 && Math.min(a.high, b.high) - Math.max(a.low, b.low) > 4)
        cost += weights.overlap;
    }
  }

  if (fixedLabels.length > 0)
    for (const [a, b] of segmentsOf(points))
      for (const box of fixedLabels) if (crossesBox(a, b, box)) cost += weights.label;

  return cost;
}

/**
 * True when some label position on the route covers no state and no earlier label.
 * A short hop between neighbouring states often has no such position; the router
 * then prefers a slightly longer route that does.
 */
function labelFits(points: readonly Point[], size: LabelSize, around: Surroundings): boolean {
  if (size === null) return true;

  return labelCandidates(points, size.width, size.height, []).some(
    (candidate) =>
      !around.nodes.some((rect) => overlaps(candidate.box, rect, LABEL_MARGIN)) &&
      !around.fixedLabels.some((rect) => overlaps(candidate.box, rect, LABEL_MARGIN)),
  );
}

function bestPath(
  sourceSide: Side,
  targetSide: Side,
  start: Point,
  end: Point,
  source: Rect,
  target: Rect,
  obstacles: readonly Rect[],
  routed: readonly Segment[],
  weights: Weights,
  around: Surroundings,
  label: LabelSize,
  budget = Number.POSITIVE_INFINITY,
): PathChoice {
  const startStub = step(start, sourceSide, STUB);
  const endStub = step(end, targetSide, STUB);
  let best: PathChoice | null = null;

  for (const middle of middles(startStub, endStub, source, target)) {
    const points = simplify([
      start,
      ...orthogonalThrough(startStub, endStub, isHorizontalSide(sourceSide), middle),
      end,
    ]);

    const limit = Math.min(budget, best?.cost ?? Number.POSITIVE_INFINITY);

    let cost = pathCost(
      points,
      leavesAndEntersCleanly(points, sourceSide, targetSide),
      [source, target],
      obstacles,
      routed,
      weights,
      limit,
      around.fixedLabels,
    );

    if (cost < limit && !labelFits(points, label, around)) cost += LABEL_MISFIT;

    if (best === null || cost < best.cost) best = { points, cost };
  }

  return best ?? { points: [start, end], cost: Number.POSITIVE_INFINITY };
}

/**
 * Where a lone port on `side` would sit: as close to the partner's centre as the
 * side allows, the way `portOffsets` places it. Choosing sides with these points
 * keeps the choice valid once real ports are assigned.
 */
function aimedPoint(rect: Rect, side: Side, partner: Rect): Point {
  const half = (isHorizontalSide(side) ? rect.height : rect.width) / 2 - PORT_INSET;
  const goal = center(partner);
  const along = (isHorizontalSide(side) ? goal.y : goal.x) - middleOf(rect, side);

  return sidePoint(rect, side, Math.max(-half, Math.min(half, along)));
}

function chooseUnitSides(
  unit: Unit,
  rects: ReadonlyMap<string, Rect>,
  routed: readonly Segment[],
  tuning: Tuning,
  around: Surroundings,
  label: LabelSize,
): [Side, Side] | null {
  const source = rects.get(unit.from);
  const target = rects.get(unit.to);
  const edge = unit.members[0];

  if (source === undefined || target === undefined || edge === undefined) return null;

  const auto = chooseSides(source, target);

  if (unit.manual) return [edge.sourceSide ?? auto[0], edge.targetSide ?? auto[1]];

  const obstacles = obstaclesFor(unit, rects);
  let best: { pair: [Side, Side]; cost: number } | null = null;

  for (const sourceSide of SIDES)
    for (const targetSide of SIDES) {
      const preferred = sourceSide === auto[0] && targetSide === auto[1] ? 0 : 24;
      const from = aimedPoint(source, sourceSide, target);
      const to = aimedPoint(target, targetSide, source);

      if (
        best !== null &&
        Math.abs(from.x - to.x) + Math.abs(from.y - to.y) + preferred >= best.cost
      )
        continue;

      const choice = bestPath(
        sourceSide,
        targetSide,
        from,
        to,
        source,
        target,
        obstacles,
        routed,
        { overlap: tuning.sideOverlap, crossing: tuning.crossing, label: tuning.labelCrossing },
        around,
        label,
        best === null ? Number.POSITIVE_INFINITY : best.cost,
      );

      const cost = choice.cost + preferred;

      if (best === null || cost < best.cost) best = { pair: [sourceSide, targetSide], cost };
    }

  return best?.pair ?? auto;
}

/** The unit's own source and target states. */
function ownRects(unit: Unit, rects: ReadonlyMap<string, Rect>): Rect[] {
  return [rects.get(unit.from), rects.get(unit.to)].flatMap((rect) =>
    rect === undefined ? [] : [rect],
  );
}

function obstaclesFor(unit: Unit, rects: ReadonlyMap<string, Rect>): Rect[] {
  return [...rects.entries()].flatMap(([id, rect]) =>
    id === unit.from || id === unit.to ? [] : [rect],
  );
}

function routeUnit(
  unit: Unit,
  pair: [Side, Side],
  ports: Ports,
  rects: ReadonlyMap<string, Rect>,
  routed: readonly Segment[],
  tuning: Tuning,
  around: Surroundings,
  label: LabelSize,
): void {
  const offsets = ports.offsets;
  const source = rects.get(unit.from);
  const target = rects.get(unit.to);
  const edge = unit.members[0];

  if (source === undefined || target === undefined || edge === undefined) return;

  const [sourceSide, targetSide] = pair;
  let start = sidePoint(source, sourceSide, offsets.get(`${unit.key}:out`) ?? 0);
  let end = sidePoint(target, targetSide, offsets.get(`${unit.key}:in`) ?? 0);
  const obstacles = obstaclesFor(unit, rects);

  if (edge.waypoints.length > 0) {
    unit.points = simplify([
      start,
      ...orthogonalThrough(
        step(start, sourceSide, STUB),
        step(end, targetSide, STUB),
        isHorizontalSide(sourceSide),
        edge.waypoints,
      ),
      end,
    ]);
    unit.overlapsNode = pathCollides(unit.points, obstacles);

    return;
  }

  const siblingsOf = (key: string, port: string): number[] => [
    ...(ports.siblings.get(key) ?? []).flatMap((sibling) => {
      const offset = offsets.get(sibling);

      return offset === undefined ? [] : [offset];
    }),
    ...(ports.fixed.get(port) ?? []),
  ];

  const aligned = alignFacingPair(
    start,
    end,
    sourceSide,
    targetSide,
    source,
    target,
    siblingsOf(`${unit.key}:out`, `${unit.from}:${sourceSide}`),
    siblingsOf(`${unit.key}:in`, `${unit.to}:${targetSide}`),
  );

  start = aligned[0];
  end = aligned[1];

  let points = bestPath(
    sourceSide,
    targetSide,
    start,
    end,
    source,
    target,
    obstacles,
    routed,
    { overlap: 400, crossing: tuning.crossing, label: tuning.labelCrossing },
    around,
    label,
  ).points;

  if (pathCollides(points, obstacles) && edge.sourceSide === null && edge.targetSide === null) {
    const detour = detourRoute(source, target, rects);

    if (detour !== null) points = detour;
  }

  unit.points = points;
  unit.overlapsNode = pathCollides(points, obstacles);
}

const FACING_SNAP = 24;

const PORT_CLEARANCE = 8;

function alignFacingPair(
  start: Point,
  end: Point,
  sourceSide: Side,
  targetSide: Side,
  source: Rect,
  target: Rect,
  sourceSiblings: readonly number[],
  targetSiblings: readonly number[],
): [Point, Point] {
  const facing =
    (sourceSide === "right" && targetSide === "left" && start.x < end.x) ||
    (sourceSide === "left" && targetSide === "right" && start.x > end.x) ||
    (sourceSide === "bottom" && targetSide === "top" && start.y < end.y) ||
    (sourceSide === "top" && targetSide === "bottom" && start.y > end.y);

  if (!facing) return [start, end];

  const horizontal = isHorizontalSide(targetSide);
  const a = horizontal ? start.y : start.x;
  const b = horizontal ? end.y : end.x;

  if (a === b || Math.abs(a - b) > FACING_SNAP) return [start, end];

  const sourceMiddle = horizontal ? source.y + source.height / 2 : source.x + source.width / 2;
  const targetMiddle = horizontal ? target.y + target.height / 2 : target.x + target.width / 2;

  const low =
    Math.max(horizontal ? source.y : source.x, horizontal ? target.y : target.x) + PORT_INSET / 2;

  const high =
    Math.min(
      horizontal ? source.y + source.height : source.x + source.width,
      horizontal ? target.y + target.height : target.x + target.width,
    ) -
    PORT_INSET / 2;

  const clear = (value: number): boolean =>
    value >= low &&
    value <= high &&
    sourceSiblings.every((offset) => Math.abs(sourceMiddle + offset - value) >= PORT_CLEARANCE) &&
    targetSiblings.every((offset) => Math.abs(targetMiddle + offset - value) >= PORT_CLEARANCE);

  const middle = Math.round((a + b) / 2);
  const tries = [a, b, middle];

  for (let distance = 2; distance <= FACING_SNAP; distance += 2)
    tries.push(middle - distance, middle + distance);

  const chosen = tries.find(clear);

  if (chosen === undefined) return [start, end];

  return horizontal
    ? [
        { x: start.x, y: chosen },
        { x: end.x, y: chosen },
      ]
    : [
        { x: chosen, y: start.y },
        { x: chosen, y: end.y },
      ];
}

interface Run {
  unit: Unit;
  index: number;
  coord: number;
  low: number;
  high: number;
  /** A run of an earlier pass: it holds its lane and the others move around it. */
  fixed: boolean;
}

function interiorRuns(unit: Unit, vertical: boolean, fixed: boolean): Run[] {
  const runs: Run[] = [];

  for (let index = 1; index < unit.points.length - 2; index += 1) {
    const a = unit.points[index];
    const b = unit.points[index + 1];

    if (a === undefined || b === undefined) continue;

    if (vertical ? a.x !== b.x : a.y !== b.y) continue;

    runs.push({
      unit,
      index,
      coord: vertical ? a.x : a.y,
      low: vertical ? Math.min(a.y, b.y) : Math.min(a.x, b.x),
      high: vertical ? Math.max(a.y, b.y) : Math.max(a.x, b.x),
      fixed,
    });
  }

  return runs;
}

/**
 * Spreads runs that share a coordinate onto parallel lanes `LANE_GAP` apart. Runs of
 * an earlier pass (`fixed`) keep their lanes, and the moved runs keep clear of that
 * pass's labels (`labels`) whenever some lane allows it.
 */
function separateLanes(
  units: readonly Unit[],
  rects: ReadonlyMap<string, Rect>,
  fixed: readonly Unit[],
  labels: readonly Rect[],
): void {
  for (const vertical of [true, false]) {
    const groups = new Map<number, Run[]>();
    const movable = units.filter((unit) => !unit.manual && unit.from !== unit.to);

    const allRuns = [
      ...fixed.flatMap((unit) => interiorRuns(unit, vertical, true)),
      ...movable.flatMap((unit) => interiorRuns(unit, vertical, false)),
    ];

    for (const run of allRuns) {
      const list = groups.get(run.coord) ?? [];

      list.push(run);
      groups.set(run.coord, list);
    }

    for (const runs of groups.values()) {
      runs.sort((a, b) => a.low - b.low || a.unit.key.localeCompare(b.unit.key));

      let cluster: Run[] = [];
      let reach = Number.NEGATIVE_INFINITY;

      const flush = () => {
        const distinct = [...new Map(cluster.map((run) => [run.unit.key, run])).values()];
        const pinned = distinct.filter((run) => run.fixed);

        if (pinned.length > 0) {
          const taken = pinned.map((run) => run.coord);
          const free = distinct.filter((run) => !run.fixed);

          free.sort((a, b) => a.unit.key.localeCompare(b.unit.key));

          for (const run of free) {
            const options = [0];

            for (let step = 1; step <= distinct.length + 1; step += 1)
              options.push(step * LANE_GAP, -step * LANE_GAP);

            taken.push(run.coord + shiftRun(run, options, taken, vertical, rects, labels));
          }
        } else if (distinct.length > 1) {
          distinct.sort((a, b) => a.unit.key.localeCompare(b.unit.key));

          const taken: number[] = [];

          distinct.forEach((run, position) => {
            const preferred = (position - (distinct.length - 1) / 2) * LANE_GAP;

            const options = [preferred, -preferred];

            for (let step = 1; step <= distinct.length + 1; step += 1)
              options.push(step * LANE_GAP, -step * LANE_GAP);

            const moved = shiftRun(run, options, taken, vertical, rects, labels);

            taken.push(run.coord + moved);
          });
        }

        cluster = [];
      };

      for (const run of runs) {
        if (cluster.length > 0 && run.low >= reach - 4) flush();

        cluster.push(run);
        reach = cluster.length === 1 ? run.high : Math.max(reach, run.high);
      }

      flush();
    }
  }
}

/** The route with its run from `points[index]` to `points[index + 1]` moved `delta` sideways. */
function moveRun(
  points: readonly Point[],
  index: number,
  vertical: boolean,
  delta: number,
): Point[] {
  return points.map((point, at) =>
    at === index || at === index + 1
      ? vertical
        ? { x: point.x + delta, y: point.y }
        : { x: point.x, y: point.y + delta }
      : point,
  );
}

/** How many of `labels` the route runs underneath. */
function labelsCrossed(points: readonly Point[], labels: readonly Rect[]): number {
  let count = 0;

  for (const [a, b] of segmentsOf(points))
    for (const box of labels) if (crossesBox(a, b, box)) count += 1;

  return count;
}

/** True when the route runs under one of `labels`. */
function runsUnderLabel(points: readonly Point[], labels: readonly Rect[]): boolean {
  return segmentsOf(points).some(([a, b]) => labels.some((box) => crossesBox(a, b, box)));
}

/**
 * Moves one run to the first free lane in `options` that keeps the route off other
 * states, preferring a lane whose route runs under the fewest earlier-pass `labels`.
 * Returns the distance moved.
 */
function shiftRun(
  run: Run,
  options: readonly number[],
  taken: readonly number[],
  vertical: boolean,
  rects: ReadonlyMap<string, Rect>,
  labels: readonly Rect[],
): number {
  const obstacles = obstaclesFor(run.unit, rects);
  const own = ownRects(run.unit, rects);

  let best: { delta: number; points: Point[]; covered: number } | null = null;

  for (const delta of options) {
    if (taken.some((coord) => Math.abs(coord - (run.coord + delta)) < LANE_GAP / 2)) continue;

    const moved =
      delta === 0 ? run.unit.points : moveRun(run.unit.points, run.index, vertical, delta);

    if (
      delta !== 0 &&
      (pathCollides(moved, obstacles) || !endsLongEnough(moved) || hitsOwnNode(moved, own))
    )
      continue;

    const covered = labels.length === 0 ? 0 : labelsCrossed(moved, labels);

    if (best === null || covered < best.covered) best = { delta, points: moved, covered };

    if (covered === 0) break;
  }

  if (best === null) return 0;

  run.unit.points = best.points;

  return best.delta;
}

/** Upper bound on spreading rounds; each round lets every run move once. */
const SPREAD_ROUNDS = 2;

/**
 * Pushes apart parallel runs of a pass over fixed edges that overlap closer than a
 * lane: two tracks a few pixels apart read as one smudged line, and a label on either
 * covers both. An inner run moves to a full lane from its close neighbour, on either
 * side of it, nearest first, when the moved route still fits (`movedRunFits`), keeps a
 * full lane from every other line and runs under no more of the fixed `labels`.
 */
function spreadNearLanes(
  units: readonly Unit[],
  rects: ReadonlyMap<string, Rect>,
  pinned: readonly Unit[],
  labels: readonly Rect[],
): void {
  for (let round = 0; round < SPREAD_ROUNDS; round += 1) {
    let moved = false;

    const routes = new Map([...pinned, ...units].map((unit) => [unit, toSegments(unit.points)]));

    for (const unit of units) {
      if (unit.manual || unit.from === unit.to) continue;

      for (let index = 1; index < unit.points.length - 2; index += 1) {
        const run = toSegments(unit.points)[index];

        if (run === undefined) continue;

        const close = [...routes].flatMap(([other, segments]) =>
          other === unit
            ? []
            : segments.filter(
                (segment) => segment.at !== run.at && sharesLane(run, segment, LANE_GAP),
              ),
        );

        if (close.length === 0) continue;

        const own = ownRects(unit, rects);

        const obstacles = obstaclesFor(unit, rects);
        const others = [...routes].flatMap(([other, segments]) => (other === unit ? [] : segments));
        const vertical = !run.horizontal;
        const covered = labelsCrossed(unit.points, labels);

        const shifts = close
          .flatMap((other) => [other.at + LANE_GAP - run.at, other.at - LANE_GAP - run.at])
          .sort((p, q) => Math.abs(p) - Math.abs(q));

        for (const delta of shifts) {
          const points = moveRun(unit.points, index, vertical, delta);
          const shifted = toSegments(points)[index];

          if (
            shifted === undefined ||
            others.some((other) => sharesLane(shifted, other, LANE_GAP)) ||
            !movedRunFits(points, index - 1, index + 2, own, obstacles, others) ||
            labelsCrossed(points, labels) > covered
          )
            continue;

          unit.points = points;
          routes.set(unit, toSegments(points));
          moved = true;
          break;
        }
      }
    }

    if (!moved) break;
  }
}

/** How many lanes an exception run may move to clear a main-path label. */
const LABEL_DODGE_LANES = 6;

/** The lane moves a dodging run tries: one lane either way, then two, and so on. */
const DODGE_SHIFTS = Array.from({ length: LABEL_DODGE_LANES }, (_value, lane) => [
  (lane + 1) * LANE_GAP,
  -(lane + 1) * LANE_GAP,
]).flat();

/** How far a dodging run may move to just clear a label that a lane move cannot. */
const LABEL_DODGE_REACH = 10 * LANE_GAP;

/**
 * The moves a run from `a` to `b` tries to get out from under `boxes`: the lane moves,
 * nearest first, then the moves that take it just clear of each box it runs under.
 */
function dodgeShifts(a: Point, b: Point, boxes: readonly Rect[]): number[] {
  const vertical = a.x === b.x;
  const at = vertical ? a.x : a.y;
  const clearing: number[] = [];

  for (const box of boxes) {
    if (!crossesBox(a, b, box)) continue;

    const low = (vertical ? box.x : box.y) - LABEL_CLEARANCE - at;
    const high = (vertical ? box.x + box.width : box.y + box.height) + LABEL_CLEARANCE - at;

    for (const shift of [Math.floor(low), Math.ceil(high)])
      if (Math.abs(shift) <= LABEL_DODGE_REACH && !DODGE_SHIFTS.includes(shift))
        clearing.push(shift);
  }

  return [...DODGE_SHIFTS, ...clearing.sort((p, q) => Math.abs(p) - Math.abs(q))];
}

/** Where each route ends on each node side (`node:side`), as positions along that side. */
function portsInUse(
  units: readonly Unit[],
  rects: ReadonlyMap<string, Rect>,
): Map<string, { unit: Unit; along: number }[]> {
  const result = new Map<string, { unit: Unit; along: number }[]>();

  for (const unit of units)
    for (const [node, point] of [
      [unit.from, unit.points[0]],
      [unit.to, unit.points.at(-1)],
    ] as const) {
      const rect = rects.get(node);
      const side = rect === undefined || point === undefined ? null : sideOf(rect, point);

      if (side === null || point === undefined) continue;

      const key = `${node}:${side}`;
      const list = result.get(key) ?? [];

      list.push({ unit, along: isHorizontalSide(side) ? point.y : point.x });
      result.set(key, list);
    }

  return result;
}

/**
 * True when a port moved along its side from `before` to `after` still sits on that
 * side, `PORT_INSET` clear of its corners and `PORT_GAP` clear of every other route's
 * port there.
 */
function portStaysClear(
  unit: Unit,
  node: string,
  before: Point,
  after: Point,
  rects: ReadonlyMap<string, Rect>,
  ports: ReadonlyMap<string, readonly { unit: Unit; along: number }[]>,
): boolean {
  const rect = rects.get(node);
  const side = rect === undefined ? null : sideOf(rect, before);

  if (rect === undefined || side === null || sideOf(rect, after) !== side) return false;

  const horizontal = isHorizontalSide(side);
  const along = horizontal ? after.y : after.x;
  const start = (horizontal ? rect.y : rect.x) + PORT_INSET;
  const end = (horizontal ? rect.y + rect.height : rect.x + rect.width) - PORT_INSET;

  return (
    along >= start &&
    along <= end &&
    (ports.get(`${node}:${side}`) ?? []).every(
      (port) => port.unit === unit || Math.abs(port.along - along) >= PORT_GAP,
    )
  );
}

/**
 * True when two parallel segments overlap closer than `gap` apart: within half a lane
 * they read as one line.
 */
function sharesLane(a: Segment, b: Segment, gap = LANE_GAP / 2): boolean {
  return (
    a.horizontal === b.horizontal &&
    Math.abs(a.at - b.at) < gap &&
    Math.min(a.high, b.high) - Math.max(a.low, b.low) > 4
  );
}

/**
 * True when a route that changed between its segments `from` and `to` (exclusive)
 * still reads cleanly: the changed segments keep a lane's length and share no lane
 * with `others`, and the route does not double back, keeps long enough ends, and stays
 * off other states (`obstacles`) and out of its own (`own`).
 */
function movedRunFits(
  moved: readonly Point[],
  from: number,
  to: number,
  own: readonly Rect[],
  obstacles: readonly Rect[],
  others: readonly Segment[],
): boolean {
  const changed = toSegments(moved).slice(Math.max(0, from), to);

  return !(
    changed.some((segment) => segment.length < LANE_GAP) ||
    reverses(moved) ||
    !endsLongEnough(moved) ||
    pathCollides(moved, obstacles) ||
    hitsOwnNode(moved, own) ||
    changed.some((segment) => others.some((other) => sharesLane(segment, other)))
  );
}

/**
 * The route with the stretch of its run `index` alongside `box` stepped sideways, just
 * clear of the box on `side` (-1: above or left of it; 1: below or right of it) and
 * `extra` further, by two short cross runs `DETOUR_MARGIN` either side of the box. Null
 * when the run is too short to leave a lane's length between the step and its corners.
 */
function detourRun(
  points: readonly Point[],
  index: number,
  box: Rect,
  side: -1 | 1,
  extra = 0,
): Point[] | null {
  const a = points[index];
  const b = points[index + 1];

  if (a === undefined || b === undefined) return null;

  const vertical = a.x === b.x;
  const along = (point: Point) => (vertical ? point.y : point.x);
  const start = Math.floor((vertical ? box.y : box.x) - DETOUR_MARGIN);
  const end = Math.ceil((vertical ? box.y + box.height : box.x + box.width) + DETOUR_MARGIN);

  if (
    start < Math.min(along(a), along(b)) + LANE_GAP ||
    end > Math.max(along(a), along(b)) - LANE_GAP
  )
    return null;

  const base = vertical ? a.x : a.y;

  const across =
    side < 0
      ? Math.floor((vertical ? box.x : box.y) - LABEL_CLEARANCE - extra)
      : Math.ceil((vertical ? box.x + box.width : box.y + box.height) + LABEL_CLEARANCE + extra);

  const at = (position: number, offset: number): Point =>
    vertical ? { x: offset, y: position } : { x: position, y: offset };

  const [first, second] = along(b) > along(a) ? [start, end] : [end, start];

  return [
    ...points.slice(0, index + 1),
    at(first, base),
    at(first, across),
    at(second, across),
    at(second, base),
    ...points.slice(index + 1),
  ];
}

/** How far along its run a detour starts before, and ends after, the label it passes. */
const DETOUR_MARGIN = LANE_GAP;

/**
 * Moves runs of a pass over fixed edges out from under the fixed pass's `labels`: a
 * line passing under a main-path label reads as that label's own line. An inner run
 * moves sideways; a route's first or last run moves its port along the state's side.
 * A run moves at most `LABEL_DODGE_LANES` lanes, or just far enough to clear a label
 * (at most `LABEL_DODGE_REACH`), and only to a spot where the route runs under fewer
 * labels, stays off states, keeps its corners and ends, shares no lane with another
 * line and keeps its port clear of the others. A run that no move clears steps around
 * the label instead (`detourRun`) under the same conditions; one that cannot do either
 * stays where it is.
 */
function dodgeFixedLabels(
  units: readonly Unit[],
  rects: ReadonlyMap<string, Rect>,
  pinned: readonly Unit[],
  labels: readonly Rect[],
): void {
  if (labels.length === 0) return;

  for (const unit of units) {
    if (unit.manual || unit.from === unit.to) continue;

    let covered = labelsCrossed(unit.points, labels);

    if (covered === 0) continue;

    const own = ownRects(unit, rects);

    const obstacles = obstaclesFor(unit, rects);

    const others = [...pinned, ...units].flatMap((other) =>
      other === unit ? [] : toSegments(other.points),
    );

    const ports = portsInUse([...pinned, ...units], rects);
    const straight = unit.points.length === 2;

    // A straight route has no corner to bend: both its runs are ports. A detour adds
    // runs, so the route's length is read afresh on every step.
    for (let index = straight ? 1 : 0; index < unit.points.length - 1 && covered > 0; index += 1) {
      const last = unit.points.length - 2;
      const a = unit.points[index];
      const b = unit.points[index + 1];

      if (a === undefined || b === undefined) continue;

      const under = labels.filter((box) => crossesBox(a, b, box));

      if (under.length === 0) continue;

      const vertical = a.x === b.x;
      let cleared = false;

      for (const delta of dodgeShifts(a, b, labels)) {
        const moved = moveRun(unit.points, index, vertical, delta);

        if (!movedRunFits(moved, index - 1, index + 2, own, obstacles, others)) continue;

        const portBlocked =
          (index === 0 && !portStaysClear(unit, unit.from, a, moved[0] ?? a, rects, ports)) ||
          (index === last &&
            !portStaysClear(unit, unit.to, b, moved[index + 1] ?? b, rects, ports));

        if (portBlocked) continue;

        const now = labelsCrossed(moved, labels);

        if (now >= covered) continue;

        unit.points = moved;
        covered = now;
        cleared = true;
        break;
      }

      if (cleared || straight) continue;

      // Step around the label instead, on whichever side is nearer first.
      const detours = under.flatMap((box) =>
        ([-1, 1] as const).flatMap((side) => {
          const points = detourRun(unit.points, index, box, side);

          return points === null ? [] : [points];
        }),
      );

      const depth = (points: readonly Point[]) =>
        Math.abs(points[index + 2]!.x - points[index + 1]!.x) +
        Math.abs(points[index + 2]!.y - points[index + 1]!.y);

      detours.sort((p, q) => depth(p) - depth(q));

      for (const moved of detours) {
        if (!movedRunFits(moved, index, index + 5, own, obstacles, others)) continue;

        const now = labelsCrossed(moved, labels);

        if (now >= covered) continue;

        unit.points = moved;
        covered = now;
        break;
      }
    }
  }
}

/** How much longer than its route a reroute around main-path labels may be. */
const REROUTE_STRETCH = 1.5;

/**
 * Where a rerouted route meets `node` on `side`: where it meets it now, if on that side;
 * otherwise the point aimed at `partner` (`aimedPoint`), or the nearest point either way
 * that keeps `PORT_GAP` from every other route's port there. Null when none does.
 */
function reroutePort(
  unit: Unit,
  node: string,
  side: Side,
  partner: Rect,
  current: Point,
  rects: ReadonlyMap<string, Rect>,
  ports: ReadonlyMap<string, readonly { unit: Unit; along: number }[]>,
): Point | null {
  const rect = rects.get(node);

  if (rect === undefined) return null;

  if (sideOf(rect, current) === side) return current;

  const aimed = aimedPoint(rect, side, partner);

  for (let ring = 0; ring <= 8; ring += 1)
    for (const direction of ring === 0 ? [0] : [-1, 1]) {
      const shift = direction * ring * (PORT_GAP / 2);

      const point = isHorizontalSide(side)
        ? { x: aimed.x, y: aimed.y + shift }
        : { x: aimed.x + shift, y: aimed.y };

      if (portStaysClear(unit, node, aimed, point, rects, ports)) return point;
    }

  return null;
}

/**
 * Reroutes an exception path that still runs under a main-path label once
 * `dodgeFixedLabels` is done, typically where the label fills the only gap between two
 * states. The usual route shapes are tried between every pair of sides, with extra
 * lanes hugging the main-path labels between and around the two states, and the
 * cheapest route that runs under no main-path label, stays off states, leaves and
 * enters cleanly, shares no lane and keeps its ports clear of the others replaces the
 * old one, unless it is more than `REROUTE_STRETCH` times as long.
 */
function rerouteUnderLabels(
  units: readonly Unit[],
  rects: ReadonlyMap<string, Rect>,
  pinned: readonly Unit[],
  labels: readonly Rect[],
  tuning: Tuning,
): void {
  if (labels.length === 0) return;

  for (const unit of units) {
    const source = rects.get(unit.from);
    const target = rects.get(unit.to);
    const first = unit.points[0];
    const last = unit.points.at(-1);

    if (
      unit.manual ||
      unit.from === unit.to ||
      source === undefined ||
      target === undefined ||
      first === undefined ||
      last === undefined ||
      !runsUnderLabel(unit.points, labels)
    )
      continue;

    const own = [source, target];
    const obstacles = obstaclesFor(unit, rects);

    const others = [...pinned, ...units].flatMap((other) =>
      other === unit ? [] : toSegments(other.points),
    );

    const ports = portsInUse([...pinned, ...units], rects);
    const longest = pathLength(unit.points) * REROUTE_STRETCH;
    const region = grow(boundsOf([source, target]), 2 * OUTER_LANE);
    const nearby = labels.filter((box) => overlaps(box, region, 0));

    // The lanes hugging those labels, each once: labels in a row share theirs.
    const rows = [
      ...new Set(nearby.flatMap((box) => [box.y - LANE_GAP, box.y + box.height + LANE_GAP])),
    ];

    const columns = [
      ...new Set(nearby.flatMap((box) => [box.x - LANE_GAP, box.x + box.width + LANE_GAP])),
    ];

    const weights = { overlap: 400, crossing: tuning.crossing, label: 0 };

    // Each side's port is found once, then shared by the four routes that use it.
    const starts = SIDES.map((side) =>
      reroutePort(unit, unit.from, side, target, first, rects, ports),
    );

    const ends = SIDES.map((side) => reroutePort(unit, unit.to, side, source, last, rects, ports));
    let best: PathChoice | null = null;

    for (const [from, sourceSide] of SIDES.entries())
      for (const [to, targetSide] of SIDES.entries()) {
        const start = starts[from];
        const end = ends[to];

        if (start === null || start === undefined || end === null || end === undefined) continue;

        const startStub = step(start, sourceSide, STUB);
        const endStub = step(end, targetSide, STUB);

        const lanes = [
          ...middles(startStub, endStub, source, target),
          ...rows.map((y) => [
            { x: startStub.x, y },
            { x: endStub.x, y },
          ]),
          ...columns.map((x) => [
            { x, y: startStub.y },
            { x, y: endStub.y },
          ]),
        ];

        for (const middle of lanes) {
          // Each leg between these is one orthogonal turn, so this is the route's length,
          // known before the route is built; and the lane itself is part of the route.
          if (
            pathLength([start, startStub, ...middle, endStub, end]) > longest ||
            runsUnderLabel(middle, labels)
          )
            continue;

          const points = simplify([
            start,
            ...orthogonalThrough(startStub, endStub, isHorizontalSide(sourceSide), middle),
            end,
          ]);

          // The cheap checks go first: most lanes fail one of them.
          if (
            !leavesAndEntersCleanly(points, sourceSide, targetSide) ||
            runsUnderLabel(points, labels) ||
            hitsOwnNode(points, own) ||
            pathCollides(points, obstacles) ||
            toSegments(points).some((segment) => others.some((other) => sharesLane(segment, other)))
          )
            continue;

          const cost = pathCost(
            points,
            true,
            own,
            obstacles,
            others,
            weights,
            best?.cost ?? Number.POSITIVE_INFINITY,
            [],
          );

          if (best === null || cost < best.cost) best = { points, cost };
        }
      }

    if (best !== null) unit.points = best.points;
  }
}

interface Candidate {
  box: Rect;
  horizontal: boolean;
  cost: number;
}

const FRACTIONS = [0.5, 0.35, 0.65, 0.2, 0.8, 0.1, 0.9];

function crossingsAlong(a: Point, b: Point, others: readonly (readonly Point[])[]): number[] {
  const horizontal = a.y === b.y;
  const result: number[] = [];

  for (const other of others)
    for (const segment of segmentsOf(other))
      if (crosses([a, b], segment)) result.push(horizontal ? segment[0].x : segment[0].y);

  return result;
}

function jogCandidates(points: readonly Point[], width: number, height: number): Candidate[] {
  const result: Candidate[] = [];
  const last = points.length - 2;

  for (let index = 1; index < last; index += 1) {
    const before = points[index - 1];
    const a = points[index];
    const b = points[index + 1];
    const after = points[index + 2];

    if (before === undefined || a === undefined || b === undefined || after === undefined) continue;

    const jog = Math.abs(a.x - b.x) + Math.abs(a.y - b.y);

    if (jog > FACING_SNAP) continue;

    const horizontalRun = before.y === a.y && b.y === after.y;
    const verticalRun = before.x === a.x && b.x === after.x;

    if (!horizontalRun && !verticalRun) continue;

    const half = horizontalRun ? width / 2 : height / 2;
    const keepBefore = index - 1 === 0 ? END_KEEP : CORNER_KEEP;
    const keepAfter = index + 1 === last ? END_KEEP : CORNER_KEEP;
    const lengthBefore = Math.abs(before.x - a.x) + Math.abs(before.y - a.y);
    const lengthAfter = Math.abs(b.x - after.x) + Math.abs(b.y - after.y);

    if (lengthBefore < half + keepBefore || lengthAfter < half + keepAfter) continue;

    const cx = (a.x + b.x) / 2;
    const cy = (a.y + b.y) / 2;

    result.push({
      box: { x: cx - width / 2, y: cy - height / 2, width, height },
      horizontal: horizontalRun,
      cost: horizontalRun ? 0.01 : 0.31,
    });
  }

  return result;
}

function labelCandidates(
  points: readonly Point[],
  width: number,
  height: number,
  others: readonly (readonly Point[])[],
): Candidate[] {
  const result: Candidate[] = [...jogCandidates(points, width, height)];
  const last = points.length - 2;

  for (let index = 0; index <= last; index += 1) {
    const a = points[index];
    const b = points[index + 1];

    if (a === undefined || b === undefined) continue;

    const horizontal = a.y === b.y;
    const length = Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
    const along = horizontal ? width : height;
    const keepStart = index === 0 ? END_KEEP : CORNER_KEEP;
    const keepEnd = index === last ? END_KEEP : CORNER_KEEP;
    const usable = length - along - keepStart - keepEnd;

    if (usable < 0) continue;

    const dx = Math.sign(b.x - a.x);
    const dy = Math.sign(b.y - a.y);

    const startCoord = horizontal ? a.x : a.y;
    const direction = horizontal ? dx : dy;
    const blocked = crossingsAlong(a, b, others).map((coord) => (coord - startCoord) * direction);

    const edges = [keepStart, ...blocked.map((value) => value + LABEL_MARGIN)].sort(
      (p, q) => p - q,
    );

    for (const from of edges) {
      const limit = Math.min(
        length - keepEnd,
        ...blocked.filter((value) => value > from).map((value) => value - LABEL_MARGIN),
      );

      if (limit - from < along) continue;

      const distance = (from + limit) / 2;
      const cx = a.x + dx * distance;
      const cy = a.y + dy * distance;

      result.push({
        box: { x: cx - width / 2, y: cy - height / 2, width, height },
        horizontal,
        cost: (horizontal ? 0 : 0.3) + 0.05,
      });
    }

    FRACTIONS.forEach((fraction, rank) => {
      const distance = keepStart + along / 2 + usable * fraction;
      const cx = a.x + dx * distance;
      const cy = a.y + dy * distance;
      const lengthBonus = -Math.min(length, 400) / 4000;
      const base = (horizontal ? 0 : 0.3) + rank * 0.02 + lengthBonus;

      result.push({
        box: { x: cx - width / 2, y: cy - height / 2, width, height },
        horizontal,
        cost: base,
      });

      const beside = horizontal
        ? [
            { x: cx - width / 2, y: cy - height - LABEL_MARGIN },
            { x: cx - width / 2, y: cy + LABEL_MARGIN },
          ]
        : [
            { x: cx + LABEL_MARGIN + 2, y: cy - height / 2 },
            { x: cx - width - LABEL_MARGIN - 2, y: cy - height / 2 },
          ];

      for (const corner of beside)
        result.push({
          box: { x: corner.x, y: corner.y, width, height },
          horizontal,
          cost: base + 0.6,
        });
    });
  }

  return result;
}

function overlaps(a: Rect, b: Rect, margin: number): boolean {
  return (
    a.x < b.x + b.width + margin &&
    a.x + a.width + margin > b.x &&
    a.y < b.y + b.height + margin &&
    a.y + a.height + margin > b.y
  );
}

function crossesBox(a: Point, b: Point, box: Rect): boolean {
  if (a.y === b.y) {
    if (a.y <= box.y || a.y >= box.y + box.height) return false;

    return Math.max(a.x, b.x) > box.x && Math.min(a.x, b.x) < box.x + box.width;
  }

  if (a.x <= box.x || a.x >= box.x + box.width) return false;

  return Math.max(a.y, b.y) > box.y && Math.min(a.y, b.y) < box.y + box.height;
}

function crossingCount(box: Rect, paths: readonly (readonly Point[])[]): number {
  let count = 0;

  for (const points of paths)
    for (let index = 1; index < points.length; index += 1) {
      const a = points[index - 1];
      const b = points[index];

      if (a !== undefined && b !== undefined && crossesBox(a, b, box)) count += 1;
    }

  return count;
}

function violations(
  box: Rect,
  foreign: readonly (readonly Point[])[],
  rects: ReadonlyMap<string, Rect>,
): number {
  let count = 0;

  for (const rect of rects.values()) if (overlaps(box, rect, LABEL_MARGIN)) count += 100;

  return count + crossingCount(box, foreign);
}

function manualLabel(
  points: readonly Point[],
  labelAt: number,
  width: number,
  height: number,
): Candidate {
  let best = { length: -1, index: 0 };

  for (let index = 0; index < points.length - 1; index += 1) {
    const a = points[index];
    const b = points[index + 1];

    if (a === undefined || b === undefined) continue;

    const length = Math.abs(a.x - b.x) + Math.abs(a.y - b.y);

    if (length > best.length) best = { length, index };
  }

  const a = points[best.index] ?? { x: 0, y: 0 };
  const b = points[best.index + 1] ?? a;
  const cx = a.x + (b.x - a.x) * labelAt;
  const cy = a.y + (b.y - a.y) * labelAt;

  return {
    box: { x: cx - width / 2, y: cy - height / 2, width, height },
    horizontal: a.y === b.y,
    cost: 0,
  };
}

function pathLength(points: readonly Point[]): number {
  let total = 0;

  for (let index = 1; index < points.length; index += 1) {
    const a = points[index - 1];
    const b = points[index];

    if (a !== undefined && b !== undefined) total += Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
  }

  return total;
}

interface LabelOption {
  candidate: Candidate;
  /** Cost apart from the other labels of this pass: states, lines, earlier labels. */
  base: number;
}

function labelOptions(
  unit: Unit,
  units: readonly Unit[],
  rects: ReadonlyMap<string, Rect>,
): LabelOption[] {
  const { width, height } = stackSize(unit.members);
  const labelAt = unit.members[0]?.labelAt ?? null;

  if (labelAt !== null)
    return [{ candidate: manualLabel(unit.points, labelAt, width, height), base: 0 }];

  const peers = units.flatMap((other) => (other === unit ? [] : [other.points]));

  const candidates = labelCandidates(unit.points, width, height, peers);

  if (unit.from === unit.to) candidates.push(loopLabelCandidate(unit.points, width, height));

  const options = candidates.map((candidate) => ({
    candidate,
    base: violations(candidate.box, peers, rects) + candidate.cost,
  }));

  return options.length > 0
    ? options
    : [{ candidate: manualLabel(unit.points, 0.5, width, height), base: 0 }];
}

interface Placement {
  boxes: Map<string, Candidate>;
  /** How much worse than its own best spot each unit's label ended up. */
  penalties: Map<string, number>;
  total: number;
}

function placeInOrder(
  order: readonly Unit[],
  options: ReadonlyMap<string, readonly LabelOption[]>,
): Placement {
  const placed: Rect[] = [];
  const boxes = new Map<string, Candidate>();
  const penalties = new Map<string, number>();
  let total = 0;

  for (const unit of order) {
    const list = options.get(unit.key) ?? [];
    let best: { option: LabelOption; score: number } | null = null;

    for (const option of list) {
      const crowding = placed.filter((box) => overlaps(option.candidate.box, box, LABEL_MARGIN));
      const score = option.base + crowding.length * 10;

      if (best === null || score < best.score) best = { option, score };
    }

    if (best === null) continue;

    const ideal = Math.min(...list.map((option) => option.base));

    placed.push(best.option.candidate.box);
    boxes.set(unit.key, best.option.candidate);
    penalties.set(unit.key, best.score - ideal);
    total += best.score;
  }

  return { boxes, penalties, total };
}

/** Bundles first, then short routes: they have the fewest places to put a label. */
function labelOrder(units: readonly Unit[]): Unit[] {
  return [...units].sort(
    (a, b) =>
      b.members.length - a.members.length ||
      pathLength(a.points) - pathLength(b.points) ||
      a.key.localeCompare(b.key),
  );
}

/** A label that lost its good spot to an earlier one is tried first, a few times. */
const LABEL_REORDER_ATTEMPTS = 8;

const LABEL_SETTLED = 0.25;

/**
 * Places every label box of a pass without fixed edges (the main path; see
 * `settleLabels` for a later pass). Bundles and short routes go first; then any unit
 * whose label was pushed off its own line (beside it, across another line, onto
 * another label) is moved to the front and the placement retried, keeping the
 * retry only when the total cost drops.
 */
function placeLabels(
  units: readonly Unit[],
  rects: ReadonlyMap<string, Rect>,
): Map<string, Candidate> {
  const options = new Map(units.map((unit) => [unit.key, labelOptions(unit, units, rects)]));

  let order = labelOrder(units);
  let result = placeInOrder(order, options);
  const promoted = new Set<string>();

  for (let attempt = 0; attempt < LABEL_REORDER_ATTEMPTS; attempt += 1) {
    let worst: { unit: Unit; penalty: number } | null = null;

    for (const unit of order) {
      const penalty = result.penalties.get(unit.key) ?? 0;

      if (promoted.has(unit.key) || penalty <= LABEL_SETTLED) continue;

      if (worst === null || penalty > worst.penalty) worst = { unit, penalty };
    }

    if (worst === null) break;

    const first = worst.unit;

    promoted.add(first.key);

    const next = [first, ...order.filter((unit) => unit !== first)];
    const retry = placeInOrder(next, options);

    if (retry.total < result.total) {
      result = retry;
      order = next;
    }
  }

  return result.boxes;
}

/*
 * Labels of a pass that routes around fixed edges (the exception paths, drawn over
 * the main path). That drawing is crowded: return lines run in parallel tracks one
 * `LANE_GAP` apart, which is less than a pill is tall, so a pill centred on one track
 * covers its neighbours, and a pill grazing the next track reads as sitting on it.
 * These labels are therefore placed against the finished drawing rather than per
 * route: spots along every run of the label's own route (every `LABEL_SLIDE_STEP`
 * where the usual spots are all taken) are scored against every other line, the fixed
 * ones included, every state and every other label; the labels then take turns moving
 * to a strictly cheaper spot until none can improve.
 */

/** Pixels between the spots tried along each run. */
const LABEL_SLIDE_STEP = 8;

/** Length of the stretch of a run whose spots share one neighbourhood lookup. */
const LABEL_SLIDE_CHUNK = 96;

/** How far inside a pill's end its own line must pass when the pill slides sideways. */
const PILL_END_KEEP = 16;

/** Room a label wants between its border and any line it does not belong to. */
const LABEL_CLEARANCE = 4;

/** Cost of a label covering a line of its own pass. */
const LINE_UNDER_LABEL = 10;

/** Cost of a label covering a fixed (main-path) line, which must stay legible. */
const FIXED_LINE_UNDER_LABEL = 16;

/** Cost of a line grazing a label without crossing it, such as the next parallel track. */
const LINE_GRAZING_LABEL = 1;

/** Cost of a line under only a bundle's widest collapsed pill (see `widestPill`). */
const LINE_UNDER_WIDEST = 3;

/** Cost of a label touching another label of either pass. */
const LABEL_ON_LABEL = 50;

/** Cost of a label touching a state. */
const NODE_UNDER_LABEL = 100;

/** Below this, a spot touches nothing that cannot move. */
const LABEL_CLEAN = 1e-9;

/** Upper bound on relaxation rounds; each round lets every label move once. */
const LABEL_RELAX_ROUNDS = 6;

/** A line labels should keep clear of, and what covering it costs. */
interface LabelHazard {
  a: Point;
  b: Point;
  /** The unit whose route this is, or null for a fixed route. */
  owner: string | null;
  cost: number;
}

/** What lies near a stretch of route: everything a label placed there could touch. */
interface Neighbourhood {
  rects: readonly Rect[];
  labels: readonly Rect[];
  lines: readonly LabelHazard[];
}

/** The part of `near` that lies within `area`. */
function within(near: Neighbourhood, area: Rect): Neighbourhood {
  const inside = (box: Rect) => overlaps(box, area, 0);

  return {
    rects: near.rects.filter(inside),
    labels: near.labels.filter(inside),
    lines: near.lines.filter(
      (line) =>
        Math.max(line.a.x, line.b.x) >= area.x &&
        Math.min(line.a.x, line.b.x) <= area.x + area.width &&
        Math.max(line.a.y, line.b.y) >= area.y &&
        Math.min(line.a.y, line.b.y) <= area.y + area.height,
    ),
  };
}

/** The box spanning two points, grown by `by` on every side. */
function around(a: Point, b: Point, by: number): Rect {
  return grow(
    {
      x: Math.min(a.x, b.x),
      y: Math.min(a.y, b.y),
      width: Math.abs(a.x - b.x),
      height: Math.abs(a.y - b.y),
    },
    by,
  );
}

function boundsOf(boxes: readonly Rect[]): Rect {
  const left = Math.min(...boxes.map((box) => box.x));
  const top = Math.min(...boxes.map((box) => box.y));
  const right = Math.max(...boxes.map((box) => box.x + box.width));
  const bottom = Math.max(...boxes.map((box) => box.y + box.height));

  return { x: left, y: top, width: right - left, height: bottom - top };
}

function grow(box: Rect, by: number): Rect {
  return { x: box.x - by, y: box.y - by, width: box.width + 2 * by, height: box.height + 2 * by };
}

/**
 * The pills a label box holds: one pill fills it, while a bundle's stack draws each
 * member's pill on its own row, centred, when expanded and one pill with "+N" across
 * its middle when collapsed (`widths` are the members' pill widths). The box's corners
 * hold nothing, so lines are scored against these pills; states and other labels are
 * still kept off the whole box. A collapsed bundle shows its first member, as it does
 * until a run takes another member, whose wider pill may then reach further.
 */
function pillsOf(box: Rect, widths: readonly number[]): Rect[] {
  const [first] = widths;

  if (first === undefined || widths.length < 2) return [box];

  const cx = box.x + box.width / 2;
  const collapsed = Math.min(LABEL_MAX_WIDTH, first + BUNDLE_COUNT_WIDTH);

  return [
    ...widths.map((width, index) => ({
      x: cx - width / 2,
      y: box.y + index * LABEL_PITCH,
      width,
      height: LABEL_HEIGHT,
    })),
    {
      x: cx - collapsed / 2,
      y: box.y + box.height / 2 - LABEL_HEIGHT / 2,
      width: collapsed,
      height: LABEL_HEIGHT,
    },
  ];
}

/**
 * The collapsed pill of a bundle whose run last took its widest member, which then
 * shows in place of the first one; null when that pill is no wider than `pillsOf`'s.
 */
function widestPill(box: Rect, widths: readonly number[]): Rect | null {
  const [first] = widths;
  const widest = Math.max(...widths);

  if (first === undefined || widths.length < 2 || widest <= first) return null;

  const width = Math.min(LABEL_MAX_WIDTH, widest + BUNDLE_COUNT_WIDTH);

  return {
    x: box.x + box.width / 2 - width / 2,
    y: box.y + box.height / 2 - LABEL_HEIGHT / 2,
    width,
    height: LABEL_HEIGHT,
  };
}

/** True when the segment from `a` to `b` runs under one of `pills`. */
function crossesPills(a: Point, b: Point, pills: readonly Rect[]): boolean {
  return pills.some((pill) => crossesBox(a, b, pill));
}

/**
 * What a label box costs against everything that cannot move: states and fixed labels
 * under the box, and lines under or grazing the pills it draws, from its members' pill
 * `widths` (`pillsOf`). A line under only the rarer `widestPill` costs less: that pill
 * shows only after a run. The pills are worked out only once a line comes near.
 */
function settledCost(box: Rect, near: Neighbourhood, widths: readonly number[]): number {
  let cost = 0;

  for (const rect of near.rects) if (overlaps(box, rect, LABEL_MARGIN)) cost += NODE_UNDER_LABEL;

  for (const label of near.labels) if (overlaps(box, label, LABEL_MARGIN)) cost += LABEL_ON_LABEL;

  const halo = grow(box, LABEL_CLEARANCE);
  let pills: Rect[] | null = null;
  let widest: Rect | null = null;
  let halos: Rect[] = [];

  for (const line of near.lines) {
    if (!crossesBox(line.a, line.b, halo)) continue;

    if (pills === null) {
      pills = pillsOf(box, widths);
      widest = widestPill(box, widths);
      halos = pills.length === 1 ? [halo] : pills.map((pill) => grow(pill, LABEL_CLEARANCE));
    }

    if (crossesPills(line.a, line.b, pills)) cost += line.cost;
    else if (widest !== null && crossesBox(line.a, line.b, widest)) cost += LINE_UNDER_WIDEST;
    else if (crossesPills(line.a, line.b, halos)) cost += LINE_GRAZING_LABEL;
  }

  return cost;
}

/**
 * Label spots along one run from `a` to `b`, keeping `keepStart` and `keepEnd` clear at
 * its ends: at the `labelCandidates` fractions, or with `dense` every `LABEL_SLIDE_STEP`
 * instead. Each spot is tried on the line; where that touches something, also slid
 * sideways over a vertical line (a pill there is wide, and its own line may pass
 * behind it off-centre) and just beside the line on either side. As in
 * `labelCandidates`, the middle of a long horizontal run costs least; beside a
 * horizontal run a taller bundle stack costs more, as its collapsed pill would sit
 * further from the line it names. Lines are priced against the pills the label
 * draws (from the members' pill `widths`), not its whole box.
 */
function slideOptions(
  a: Point,
  b: Point,
  keepStart: number,
  keepEnd: number,
  width: number,
  height: number,
  near: Neighbourhood,
  dense: boolean,
  widths: readonly number[],
): LabelOption[] {
  const horizontal = a.y === b.y;
  const length = Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
  const along = horizontal ? width : height;
  const usable = length - along - keepStart - keepEnd;

  if (usable < 0) return [];

  const dx = Math.sign(b.x - a.x);
  const dy = Math.sign(b.y - a.y);
  const stacked = horizontal ? (height - LABEL_HEIGHT) / 100 : 0;
  const reach = Math.max(width, height) + LABEL_MARGIN + LABEL_CLEARANCE + 4;
  const result: LabelOption[] = [];

  // A long run meets many lines; each stretch of it only checks the ones near it. The
  // offsets ascend, so each stretch is looked up once.
  let chunk = { from: Number.NEGATIVE_INFINITY, near };

  const add = (x: number, y: number, cost: number): number => {
    const box = { x, y, width, height };
    const settled = settledCost(box, chunk.near, widths);

    result.push({ candidate: { box, horizontal, cost }, base: settled + cost });

    return settled;
  };

  const offsets: number[] = [];

  if (dense) {
    for (let offset = 0; offset < usable; offset += LABEL_SLIDE_STEP) offsets.push(offset);

    offsets.push(usable);
  } else offsets.push(...FRACTIONS.map((fraction) => fraction * usable).sort((p, q) => p - q));

  const lengthBonus = -Math.min(length, 400) / 4000;

  for (const offset of offsets) {
    const distance = keepStart + along / 2 + offset;
    const cx = a.x + dx * distance;
    const cy = a.y + dy * distance;

    if (offset >= chunk.from + LABEL_SLIDE_CHUNK) {
      const to = Math.min(usable, offset + LABEL_SLIDE_CHUNK) - offset;

      chunk = {
        from: offset,
        near: within(near, around({ x: cx, y: cy }, { x: cx + dx * to, y: cy + dy * to }, reach)),
      };
    }

    const centring = (Math.abs(offset - usable / 2) / Math.max(usable, 1)) * 0.2;
    const cost = (horizontal ? 0 : 0.3) + lengthBonus + centring;

    if (add(cx - width / 2, cy - height / 2, cost) === 0) continue;

    if (horizontal) {
      add(cx - width / 2, cy - height - LABEL_MARGIN, cost + 0.6 + stacked);
      add(cx - width / 2, cy + LABEL_MARGIN, cost + 0.6 + stacked);

      continue;
    }

    for (const side of [-1, 1]) {
      add(cx - width / 2 + (side * width) / 4, cy - height / 2, cost + 0.2);

      if (width / 2 - PILL_END_KEEP > width / 4)
        add(cx - width / 2 + side * (width / 2 - PILL_END_KEEP), cy - height / 2, cost + 0.35);
    }

    add(cx + LABEL_MARGIN + 2, cy - height / 2, cost + 0.6);
    add(cx - width - LABEL_MARGIN - 2, cy - height / 2, cost + 0.6);
  }

  return result;
}

/** The spots a unit's label may take, cheapest first; `dense` when the fine search ran. */
interface SpotList {
  options: LabelOption[];
  dense: boolean;
}

/**
 * The spots a unit's label could take, priced against what cannot move. The usual
 * spots come first; the fine search along every run is added with `dense`, or when
 * none of the usual spots is clean.
 */
function settledOptions(
  unit: Unit,
  rects: readonly Rect[],
  fixedLabels: readonly Rect[],
  hazards: readonly LabelHazard[],
  dense: boolean,
): SpotList {
  const { width, height } = stackSize(unit.members);
  const labelAt = unit.members[0]?.labelAt ?? null;

  if (labelAt !== null)
    return {
      options: [{ candidate: manualLabel(unit.points, labelAt, width, height), base: 0 }],
      dense: true,
    };

  const segments = segmentsOf(unit.points);
  const widths = unit.members.map(memberWidth);

  const everything: Neighbourhood = {
    rects,
    labels: fixedLabels,
    lines: hazards.filter((line) => line.owner !== unit.key),
  };

  // Each run only meets what lies within a label's reach of it.
  const reach = Math.max(width, height) + LABEL_MARGIN + LABEL_CLEARANCE + 4;

  const runs = segments.map(([a, b], index) => ({
    a,
    b,
    keepStart: index === 0 ? END_KEEP : CORNER_KEEP,
    keepEnd: index === segments.length - 1 ? END_KEEP : CORNER_KEEP,
    near: within(everything, around(a, b, reach)),
  }));

  const onRuns = (everyStep: boolean): LabelOption[] =>
    runs.flatMap((run) =>
      slideOptions(
        run.a,
        run.b,
        run.keepStart,
        run.keepEnd,
        width,
        height,
        run.near,
        everyStep,
        widths,
      ),
    );

  const options = onRuns(false);

  // Spots that are not on one run: across a short jog, and beside a self-loop.
  const standard = jogCandidates(unit.points, width, height);

  if (unit.from === unit.to) standard.push(loopLabelCandidate(unit.points, width, height));

  if (standard.length > 0) {
    const near = within(
      everything,
      grow(boundsOf(standard.map((candidate) => candidate.box)), LABEL_CLEARANCE + 1),
    );

    for (const candidate of standard)
      options.push({
        candidate,
        base: settledCost(candidate.box, near, widths) + candidate.cost,
      });
  }

  // Search every few pixels only for a label with no clean spot among the usual ones.
  const fine = dense || !options.some((option) => settledPart(option) < LABEL_CLEAN);

  if (fine) options.push(...onRuns(true));

  if (options.length === 0)
    return {
      options: [{ candidate: manualLabel(unit.points, 0.5, width, height), base: 0 }],
      dense: true,
    };

  return { options: options.sort((p, q) => p.base - q.base), dense: fine };
}

/** What an option costs for what it touches, without its preference for the spot. */
function settledPart(option: LabelOption): number {
  return option.base - option.candidate.cost;
}

/** How many blocked spots a label tries to clear by moving other lines aside. */
const ROOM_TRIES = 24;

/** The other lines a spot's box covers, as the runs that would have to move. */
interface Blocker {
  unit: Unit;
  index: number;
  vertical: boolean;
  /** Where the run sits across its direction: x for a vertical run, y for a horizontal one. */
  at: number;
}

/**
 * The runs of other exception routes under a label's `pills`, or null when something
 * that cannot move is: a fixed line, a route's first or last run (a port), or a manual
 * route or a self-loop.
 */
function blockersOf(
  pills: readonly Rect[],
  unit: Unit,
  units: readonly Unit[],
  pinned: readonly Segment[],
): Blocker[] | null {
  for (const segment of pinned)
    if (pills.some((pill) => segmentCrossesRect(segment, pill))) return null;

  const result: Blocker[] = [];

  for (const other of units) {
    if (other === unit) continue;

    const last = other.points.length - 2;

    for (let index = 0; index <= last; index += 1) {
      const a = other.points[index];
      const b = other.points[index + 1];

      if (a === undefined || b === undefined || !crossesPills(a, b, pills)) continue;

      if (other.manual || other.from === other.to || index === 0 || index === last) return null;

      const vertical = a.x === b.x;

      result.push({ unit: other, index, vertical, at: vertical ? a.x : a.y });
    }
  }

  return result;
}

function segmentCrossesRect(segment: Segment, box: Rect): boolean {
  return segment.horizontal
    ? segment.at > box.y &&
        segment.at < box.y + box.height &&
        segment.high > box.x &&
        segment.low < box.x + box.width
    : segment.at > box.x &&
        segment.at < box.x + box.width &&
        segment.high > box.y &&
        segment.low < box.y + box.height;
}

/**
 * Clears a spot for `unit`'s label that only inner runs of other exception routes
 * block. Each blocking run moves sideways out of the spot, towards the nearer of its
 * two sides, to just past the spot's clearance; runs moving the same way keep their
 * order a lane apart. Where moving whole runs does not fit, each blocking run steps
 * around the spot instead (`detourRun`), the same way. A move only stands when every
 * moved route still reads cleanly (`movedRunFits`), runs under no label and keeps its
 * own label beside it. Spots are tried cheapest first, at most `ROOM_TRIES` of them.
 * Returns the spot and the moved routes, or null.
 */
function makeRoom(
  unit: Unit,
  options: readonly LabelOption[],
  units: readonly Unit[],
  pinned: readonly Segment[],
  rects: ReadonlyMap<string, Rect>,
  labels: ReadonlyMap<string, Rect>,
): { option: LabelOption; moves: Map<Unit, Point[]> } | null {
  const states = [...rects.values()];
  const others = [...labels].flatMap(([key, box]) => (key === unit.key ? [] : [box]));
  const routes = new Map(units.map((other) => [other, toSegments(other.points)]));
  const room: Room = { unit, units, routes, pinned, rects, labels };
  let tries = 0;

  for (const option of options) {
    const box = option.candidate.box;

    if (
      states.some((rect) => overlaps(box, rect, LABEL_MARGIN)) ||
      others.some((label) => overlaps(box, label, LABEL_MARGIN))
    )
      continue;

    const blockers = blockersOf(pillsOf(box, unit.members.map(memberWidth)), unit, units, pinned);

    if (blockers === null || blockers.length === 0) continue;

    tries += 1;

    if (tries > ROOM_TRIES) break;

    const moves = clearRuns(box, blockers, room) ?? detourRuns(box, blockers, room);

    if (moves !== null) return { option, moves };
  }

  return null;
}

/** What `makeRoom` works with: the unit whose label needs the room, and the drawing. */
interface Room {
  unit: Unit;
  units: readonly Unit[];
  /** Each unit's segments before any move. */
  routes: ReadonlyMap<Unit, readonly Segment[]>;
  pinned: readonly Segment[];
  rects: ReadonlyMap<string, Rect>;
  labels: ReadonlyMap<string, Rect>;
}

/** Segments `from` up to `to` of a unit's route changed by a move. */
interface RunChange {
  unit: Unit;
  from: number;
  to: number;
}

/** The blocking runs on either side of `box`'s middle, each nearest the middle first. */
function bySide(box: Rect, blockers: readonly Blocker[], vertical: boolean) {
  const low = vertical ? box.x : box.y;
  const high = low + (vertical ? box.width : box.height);
  const runs = blockers.filter((blocker) => blocker.vertical === vertical);

  return {
    low,
    high,
    down: runs.filter((run) => run.at < (low + high) / 2).sort((p, q) => q.at - p.at),
    up: runs.filter((run) => run.at >= (low + high) / 2).sort((p, q) => p.at - q.at),
  };
}

/** The routes with `blockers` moved out of `box`, or null when a move does not fit. */
function clearRuns(box: Rect, blockers: readonly Blocker[], room: Room): Map<Unit, Point[]> | null {
  const moves = new Map<Unit, Point[]>();
  const changes: RunChange[] = [];

  for (const vertical of [true, false]) {
    const { low, high, down, up } = bySide(box, blockers, vertical);

    const place = (list: readonly Blocker[], start: number, step: number) =>
      list.forEach((run, position) => {
        const delta = start + position * step - run.at;
        const points = moves.get(run.unit) ?? run.unit.points;

        moves.set(run.unit, moveRun(points, run.index, vertical, delta));
        changes.push({ unit: run.unit, from: run.index - 1, to: run.index + 2 });
      });

    place(down, Math.floor(low - LABEL_CLEARANCE), -LANE_GAP);
    place(up, Math.ceil(high + LABEL_CLEARANCE), LANE_GAP);
  }

  return changesFit(box, moves, changes, room) ? moves : null;
}

/**
 * The routes with each of `blockers` stepping around `box` (`detourRun`) rather than
 * running through it, towards the nearer side, a lane apart where several step the
 * same way; null when a route has more than one blocking run or a step does not fit.
 */
function detourRuns(
  box: Rect,
  blockers: readonly Blocker[],
  room: Room,
): Map<Unit, Point[]> | null {
  if (new Set(blockers.map((blocker) => blocker.unit)).size < blockers.length) return null;

  const moves = new Map<Unit, Point[]>();
  const changes: RunChange[] = [];

  for (const vertical of [true, false]) {
    const { down, up } = bySide(box, blockers, vertical);

    for (const [list, side] of [
      [down, -1],
      [up, 1],
    ] as const)
      for (const [position, run] of list.entries()) {
        const points = detourRun(run.unit.points, run.index, box, side, position * LANE_GAP);

        if (points === null) return null;

        moves.set(run.unit, points);
        changes.push({ unit: run.unit, from: run.index, to: run.index + 5 });
      }
  }

  return changesFit(box, moves, changes, room) ? moves : null;
}

/**
 * True when every changed route still reads cleanly (`movedRunFits`) against the
 * others as moved, its changed segments run under no label (the pills of `box`, the
 * spot being cleared, included) and it still passes beside its own label.
 */
function changesFit(
  box: Rect,
  moves: ReadonlyMap<Unit, Point[]>,
  changes: readonly RunChange[],
  room: Room,
): boolean {
  const boxes = [
    ...pillsOf(box, room.unit.members.map(memberWidth)),
    ...[...room.labels].flatMap(([key, label]) => (key === room.unit.key ? [] : [label])),
  ];

  for (const change of changes) {
    const points = moves.get(change.unit) ?? change.unit.points;
    const own = room.labels.get(change.unit.key);

    const segments = [
      ...room.pinned,
      ...room.units.flatMap((other) => {
        if (other === change.unit) return [];

        const route = moves.get(other);

        return route === undefined ? (room.routes.get(other) ?? []) : toSegments(route);
      }),
    ];

    const fits = movedRunFits(
      points,
      change.from,
      change.to,
      ownRects(change.unit, room.rects),
      obstaclesFor(change.unit, room.rects),
      segments,
    );

    const changed = segmentsOf(points).slice(Math.max(0, change.from), change.to);

    if (
      !fits ||
      changed.some(([a, b]) => boxes.some((label) => label !== own && crossesBox(a, b, label))) ||
      (own !== undefined &&
        !segmentsOf(points).some(([a, b]) =>
          crossesBox(a, b, grow(own, LABEL_MARGIN + LABEL_CLEARANCE)),
        ))
    )
      return false;
  }

  return true;
}

/**
 * Places the labels of a pass with fixed edges. Each label first takes its cheapest
 * spot given the labels placed before it; then, round by round, each label moves to
 * the spot that is cheapest given all the others, but only when that is strictly
 * cheaper. Every move lowers the total, so this settles; the round cap bounds it.
 */
function settleLabels(
  units: readonly Unit[],
  rects: ReadonlyMap<string, Rect>,
  pinnedPaths: readonly (readonly Point[])[],
  fixedLabels: readonly Rect[],
): Map<string, Candidate> {
  const hazards: LabelHazard[] = [
    ...pinnedPaths.flatMap((points) =>
      segmentsOf(points).map(([a, b]) => ({
        a,
        b,
        owner: null,
        cost: FIXED_LINE_UNDER_LABEL,
      })),
    ),
    ...units.flatMap((unit) =>
      segmentsOf(unit.points).map(([a, b]) => ({ a, b, owner: unit.key, cost: LINE_UNDER_LABEL })),
    ),
  ];

  const states = [...rects.values()];
  const order = labelOrder(units);

  const spots = new Map(
    order.map((unit) => [unit.key, settledOptions(unit, states, fixedLabels, hazards, false)]),
  );

  const chosen = new Map<string, LabelOption>();

  /** The cheapest option for a unit given the other labels, unless none beats `limit`. */
  const cheapest = (unit: Unit, limit: number): LabelOption | null => {
    const others = order.flatMap((other) => {
      const option = other === unit ? undefined : chosen.get(other.key);

      return option === undefined ? [] : [option.candidate.box];
    });

    let best: { option: LabelOption; score: number } | null = null;

    for (const option of spots.get(unit.key)?.options ?? []) {
      // Options are sorted by base cost and other labels only add to it.
      if (option.base >= (best?.score ?? limit)) break;

      let score = option.base;

      for (const box of others)
        if (overlaps(option.candidate.box, box, LABEL_MARGIN)) score += LABEL_ON_LABEL;

      if (score < (best?.score ?? limit)) best = { option, score };
    }

    return best?.option ?? null;
  };

  const scoreOf = (unit: Unit, option: LabelOption): number => {
    let score = option.base;

    for (const other of order) {
      const placed = other === unit ? undefined : chosen.get(other.key);

      if (
        placed !== undefined &&
        overlaps(option.candidate.box, placed.candidate.box, LABEL_MARGIN)
      )
        score += LABEL_ON_LABEL;
    }

    return score;
  };

  const relax = (): void => {
    for (let round = 0; round < LABEL_RELAX_ROUNDS; round += 1) {
      let moved = false;

      for (const unit of order) {
        const current = chosen.get(unit.key);

        if (current === undefined) continue;

        const better = cheapest(unit, scoreOf(unit, current) - LABEL_CLEAN);

        if (better === null || better === current) continue;

        chosen.set(unit.key, better);
        moved = true;
      }

      if (!moved) break;
    }
  };

  for (const unit of order) {
    const option = cheapest(unit, Number.POSITIVE_INFINITY);

    if (option !== null) chosen.set(unit.key, option);
  }

  relax();

  // A label that still touches something, a line, a state or another label, gets the
  // fine search too, and the labels settle again.
  const crowded = order.filter((unit) => {
    const current = chosen.get(unit.key);

    return (
      current !== undefined &&
      spots.get(unit.key)?.dense === false &&
      scoreOf(unit, current) - current.candidate.cost >= LABEL_CLEAN
    );
  });

  for (const unit of crowded)
    spots.set(unit.key, settledOptions(unit, states, fixedLabels, hazards, true));

  if (crowded.length > 0) relax();

  // A label still covering another line may get a clean spot by moving the lines
  // that block it aside (see `makeRoom`).
  const pinned = pinnedPaths.flatMap((points) => toSegments(points));

  for (const unit of order) {
    const current = chosen.get(unit.key);

    if (current === undefined || !coversLine(current.candidate.box, unit, units, pinned)) continue;

    const labels = new Map<string, Rect>(
      [...chosen].map(([key, option]) => [key, option.candidate.box]),
    );

    fixedLabels.forEach((box, index) => labels.set(`fixed:${index}`, box));

    const room = makeRoom(unit, spots.get(unit.key)?.options ?? [], units, pinned, rects, labels);

    if (room === null) continue;

    for (const [moved, points] of room.moves) moved.points = points;

    chosen.set(unit.key, room.option);
  }

  return new Map([...chosen].map(([key, option]) => [key, option.candidate]));
}

/** True when a line other than `unit`'s own runs under one of the pills in `box`. */
function coversLine(
  box: Rect,
  unit: Unit,
  units: readonly Unit[],
  pinned: readonly Segment[],
): boolean {
  const pills = pillsOf(box, unit.members.map(memberWidth));

  return (
    pinned.some((segment) => pills.some((pill) => segmentCrossesRect(segment, pill))) ||
    units.some(
      (other) =>
        other !== unit && segmentsOf(other.points).some(([a, b]) => crossesPills(a, b, pills)),
    )
  );
}

/**
 * A pill on an arch between two states can span the whole gap. Extend the arch
 * along one of its states so the pill leaves room for later routes through the gap.
 */
function openLanesBesideWideLabels(units: readonly Unit[], rects: ReadonlyMap<string, Rect>): void {
  for (const unit of units) {
    const [start, a, b, end] = unit.points;
    const own = ownRects(unit, rects);

    if (
      unit.manual ||
      unit.points.length !== 4 ||
      start === undefined ||
      a === undefined ||
      b === undefined ||
      end === undefined ||
      start.y !== end.y ||
      a.y !== b.y ||
      own.length !== 2
    )
      continue;

    const [left, right] = own.sort((p, q) => p.x - q.x);

    if (left === undefined || right === undefined) continue;

    const gap = right.x - (left.x + left.width);
    const { width } = stackSize(unit.members);

    // Reserve this adjustment for pills that overhang the gap by at least half a lane
    // on each side and can sit on the horizontal run.
    if (gap <= 0 || width < gap + LANE_GAP || width + 2 * CORNER_KEEP > Math.abs(a.x - b.x))
      continue;

    const mid = (a.x + b.x) / 2;
    const laneRoom = Math.min(gap, 3 * LANE_GAP + 2 * LABEL_CLEARANCE);
    const leftMid = right.x - laneRoom - width / 2;
    const rightMid = left.x + left.width + laneRoom + width / 2;
    const fromLeft = start.x < end.x;
    const others = units.flatMap((other) => (other === unit ? [] : toSegments(other.points)));
    const ports = portsInUse(units, rects);

    const candidates = [
      { moveStart: fromLeft, delta: 2 * (leftMid - mid) },
      { moveStart: !fromLeft, delta: 2 * (rightMid - mid) },
    ].sort((p, q) => Math.abs(p.delta) - Math.abs(q.delta));

    for (const { moveStart, delta } of candidates) {
      const before = moveStart ? start : end;
      const after = { x: before.x + delta, y: before.y };
      const node = moveStart ? unit.from : unit.to;

      if (!portStaysClear(unit, node, before, after, rects, ports)) continue;

      const moved = moveRun(unit.points, moveStart ? 0 : 2, true, delta);

      if (!movedRunFits(moved, 0, 3, own, obstaclesFor(unit, rects), others)) continue;

      unit.points = moved;
      break;
    }
  }
}

export function routeEdges(
  edges: readonly EdgeInput[],
  rects: ReadonlyMap<string, Rect>,
  options: RouteOptions = {},
): RoutedEdge[] {
  const fixed = options.fixed ?? [];

  // A pass around fixed edges still pays for routing around the whole graph.
  // Skip scoring when there is only one route to choose from.
  if (options.fast === true || edges.length + fixed.length > LARGE_GRAPH_EDGES)
    return routeWith(edges, rects, DEFAULT_TUNING, fixed);

  const baseline = fixed.length === 0 ? 0 : layoutScore(fixed, rects);
  let best: { routed: RoutedEdge[]; score: number; drawn: number } | null = null;

  for (const tuning of TUNINGS) {
    const routed = routeWith(edges, rects, tuning, fixed);
    const score = layoutScore([...fixed, ...routed], rects) - baseline;
    const drawn = drawnLength(routed);

    if (best === null || score < best.score || (score === best.score && drawn < best.drawn))
      best = { routed, score, drawn };

    if (score === 0) break;
  }

  return best?.routed ?? [];
}

function drawnLength(routed: readonly RoutedEdge[]): number {
  const paths = new Map(routed.map((edge) => [JSON.stringify(edge.points), edge.points]));
  let cost = 0;

  for (const points of paths.values()) {
    const segments = segmentsOf(points);

    cost += (segments.length - 1) * 40;

    for (const [a, b] of segments) cost += Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
  }

  return cost;
}

function layoutScore(routed: readonly RoutedEdge[], rects: ReadonlyMap<string, Rect>): number {
  const found = routeDiagnostics(routed, rects);

  return (
    found.pathsThroughNodes.length * 1000 +
    found.labelsOnNodes.length * 500 +
    found.labelOverlaps.length * 500 +
    found.labelsOnForeignEdges.length * 100 +
    found.coincidentRuns.length * 100 +
    found.sharedArrivals.length * 100
  );
}

/** One unit per earlier-pass bundle, so its lines can take part in lane separation. */
function fixedUnits(fixed: readonly RoutedEdge[]): Unit[] {
  const byBundle = new Map<string, Unit>();

  for (const edge of fixed)
    if (!byBundle.has(edge.bundle))
      byBundle.set(edge.bundle, {
        key: `fixed:${edge.bundle}`,
        members: [],
        from: edge.from,
        to: edge.to,
        manual: true,
        points: edge.points,
        overlapsNode: edge.overlapsNode,
      });

  return [...byBundle.values()];
}

function routeWith(
  edges: readonly EdgeInput[],
  rects: ReadonlyMap<string, Rect>,
  tuning: Tuning,
  fixed: readonly RoutedEdge[],
): RoutedEdge[] {
  const units = groupUnits(edges, rects);
  const sides = new Map<string, [Side, Side]>();
  const pinned = fixedUnits(fixed);
  const pinnedSegments = pinned.flatMap((unit) => toSegments(unit.points));

  const around: Surroundings = {
    nodes: [...rects.values()],
    fixedLabels: [...new Map(fixed.map((edge) => [edge.bundle, edge.bundleBox])).values()],
  };

  const sizes = new Map(
    units.map((unit) => [
      unit.key,
      unit.members[0]?.labelAt === null ? stackSize(unit.members) : null,
    ]),
  );

  const distance = (unit: Unit): number => {
    const source = rects.get(unit.from);
    const target = rects.get(unit.to);

    if (source === undefined || target === undefined) return 0;

    const a = center(source);
    const b = center(target);

    return Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
  };

  const straight = (unit: Unit): boolean => {
    const source = rects.get(unit.from);
    const target = rects.get(unit.to);

    if (source === undefined || target === undefined || unit.from === unit.to) return false;

    const horizontalOverlap =
      Math.min(source.x + source.width, target.x + target.width) - Math.max(source.x, target.x);

    const verticalOverlap =
      Math.min(source.y + source.height, target.y + target.height) - Math.max(source.y, target.y);

    return horizontalOverlap >= 2 * PORT_INSET || verticalOverlap >= 2 * PORT_INSET;
  };

  const sequence = [...units].sort(
    (a, b) =>
      Number(b.manual) - Number(a.manual) ||
      Number(straight(b)) - Number(straight(a)) ||
      distance(a) - distance(b) ||
      a.key.localeCompare(b.key),
  );

  const provisional: Segment[] = [...pinnedSegments];

  for (const unit of sequence) {
    if (unit.from === unit.to) continue;

    const label = sizes.get(unit.key) ?? null;
    const pair = chooseUnitSides(unit, rects, provisional, tuning, around, label);

    if (pair === null) continue;

    sides.set(unit.key, pair);

    const source = rects.get(unit.from);
    const target = rects.get(unit.to);

    if (source !== undefined && target !== undefined)
      provisional.push(
        ...toSegments(
          bestPath(
            pair[0],
            pair[1],
            aimedPoint(source, pair[0], target),
            aimedPoint(target, pair[1], source),
            source,
            target,
            obstaclesFor(unit, rects),
            provisional,
            { overlap: tuning.sideOverlap, crossing: tuning.crossing, label: tuning.labelCrossing },
            around,
            label,
          ).points,
        ),
      );
  }

  const ports = portOffsets(units, sides, rects, fixedPortOffsets(fixed, rects));
  const finished: Segment[] = [...pinnedSegments];
  const loopLanes = fixedLoopLanes(fixed);

  for (const unit of sequence) {
    if (unit.from === unit.to) {
      const rect = rects.get(unit.from);

      if (rect !== undefined) {
        const taken = loopLanes.get(unit.from) ?? NO_LOOP;

        unit.points = selfLoop(rect, taken.lane, taken.beyond);
        loopLanes.set(unit.from, {
          lane: taken.lane + 1,
          beyond:
            Math.max(...unit.points.map((point) => point.x)) +
            LABEL_MARGIN +
            2 +
            stackSize(unit.members).width,
        });
      }

      finished.push(...toSegments(unit.points));
      continue;
    }

    const pair = sides.get(unit.key);

    if (pair === undefined) continue;

    routeUnit(unit, pair, ports, rects, finished, tuning, around, sizes.get(unit.key) ?? null);
    finished.push(...toSegments(unit.points));
  }

  separateLanes(units, rects, pinned, around.fixedLabels);

  if (fixed.length === 0) openLanesBesideWideLabels(units, rects);

  if (fixed.length > 0) spreadNearLanes(units, rects, pinned, around.fixedLabels);

  dodgeFixedLabels(units, rects, pinned, around.fixedLabels);
  rerouteUnderLabels(units, rects, pinned, around.fixedLabels, tuning);

  for (const unit of units) {
    if (unit.manual || unit.from === unit.to) continue;

    const obstacles = [...rects.entries()].flatMap(([id, rect]) =>
      id === unit.from || id === unit.to ? [] : [rect],
    );

    unit.overlapsNode = pathCollides(unit.points, obstacles);
  }

  // The main pass keeps its own placement; a pass over fixed edges settles its labels
  // against the whole drawing (see `settleLabels`).
  const boxes =
    fixed.length === 0
      ? placeLabels(units, rects)
      : settleLabels(
          units,
          rects,
          pinned.map((unit) => unit.points),
          around.fixedLabels,
        );

  const routed: RoutedEdge[] = [];
  const unitOf = new Map(units.flatMap((unit) => unit.members.map((member) => [member.id, unit])));

  for (const edge of edges) {
    const unit = unitOf.get(edge.id);
    const chosen = unit === undefined ? undefined : boxes.get(unit.key);

    if (unit === undefined || chosen === undefined) continue;

    const position = unit.members.indexOf(edge);
    const width = memberWidth(edge);
    const cx = chosen.box.x + chosen.box.width / 2;
    const cy = chosen.box.y + LABEL_HEIGHT / 2 + position * LABEL_PITCH;

    routed.push({
      id: edge.id,
      from: edge.from,
      to: edge.to,
      points: unit.points,
      label: { x: cx, y: cy },
      labelBox: { x: cx - width / 2, y: cy - LABEL_HEIGHT / 2, width, height: LABEL_HEIGHT },
      labelSegmentHorizontal: chosen.horizontal,
      overlapsNode: unit.overlapsNode,
      bundleSize: unit.members.length,
      bundle: unit.key,
      bundleIndex: position,
      bundleBox: chosen.box,
    });
  }

  return routed;
}

/** Corner radius of drawn connectors; corners clamp to half the shorter adjacent run. */
export const CORNER_RADIUS = 12;

/**
 * SVG path for an orthogonal route with circular rounded corners. The geometry
 * stays orthogonal (`points` is what every collision check reads); only the
 * drawing rounds it.
 */
export function pathData(points: readonly Point[], radius = CORNER_RADIUS): string {
  const first = points[0];

  if (first === undefined) return "";

  let d = `M ${first.x} ${first.y}`;

  for (let index = 1; index < points.length; index += 1) {
    const current = points[index];
    const previous = points[index - 1];
    const next = points[index + 1];

    if (current === undefined || previous === undefined) continue;

    if (next === undefined) {
      d += ` L ${current.x} ${current.y}`;
      continue;
    }

    const inLength = Math.abs(current.x - previous.x) + Math.abs(current.y - previous.y);
    const outLength = Math.abs(next.x - current.x) + Math.abs(next.y - current.y);
    const r = Math.min(radius, inLength / 2, outLength / 2);

    const inX = Math.sign(current.x - previous.x);
    const inY = Math.sign(current.y - previous.y);
    const outX = Math.sign(next.x - current.x);
    const outY = Math.sign(next.y - current.y);
    const turn = inX * outY - inY * outX;

    if (r < 0.5 || turn === 0) {
      d += ` L ${current.x} ${current.y}`;
      continue;
    }

    const before = { x: current.x - inX * r, y: current.y - inY * r };
    const after = { x: current.x + outX * r, y: current.y + outY * r };

    d += ` L ${before.x} ${before.y} A ${r} ${r} 0 0 ${turn > 0 ? 1 : 0} ${after.x} ${after.y}`;
  }

  return d;
}

const ARROW_LENGTH = 7;

const ARROW_HALF_WIDTH = 3.5;

/**
 * The route without its last few pixels, so a line's square end never pokes out
 * beside the tip of its arrowhead.
 */
export function trimEnd(points: readonly Point[], distance = ARROW_LENGTH - 2): Point[] {
  const end = points.at(-1);
  const before = points.at(-2);

  if (end === undefined || before === undefined) return [...points];

  const length = Math.abs(end.x - before.x) + Math.abs(end.y - before.y);

  if (length <= distance) return [...points];

  return [
    ...points.slice(0, -1),
    {
      x: end.x - Math.sign(end.x - before.x) * distance,
      y: end.y - Math.sign(end.y - before.y) * distance,
    },
  ];
}

export function arrowHead(points: readonly Point[]): string {
  const end = points.at(-1);
  const before = points.at(-2);

  if (end === undefined || before === undefined) return "";

  const dx = Math.sign(end.x - before.x);
  const dy = Math.sign(end.y - before.y);
  const baseX = end.x - dx * ARROW_LENGTH;
  const baseY = end.y - dy * ARROW_LENGTH;

  return `M ${end.x} ${end.y} L ${baseX - dy * ARROW_HALF_WIDTH} ${baseY + dx * ARROW_HALF_WIDTH} L ${baseX + dy * ARROW_HALF_WIDTH} ${baseY - dx * ARROW_HALF_WIDTH} Z`;
}
