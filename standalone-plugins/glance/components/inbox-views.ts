import { useMemo } from "react";
import { experimental_useInboxSnapshot } from "@omnyo/plugin-sdk/app";

type InboxSnapshot = NonNullable<ReturnType<typeof experimental_useInboxSnapshot>["snapshot"]>;

type InboxEntry = InboxSnapshot["inbox"][number];

export interface ServerView {
  view: InboxEntry["view"];
  state: InboxEntry["state"] | "member";
  reason: InboxEntry["reason"];
  recap: InboxEntry["recap"];
  archiveReady: boolean;
  stale: boolean;
  card: NonNullable<InboxEntry["card"]>["kind"] | null;
  primary: NonNullable<InboxEntry["card"]>["primary"]["kind"] | null;
}

export function viewsFromSnapshot(snapshot: InboxSnapshot, stale = false): Map<string, ServerView> {
  const found = new Map<string, ServerView>();

  for (const entry of [
    ...snapshot.inbox,
    ...snapshot.waiting,
    ...snapshot.running,
    ...snapshot.shelf,
  ]) {
    const members = entry.runs ?? entry.incident?.members;

    if (members?.length) {
      for (const { threadId } of [entry, ...members]) {
        if (found.has(threadId)) continue;
        found.set(threadId, {
          view: entry.view,
          state: "member",
          reason: { kind: "unassessed", text: "", threadId },
          recap: null,
          archiveReady: false,
          stale,
          card: null,
          primary: null,
        });
      }

      continue;
    }

    const view: ServerView = {
      view: entry.view,
      state: entry.state,
      reason: entry.reason,
      recap: entry.recap,
      archiveReady: entry.archiveReady,
      stale,
      card: entry.card?.kind ?? null,
      primary: entry.card?.primary.kind ?? null,
    };

    found.set(entry.threadId, view);
  }

  return found;
}

export function useInboxStates(): ReadonlyMap<string, ServerView> {
  const { snapshot, stale } = experimental_useInboxSnapshot();

  return useMemo(
    () => (snapshot === null ? new Map<string, ServerView>() : viewsFromSnapshot(snapshot, stale)),
    [snapshot, stale],
  );
}
