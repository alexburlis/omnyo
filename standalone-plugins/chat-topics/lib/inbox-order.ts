import { experimental_inboxClassification } from "@omnyo/plugin-sdk";
import { useSyncExternalStore } from "react";
import { z } from "zod";
import {
  defaultInboxOrder,
  moveInboxGroupOrder,
  stepInboxGroupOrder,
  stepInboxMemberOrder,
  type InboxGroupKey,
} from "./inbox-groups.ts";
import { readStored, removeStored, writeStored } from "./storage.ts";

export const INBOX_SECTION_KEYS = experimental_inboxClassification.sectionKeys;

export type InboxSectionKey = (typeof INBOX_SECTION_KEYS)[number];

export type InboxFoldKey = InboxSectionKey | "open";

export function defaultInboxSectionFolded(key: InboxFoldKey): boolean {
  return key === "shelf" || key === "waiting";
}

export function inboxSectionFoldKey(key: InboxFoldKey): string {
  return `section:inbox:${key === "shelf" ? "shelved" : key}`;
}

export function inboxSectionFolded(
  folds: Readonly<Record<string, boolean>>,
  key: InboxFoldKey,
): boolean {
  return folds[inboxSectionFoldKey(key)] ?? defaultInboxSectionFolded(key);
}

export type DropPlace = "before" | "after";

export const INBOX_SECTION_LABEL: Readonly<Record<InboxSectionKey, string>> = {
  need: "Needs you",
  failed: "Failed",
  finished: "Finished",
  ready: "Ready to archive",
  run: "Working",
  waiting: "Waiting",
  shelf: "Shelf",
};

export const ALWAYS_SHOWN_SECTION: InboxSectionKey = "need";

export const DEFAULT_SHOW_EMPTY = false;

export interface InboxSections {
  order: readonly InboxSectionKey[];
  hidden: ReadonlySet<InboxSectionKey>;
  showEmpty: boolean;
}

export const inboxSectionKeySchema = z.enum(INBOX_SECTION_KEYS);

export const inboxSectionsPayloadSchema = z.object({
  order: z.array(inboxSectionKeySchema),
  hidden: z.array(inboxSectionKeySchema),
  showEmpty: z.boolean(),
});

export type InboxSectionsPayload = z.infer<typeof inboxSectionsPayloadSchema>;

const ORDER_KEY = "chat-topics:inbox-order";

const HIDDEN_KEY = "chat-topics:inbox-hidden";

const SHOW_EMPTY_KEY = "chat-topics:inbox-empty-sections";

const STORED_KEYS: ReadonlySet<string> = new Set([ORDER_KEY, HIDDEN_KEY, SHOW_EMPTY_KEY]);

const keysSchema = z.array(z.string());

const SECTION_KEYS: ReadonlySet<string> = new Set(INBOX_SECTION_KEYS);

export function isInboxSectionKey(value: string): value is InboxSectionKey {
  return SECTION_KEYS.has(value);
}

export function normalizeOrder(stored: readonly string[]): InboxSectionKey[] {
  const order = [...new Set(stored)].filter(isInboxSectionKey);

  if (order.length === 0) return defaultInboxOrder();

  if (!order.includes("finished"))
    order.splice(Math.max(0, order.indexOf("need") + 1), 0, "finished");

  if (!order.includes("failed")) order.splice(Math.max(0, order.indexOf("need") + 1), 0, "failed");

  for (const key of INBOX_SECTION_KEYS) if (!order.includes(key)) order.push(key);

  return order;
}

export function normalizeHidden(stored: readonly string[]): Set<InboxSectionKey> {
  return new Set(stored.filter(isInboxSectionKey).filter((key) => key !== ALWAYS_SHOWN_SECTION));
}

export function moveSection(
  order: readonly InboxSectionKey[],
  moved: InboxSectionKey,
  target: InboxSectionKey,
  place: DropPlace,
): InboxSectionKey[] {
  if (moved === target) return [...order];
  const next = order.filter((key) => key !== moved);
  const at = next.indexOf(target);

  if (at < 0) return [...order];
  next.splice(place === "before" ? at : at + 1, 0, moved);

  return next;
}

export function stepSection(
  order: readonly InboxSectionKey[],
  key: InboxSectionKey,
  step: -1 | 1,
): InboxSectionKey[] {
  const at = order.indexOf(key);
  const target = at < 0 ? undefined : order[at + step];

  if (target === undefined) return [...order];

  return moveSection(order, key, target, step < 0 ? "before" : "after");
}

export function sameOrder(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((key, index) => key === right[index]);
}

export function isDefaultSections(sections: InboxSections): boolean {
  return (
    sameOrder(sections.order, defaultInboxOrder()) &&
    sections.hidden.size === 0 &&
    sections.showEmpty === DEFAULT_SHOW_EMPTY
  );
}

export function normalizeInboxSectionsPayload(raw: {
  order: readonly string[];
  hidden: readonly string[];
  showEmpty: boolean;
}): InboxSectionsPayload {
  return {
    order: normalizeOrder(raw.order),
    hidden: [...normalizeHidden(raw.hidden)].sort(),
    showEmpty: raw.showEmpty,
  };
}

