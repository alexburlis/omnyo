export type Side = "left" | "right";

export type Placement = Side | "more" | "hidden";

export type Layout = Record<Placement, string[]>;

export const placements = ["left", "right", "more", "hidden"] as const;

export interface Tool {
  id: string;
  name: string;
  fold: boolean;
  overflow: boolean;
  required?: boolean;
}

export const ESSENTIAL_TOOLS: ReadonlySet<string> = new Set([
  "Add",
  "Model",
  "More",
  "Send",
]);

export const DEFAULT_OVERFLOW_TOOL_WIDTH_PX = 32;

export const OVERFLOW_UNFOLD_HYSTERESIS_PX = 8;

const FOLD_PRIORITY_BY_ID: Readonly<Record<string, number>> = {
  "Chat details": 10,
  "Session options": 20,
  Compaction: 30,
  Context: 40,
  Machine: 50,
  "Dev servers": 70,
  Terminal: 90,
  "Fast mode": 100,
  Permissions: 110,
  Voice: 120,
};

export function canAutoFold(tool: Pick<Tool, "id" | "required">): boolean {
  return !tool.required && !ESSENTIAL_TOOLS.has(tool.id);
}

export function foldPriority(tool: Pick<Tool, "id" | "fold">): number {
  const known = FOLD_PRIORITY_BY_ID[tool.id];

  if (known !== undefined) return known;

  return tool.fold ? 60 : 80;
}

export interface OverflowToolInput {
  id: string;
  fold: boolean;
  required?: boolean;
  width: number;
  side: Side;
}

export interface SelectOverflowArgs {
  availableWidth: number;
  fixedExtraWidth: number;
  gap: number;
  tools: readonly OverflowToolInput[];
  previousOverflowed: ReadonlySet<string>;
  unfoldHysteresisPx?: number;
  forceFoldAll?: boolean;
}

function computeRequiredWidth(
  visible: readonly OverflowToolInput[],
  fixedExtraWidth: number,
  gap: number,
): number {
  let width = fixedExtraWidth;
  let leftCount = 0;
  let rightCount = 0;

  for (const tool of visible) {
    if (tool.width <= 0) continue;
    width += tool.width;

    if (tool.side === "left") leftCount += 1;
    else rightCount += 1;
  }

  if (leftCount > 1) width += (leftCount - 1) * gap;

  if (rightCount > 1) width += (rightCount - 1) * gap;

  if (leftCount > 0 && rightCount > 0) width += gap;

  return width;
}

export function selectOverflowedTools({
  availableWidth,
  fixedExtraWidth,
  gap,
  tools,
  previousOverflowed,
  unfoldHysteresisPx = OVERFLOW_UNFOLD_HYSTERESIS_PX,
  forceFoldAll = false,
}: SelectOverflowArgs): Set<string> {
  if (availableWidth <= 0) return new Set();

  if (forceFoldAll) {
    return new Set(tools.filter(canAutoFold).map((tool) => tool.id));
  }

  const kept: OverflowToolInput[] = tools.filter((tool) => !canAutoFold(tool));

  const foldable = tools
    .map((tool, index) => ({ tool, index }))
    .filter(({ tool }) => canAutoFold(tool))
    .sort(
      (a, b) =>
        foldPriority(b.tool) - foldPriority(a.tool) || a.index - b.index,
    );

  let stopped = false;
  const overflowed = new Set<string>();

  for (const { tool } of foldable) {
    const wasOverflowed = previousOverflowed.has(tool.id);

    if (tool.width <= 0 && !wasOverflowed) {
      kept.push(tool);
      continue;
    }

    if (stopped) {
      overflowed.add(tool.id);
      continue;
    }

    const required = computeRequiredWidth(
      [...kept, tool],
      fixedExtraWidth,
      gap,
    );

    const fits = wasOverflowed
      ? required + unfoldHysteresisPx <= availableWidth
      : required <= availableWidth + 1;

    if (fits) {
      kept.push(tool);
    } else {
      stopped = true;
      overflowed.add(tool.id);
    }
  }

  return overflowed;
}

const leading = ["Add", "Fast mode", "Model", "Session options"];

const trailing = [
  "Machine",
  "Dev servers",
  "Chat details",
  "Compaction",
  "Terminal",
  "Permissions",
];

const end = ["Context", "Voice", "More", "Send"];

export function isFixedControl(id: string): boolean {
  return id === "Add" || id === "Send";
}

function pinEdges(layout: Layout): Layout {
  const ids = placements.flatMap((key) => layout[key]);
  const movable = (id: string) => !isFixedControl(id);

  return {
    left: [
      ...(ids.includes("Add") ? ["Add"] : []),
      ...layout.left.filter(movable),
    ],
    right: [
      ...layout.right.filter(movable),
      ...(ids.includes("Send") ? ["Send"] : []),
    ],
    more: layout.more.filter(movable),
    hidden: layout.hidden.filter(movable),
  };
}

export function validLayout(value: unknown): value is Layout {
  if (!value || typeof value !== "object") return false;
  const seen = new Set<string>();

  for (const key of placements) {
    const ids = (value as Partial<Layout>)[key];

    if (!Array.isArray(ids)) return false;

    for (const id of ids) {
      if (
        typeof id !== "string" ||
        seen.has(id) ||
        (id === "More" && (key === "hidden" || key === "more"))
      )
        return false;
      seen.add(id);
    }
  }

  return true;
}

export function defaultSide(id: string): Side {
  return leading.includes(id) ? "left" : "right";
}

function rank(id: string) {
  const order = defaultSide(id) === "left" ? leading : trailing;

  if (order.includes(id)) return order.indexOf(id);

  return end.includes(id) ? order.length + 1 + end.indexOf(id) : order.length;
}

export function arrangement(
  tools: Tool[],
  saved: Layout | null,
  legacy: string[],
  minimalist = false,
): Layout {
  const layout: Layout = saved
    ? { ...saved }
    : { left: [], right: [], more: [], hidden: [] };

  const known = new Set(placements.flatMap((key) => layout[key]));

  for (const tool of tools) {
    if (known.has(tool.id)) continue;

    const dest =
      (!saved &&
        (legacy.includes(tool.name) ||
          (minimalist &&
            ["Fast mode", "Dev servers", "Terminal", "Compaction"].includes(
              tool.id,
            )))) ||
      tool.overflow
        ? "more"
        : defaultSide(tool.id);

    const list = [...layout[dest]];
    const index = list.findIndex((id) => rank(id) > rank(tool.id));
    list.splice(index < 0 ? list.length : index, 0, tool.id);
    layout[dest] = list;
    known.add(tool.id);
  }

  return pinEdges(layout);
}

export function place(
  layout: Layout,
  id: string,
  dest: Placement,
  before?: string,
): Layout {
  if (
    isFixedControl(id) ||
    id === before ||
    (id === "More" && (dest === "more" || dest === "hidden"))
  )
    return layout;
  const next = { ...layout };

  for (const key of placements)
    next[key] = layout[key].filter((keyId) => keyId !== id);
  const list = next[dest];
  const index = before ? list.indexOf(before) : -1;
  list.splice(index < 0 ? list.length : index, 0, id);

  return pinEdges(next);
}
