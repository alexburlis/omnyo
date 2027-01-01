import type { PluginSidebarThread } from "@omnyo/plugin-sdk/app";

export type ChatState = "need" | "failed" | "blk" | "run" | "que" | "ext" | "done" | "idle";

type SidebarWork = NonNullable<PluginSidebarThread["experimental_work"]>;

export type WorkSummary = SidebarWork;

export interface ThreadActivity {
  [key: string]: number;
}

export interface GroupThread {
  id: string;
  projectId: string;
  parentThreadId: string | null;
  lifecycleOwnerThreadId: string | null;
  sourceThreadId: string | null;
  originKind: string | null;
  displayTitle: string;
  originPluginId: string | null;
  createdAt: number;
  latestAttentionAt: number;
  lastMessageAt: PluginSidebarThread["lastMessageAt"];
  isUnread: boolean;
  isPinned: boolean;
  isHidden: boolean;
  isArchived: boolean;
  shelvedAt: number | null;
  shelfSortKey: string | null;
  groupId: string | null;
  status: string;
  runtimeStatus: string;
  host?: PluginSidebarThread["host"];
  queuedWork: string;
  indicator: string | null;
  hasPendingInteraction: boolean;
  activity: ThreadActivity;
  work: WorkSummary | null;
}

export function groupThreadOf(thread: PluginSidebarThread): GroupThread {
  const work = thread.experimental_work ?? null;

  return {
    ...thread,
    activity: { ...thread.activity },
    shelvedAt: thread.experimental_shelvedAt ?? null,
    shelfSortKey: thread.experimental_shelfSortKey ?? null,
    groupId: thread.experimental_groupId ?? null,
    work,
  };
}

export interface RowMark {
  icon: string;
  label: string;
}

const STATE_OF_WORK: Readonly<Record<WorkSummary["primary"]["label"], ChatState>> = {
  "needs-you": "need",
  failed: "failed",
  working: "run",
  blocked: "blk",
  waiting: "que",
  open: "idle",
  external: "ext",
  "ready-to-archive": "done",
};

function stateOfThread(thread: GroupThread): ChatState {
  if (thread.work !== null) return STATE_OF_WORK[thread.work.primary.label];

  return thread.status === "active" && thread.runtimeStatus !== "waiting-for-host" ? "run" : "idle";
}

export interface ChatNode {
  thread: GroupThread;
  parentId: string | null;
  continuation: boolean;
  children: ChatNode[];
  family: readonly GroupThread[];
  own: ChatState;
  state: ChatState;
  attentionAt: number;
  descendants: number;
}

export function continuationLabel(node: Pick<ChatNode, "continuation">): string | null {
  return node.continuation ? "Earlier chat" : null;
}

function isWorking(node: ChatNode): boolean {
  return node.state === "run" || hasOwnActivity(node.thread);
}

function awaitingParent(node: ChatNode): boolean {
  return (
    node.parentId !== null &&
    !node.continuation &&
    node.thread.originKind === null &&
    node.thread.work?.waits.some(
      ({ id, actor }) =>
        id.startsWith("parent-question:") && actor.kind === "thread" && actor.id === node.parentId,
    ) === true
  );
}

export function subchatStatus(node: ChatNode | undefined) {
  if (!node || node.own === "need" || node.own === "failed" || node.own === "blk") return null;

  if (awaitingParent(node)) return { kind: "parent", text: "Waiting for parent" } as const;

  let helping = 0;
  let running = 0;

  for (const child of node.children) {
    if (child.continuation || child.thread.originKind !== null || child.thread.shelvedAt !== null)
      continue;

    if (awaitingParent(child)) helping++;
    else if (child.state === "run" || hasOwnActivity(child.thread)) running++;
  }

  if (helping > 0) {
    return {
      kind: "helping",
      text: `Helping ${helping} sub-chat${helping === 1 ? "" : "s"}`,
    } as const;
  }

  if (
    running === 0 ||
    hasOwnActivity(node.thread) ||
    ["active", "starting", "stopping"].includes(node.thread.status)
  )
    return null;

  return {
    kind: "children",
    text: `Waiting on ${running} sub-chat${running === 1 ? "" : "s"}`,
  } as const;
}

export function showsUnread(node: ChatNode): boolean {
  return node.thread.isUnread && !isWorking(node);
}

export type ChatMarker = "unread" | "fast" | "ultrafast" | null;

export function chatMarker(
  thread: Pick<PluginSidebarThread, "status" | "experimental_serviceTier"> | undefined,
  working: boolean,
  unread: boolean,
): ChatMarker {
  if (unread) return "unread";

  if (!working || thread?.status !== "active") return null;
  const tier = thread.experimental_serviceTier;

  return tier === "fast" || tier === "ultrafast" ? tier : null;
}

