export type Side = "left" | "right";

export type Placement = Side | "more" | "hidden";

export type Layout = Record<Placement, string[]>;

export const placements = ["left", "right", "more", "hidden"] as const;

export interface Tool {
  id: string;
  name: string;
  fold: boolean;
  overflow: boolean;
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

  return layout;
}

export function place(
  layout: Layout,
  id: string,
  dest: Placement,
  before?: string,
): Layout {
  if (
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

  return next;
}
