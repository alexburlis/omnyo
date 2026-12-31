import {
  INBOX_SECTION_KEYS,
  moveSection,
  type DropPlace,
  type InboxFoldKey,
  type InboxSectionKey,
} from "./inbox-order.ts";

export const INBOX_GROUP_KEYS = ["need", "failed", "run", "open", "waiting", "shelf"] as const;

export type InboxGroupKey = (typeof INBOX_GROUP_KEYS)[number];

export const INBOX_GROUP_LABEL: Readonly<Record<InboxGroupKey, string>> = {
  need: "Needs you",
  failed: "Failed",
  run: "Working",
  open: "Results",
  waiting: "Waiting",
  shelf: "Shelf",
};

const GROUP_OF: Readonly<Record<InboxSectionKey, InboxGroupKey>> = {
  need: "need",
  failed: "failed",
  run: "run",
  finished: "open",
  ready: "open",
  waiting: "waiting",
  shelf: "shelf",
};

export interface InboxGroup {
  key: InboxGroupKey;
  members: InboxSectionKey[];
}

export function inboxGroupOf(section: InboxSectionKey): InboxGroupKey {
  return GROUP_OF[section];
}

export function defaultInboxOrder(): InboxSectionKey[] {
  return INBOX_GROUP_KEYS.flatMap((group) =>
    INBOX_SECTION_KEYS.filter((section) => inboxGroupOf(section) === group),
  );
}

export function inboxGroups(
  order: readonly InboxSectionKey[],
  hidden: ReadonlySet<InboxSectionKey> = new Set(),
): InboxGroup[] {
  return [...new Set(order.map(inboxGroupOf))].flatMap((key) => {
    const members = order.filter(
      (section) => inboxGroupOf(section) === key && !hidden.has(section),
    );

    return members.length === 0 ? [] : [{ key, members }];
  });
}

export interface InboxMemberLayout {
  section: InboxSectionKey;
  heading: "toggle" | "label" | null;
  open: boolean;
}

export function inboxGroupLayout(
  groups: readonly InboxGroup[],
  counts: Readonly<Record<InboxSectionKey, number>>,
  isFolded: (key: InboxFoldKey) => boolean,
  runningExpanded: boolean,
) {
  return groups.map(({ key, members }) => {
    const filled = members.filter((section) => counts[section] > 0);

    return {
      key,
      open: key === "run" ? runningExpanded : !isFolded(key),
      count: filled.reduce((total, section) => total + counts[section], 0),
      sections: filled.map((section, index): InboxMemberLayout => {
        if (section === "ready") return { section, heading: "toggle", open: !isFolded(section) };

        return {
          section,
          heading: key === "waiting" || index === 0 ? null : "label",
          open: true,
        };
      }),
    };
  });
}

export function groupedOrder(order: readonly InboxSectionKey[]): InboxSectionKey[] {
  return inboxGroups(order).flatMap((group) => group.members);
}

export function moveInboxGroupOrder(
  order: readonly InboxSectionKey[],
  moved: InboxGroupKey,
  target: InboxGroupKey,
  place: DropPlace,
): InboxSectionKey[] {
  const groups = inboxGroups(order);
  const from = groups.find((group) => group.key === moved);

  if (from === undefined || moved === target) return [...order];
  const rest = groups.filter((group) => group.key !== moved);
  const at = rest.findIndex((group) => group.key === target);

  if (at < 0) return [...order];
  rest.splice(place === "before" ? at : at + 1, 0, from);

  return rest.flatMap((group) => group.members);
}

export function stepInboxGroupOrder(
  order: readonly InboxSectionKey[],
  key: InboxGroupKey,
  step: -1 | 1,
): InboxSectionKey[] {
  const groups = inboxGroups(order);
  const target = groups[groups.findIndex((group) => group.key === key) + step];

  return target === undefined
    ? [...order]
    : moveInboxGroupOrder(order, key, target.key, step < 0 ? "before" : "after");
}

export function stepInboxMemberOrder(
  order: readonly InboxSectionKey[],
  key: InboxSectionKey,
  step: -1 | 1,
): InboxSectionKey[] {
  const members = inboxGroups(order).find((group) => group.key === GROUP_OF[key])?.members ?? [];
  const target = members[members.indexOf(key) + step];

  return target === undefined
    ? [...order]
    : moveSection(groupedOrder(order), key, target, step < 0 ? "before" : "after");
}