export function isProjectRoot(node: ChatNode): boolean {
  return node.parentId === null && node.thread.lifecycleOwnerThreadId === null;
}

const ASKING_LABELS: ReadonlySet<string> = new Set(["working", "needs-you"]);

export function rootAttention(node: ChatNode) {
  const work = node.thread.work;
  const label = work?.primary.label;

  const optional = label !== "failed" && label !== "needs-you" ? work?.optionalInput[0] : undefined;

  const root = isProjectRoot(node);

  const running = root && isWorking(node);

  const asking =
    running &&
    label !== undefined &&
    ASKING_LABELS.has(label) &&
    Boolean(
      work?.requiredInput.some((input) => !input.textOnly) ||
      work?.optionalInput.some((input) => !input.textOnly),
    );

  return {
    state: !root ? "idle" : asking ? "need" : node.state,
    unread: root && showsUnread(node),
    running,
    asking,
    reason: optional?.label ?? work?.primary.reason.text ?? null,
  } satisfies {
    state: ChatState;
    unread: boolean;
    running: boolean;
    asking: boolean;
    reason: string | null;
  };
}

export function isStopping(thread: Pick<GroupThread, "status">, state: ChatState): boolean {
  return state === "run" && thread.status === "stopping";
}

export function queuedOnly(thread: Pick<GroupThread, "work">): boolean {
  const activity = thread.work?.activity ?? [];

  return activity.length > 0 && activity.every((item) => item.phase === "queued");
}

export function hasOwnActivity(thread: Pick<GroupThread, "work">): boolean {
  return (thread.work?.activity.length ?? 0) > 0;
}

export function threadActivityAt(
  thread: Pick<GroupThread, "createdAt" | "lastMessageAt" | "latestAttentionAt">,
): number {
  return Math.max(thread.createdAt, thread.lastMessageAt ?? 0, thread.latestAttentionAt);
}

function newestCreatedFirst(a: ChatNode, b: ChatNode): number {
  return b.thread.createdAt - a.thread.createdAt || a.thread.id.localeCompare(b.thread.id);
}

export function newestFirst(a: ChatNode, b: ChatNode): number {
  return threadActivityAt(b.thread) - threadActivityAt(a.thread) || newestCreatedFirst(a, b);
}

/**
 * Live child subchats always appear before historical earlier chats, with each
 * group ordered newest first so recent work and latest predecessors come first.
 */
export function childOrder(a: ChatNode, b: ChatNode): number {
  const live = (node: ChatNode) =>
    !node.continuation && (node.state === "run" || node.state === "need");

  return (
    Number(a.continuation) - Number(b.continuation) ||
    Number(live(b)) - Number(live(a)) ||
    newestFirst(a, b)
  );
}

export interface ChatTree {
  roots: ChatNode[];
  shelf: ChatNode[];
  nodes: Map<string, ChatNode>;
}

function isNewerThread(candidate: GroupThread, current: GroupThread): boolean {
  return (
    candidate.createdAt > current.createdAt ||
    (candidate.createdAt === current.createdAt && candidate.id.localeCompare(current.id) > 0)
  );
}

function explicitParentOf(thread: GroupThread): string | null {
  return (
    thread.parentThreadId ?? (thread.originKind === "fork" ? thread.lifecycleOwnerThreadId : null)
  );
}

function canContinueInto(source: GroupThread, continuation: GroupThread): boolean {
  return (
    explicitParentOf(source) === null &&
    !source.isPinned &&
    source.projectId === continuation.projectId &&
    (continuation.shelvedAt === null || source.shelvedAt !== null)
  );
}

export function continuationHeads(
  threads: ReadonlyMap<string, GroupThread>,
): ReadonlyMap<string, string> {
  const newest = new Map<string, GroupThread>();

  for (const thread of threads.values()) {
    if (thread.originKind !== "handoff" || thread.sourceThreadId === null) continue;
    const source = threads.get(thread.sourceThreadId);

    if (source === undefined || !canContinueInto(source, thread)) continue;
    const current = newest.get(source.id);

    if (current === undefined || isNewerThread(thread, current)) newest.set(source.id, thread);
  }

  const heads = new Map<string, string>();

  for (const sourceId of newest.keys()) {
    const seen = new Set([sourceId]);
    let head = sourceId;
    let next = newest.get(head);

    while (next !== undefined && !seen.has(next.id)) {
      seen.add(next.id);
      head = next.id;
      next = newest.get(head);
    }

    if (head !== sourceId) heads.set(sourceId, head);
  }

  return heads;
}