export function serializeInboxSections(sections: InboxSections): InboxSectionsPayload {
  return {
    order: [...sections.order],
    hidden: [...sections.hidden].sort(),
    showEmpty: sections.showEmpty,
  };
}

export function sameInboxSections(left: InboxSections, right: InboxSections): boolean {
  return (
    sameOrder(left.order, right.order) &&
    left.hidden.size === right.hidden.size &&
    [...left.hidden].every((key) => right.hidden.has(key)) &&
    left.showEmpty === right.showEmpty
  );
}

export function sameInboxSectionsPayload(
  left: InboxSectionsPayload,
  right: InboxSectionsPayload,
): boolean {
  return (
    left.showEmpty === right.showEmpty &&
    sameOrder(left.order, right.order) &&
    sameOrder(left.hidden, right.hidden)
  );
}

let current: InboxSections | null = null;

let persister: ((next: InboxSections) => void) | null = null;

const listeners = new Set<() => void>();

export function setInboxSectionsPersister(next: ((sections: InboxSections) => void) | null) {
  persister = next;
}

export function readCurrentInboxSections(): InboxSections {
  return snapshot();
}

function readSections(): InboxSections {
  return {
    order: normalizeOrder(readStored(ORDER_KEY, keysSchema, [])),
    hidden: normalizeHidden(readStored(HIDDEN_KEY, keysSchema, [])),
    showEmpty: readStored(SHOW_EMPTY_KEY, z.boolean(), DEFAULT_SHOW_EMPTY),
  };
}

function snapshot(): InboxSections {
  current ??= readSections();

  return current;
}

function emit() {
  for (const listener of listeners) listener();
}

function publish(next: InboxSections) {
  current = next;
  emit();
}

function persistAndPublish(next: InboxSections) {
  publish(next);
  persister?.(next);
}

export function applySyncedInboxSections(payload: {
  order: readonly string[];
  hidden: readonly string[];
  showEmpty: boolean;
}) {
  const normalized = normalizeInboxSectionsPayload(payload);

  const next: InboxSections = {
    order: normalized.order,
    hidden: new Set(normalized.hidden),
    showEmpty: normalized.showEmpty,
  };

  if (sameOrder(next.order, defaultInboxOrder())) removeStored(ORDER_KEY);
  else writeStored(ORDER_KEY, next.order);

  if (next.hidden.size === 0) removeStored(HIDDEN_KEY);
  else writeStored(HIDDEN_KEY, normalized.hidden);

  if (next.showEmpty === DEFAULT_SHOW_EMPTY) removeStored(SHOW_EMPTY_KEY);
  else writeStored(SHOW_EMPTY_KEY, next.showEmpty);

  if (sameInboxSections(snapshot(), next)) return;
  publish(next);
}

function onStorage(event: StorageEvent) {
  if (event.key !== null && !STORED_KEYS.has(event.key)) return;
  current = null;
  emit();
}

function subscribe(listener: () => void) {
  if (listeners.size === 0) window.addEventListener("storage", onStorage);
  listeners.add(listener);

  return () => {
    listeners.delete(listener);

    if (listeners.size === 0) window.removeEventListener("storage", onStorage);
  };
}

function reorder(order: InboxSectionKey[]) {
  const sections = snapshot();

  if (sameOrder(order, sections.order)) return;
  writeStored(ORDER_KEY, order);
  persistAndPublish({ ...sections, order });
}

export function moveInboxGroup(moved: InboxGroupKey, target: InboxGroupKey, place: DropPlace) {
  reorder(moveInboxGroupOrder(snapshot().order, moved, target, place));
}

export function stepInboxGroup(key: InboxGroupKey, step: -1 | 1) {
  reorder(stepInboxGroupOrder(snapshot().order, key, step));
}

export function stepInboxSection(key: InboxSectionKey, step: -1 | 1) {
  reorder(stepInboxMemberOrder(snapshot().order, key, step));
}

export function setInboxSectionShown(key: InboxSectionKey, shown: boolean) {
  const sections = snapshot();

  if (key === ALWAYS_SHOWN_SECTION || sections.hidden.has(key) !== shown) return;
  const hidden = new Set(sections.hidden);

  if (shown) hidden.delete(key);
  else hidden.add(key);
  writeStored(HIDDEN_KEY, [...hidden]);
  persistAndPublish({ ...sections, hidden });
}

export function setInboxShowEmpty(showEmpty: boolean) {
  const sections = snapshot();

  if (sections.showEmpty === showEmpty) return;
  writeStored(SHOW_EMPTY_KEY, showEmpty);
  persistAndPublish({ ...sections, showEmpty });
}

export function resetInboxSections() {
  for (const key of STORED_KEYS) removeStored(key);
  persistAndPublish({
    order: defaultInboxOrder(),
    hidden: new Set(),
    showEmpty: DEFAULT_SHOW_EMPTY,
  });
}

export function useInboxSections(): InboxSections {
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}
