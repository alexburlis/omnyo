import {
  useCallback,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  parseGoalPrompt,
  promptInputHasCommandMention,
  type PromptTextMention,
} from "@omnyo/domain";
import type {
  PromptDraftAttachment,
  PromptDraftState,
} from "@omnyo/client-core";
import {
  arePromptDraftStatesEqual,
  emptyPromptDraftState,
  isPromptDraftEmpty,
  isPromptImageAnchorMention,
  withPromptImageAliasHighWater,
  parsePromptDraftStorage,
  parseRecoverablePromptDraftStorage,
} from "@omnyo/client-core";

import { assertBrowserStorageMigrationV1 } from "@/lib/legacy-browser-storage-v1";
import { registerWebInterfaceRefreshBlocker } from "@/lib/web-interface-refresh-blockers";

import {
  mergeRecoveredPromptDraftV1,
  promptDraftStorageKeyV1,
  serializePersistedPromptDraftV1,
  type PromptDraftScope,
} from "@/lib/prompt-draft-recovery-v1";

export type { PromptDraftScope } from "@/lib/prompt-draft-recovery-v1";

const PROMPT_DRAFT_PERSIST_DEBOUNCE_MS = 250;

const PROMPT_DRAFT_ASYNC_PERSIST_DELAY_MS = 50;

interface PromptDraftCacheEntry {
  rawValue: string | null;
  draft: PromptDraftState;
}

type PromptDraftListener = () => void;

interface PromptDraftWriteOptions {
  persist: "immediate" | "async" | "deferred";
  imageAliases?: "keep" | "reset";
  editorSync?: boolean;
  editorAlreadyCleared?: boolean;
}

const EMPTY_PROMPT_DRAFT = emptyPromptDraftState();

const PROMPT_DRAFT_CACHE_MAX_ENTRIES = 128;

const promptDraftCache = new Map<string, PromptDraftCacheEntry>();

const hasDraftByStorageKey = new Map<string, boolean>();

function updateDraftPresence(
  storageKey: string,
  draft: PromptDraftState,
): void {
  hasDraftByStorageKey.set(storageKey, !isPromptDraftEmpty(draft));
}

function setBoundedPromptDraftCache(
  storageKey: string,
  entry: PromptDraftCacheEntry,
): void {
  promptDraftCache.delete(storageKey);
  promptDraftCache.set(storageKey, entry);
  updateDraftPresence(storageKey, entry.draft);

  if (promptDraftCache.size <= PROMPT_DRAFT_CACHE_MAX_ENTRIES) return;

  for (const candidateKey of promptDraftCache.keys()) {
    if (
      pendingPromptDraftStorageKeys.has(candidateKey) ||
      failedPromptDraftStorageKeys.has(candidateKey) ||
      promptDraftSubscribers.has(candidateKey)
    ) {
      continue;
    }

    promptDraftCache.delete(candidateKey);
    externalRevisionByKey.delete(candidateKey);
    lastEditorTokenByKey.delete(candidateKey);

    if (promptDraftCache.size <= PROMPT_DRAFT_CACHE_MAX_ENTRIES) break;
  }
}

const externalRevisionByKey = new Map<string, number>();

const lastEditorTokenByKey = new Map<string, symbol>();

const promptDraftSubscribers = new Map<string, Set<PromptDraftListener>>();

function readExternalRevision(storageKey: string | null): number {
  if (!storageKey) return 0;

  return externalRevisionByKey.get(storageKey) ?? 0;
}

function bumpExternalRevision(storageKey: string): void {
  externalRevisionByKey.set(storageKey, readExternalRevision(storageKey) + 1);
}

const pendingPromptDraftStorageKeys = new Set<string>();

const failedPromptDraftStorageKeys = new Set<string>();

registerWebInterfaceRefreshBlocker(
  () =>
    pendingPromptDraftStorageKeys.size > 0 ||
    failedPromptDraftStorageKeys.size > 0,
);

const promptDraftPersistTimers = new Map<string, number>();

let promptDraftStorageObserverInitialized = false;

