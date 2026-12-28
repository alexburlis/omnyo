import { useLayoutEffect, useRef, useState } from "react";
import { Editor, type EditorOptions, type JSONContent } from "@tiptap/react";
import { useKeptThreadLifecycle } from "@/lib/kept-thread-lifecycle";
import {
  claimPromptEditor,
  type ClaimedPromptEditor,
  type PromptEditorDynamicBindings,
} from "./prompt-editor-pool";

type HandleDomEvents = NonNullable<
  EditorOptions["editorProps"]["handleDOMEvents"]
>;

function wrapDomEvents(
  initialEvents: HandleDomEvents | undefined,
  optionsRef: { current: Partial<EditorOptions> },
): HandleDomEvents | undefined {
  if (!initialEvents) return undefined;

  const wrapped: Partial<Record<keyof HandleDomEvents, unknown>> = {};

  for (const eventName of Object.keys(initialEvents)) {
    Reflect.set(wrapped, eventName, (view: unknown, event: unknown) => {
      const currentEvents = optionsRef.current.editorProps?.handleDOMEvents;

      const handler = currentEvents
        ? Reflect.get(currentEvents, eventName)
        : undefined;

      if (typeof handler !== "function") return false;

      return Reflect.apply(handler, currentEvents, [view, event]);
    });
  }

  return wrapped as HandleDomEvents;
}

function buildStableEditorProps(optionsRef: {
  current: Partial<EditorOptions>;
}): EditorOptions["editorProps"] {
  const initialProps = optionsRef.current.editorProps ?? {};
  const stableProps: EditorOptions["editorProps"] = {};

  if (initialProps.attributes !== undefined) {
    stableProps.attributes = initialProps.attributes;
  }

  const domEvents = wrapDomEvents(initialProps.handleDOMEvents, optionsRef);

  if (domEvents !== undefined) {
    stableProps.handleDOMEvents = domEvents;
  }

  if (initialProps.transformCopied !== undefined) {
    stableProps.transformCopied = (slice, view) => {
      const handler = optionsRef.current.editorProps?.transformCopied;

      return handler ? handler(slice, view) : slice;
    };
  }

  if (initialProps.clipboardTextSerializer !== undefined) {
    stableProps.clipboardTextSerializer = (slice, view) => {
      const handler = optionsRef.current.editorProps?.clipboardTextSerializer;

      return handler ? handler(slice, view) : "";
    };
  }

  if (initialProps.handleClick !== undefined) {
    stableProps.handleClick = (view, pos, event) =>
      optionsRef.current.editorProps?.handleClick?.(view, pos, event) ?? false;
  }

  if (initialProps.handleKeyDown !== undefined) {
    stableProps.handleKeyDown = (view, event) =>
      optionsRef.current.editorProps?.handleKeyDown?.(view, event) ?? false;
  }

  if (initialProps.handleTextInput !== undefined) {
    stableProps.handleTextInput = (view, from, to, text, deflt) =>
      optionsRef.current.editorProps?.handleTextInput?.(
        view,
        from,
        to,
        text,
        deflt,
      ) ?? false;
  }

  if (initialProps.handleDrop !== undefined) {
    stableProps.handleDrop = (view, event, slice, moved) =>
      optionsRef.current.editorProps?.handleDrop?.(view, event, slice, moved) ??
      false;
  }

  if (initialProps.handlePaste !== undefined) {
    stableProps.handlePaste = (view, event, slice) =>
      optionsRef.current.editorProps?.handlePaste?.(view, event, slice) ??
      false;
  }

  return stableProps;
}

