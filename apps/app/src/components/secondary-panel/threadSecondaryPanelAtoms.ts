import { createContext } from "react";
import { atom } from "jotai";
import { atomWithStorage } from "jotai/utils";
import { atomFamily } from "jotai-family";
import {
  booleanLocalStorage,
  createLocalStorageSyncStorage,
} from "@/lib/browser-storage";
import { hasThreadId } from "@/lib/thread-id";

export const resizingSecondaryPanelIdAtom = atom<string | null>(null);

export const threadSecondaryPanelResizingAtom = atom(
  (get) => get(resizingSecondaryPanelIdAtom) !== null,
);

let nextSecondaryPanelDragCommitSequence = 0;

export interface SecondaryPanelDragCommit {
  panelId: string;
  widthPercent: number;
  sequence: number;
}

export const secondaryPanelDragCommitAtom =
  atom<SecondaryPanelDragCommit | null>(null);

type ResolvedThreadSecondaryPanelThreadId = string;

type ThreadSecondaryPanelThreadId =
  | ResolvedThreadSecondaryPanelThreadId
  | null
  | undefined;

const DEFAULT_SECONDARY_PANEL_WIDTH_PERCENT = 50;

const secondaryPanelWidthStorage = createLocalStorageSyncStorage<number>({
  parse: (storedValue, initialValue) => {
    if (storedValue === null) return initialValue;
    const parsed = Number.parseFloat(storedValue);

    return Number.isFinite(parsed) && parsed > 0 && parsed <= 100
      ? parsed
      : initialValue;
  },
  serialize: (value) => String(value),
});

const widthKey = "omnyo.thread.secondaryPanel.widthPercent";

function createWidthAtom(key: string, initialWidth: number) {
  return atomWithStorage(key, initialWidth, secondaryPanelWidthStorage, {
    getOnInit: true,
  });
}

export const secondaryPanelWidthPercentAtom = createWidthAtom(
  widthKey,
  DEFAULT_SECONDARY_PANEL_WIDTH_PERCENT,
);

const threadWidthAtomFamily = atomFamily((threadId: string) =>
  createWidthAtom(
    `${widthKey}-${encodeURIComponent(threadId)}`,
    secondaryPanelWidthStorage.getItem(
      widthKey,
      DEFAULT_SECONDARY_PANEL_WIDTH_PERCENT,
    ),
  ),
);

export function getSecondaryPanelWidthAtom(
  threadId: ThreadSecondaryPanelThreadId,
) {
  return hasThreadId(threadId)
    ? threadWidthAtomFamily(threadId)
    : secondaryPanelWidthPercentAtom;
}

export const SecondaryPanelWidthContext = createContext(
  secondaryPanelWidthPercentAtom,
);

export const commitDraggedSecondaryPanelWidthAtom = atom(
  null,
  (
    _get,
    set,
    update: {
      panelId: string;
      widthPercent: number;
      widthAtom: typeof secondaryPanelWidthPercentAtom;
    },
  ) => {
    nextSecondaryPanelDragCommitSequence += 1;
    set(secondaryPanelDragCommitAtom, {
      panelId: update.panelId,
      widthPercent: update.widthPercent,
      sequence: nextSecondaryPanelDragCommitSequence,
    });
    set(update.widthAtom, update.widthPercent);
  },
);

export const PREVIEW_SECONDARY_PANEL_WIDTH_PERCENT = 60;

export const widenSecondaryPanelForPreviewAtom = atom(
  null,
  (get, set, threadId?: ThreadSecondaryPanelThreadId) => {
    const widthAtom = getSecondaryPanelWidthAtom(threadId);

    if (get(widthAtom) < PREVIEW_SECONDARY_PANEL_WIDTH_PERCENT) {
      set(widthAtom, PREVIEW_SECONDARY_PANEL_WIDTH_PERCENT);
    }
  },
);

const THREAD_CONVERSATION_COLLAPSED_STORAGE_PREFIX =
  "omnyo.thread.conversation.collapsed";

const threadConversationCollapsedAtomFamily = atomFamily(
  (threadId: ResolvedThreadSecondaryPanelThreadId) =>
    atomWithStorage<boolean>(
      `${THREAD_CONVERSATION_COLLAPSED_STORAGE_PREFIX}-${encodeURIComponent(threadId)}`,
      false,
      booleanLocalStorage,
      { getOnInit: true },
    ),
);

const disabledThreadConversationCollapsedAtom = atom(false);

export function getThreadConversationCollapsedAtom(
  threadId: ThreadSecondaryPanelThreadId,
) {
  return hasThreadId(threadId)
    ? threadConversationCollapsedAtomFamily(threadId)
    : disabledThreadConversationCollapsedAtom;
}