function readPromptDraft(storageKey: string | null): PromptDraftState {
  if (!storageKey || typeof window === "undefined") {
    return EMPTY_PROMPT_DRAFT;
  }

  ensurePromptDraftStorageObserver();

  const cachedEntry = promptDraftCache.get(storageKey);

  if (cachedEntry) {
    if (!pendingPromptDraftStorageKeys.has(storageKey)) {
      promptDraftCache.delete(storageKey);
      promptDraftCache.set(storageKey, cachedEntry);
    }

    return cachedEntry.draft;
  }

  const rawValue = window.localStorage.getItem(storageKey);
  const draft = parsePromptDraftStorage(rawValue);
  setBoundedPromptDraftCache(storageKey, {
    rawValue,
    draft,
  });

  return draft;
}

function readPromptDraftHasValue(storageKey: string): boolean {
  if (typeof window === "undefined") return false;
  ensurePromptDraftStorageObserver();

  const cachedEntry = promptDraftCache.get(storageKey);

  if (cachedEntry) {
    const hasDraft = !isPromptDraftEmpty(cachedEntry.draft);
    hasDraftByStorageKey.set(storageKey, hasDraft);

    return hasDraft;
  }

  const cachedPresence = hasDraftByStorageKey.get(storageKey);

  if (cachedPresence !== undefined) return cachedPresence;

  const rawValue = window.localStorage.getItem(storageKey);

  const hasDraft =
    rawValue !== null && !isPromptDraftEmpty(parsePromptDraftStorage(rawValue));

  hasDraftByStorageKey.set(storageKey, hasDraft);

  return hasDraft;
}

function emitPromptDraftChange(storageKey: string): void {
  const listeners = promptDraftSubscribers.get(storageKey);

  if (!listeners || listeners.size === 0) return;

  for (const listener of listeners) {
    listener();
  }
}

function clearPromptDraftPersistTimer(storageKey: string): void {
  const timerId = promptDraftPersistTimers.get(storageKey);

  if (timerId === undefined || typeof window === "undefined") return;

  window.clearTimeout(timerId);
  promptDraftPersistTimers.delete(storageKey);
}

function persistPromptDraftCache(storageKey: string): void {
  if (typeof window === "undefined") return;

  clearPromptDraftPersistTimer(storageKey);
  pendingPromptDraftStorageKeys.delete(storageKey);
  failedPromptDraftStorageKeys.delete(storageKey);

  const cachedEntry = promptDraftCache.get(storageKey);

  if (!cachedEntry) {
    window.localStorage.removeItem(storageKey);

    return;
  }

  const { draft } = cachedEntry;

  const serialized = serializePersistedPromptDraftV1(draft);

  cachedEntry.rawValue = serialized;

  if (serialized === null) {
    window.localStorage.removeItem(storageKey);

    return;
  }

  try {
    window.localStorage.setItem(storageKey, serialized);
  } catch (error) {
    failedPromptDraftStorageKeys.add(storageKey);
    cachedEntry.rawValue = readStoredPromptDraftValue(storageKey);
    console.warn(
      "[prompt-draft] could not persist draft for %s; keeping it in memory only",
      storageKey,
      error,
    );
  }
}

function readStoredPromptDraftValue(storageKey: string): string | null {
  try {
    return window.localStorage.getItem(storageKey);
  } catch {
    return null;
  }
}

function schedulePromptDraftPersist(
  storageKey: string,
  delayMs = PROMPT_DRAFT_PERSIST_DEBOUNCE_MS,
): void {
  if (typeof window === "undefined") return;

  ensurePromptDraftStorageObserver();
  clearPromptDraftPersistTimer(storageKey);
  pendingPromptDraftStorageKeys.add(storageKey);

  const timerId = window.setTimeout(() => {
    persistPromptDraftCache(storageKey);
  }, delayMs);

  promptDraftPersistTimers.set(storageKey, timerId);
}

function flushPendingPromptDraftPersists(): void {
  for (const storageKey of Array.from(pendingPromptDraftStorageKeys)) {
    persistPromptDraftCache(storageKey);
  }
}

