import type { ThreadListEntry } from "@omnyo/domain";
import type { SidebarBootstrapResponse } from "@omnyo/server-contract";
import { railRoots, type RailRoot } from "@/components/sidebar/railAttention";
import { getThreadLifecycle } from "@/lib/thread-lifecycle";

/**
 * Team Chat has its own tab, so the Apps page leaves it out.
 */
export const NATIVE_SHELL_TAB_PANELS: ReadonlySet<string> = new Set([
  "team-chat/chat",
]);

export function catalogThreads(
  catalog: SidebarBootstrapResponse,
): ThreadListEntry[] {
  return [...catalog.projects, catalog.personalProject].flatMap(
    (project) => project.threads,
  );
}

export function catalogProjectNames(
  catalog: SidebarBootstrapResponse,
): ReadonlyMap<string, string> {
  return new Map(
    [...catalog.projects, catalog.personalProject].map((project) => [
      project.id,
      project.name,
    ]),
  );
}

export interface NativeShellChatSummary {
  needs: number;
  running: number;
}

/**
 * Counts chats the way the Chat Topics sidebar's Needs You and Running
 * sections do, so the Chats header never disagrees with the list below it:
 * every listed chat (visible, neither shelved nor archived, sub-chats
 * included) counts once, under its primary work label. A chat that needs you
 * and also has background work counts as needing you only. The sidebar rail's
 * per-root attention counts (`railAttention.ts`) define "running" more widely
 * and stay out of this summary.
 */
export function summarizeChats(
  threads: readonly ThreadListEntry[],
): NativeShellChatSummary {
  let needs = 0;
  let running = 0;

  for (const thread of threads) {
    if (thread.visibility !== "visible") continue;

    if (getThreadLifecycle(thread) !== "active") continue;
    const label = thread.work?.primary.label;

    if (label === "needs-you") needs += 1;
    else if (label === "working") running += 1;
  }

  return { needs, running };
}

export type NativeShellInboxKind = "needs" | "failed" | "unread";

export interface NativeShellInboxSection {
  kind: NativeShellInboxKind;
  title: string;
  roots: RailRoot[];
}

const INBOX_SECTION_TITLES: Record<NativeShellInboxKind, string> = {
  needs: "Needs you",
  failed: "Failed",
  unread: "Unread",
};

const INBOX_SECTION_ORDER: readonly NativeShellInboxKind[] = [
  "needs",
  "failed",
  "unread",
];

/**
 * Sorts chats the same way as the Inbox triage count: a chat that failed or
 * needs the owner is listed under that state; a running chat is left out; an
 * unread chat that is neither is listed as unread.
 */
function inboxKind(root: RailRoot): NativeShellInboxKind | null {
  if (root.state === "failed") return "failed";

  if (root.state === "needs") return "needs";

  if (root.state === "running" || root.hasRunningWork) return null;

  return root.unread ? "unread" : null;
}

export function inboxSections(
  threads: readonly ThreadListEntry[],
): NativeShellInboxSection[] {
  const byKind = new Map<NativeShellInboxKind, RailRoot[]>();

  for (const root of railRoots(threads)) {
    const kind = inboxKind(root);

    if (kind === null) continue;
    byKind.set(kind, [...(byKind.get(kind) ?? []), root]);
  }

  return INBOX_SECTION_ORDER.flatMap((kind) => {
    const roots = byKind.get(kind);

    if (roots === undefined) return [];

    return [
      {
        kind,
        title: INBOX_SECTION_TITLES[kind],
        roots: [...roots].sort(
          (left, right) =>
            right.thread.latestAttentionAt - left.thread.latestAttentionAt,
        ),
      },
    ];
  });
}
