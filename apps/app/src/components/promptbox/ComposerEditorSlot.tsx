import {
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type HTMLProps,
  type PointerEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { createContentComponent, type Editor } from "@tiptap/react";
import { useKeptThreadLifecycle } from "@/lib/kept-thread-lifecycle";
import { COARSE_POINTER_TEXT_BASE_CLASS } from "@omnyo/shared-ui/coarse-pointer-sizing";
import { Icon } from "@omnyo/shared-ui/icon";
import { cn } from "@omnyo/shared-ui/lib/utils";
import {
  PromptMentionLinkContext,
  type PromptMentionLinkResolver,
} from "./editor/prompt-mention-link";

type ContentComponent = ReturnType<typeof createContentComponent>;

type PersistentEditor = Editor & {
  contentComponent?: ContentComponent | null;
  isEditorContentInitialized?: boolean;
};

function EditorNodeViewPortals({
  contentComponent,
}: {
  contentComponent: ContentComponent;
}) {
  const renderers = useSyncExternalStore(
    contentComponent.subscribe,
    contentComponent.getSnapshot,
    contentComponent.getServerSnapshot,
  );

  return <>{Object.values(renderers)}</>;
}

function detachPersistentEditorContent(editor: PersistentEditor): void {
  editor.isEditorContentInitialized = false;

  if (!editor.isDestroyed) {
    editor.view.setProps({ nodeViews: {} });
  }

  editor.contentComponent = null;

  try {
    const parent = editor.view.dom?.parentNode;

    if (!parent) return;
    const replacement = document.createElement("div");
    replacement.append(...parent.childNodes);
    editor.setOptions({ element: replacement });
  } catch {
    return;
  }
}

function PersistentEditorContent({
  editor,
  ...rest
}: HTMLProps<HTMLDivElement> & { editor: Editor | null }) {
  const containerRef = useRef<HTMLDivElement>(null);
  const keptLifecycle = useKeptThreadLifecycle();

  const [contentComponent, setContentComponent] =
    useState<ContentComponent | null>(null);

  useLayoutEffect(() => {
    const persistentEditor = editor as PersistentEditor | null;
    const container = containerRef.current;

    if (!persistentEditor || persistentEditor.isDestroyed || !container) {
      setContentComponent(null);

      return;
    }

    const dom = persistentEditor.view.dom;
    const parent = dom?.parentNode ?? null;

    if (dom && parent !== container) {
      if (parent !== null) {
        container.append(...parent.childNodes);
      } else {
        container.append(dom);
      }

      persistentEditor.setOptions({ element: container });
    }

    if (!persistentEditor.contentComponent) {
      persistentEditor.contentComponent = createContentComponent();
      persistentEditor.createNodeViews();
      persistentEditor.isEditorContentInitialized = true;
    }

    setContentComponent(persistentEditor.contentComponent);

    return () => {
      if (keptLifecycle !== null && !persistentEditor.isDestroyed) {
        return;
      }

      detachPersistentEditorContent(persistentEditor);
      setContentComponent(null);
    };
  }, [editor, keptLifecycle]);

  return (
    <>
      <div ref={containerRef} {...rest} />
      {contentComponent ? (
        <EditorNodeViewPortals contentComponent={contentComponent} />
      ) : null}
    </>
  );
}

export type ComposerEditorLayout = "thread" | "root-compose";

export const COMPOSER_EDITOR_AVAILABLE_HEIGHT_PROPERTY =
  "--composer-editor-available-height";

const DEFAULT_EDITOR_MAX_HEIGHT =
  "calc(var(--omnyo-shell-height, 100dvh) * 0.2 - var(--composer-chrome-height, 3rem))";

const EXPANDED_EDITOR_MAX_HEIGHT: Record<ComposerEditorLayout, string> = {
  thread: "calc(var(--omnyo-shell-height, 100dvh) * 0.5 - 3rem)",
  "root-compose":
    "min(max(20rem, calc(var(--omnyo-shell-height, 100dvh) * 0.25)), calc(var(--omnyo-shell-height, 100dvh) * 0.6 - 8rem))",
};

export function blurPromptEditor(editor: Editor | null | undefined): void {
  editor?.view.dom.blur();
  window.getSelection()?.removeAllRanges();
}

export function ComposerEditorSlot({
  editor,
  scrollContainerRef,
  hasDraft,
  onResizeEditor,
  inputLocked,
  isCompactLayout,
  minHeight,
  layout,
  resolveMentionLink,
  leadingInset,
  suggestion,
  suggestionTitle,
  animateSuggestion,
  onPointerDown,
}: {
  editor: Editor | null;
  scrollContainerRef: RefObject<HTMLDivElement | null>;
  hasDraft: boolean;
  onResizeEditor: () => void;
  inputLocked: boolean;
  isCompactLayout: boolean;
  minHeight: number;
  layout: ComposerEditorLayout;
  resolveMentionLink: PromptMentionLinkResolver | undefined;
  leadingInset: boolean;
  suggestion: ReactNode;
  suggestionTitle?: string;
  animateSuggestion: boolean;
  onPointerDown: (event: PointerEvent<HTMLDivElement>) => void;
}) {
  const [heightMode, setHeightMode] = useState<"fits" | "limited" | "expanded">(
    "fits",
  );

  const expanded = heightMode === "expanded";

  useLayoutEffect(() => {
    const scroller = scrollContainerRef.current;

    if (!scroller || layout !== "thread" || !hasDraft) return;

    const updateFade = () => {
      scroller.toggleAttribute("data-scrolled-above", scroller.scrollTop > 0);
    };

    updateFade();
    scroller.addEventListener("scroll", updateFade, { passive: true });

    return () => {
      scroller.removeEventListener("scroll", updateFade);
      scroller.removeAttribute("data-scrolled-above");
    };
  }, [hasDraft, layout, scrollContainerRef]);

  useLayoutEffect(() => {
    const scroller = scrollContainerRef.current;
    const form = scroller?.closest("form");

    if (!scroller || !form || isCompactLayout || !hasDraft) {
      setHeightMode("fits");

      return;
    }

    let lastChromeHeight: number | null = null;

    const measure = () => {
      const clientHeight = scroller.clientHeight;

      if (!clientHeight || form.style.height) return;

      const formOffsetHeight = form.offsetHeight;
      const scrollerOffsetHeight = scroller.offsetHeight;
      const scrollHeight = scroller.scrollHeight;
      const chrome = formOffsetHeight - scrollerOffsetHeight;

      if (chrome !== lastChromeHeight) {
        lastChromeHeight = chrome;
        scroller.style.setProperty("--composer-chrome-height", `${chrome}px`);
      }

      if (heightMode !== "expanded") {
        setHeightMode(scrollHeight > clientHeight ? "limited" : "fits");
      }
    };

    if (heightMode !== "fits") onResizeEditor();

    if (typeof ResizeObserver === "undefined") {
      const fallbackFrame = requestAnimationFrame(measure);

      return () => cancelAnimationFrame(fallbackFrame);
    }

    let frame = requestAnimationFrame(measure);

    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    });

    observer.observe(form);
    observer.observe(scroller);

    if (editor && !editor.isDestroyed) observer.observe(editor.view.dom);

    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [
    editor,
    hasDraft,
    heightMode,
    isCompactLayout,
    onResizeEditor,
    scrollContainerRef,
  ]);

  const maxHeight = expanded
    ? EXPANDED_EDITOR_MAX_HEIGHT[layout]
    : DEFAULT_EDITOR_MAX_HEIGHT;

  const style: CSSProperties = {
    minHeight: isCompactLayout ? "48px" : `${minHeight}px`,
    height: isCompactLayout ? "48px" : undefined,
    maxHeight: isCompactLayout
      ? "48px"
      : `min(${maxHeight}, var(${COMPOSER_EDITOR_AVAILABLE_HEIGHT_PROPERTY}, 100dvh))`,
  };

  return (
    <>
      {heightMode !== "fits" && (
        <button
          type="button"
          data-promptbox-resize=""
          aria-label={expanded ? "Collapse editor" : "Expand editor"}
          aria-expanded={expanded}
          className="mx-auto flex h-6 w-1/2 cursor-pointer items-center justify-center gap-1 rounded-md text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => {
            setHeightMode(expanded ? "limited" : "expanded");
          }}
        >
          <span className="h-px w-6 bg-current opacity-50" />
          <Icon
            name={expanded ? "ChevronDown" : "ChevronUp"}
            className="size-4"
          />
          <span className="h-px w-6 bg-current opacity-50" />
        </button>
      )}
      <div
        ref={scrollContainerRef}
        data-promptbox-editor-scroll=""
        title={suggestionTitle}
        aria-busy={inputLocked || undefined}
        onPointerDown={onPointerDown}
        className={cn(
          "relative grid w-full min-w-0 grid-cols-[minmax(0,1fr)] overflow-x-hidden overflow-y-auto bg-transparent px-4 py-2 outline-none",
          leadingInset && "pl-2.5",
          COARSE_POINTER_TEXT_BASE_CLASS,
          "md:text-base",
          "leading-relaxed",
          isCompactLayout && "h-12 overflow-hidden pb-0 pr-2 pt-0",
        )}
        style={style}
      >
        {suggestion === null ? null : (
          <div
            data-promptbox-suggestion=""
            className={cn(
              "pointer-events-none relative z-10 flex min-w-0 items-start leading-[1.7] [grid-area:1/1]",
              animateSuggestion &&
                "animate-in fade-in-0 duration-(--motion-duration-fast)",
            )}
          >
            {suggestion}
          </div>
        )}
        <PromptMentionLinkContext.Provider value={resolveMentionLink ?? null}>
          <PersistentEditorContent
            editor={editor}
            onKeyDown={(event) => {
              if (event.key !== "Escape") return;

              if (editor === null || editor.isEditable) return;
              event.preventDefault();
              blurPromptEditor(editor);
            }}
            data-promptbox-editor-content=""
            data-promptbox-compact-content={isCompactLayout ? "" : undefined}
            className={cn(
              "h-full min-h-full min-w-0 [grid-area:1/1]",
              isCompactLayout && "flex items-center",
              "[&_.ProseMirror]:min-h-full [&_.ProseMirror]:leading-[1.7] [&_.ProseMirror]:break-words [&_.ProseMirror]:outline-none",
              "[&_.ProseMirror_p]:m-0",
              "[&_.ProseMirror_blockquote]:my-1 [&_.ProseMirror_blockquote]:border-l-2 [&_.ProseMirror_blockquote]:border-surface-selected-border [&_.ProseMirror_blockquote]:pl-3 [&_.ProseMirror_blockquote]:text-muted-foreground",
              "[&_.ProseMirror_p.is-editor-empty:first-child::before]:pointer-events-none",
              "[&_.ProseMirror_p.is-editor-empty:first-child::before]:float-left",
              "[&_.ProseMirror_p.is-editor-empty:first-child::before]:h-0",
              "[&_.ProseMirror_p.is-editor-empty:first-child::before]:text-subtle-foreground",
              "[&_.ProseMirror_p.is-editor-empty:first-child::before]:font-light",
            )}
          />
        </PromptMentionLinkContext.Provider>
      </div>
    </>
  );
}