function ensurePromptDraftStorageObserver(): void {
  if (promptDraftStorageObserverInitialized || typeof window === "undefined") {
    return;
  }

  promptDraftStorageObserverInitialized = true;
  window.addEventListener("storage", (event) => {
    if (!event.key) return;

    if (pendingPromptDraftStorageKeys.has(event.key)) return;
    failedPromptDraftStorageKeys.delete(event.key);
    promptDraftCache.delete(event.key);
    hasDraftByStorageKey.delete(event.key);
    bumpExternalRevision(event.key);
    emitPromptDraftChange(event.key);
  });
  window.addEventListener("beforeunload", flushPendingPromptDraftPersists);
  window.addEventListener("pagehide", flushPendingPromptDraftPersists);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") {
      flushPendingPromptDraftPersists();
    }
  });
}

function subscribePromptDraft(
  storageKey: string | null,
  listener: PromptDraftListener,
): () => void {
  if (!storageKey) {
    return () => {};
  }

  ensurePromptDraftStorageObserver();

  let listeners = promptDraftSubscribers.get(storageKey);

  if (!listeners) {
    listeners = new Set();
    promptDraftSubscribers.set(storageKey, listeners);
  }

  listeners.add(listener);

  return () => {
    const existingListeners = promptDraftSubscribers.get(storageKey);

    if (!existingListeners) return;

    existingListeners.delete(listener);

    if (existingListeners.size === 0) {
      promptDraftSubscribers.delete(storageKey);
      lastEditorTokenByKey.delete(storageKey);
    }
  };
}

function writePromptDraft(
  storageKey: string | null,
  value: PromptDraftState,
  options: PromptDraftWriteOptions = { persist: "immediate" },
): void {
  if (!storageKey || typeof window === "undefined") return;

  const draft =
    options.imageAliases === "reset"
      ? value
      : withPromptImageAliasHighWater(
          promptDraftCache.get(storageKey)?.draft ?? null,
          value,
        );

  setBoundedPromptDraftCache(storageKey, {
    rawValue: null,
    draft:
      isPromptDraftEmpty(draft) && draft.imageAliasHighWater === undefined
        ? EMPTY_PROMPT_DRAFT
        : draft,
  });

  if (!options.editorSync && !options.editorAlreadyCleared) {
    bumpExternalRevision(storageKey);
  }

  if (options.persist === "deferred") {
    schedulePromptDraftPersist(storageKey, PROMPT_DRAFT_PERSIST_DEBOUNCE_MS);
  } else if (options.persist === "async") {
    schedulePromptDraftPersist(storageKey, PROMPT_DRAFT_ASYNC_PERSIST_DELAY_MS);
  } else {
    persistPromptDraftCache(storageKey);
  }

  emitPromptDraftChange(storageKey);
}

function restorePromptDraftIfEmpty(
  storageKey: string | null,
  value: PromptDraftState,
): boolean {
  if (
    !storageKey ||
    typeof window === "undefined" ||
    isPromptDraftEmpty(value)
  ) {
    return false;
  }

  if (!isPromptDraftEmpty(readPromptDraft(storageKey))) {
    return false;
  }

  writePromptDraft(storageKey, value);

  return true;
}

function restoreFailedDraft(storageKey: string, draft: PromptDraftState): void {
  if (isPromptDraftEmpty(draft)) return;

  if (typeof window !== "undefined")
    parseRecoverablePromptDraftStorage(window.localStorage.getItem(storageKey));
  writePromptDraft(
    storageKey,
    mergeRecoveredPromptDraftV1(readPromptDraft(storageKey), draft),
  );
}

