import { EditorState } from "@tiptap/pm/state";
import { Editor, type EditorOptions, type JSONContent } from "@tiptap/react";
import type { ResolveThreadMentionsResponse } from "@omnyo/server-contract";
import {
  isForegroundThreadOpenBusy,
  whenForegroundThreadIdle,
} from "@/lib/foreground-thread-priority";
import { AttachmentHistory } from "./attachment-history";
import type {
  PromptDecorationSource,
  PromptDraftObserver,
} from "./prompt-decoration-extension";
import { promptEditorExtensions } from "./prompt-editor-extensions";
import {
  PromptImageAnchorSync,
  type PromptImageAnchorSyncHandlers,
} from "./prompt-image-anchor";
import { createPromptThreadLinkPasteExtension } from "./prompt-thread-link-paste";

type ThreadMentionResolution = ResolveThreadMentionsResponse[number];

type HandleDomEvents = NonNullable<
  EditorOptions["editorProps"]["handleDOMEvents"]
>;

const FIXED_DOM_EVENTS: readonly (keyof HandleDomEvents)[] = [
  "auxclick",
  "beforeinput",
  "focus",
  "blur",
  "cut",
  "compositionend",
  "keydown",
  "keyup",
  "click",
];

export interface PromptEditorDynamicBindings {
  getPlaceholder: () => string;
  getDecorationSources: () => readonly PromptDecorationSource[];
  getDraftObservers: () => readonly PromptDraftObserver[];
  getOrigins: () => readonly string[];
  getCachedThread: (threadId: string) => ThreadMentionResolution | null;
  resolveThreads: (
    threadIds: string[],
    signal: AbortSignal,
  ) => Promise<readonly ThreadMentionResolution[]>;
  onAttachmentHistoryChange: (id: string, present: boolean) => void;
  imageAnchorHandlers: PromptImageAnchorSyncHandlers;
  editorOptions: Partial<EditorOptions>;
}

const INERT_IMAGE_ANCHOR_HANDLERS: PromptImageAnchorSyncHandlers = {
  resolvePending: () => "failed",
  onAnchorsRemoved: () => [],
  onAnchorsAdded: () => [],
};

const INERT_BINDINGS: PromptEditorDynamicBindings = {
  getPlaceholder: () => "",
  getDecorationSources: () => [],
  getDraftObservers: () => [],
  getOrigins: () => [],
  getCachedThread: () => null,
  resolveThreads: async () => [],
  onAttachmentHistoryChange: () => {},
  imageAnchorHandlers: INERT_IMAGE_ANCHOR_HANDLERS,
  editorOptions: {},
};

interface PooledPromptEditor {
  editor: Editor;
  bindingsRef: { current: PromptEditorDynamicBindings };
}

const STANDBY_POOL_CAPACITY = 2;

const standbyEditors: PooledPromptEditor[] = [];

type WarmupHandle =
  | { kind: "timeout"; id: number; delayed: boolean }
  | { kind: "idle"; id: number; delayed: false }
  | { kind: "foreground-wait"; cancel: () => void; delayed: false };

let warmupHandle: WarmupHandle | null = null;

function isEmptyInitialContent(content: JSONContent | string): boolean {
  if (typeof content === "string") return content.length === 0;

  if (!content.content || content.content.length === 0) return true;

  return (
    content.content.length === 1 &&
    content.content[0]?.type === "paragraph" &&
    (!content.content[0].content || content.content[0].content.length === 0)
  );
}

function buildPooledDomEvents(bindingsRef: {
  current: PromptEditorDynamicBindings;
}): HandleDomEvents {
  const wrapped: Partial<Record<keyof HandleDomEvents, unknown>> = {};

  for (const eventName of FIXED_DOM_EVENTS) {
    Reflect.set(wrapped, eventName, (view: unknown, event: unknown) => {
      const currentEvents =
        bindingsRef.current.editorOptions.editorProps?.handleDOMEvents;

      const handler = currentEvents
        ? Reflect.get(currentEvents, eventName)
        : undefined;

      if (typeof handler !== "function") return false;

      return Reflect.apply(handler, currentEvents, [view, event]);
    });
  }

  return wrapped as HandleDomEvents;
}

