import type {
  ExperimentalProjectSidebarGroup,
  ExperimentalProjectSidebarItem,
  PluginSidebarThread,
} from "@omnyo/plugin-sdk/app";

function collectClaimedIds(
  items: readonly ExperimentalProjectSidebarItem[],
  ids: Set<string>,
): void {
  for (const item of items) {
    if (item.threadId) ids.add(item.threadId);

    for (const claimedId of item.experimental_claimedThreadIds ?? []) {
      ids.add(claimedId);
    }

    if (item.children) collectClaimedIds(item.children, ids);

    if (item.experimental_finishedChildren) {
      collectClaimedIds(item.experimental_finishedChildren, ids);
    }
  }
}

export function projectSidebarClaims(
  groups: readonly ExperimentalProjectSidebarGroup[],
  projectIds: ReadonlySet<string>,
): ReadonlyMap<string, ReadonlySet<string>> {
  const claims = new Map<string, Set<string>>();

  for (const group of groups) {
    if (!projectIds.has(group.projectId)) continue;

    const ids = claims.get(group.projectId) ?? new Set<string>();
    collectClaimedIds(group.items, ids);
    claims.set(group.projectId, ids);
  }

  return claims;
}

export function unclaimedProjectThreads<T extends Pick<PluginSidebarThread, "id" | "projectId">>(
  threads: readonly T[],
  claims: ReadonlyMap<string, ReadonlySet<string>>,
  view: "projects" | "inbox",
): readonly T[] {
  return view === "inbox"
    ? threads
    : threads.filter((thread) => !claims.get(thread.projectId)?.has(thread.id));
}

/** Returns true when a project sidebar item represents a coworker group (including live state-machines compat). */
export function isCoworkerGroupItem(
  item: ExperimentalProjectSidebarItem,
  group: Pick<ExperimentalProjectSidebarGroup, "key">,
): boolean {
  return (
    item.experimental_presentation === "coworker" ||
    item.experimental_inboxScope === "group" ||
    Boolean(group.key?.startsWith("state-machines/"))
  );
}

function filterGroupItems(
  groups: readonly ExperimentalProjectSidebarGroup[],
  keep: (item: ExperimentalProjectSidebarItem, group: ExperimentalProjectSidebarGroup) => boolean,
): ExperimentalProjectSidebarGroup[] {
  const result: ExperimentalProjectSidebarGroup[] = [];

  for (const group of groups) {
    const items = group.items.filter((item) => keep(item, group));

    if (items.length > 0) result.push({ ...group, items });
  }

  return result;
}

/**
 * Drops coworker items (state machines and other bots): they live in the Bots space,
 * not in the chat list.
 */
export function withoutCoworkerItems(
  groups: readonly ExperimentalProjectSidebarGroup[],
): ExperimentalProjectSidebarGroup[] {
  return filterGroupItems(groups, (item, group) => !isCoworkerGroupItem(item, group));
}

/** Collects all thread IDs owned or claimed by coworker items so their runs stay out of the chat list. */
export function coworkerClaims(
  groups: readonly ExperimentalProjectSidebarGroup[],
): ReadonlySet<string> {
  const claimed = new Set<string>();

  for (const group of filterGroupItems(groups, isCoworkerGroupItem)) {
    collectClaimedIds(group.items, claimed);
  }

  return claimed;
}
