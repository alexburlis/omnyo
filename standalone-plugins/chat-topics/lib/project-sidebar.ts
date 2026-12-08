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

/** Filters rendered project sidebar groups down to coworker items meant for top-of-Inbox grouping. */
export function inboxCoworkerGroups(
  groups: readonly ExperimentalProjectSidebarGroup[],
): ExperimentalProjectSidebarGroup[] {
  const result: ExperimentalProjectSidebarGroup[] = [];

  for (const group of groups) {
    const items = group.items.filter((item) => isCoworkerGroupItem(item, group));

    if (items.length > 0) result.push({ ...group, items });
  }

  return result;
}

/** Collects all thread IDs owned or claimed by Inbox coworker items so they stay out of loose Inbox cards. */
export function inboxCoworkerClaims(
  groups: readonly ExperimentalProjectSidebarGroup[],
): ReadonlySet<string> {
  const claimed = new Set<string>();

  for (const group of inboxCoworkerGroups(groups)) {
    collectClaimedIds(group.items, claimed);
  }

  return claimed;
}