export function restoreFailedPromptDraft(
  scope: PromptDraftScope,
  draft: PromptDraftState,
  options: { requirePersistence?: true } = {},
): void {
  const storageKey = getPromptDraftStorageKey(scope);

  if (options.requirePersistence) readPromptDraft(storageKey);
  const previous = promptDraftCache.get(storageKey);
  const previousPersistFailed = failedPromptDraftStorageKeys.has(storageKey);
  restoreFailedDraft(storageKey, draft);

  if (!options.requirePersistence) return;

  try {
    const expected = promptDraftCache.get(storageKey)?.draft;

    const persisted = parseRecoverablePromptDraftStorage(
      window.localStorage.getItem(storageKey),
    );

    if (
      expected === undefined ||
      !arePromptDraftStatesEqual(expected, persisted)
    )
      throw new Error("Draft persistence was not confirmed");
  } catch {
    if (previous) setBoundedPromptDraftCache(storageKey, previous);
    else promptDraftCache.delete(storageKey);

    if (previousPersistFailed) failedPromptDraftStorageKeys.add(storageKey);
    else failedPromptDraftStorageKeys.delete(storageKey);
    bumpExternalRevision(storageKey);
    emitPromptDraftChange(storageKey);
    throw new Error(
      "Could not persist the recovered draft. Its recovery journal was retained.",
    );
  }
}

export function movePromptDraft(
  sourceScope: PromptDraftScope,
  targetScope: PromptDraftScope,
): void {
  const sourceKey = getPromptDraftStorageKey(sourceScope);
  const targetKey = getPromptDraftStorageKey(targetScope);

  if (sourceKey === targetKey) return;

  if (typeof window !== "undefined") {
    parseRecoverablePromptDraftStorage(window.localStorage.getItem(sourceKey));
    parseRecoverablePromptDraftStorage(window.localStorage.getItem(targetKey));
  }

  const source = createPromptDraftController(sourceKey);
  const draft = source.getCurrent();

  if (isPromptDraftEmpty(draft)) return;
  restoreFailedDraft(targetKey, draft);
  source.clearIfCurrentMatches(draft);
}

function getPromptDraftStorageKey(scope: PromptDraftScope): string {
  assertBrowserStorageMigrationV1();

  return promptDraftStorageKeyV1(scope);
}

export interface PromptDraftController {
  storageKey: string;
  getCurrent: () => PromptDraftState;
  getExternalRevision: () => number;
  subscribe: (listener: () => void) => () => void;
  setDraft: (draft: PromptDraftState) => void;
  setTextAndMentions: (
    nextText: string,
    nextMentions: PromptTextMention[],
  ) => void;
  syncEditorTextAndMentions: (
    nextText: string,
    nextMentions: PromptTextMention[],
    editorToken?: symbol,
  ) => void;
  setAttachments: (attachments: PromptDraftAttachment[]) => void;
  addAttachment: (attachment: PromptDraftAttachment) => void;
  updateAttachments: (
    update: (attachments: PromptDraftAttachment[]) => PromptDraftAttachment[],
  ) => void;
  clear: () => void;
  clearIfCurrentMatches: (
    expectedDraft: PromptDraftState,
    options?: { editorAlreadyCleared?: boolean },
  ) => boolean;
  restoreIfEmpty: (nextDraft: PromptDraftState) => void;
  restoreFailedDraft: (nextDraft: PromptDraftState) => void;
}

export interface PromptDraftStructuralSnapshot {
  attachments: PromptDraftAttachment[];
  hasAnyText: boolean;
  hasNonWhitespaceText: boolean;
  hasAnyMention: boolean;
  hasPlanCommandMention: boolean;
  isGoalDraft: boolean;
  imageAnchorSignature: string;
  externalRevision: number;
}

const EMPTY_PROMPT_DRAFT_STRUCTURAL_SNAPSHOT: PromptDraftStructuralSnapshot = {
  attachments: EMPTY_PROMPT_DRAFT.attachments,
  hasAnyText: false,
  hasNonWhitespaceText: false,
  hasAnyMention: false,
  hasPlanCommandMention: false,
  isGoalDraft: false,
  imageAnchorSignature: "",
  externalRevision: 0,
};

