import { moveSection, type DropPlace, type InboxSectionKey } from "./inbox-order.ts";

export const INBOX_GROUP_KEYS = ["need", "run", "open", "shelf"] as const;

export type InboxGroupKey = (typeof INBOX_GROUP_KEYS)[number];

export const INBOX_GROUP_LABEL: Readonly<Record<InboxGroupKey, string>> = {
  need: "Needs you",
  run: "Working",
  open: "Open",
  shelf: "Shelf",
};

const GROUP_OF: Readonly<Record<InboxSectionKey, InboxGroupKey>> = {
  need: "need",
  failed: "need",
  run: "run",
  finished: "open",
  waiting: "open",
  ready: "open",
  shelf: "shelf",
};

const GROUP_ANCHOR: Readonly<Record<InboxGroupKey, InboxSectionKey>> = {
  need: "need",
  run: "run",
  open: "waiting",
  shelf: "shelf",
};

export interface InboxGroup {
  key: InboxGroupKey;
  members: InboxSectionKey[];
}

export function inboxGroupOf(section: InboxSectionKey): InboxGroupKey {
  return GROUP_OF[section];
}

export function inboxGroups(
  order: readonly InboxSectionKey[],
  hidden: ReadonlySet<InboxSectionKey> = new Set(),
): InboxGroup[] {
  return [...INBOX_GROUP_KEYS]
    .sort((a, b) => order.indexOf(GROUP_ANCHOR[a]) - order.indexOf(GROUP_ANCHOR[b]))
    .flatMap((key) => {
      const members = order.filter((section) => GROUP_OF[section] === key && !hidden.has(section));

      return members.length === 0 ? [] : [{ key, members }];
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