function buildPooledEditorProps(bindingsRef: {
  current: PromptEditorDynamicBindings;
}): EditorOptions["editorProps"] {
  return {
    handleDOMEvents: buildPooledDomEvents(bindingsRef),
    transformCopied: (slice, view) => {
      const handler =
        bindingsRef.current.editorOptions.editorProps?.transformCopied;

      return handler ? handler(slice, view) : slice;
    },
    clipboardTextSerializer: (slice, view) => {
      const handler =
        bindingsRef.current.editorOptions.editorProps?.clipboardTextSerializer;

      return handler ? handler(slice, view) : "";
    },
    handleClick: (view, pos, event) =>
      bindingsRef.current.editorOptions.editorProps?.handleClick?.(
        view,
        pos,
        event,
      ) ?? false,
    handleKeyDown: (view, event) =>
      bindingsRef.current.editorOptions.editorProps?.handleKeyDown?.(
        view,
        event,
      ) ?? false,
    handleTextInput: (view, from, to, text, deflt) =>
      bindingsRef.current.editorOptions.editorProps?.handleTextInput?.(
        view,
        from,
        to,
        text,
        deflt,
      ) ?? false,
    handleDrop: (view, event, slice, moved) =>
      bindingsRef.current.editorOptions.editorProps?.handleDrop?.(
        view,
        event,
        slice,
        moved,
      ) ?? false,
    handlePaste: (view, event, slice) =>
      bindingsRef.current.editorOptions.editorProps?.handlePaste?.(
        view,
        event,
        slice,
      ) ?? false,
  };
}

function createPooledPromptEditor(): PooledPromptEditor {
  const bindingsRef: { current: PromptEditorDynamicBindings } = {
    current: INERT_BINDINGS,
  };

  const editor = new Editor({
    extensions: [
      ...promptEditorExtensions({
        getPlaceholder: () => bindingsRef.current.getPlaceholder(),
        getDecorationSources: () => bindingsRef.current.getDecorationSources(),
        getDraftObservers: () => bindingsRef.current.getDraftObservers(),
      }),
      createPromptThreadLinkPasteExtension({
        getOrigins: () => bindingsRef.current.getOrigins(),
        getCachedThread: (threadId) =>
          bindingsRef.current.getCachedThread(threadId),
        resolveThreads: (threadIds, signal) =>
          bindingsRef.current.resolveThreads(threadIds, signal),
      }),
      AttachmentHistory.configure({
        onChange: (id, present) =>
          bindingsRef.current.onAttachmentHistoryChange(id, present),
      }),
      PromptImageAnchorSync.configure({
        handlers: {
          resolvePending: (path) =>
            bindingsRef.current.imageAnchorHandlers.resolvePending(path),
          onAnchorsRemoved: (anchors) =>
            bindingsRef.current.imageAnchorHandlers.onAnchorsRemoved(anchors),
          onAnchorsAdded: (anchors) =>
            bindingsRef.current.imageAnchorHandlers.onAnchorsAdded(anchors),
        },
      }),
    ],
    content: "",
    editorProps: buildPooledEditorProps(bindingsRef),
    onBeforeCreate: (props) =>
      bindingsRef.current.editorOptions.onBeforeCreate?.(props),
    onCreate: (props) => bindingsRef.current.editorOptions.onCreate?.(props),
    onUpdate: (props) => bindingsRef.current.editorOptions.onUpdate?.(props),
    onSelectionUpdate: (props) =>
      bindingsRef.current.editorOptions.onSelectionUpdate?.(props),
    onTransaction: (props) =>
      bindingsRef.current.editorOptions.onTransaction?.(props),
    onFocus: (props) => bindingsRef.current.editorOptions.onFocus?.(props),
    onBlur: (props) => bindingsRef.current.editorOptions.onBlur?.(props),
    onDestroy: () => bindingsRef.current.editorOptions.onDestroy?.(),
    onContentError: (props) =>
      bindingsRef.current.editorOptions.onContentError?.(props),
    onDrop: (event, slice, moved) =>
      bindingsRef.current.editorOptions.onDrop?.(event, slice, moved),
    onPaste: (event, slice) =>
      bindingsRef.current.editorOptions.onPaste?.(event, slice),
  });

  return { editor, bindingsRef };
}

function applyInitialAttributes(
  editor: Editor,
  attributes: EditorOptions["editorProps"]["attributes"],
): void {
  if (!attributes || typeof attributes === "function") return;

  const dom = editor.view.dom;

  for (const [key, value] of Object.entries(attributes)) {
    if (value === undefined || value === null) {
      dom.removeAttribute(key);
    } else if (dom.getAttribute(key) !== String(value)) {
      dom.setAttribute(key, String(value));
    }
  }
}

