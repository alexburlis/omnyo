import { z } from "zod";

export const PROJECT_SIDEBAR_ITEM_DRAG_TYPE = "application/x-omnyo-project-sidebar-item";

const dragPayloadSchema = z.object({
  owner: z.string(),
  id: z.string(),
});

/** Storage key shared across sidebar trees so sub-page fold state survives reloads. */
export function projectItemStorageKey(owner: string, itemId: string): string {
  return `omnyo.sidebar.projectItems.${owner}.${itemId}`;
}

export function readProjectItemCollapsed(
  owner: string,
  itemId: string,
  defaultCollapsed: boolean,
  storage: Pick<Storage, "getItem"> | undefined = globalThis.localStorage,
): boolean {
  try {
    const saved = storage?.getItem(projectItemStorageKey(owner, itemId));

    if (saved === "collapsed") return true;

    if (saved === "expanded") return false;
  } catch {
    // Ignore storage access failures in non-browser contexts.
  }

  return defaultCollapsed;
}

export function writeProjectItemCollapsed(
  owner: string,
  itemId: string,
  collapsed: boolean,
  storage: Pick<Storage, "setItem"> | undefined = globalThis.localStorage,
): void {
  try {
    storage?.setItem(projectItemStorageKey(owner, itemId), collapsed ? "collapsed" : "expanded");
  } catch {
    // Ignore storage access failures in non-browser contexts.
  }
}

export function moveSiblingItem(
  ids: readonly string[],
  itemId: string,
  direction: -1 | 1,
): string[] | null {
  const index = ids.indexOf(itemId);

  if (index === -1) return null;

  const targetIndex = index + direction;
  const swapWith = ids[targetIndex];

  if (swapWith === undefined) return null;

  const next = [...ids];
  next[index] = swapWith;
  next[targetIndex] = itemId;

  return next;
}

export function reorderSiblingBeforeTarget(
  ids: readonly string[],
  draggedId: string,
  targetId: string,
): string[] | null {
  if (draggedId === targetId || !ids.includes(draggedId) || !ids.includes(targetId)) {
    return null;
  }

  const next = ids.filter((id) => id !== draggedId);
  const insertAt = next.indexOf(targetId);

  if (insertAt === -1) return null;

  next.splice(insertAt, 0, draggedId);

  return next;
}

export function parseProjectItemDragPayload(
  raw: string,
  expectedOwner: string,
  targetId: string,
): string | null {
  try {
    const parsed = dragPayloadSchema.safeParse(JSON.parse(raw));

    if (!parsed.success || parsed.data.owner !== expectedOwner || parsed.data.id === targetId) {
      return null;
    }

    return parsed.data.id;
  } catch {
    return null;
  }
}