function handoffPredecessorsResolver(
  allById: ReadonlyMap<string, GroupThread>,
): (headId: string) => ReadonlySet<string> {
  const cache = new Map<string, ReadonlySet<string>>();

  return (headId: string) => {
    const cached = cache.get(headId);

    if (cached !== undefined) return cached;

    const predecessors = new Set<string>();
    const seen = new Set<string>([headId]);
    let current = allById.get(headId);

    while (
      current !== undefined &&
      current.originKind === "handoff" &&
      current.sourceThreadId !== null &&
      !seen.has(current.sourceThreadId)
    ) {
      seen.add(current.sourceThreadId);
      predecessors.add(current.sourceThreadId);
      current = allById.get(current.sourceThreadId);
    }

    cache.set(headId, predecessors);

    return predecessors;
  };
}

export function buildTree(threads: readonly GroupThread[]): ChatTree {
  const nodes = new Map<string, ChatNode>();
  const allById = new Map<string, GroupThread>();
  const visible = new Map<string, GroupThread>();

  for (const thread of threads) {
    allById.set(thread.id, thread);

    if (!thread.isHidden && !thread.isArchived) visible.set(thread.id, thread);
  }

  const heads = continuationHeads(visible);
  const predecessorsOf = handoffPredecessorsResolver(allById);

  for (const thread of threads) {
    if (thread.isHidden || thread.isArchived) continue;

    const own = stateOfThread(thread);

    const explicitParentId = explicitParentOf(thread);
    const head = explicitParentId === null ? heads.get(thread.id) : undefined;
    const parent = explicitParentId === null ? undefined : visible.get(explicitParentId);

    const continuation =
      head !== undefined || (parent !== undefined && predecessorsOf(parent.id).has(thread.id));

    if (!continuation && thread.parentThreadId === null && thread.lifecycleOwnerThreadId !== null)
      continue;

    nodes.set(thread.id, {
      thread,
      parentId: explicitParentId ?? head ?? null,
      continuation,
      children: [],
      family: [thread],
      own,
      state: own,
      attentionAt: thread.latestAttentionAt,
      descendants: 0,
    });
  }

  const roots: ChatNode[] = [];
  const reachable = new Map<string, ChatNode>();

  for (const node of nodes.values()) {
    if (node.parentId === null) roots.push(node);
    else nodes.get(node.parentId)?.children.push(node);
  }

  const settle = (node: ChatNode) => {
    reachable.set(node.thread.id, node);
    node.children.sort(childOrder);

    for (const child of node.children) {
      settle(child);
      node.descendants += 1 + child.descendants;
    }

    node.family = [node.thread];
    node.state = node.own;
  };

  for (const root of roots) settle(root);

  roots.sort(newestFirst);

  const active: ChatNode[] = [];
  const shelf: ChatNode[] = [];

  for (const root of roots) {
    if (root.thread.shelvedAt === null) active.push(root);
    else shelf.push(root);
  }

  shelf.sort((a, b) => compareShelved(a.thread, b.thread));

  return { roots: active, shelf, nodes: reachable };
}

type ShelfSortable = Pick<GroupThread, "id" | "shelvedAt" | "shelfSortKey">;