function cancelScheduledWarmup(): void {
  if (warmupHandle === null || typeof window === "undefined") return;

  if (warmupHandle.kind === "foreground-wait") {
    warmupHandle.cancel();
  } else if (
    warmupHandle.kind === "idle" &&
    typeof window.cancelIdleCallback === "function"
  ) {
    window.cancelIdleCallback(warmupHandle.id);
  } else {
    window.clearTimeout(warmupHandle.id);
  }

  warmupHandle = null;
}

function pruneDestroyedStandbyEditors(): void {
  for (let index = standbyEditors.length - 1; index >= 0; index -= 1) {
    if (standbyEditors[index]!.editor.isDestroyed) {
      standbyEditors.splice(index, 1);
    }
  }
}

export function hasWarmPromptEditor(): boolean {
  pruneDestroyedStandbyEditors();

  return standbyEditors.length > 0;
}

function isStandbyPoolFull(): boolean {
  pruneDestroyedStandbyEditors();

  return standbyEditors.length >= STANDBY_POOL_CAPACITY;
}

export function schedulePromptEditorWarmup(delayMs = 0): void {
  if (import.meta.env.VITEST || typeof window === "undefined") {
    return;
  }

  if (isStandbyPoolFull()) {
    return;
  }

  if (warmupHandle !== null) {
    if (delayMs === 0 && warmupHandle.delayed) {
      cancelScheduledWarmup();
    } else {
      return;
    }
  }

  const warm = () => {
    warmupHandle = null;

    if (isStandbyPoolFull()) return;

    if (isForegroundThreadOpenBusy()) {
      enqueueIdle();

      return;
    }

    standbyEditors.push(createPooledPromptEditor());

    if (!isStandbyPoolFull()) {
      enqueueIdle();
    }
  };

  const enqueueIdle = () => {
    const schedule = () => {
      if (isStandbyPoolFull() || warmupHandle !== null) return;

      if (typeof window.requestIdleCallback === "function") {
        warmupHandle = {
          kind: "idle",
          id: window.requestIdleCallback(warm, { timeout: 2_000 }),
          delayed: false,
        };
      } else {
        warmupHandle = {
          kind: "timeout",
          id: window.setTimeout(warm, 50),
          delayed: false,
        };
      }
    };

    if (isForegroundThreadOpenBusy()) {
      let cancelled = false;
      warmupHandle = {
        kind: "foreground-wait",
        delayed: false,
        cancel: () => {
          cancelled = true;
        },
      };
      void whenForegroundThreadIdle().then(() => {
        if (cancelled) return;
        warmupHandle = null;
        schedule();
      });

      return;
    }

    schedule();
  };

  if (delayMs > 0) {
    warmupHandle = {
      kind: "timeout",
      delayed: true,
      id: window.setTimeout(() => {
        warmupHandle = null;

        if (isStandbyPoolFull()) return;
        enqueueIdle();
      }, delayMs),
    };

    return;
  }

  enqueueIdle();
}

export interface ClaimedPromptEditor {
  editor: Editor;
  updateBindings: (next: PromptEditorDynamicBindings) => void;
  destroy: () => void;
}

export function claimPromptEditor(
  bindings: PromptEditorDynamicBindings,
  initialContent: JSONContent | string,
): ClaimedPromptEditor {
  pruneDestroyedStandbyEditors();
  const pooled = standbyEditors.pop() ?? createPooledPromptEditor();

  const { editor, bindingsRef } = pooled;
  bindingsRef.current = bindings;
  applyInitialAttributes(
    editor,
    bindings.editorOptions.editorProps?.attributes,
  );

  if (!isEmptyInitialContent(initialContent)) {
    const doc = editor.schema.nodeFromJSON(initialContent);
    editor.view.updateState(
      EditorState.create({
        doc,
        plugins: editor.state.plugins,
      }),
    );
  }

  bindings.editorOptions.onCreate?.({ editor });
  schedulePromptEditorWarmup(0);

  let destroyed = false;

  return {
    editor,
    updateBindings: (next) => {
      if (destroyed) return;
      bindingsRef.current = next;
    },
    destroy: () => {
      if (destroyed) return;
      destroyed = true;
      bindingsRef.current = INERT_BINDINGS;

      if (!editor.isDestroyed) {
        editor.destroy();
      }

      schedulePromptEditorWarmup(0);
    },
  };
}

export function resetPromptEditorPoolForTest(): void {
  cancelScheduledWarmup();

  while (standbyEditors.length > 0) {
    const current = standbyEditors.pop()!;
    current.bindingsRef.current = INERT_BINDINGS;

    if (!current.editor.isDestroyed) {
      current.editor.destroy();
    }
  }
}
