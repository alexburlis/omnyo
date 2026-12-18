import { inboxSection, shelvedOnly, type InboxEntry, type InboxSnapshot } from "./inbox.ts";

export const DECISION_SECTIONS = ["need", "failed", "finished", "ready"] as const;

export function decisionGroups(snapshot: InboxSnapshot) {
  const groups: Record<(typeof DECISION_SECTIONS)[number], InboxEntry[]> = {
    need: [],
    failed: [],
    finished: [],
    ready: [],
  };

  for (const entry of snapshot.inbox) {
    const section = inboxSection(entry);

    if (section === "need" || section === "failed") groups[section].push(entry);
    else if ((section === "finished" || section === "ready") && !shelvedOnly(entry))
      groups[section].push(entry);
  }

  for (const entry of snapshot.waiting)
    if (entry.waiting?.group === "on-you") groups.need.push(entry);

  return groups;
}