function computeImageAnchorSignature(draft: PromptDraftState): string {
  if (draft.mentions.length === 0) return "";

  let hasAttachmentMention = false;

  for (const mention of draft.mentions) {
    if (mention.resource.kind === "attachment") {
      hasAttachmentMention = true;
      break;
    }
  }

  if (!hasAttachmentMention) return "";

  const imageAnchorMentions: Array<{
    start: number;
    label: string;
    path: string;
  }> = [];

  for (const mention of draft.mentions) {
    if (
      mention.resource.kind !== "attachment" ||
      !isPromptImageAnchorMention(mention, draft.text)
    ) {
      continue;
    }

    imageAnchorMentions.push({
      start: mention.start,
      label: mention.resource.label ?? "",
      path: mention.resource.path,
    });
  }

  if (imageAnchorMentions.length === 0) return "";

  imageAnchorMentions.sort((left, right) => left.start - right.start);

  return imageAnchorMentions
    .map((mention) => `${mention.label}\0${mention.path}`)
    .join("\n");
}

function mayStartWithGoalCommand(text: string): boolean {
  const firstCode = text.charCodeAt(0);

  if (Number.isNaN(firstCode)) return false;

  if (firstCode === 47) return text.startsWith("/goal");

  if (firstCode <= 32 || firstCode > 127) {
    return text.trimStart().startsWith("/goal");
  }

  return false;
}

export function buildPromptDraftStructuralSnapshot(
  draft: PromptDraftState,
  externalRevision: number,
): PromptDraftStructuralSnapshot {
  const hasAnyText = draft.text.length > 0;
  const hasAnyMention = draft.mentions.length > 0;

  const goal =
    hasAnyText && mayStartWithGoalCommand(draft.text)
      ? parseGoalPrompt(draft.text, draft.mentions)
      : null;

  const isGoalDraft =
    goal !== null && (goal.leading !== undefined || /\s$/u.test(goal.prefix));

  return {
    attachments: draft.attachments,
    hasAnyText,
    hasNonWhitespaceText: hasAnyText && /\S/u.test(draft.text),
    hasAnyMention,
    hasPlanCommandMention:
      hasAnyMention &&
      promptInputHasCommandMention(
        [{ type: "text", text: draft.text, mentions: draft.mentions }],
        { trigger: "/", name: "plan" },
      ),
    isGoalDraft,
    imageAnchorSignature: computeImageAnchorSignature(draft),
    externalRevision,
  };
}

function arePromptDraftStructuralSnapshotsEqual(
  left: PromptDraftStructuralSnapshot,
  right: PromptDraftStructuralSnapshot,
): boolean {
  return (
    Object.is(left.attachments, right.attachments) &&
    Object.is(left.hasAnyText, right.hasAnyText) &&
    Object.is(left.hasNonWhitespaceText, right.hasNonWhitespaceText) &&
    Object.is(left.hasAnyMention, right.hasAnyMention) &&
    Object.is(left.hasPlanCommandMention, right.hasPlanCommandMention) &&
    Object.is(left.isGoalDraft, right.isGoalDraft) &&
    Object.is(left.imageAnchorSignature, right.imageAnchorSignature) &&
    Object.is(left.externalRevision, right.externalRevision)
  );
}