function byCodepoint(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

export function compareShelved(a: ShelfSortable, b: ShelfSortable): number {
  if (a.shelfSortKey !== b.shelfSortKey) {
    if (a.shelfSortKey === null) return -1;

    if (b.shelfSortKey === null) return 1;

    return byCodepoint(a.shelfSortKey, b.shelfSortKey);
  }

  return (b.shelvedAt ?? 0) - (a.shelvedAt ?? 0) || byCodepoint(a.id, b.id);
}

export interface RootEntry {
  node: ChatNode;
}

export type ProjectSectionKey = "need" | "failed" | "run" | "pinned" | "open" | "waiting" | "shelf";

interface SectionDefinition {
  key: ProjectSectionKey;
  label: string;
  folded: boolean;
}

export const PROJECT_SECTIONS: readonly SectionDefinition[] = [
  { key: "need", label: "Needs you", folded: false },
  { key: "failed", label: "Failed", folded: false },
  { key: "run", label: "Working", folded: false },
  { key: "pinned", label: "Pinned", folded: false },
  { key: "open", label: "Chats", folded: false },
  { key: "waiting", label: "Waiting", folded: true },
];

export const SHELF_SECTION: SectionDefinition = { key: "shelf", label: "Shelf", folded: false };

const PLACEMENT_SECTION: Readonly<Record<ChatState, ProjectSectionKey>> = {
  need: "need",
  failed: "failed",
  blk: "need",
  run: "run",
  que: "waiting",
  ext: "waiting",
  done: "open",
  idle: "open",
};

const STATE_RANK: Readonly<Record<ChatState, number>> = {
  need: 0,
  failed: 1,
  blk: 2,
  run: 0,
  idle: 0,
  ext: 0,
  que: 1,
  done: 2,
};

function bySectionOrder(key: ProjectSectionKey) {
  if (key === "run") return (a: RootEntry, b: RootEntry) => newestCreatedFirst(a.node, b.node);

  return (a: RootEntry, b: RootEntry) =>
    (key === "pinned"
      ? 0
      : STATE_RANK[rootAttention(a.node).state] - STATE_RANK[rootAttention(b.node).state]) ||
    newestFirst(a.node, b.node);
}

export function projectSectionOf(entry: RootEntry): ProjectSectionKey {
  return entry.node.thread.isPinned ? "pinned" : PLACEMENT_SECTION[rootAttention(entry.node).state];
}

export interface ProjectSection extends SectionDefinition {
  entries: RootEntry[];
}

export function sectionProject(roots: readonly ChatNode[]): ProjectSection[] {
  const bySection = new Map<ProjectSectionKey, RootEntry[]>();

  for (const node of roots) {
    const entry: RootEntry = { node };
    const key = projectSectionOf(entry);
    const list = bySection.get(key);

    if (list === undefined) bySection.set(key, [entry]);
    else list.push(entry);
  }

  return PROJECT_SECTIONS.flatMap((section) => {
    const entries = bySection.get(section.key);

    if (entries === undefined) return [];
    entries.sort(bySectionOrder(section.key));

    return [{ ...section, entries }];
  });
}

export interface ProjectGroup {
  projectId: string;
  sections: ProjectSection[];
  shelf: ProjectSection | null;
}

export function projectGroup(
  projectId: string,
  roots: readonly ChatNode[],
  shelf: readonly ChatNode[],
): ProjectGroup {
  return {
    projectId,
    sections: sectionProject(roots),
    shelf:
      shelf.length === 0 ? null : { ...SHELF_SECTION, entries: shelf.map((node) => ({ node })) },
  };
}

export function groupProjects(tree: ChatTree): ProjectGroup[] {
  const projects = new Map<string, { newest: number; roots: ChatNode[]; shelf: ChatNode[] }>();

  for (const list of ["roots", "shelf"] as const) {
    for (const root of tree[list]) {
      const { projectId } = root.thread;
      const at = threadActivityAt(root.thread);
      let project = projects.get(projectId);

      if (project === undefined) {
        project = { newest: at, roots: [], shelf: [] };
        projects.set(projectId, project);
      } else project.newest = Math.max(project.newest, at);

      project[list].push(root);
    }
  }

  return [...projects]
    .sort(([a, left], [b, right]) => right.newest - left.newest || a.localeCompare(b))
    .map(([projectId, { roots, shelf }]) => projectGroup(projectId, roots, shelf));
}

export function rootsInProject(families: readonly ChatNode[], projectId: string): ChatNode[] {
  return families.filter((node) => node.thread.projectId === projectId);
}

export function countReachable(
  roots: readonly ChatNode[],
  projectId: string | null = null,
): number {
  const seen = new Set<ChatNode>();
  const stack = [...roots];

  while (stack.length > 0) {
    const node = stack.pop();

    if (node === undefined || seen.has(node)) continue;
    seen.add(node);
    stack.push(...node.children);
  }

  return projectId === null
    ? seen.size
    : [...seen].filter((node) => node.thread.projectId === projectId).length;
}

export type InboxSectionId = "blk" | "need" | "failed" | "run" | "que" | "idle" | "ext" | "done";

export interface InboxSection {
  id: InboxSectionId;
  label: string;
  roots: ChatNode[];
  folded: boolean;
}

export function inboxRoots(tree: ChatTree): ChatNode[] {
  return tree.roots;
}

const INBOX_SECTIONS: readonly { id: InboxSectionId; label: string; folded: boolean }[] = [
  { id: "run", label: "Running", folded: false },
  { id: "need", label: "Needs you", folded: false },
  { id: "failed", label: "Failed", folded: false },
  { id: "blk", label: "Blocked", folded: false },
  { id: "que", label: "Waiting", folded: false },
  { id: "idle", label: "Open", folded: true },
  { id: "ext", label: "External", folded: true },
  { id: "done", label: "Ready to archive", folded: true },
];

export function inboxSections(tree: ChatTree): InboxSection[] {
  return INBOX_SECTIONS.flatMap((section) => {
    const roots = inboxRoots(tree)
      .filter((root) => rootAttention(root).state === section.id)
      .sort(section.id === "run" ? newestCreatedFirst : newestFirst);

    return roots.length === 0 ? [] : [{ ...section, roots }];
  });
}