function buildStableEditorOptions(optionsRef: {
  current: Partial<EditorOptions>;
}): Partial<EditorOptions> {
  const initial = optionsRef.current;

  return {
    extensions: initial.extensions ?? [],
    content: initial.content ?? "",
    editorProps: buildStableEditorProps(optionsRef),
    onBeforeCreate: (props) => optionsRef.current.onBeforeCreate?.(props),
    onCreate: (props) => optionsRef.current.onCreate?.(props),
    onUpdate: (props) => optionsRef.current.onUpdate?.(props),
    onSelectionUpdate: (props) => optionsRef.current.onSelectionUpdate?.(props),
    onTransaction: (props) => optionsRef.current.onTransaction?.(props),
    onFocus: (props) => optionsRef.current.onFocus?.(props),
    onBlur: (props) => optionsRef.current.onBlur?.(props),
    onDestroy: () => optionsRef.current.onDestroy?.(),
    onContentError: (props) => optionsRef.current.onContentError?.(props),
    onDrop: (event, slice, moved) =>
      optionsRef.current.onDrop?.(event, slice, moved),
    onPaste: (event, slice) => optionsRef.current.onPaste?.(event, slice),
  };
}

export function usePersistentTipTapEditor(
  options: Partial<EditorOptions>,
  poolConfig?: {
    bindings: PromptEditorDynamicBindings;
    initialContent: JSONContent | string;
  },
): Editor | null {
  const latestOptionsRef = useRef(options);
  latestOptionsRef.current = options;
  const latestBindingsRef = useRef(poolConfig?.bindings ?? null);
  latestBindingsRef.current = poolConfig?.bindings ?? null;
  const initialContentRef = useRef(poolConfig?.initialContent ?? "");
  initialContentRef.current = poolConfig?.initialContent ?? "";
  const keptLifecycle = useKeptThreadLifecycle();
  const editorRef = useRef<Editor | null>(null);
  const claimedRef = useRef<ClaimedPromptEditor | null>(null);
  const [editor, setEditor] = useState<Editor | null>(null);
  const destroyTimerRef = useRef<number | null>(null);
  const unregisterEvictionRef = useRef<(() => void) | null>(null);

  if (claimedRef.current !== null && poolConfig !== undefined) {
    claimedRef.current.updateBindings(poolConfig.bindings);
  }

  useLayoutEffect(() => {
    if (destroyTimerRef.current !== null) {
      window.clearTimeout(destroyTimerRef.current);
      destroyTimerRef.current = null;
    }

    if (editorRef.current === null || editorRef.current.isDestroyed) {
      let instance: Editor;
      let claimed: ClaimedPromptEditor | null = null;

      if (latestBindingsRef.current !== null) {
        claimed = claimPromptEditor(
          latestBindingsRef.current,
          initialContentRef.current,
        );
        instance = claimed.editor;
        claimedRef.current = claimed;
      } else {
        instance = new Editor(buildStableEditorOptions(latestOptionsRef));
        claimedRef.current = null;
      }

      editorRef.current = instance;
      setEditor(instance);

      unregisterEvictionRef.current?.();

      if (keptLifecycle !== null) {
        unregisterEvictionRef.current = keptLifecycle.registerCleanup(() => {
          unregisterEvictionRef.current = null;

          if (editorRef.current === instance) {
            editorRef.current = null;
            claimedRef.current = null;
          }

          if (claimed !== null) {
            claimed.destroy();
          } else if (!instance.isDestroyed) {
            instance.destroy();
          }
        });
      } else {
        unregisterEvictionRef.current = null;
      }
    }

    return () => {
      const current = editorRef.current;
      const currentClaimed = claimedRef.current;

      if (keptLifecycle !== null) {
        if (
          current &&
          !current.isDestroyed &&
          current.view.dom.contains(document.activeElement)
        ) {
          current.view.dom.blur();
        }

        return;
      }

      destroyTimerRef.current = window.setTimeout(() => {
        destroyTimerRef.current = null;

        if (currentClaimed !== null) {
          currentClaimed.destroy();
        } else if (current && !current.isDestroyed) {
          current.destroy();
        }

        if (editorRef.current === current) {
          editorRef.current = null;
          claimedRef.current = null;
          setEditor(null);
        }
      }, 1);
    };
  }, [keptLifecycle]);

  return editor;
}