function createPromptDraftController(
  storageKey: string,
): PromptDraftController {
  return {
    storageKey,
    getCurrent: () => readPromptDraft(storageKey),
    getExternalRevision: () => readExternalRevision(storageKey),
    subscribe: (listener) => subscribePromptDraft(storageKey, listener),
    setDraft: (draft) =>
      writePromptDraft(storageKey, draft, { persist: "async" }),
    setTextAndMentions: (nextText, nextMentions) => {
      writePromptDraft(
        storageKey,
        {
          ...readPromptDraft(storageKey),
          text: nextText,
          mentions: nextMentions,
        },
        { persist: "deferred" },
      );
    },
    syncEditorTextAndMentions: (nextText, nextMentions, editorToken) => {
      let sharedWithAnotherEditor = false;

      if (editorToken !== undefined) {
        const previousToken = lastEditorTokenByKey.get(storageKey);
        lastEditorTokenByKey.set(storageKey, editorToken);
        sharedWithAnotherEditor =
          previousToken !== undefined && previousToken !== editorToken;
      }

      writePromptDraft(
        storageKey,
        {
          ...readPromptDraft(storageKey),
          text: nextText,
          mentions: nextMentions,
        },
        { persist: "deferred", editorSync: !sharedWithAnotherEditor },
      );
    },
    setAttachments: (attachments) => {
      writePromptDraft(
        storageKey,
        {
          ...readPromptDraft(storageKey),
          attachments,
        },
        { persist: "async" },
      );
    },
    addAttachment: (attachment) => {
      const currentDraft = readPromptDraft(storageKey);

      const alreadyExists = currentDraft.attachments.some(
        (existingAttachment) => existingAttachment.path === attachment.path,
      );

      if (alreadyExists) return;

      writePromptDraft(
        storageKey,
        {
          ...currentDraft,
          attachments: [...currentDraft.attachments, attachment],
        },
        { persist: "deferred" },
      );
    },
    updateAttachments: (update) => {
      const currentDraft = readPromptDraft(storageKey);
      const nextAttachments = update(currentDraft.attachments);

      if (nextAttachments === currentDraft.attachments) return;

      writePromptDraft(
        storageKey,
        {
          ...currentDraft,
          attachments: nextAttachments,
        },
        { persist: "deferred" },
      );
    },
    clear: () =>
      writePromptDraft(storageKey, EMPTY_PROMPT_DRAFT, {
        persist: "async",
        imageAliases: "reset",
      }),
    clearIfCurrentMatches: (expectedDraft, options) => {
      if (
        !arePromptDraftStatesEqual(readPromptDraft(storageKey), expectedDraft)
      ) {
        return false;
      }

      writePromptDraft(storageKey, EMPTY_PROMPT_DRAFT, {
        persist: "async",
        imageAliases: "reset",
        editorAlreadyCleared: options?.editorAlreadyCleared,
      });

      return true;
    },
    restoreIfEmpty: (nextDraft) => {
      restorePromptDraftIfEmpty(storageKey, nextDraft);
    },
    restoreFailedDraft: (nextDraft) =>
      restoreFailedDraft(storageKey, nextDraft),
  };
}

export function getPromptDraftAccessor(
  scope: PromptDraftScope,
): PromptDraftController {
  return createPromptDraftController(getPromptDraftStorageKey(scope));
}

export function usePromptDraftController(
  scope: PromptDraftScope,
): PromptDraftController {
  const storageKey = getPromptDraftStorageKey(scope);

  return useMemo(() => createPromptDraftController(storageKey), [storageKey]);
}

type PromptDraftSource = Pick<
  PromptDraftController,
  "getCurrent" | "subscribe"
>;

export function usePromptDraftSnapshot(
  source: PromptDraftSource,
): PromptDraftState {
  return useSyncExternalStore(
    source.subscribe,
    source.getCurrent,
    () => EMPTY_PROMPT_DRAFT,
  );
}

type PromptDraftStructuralSource = Pick<
  PromptDraftController,
  "getCurrent" | "subscribe" | "getExternalRevision"
>;

export function usePromptDraftStructuralSnapshot(
  source: PromptDraftStructuralSource,
): PromptDraftStructuralSnapshot {
  const cacheRef = useRef<{
    source: PromptDraftStructuralSource;
    snapshot: PromptDraftStructuralSnapshot;
  } | null>(null);

  const getSnapshot = useCallback(() => {
    const next = buildPromptDraftStructuralSnapshot(
      source.getCurrent(),
      source.getExternalRevision(),
    );

    const prev = cacheRef.current;

    if (
      prev !== null &&
      prev.source === source &&
      arePromptDraftStructuralSnapshotsEqual(prev.snapshot, next)
    ) {
      return prev.snapshot;
    }

    cacheRef.current = { source, snapshot: next };

    return next;
  }, [source]);

  return useSyncExternalStore(
    source.subscribe,
    getSnapshot,
    () => EMPTY_PROMPT_DRAFT_STRUCTURAL_SNAPSHOT,
  );
}

export function isPromptDraftInputEmpty({
  attachments,
  text,
}: Pick<PromptDraftState, "text" | "attachments">): boolean {
  return attachments.length === 0 && !/\S/u.test(text);
}

export function usePromptDraftInputEmpty(source: PromptDraftSource): boolean {
  return useSyncExternalStore(
    source.subscribe,
    () => isPromptDraftInputEmpty(source.getCurrent()),
    () => true,
  );
}

export function usePromptDraftStorage(scope: PromptDraftScope) {
  const controller = usePromptDraftController(scope);
  const draft = usePromptDraftSnapshot(controller);

  return useMemo(
    () => ({
      ...controller,
      draft,
      value: draft.text,
      text: draft.text,
      mentions: draft.mentions,
      attachments: draft.attachments,
    }),
    [controller, draft],
  );
}

export function usePromptDraftHasInput(scope: PromptDraftScope): boolean {
  const storageKey = getPromptDraftStorageKey(scope);

  return useSyncExternalStore(
    useCallback(
      (listener) => subscribePromptDraft(storageKey, listener),
      [storageKey],
    ),
    useCallback(() => readPromptDraftHasValue(storageKey), [storageKey]),
    () => false,
  );
}

interface PromptDraftThreadRef {
  id: string;
  projectId: string;
}

interface PromptDraftThreadSubscription {
  storageKey: string;
  threadId: string;
}

function getEmptyPresenceSnapshot(): string {
  return "";
}

function readPromptDraftPresenceBit(storageKey: string): "0" | "1" {
  return readPromptDraftHasValue(storageKey) ? "1" : "0";
}

function createPromptDraftPresenceStore(
  subscriptions: readonly PromptDraftThreadSubscription[],
): {
  subscribe: (listener: () => void) => () => void;
  getSnapshot: () => string;
} {
  let bits: ("0" | "1")[] | null = null;
  let snapshot: string | null = null;

  const refresh = (): string => {
    bits = subscriptions.map(({ storageKey }) =>
      readPromptDraftPresenceBit(storageKey),
    );
    snapshot = bits.join("");

    return snapshot;
  };

  return {
    getSnapshot: () => snapshot ?? refresh(),
    subscribe: (listener) => {
      snapshot = null;
      bits = null;

      const unsubscribe = subscriptions.map(({ storageKey }, index) =>
        subscribePromptDraft(storageKey, () => {
          const bit = readPromptDraftPresenceBit(storageKey);

          if (bits !== null && bits[index] === bit) return;

          if (bits === null) {
            refresh();
          } else {
            bits[index] = bit;
            snapshot = bits.join("");
          }

          listener();
        }),
      );

      return () => {
        for (const stopListening of unsubscribe) {
          stopListening();
        }
      };
    },
  };
}

export function usePromptDraftInputThreadIds(
  threads: readonly PromptDraftThreadRef[],
): ReadonlySet<string> {
  const nextSubscriptions = useMemo<PromptDraftThreadSubscription[]>(() => {
    const seenStorageKeys = new Set<string>();
    const next: PromptDraftThreadSubscription[] = [];

    for (const thread of threads) {
      const storageKey = getPromptDraftStorageKey({
        kind: "thread",
        projectId: thread.projectId,
        threadId: thread.id,
      });

      if (!storageKey || seenStorageKeys.has(storageKey)) continue;

      seenStorageKeys.add(storageKey);
      next.push({ storageKey, threadId: thread.id });
    }

    return next;
  }, [threads]);

  const [subscriptions, setSubscriptions] = useState(nextSubscriptions);

  if (
    subscriptions.length !== nextSubscriptions.length ||
    subscriptions.some(
      (subscription, index) =>
        subscription.storageKey !== nextSubscriptions[index]?.storageKey ||
        subscription.threadId !== nextSubscriptions[index]?.threadId,
    )
  ) {
    setSubscriptions(nextSubscriptions);
  }

  const presenceStore = useMemo(
    () => createPromptDraftPresenceStore(subscriptions),
    [subscriptions],
  );

  const presenceSnapshot = useSyncExternalStore(
    presenceStore.subscribe,
    presenceStore.getSnapshot,
    getEmptyPresenceSnapshot,
  );

  return useMemo(() => {
    const threadIds = new Set<string>();
    subscriptions.forEach(({ threadId }, index) => {
      if (presenceSnapshot[index] === "1") {
        threadIds.add(threadId);
      }
    });

    return threadIds;
  }, [presenceSnapshot, subscriptions]);
}
