import type { DragEvent as ReactDragEvent } from "react";

/** Receives files dropped elsewhere in a chat, outside its composer. */
type ComposerFileDropHandler = (files: File[]) => void;

const composers = new Map<HTMLElement, ComposerFileDropHandler>();

export function isFileDrag(dataTransfer: DataTransfer | null): boolean {
  return dataTransfer?.types.includes("Files") ?? false;
}

const ACTIVE_ATTRIBUTE = "data-file-drop-active";

/** The one element lit while files are dragged, and the region that keeps it lit. */
let highlight: { element: HTMLElement; region: HTMLElement } | null = null;

let listening = false;

export function clearFileDropHighlight(): void {
  highlight?.element.removeAttribute(ACTIVE_ATTRIBUTE);
  highlight = null;
}

function leavesWindow(event: DragEvent): boolean {
  if (event.relatedTarget !== null) return false;
  const { clientX: x, clientY: y } = event;

  return (
    (x === 0 && y === 0) ||
    x < 0 ||
    y < 0 ||
    x >= window.innerWidth ||
    y >= window.innerHeight
  );
}

function clearWhenDragLeavesRegion(event: DragEvent): void {
  if (highlight === null) return;

  if (
    event.type === "dragover" &&
    event.target instanceof Node &&
    highlight.region.contains(event.target)
  )
    return;

  if (event.type === "dragleave" && !leavesWindow(event)) return;
  clearFileDropHighlight();
}

/**
 * Lights `element` while files are dragged over `region`. It goes dark when
 * the drag moves elsewhere, leaves the window, or ends.
 */
export function showFileDropHighlight(
  element: HTMLElement,
  region: HTMLElement = element,
): void {
  if (!listening) {
    listening = true;
    window.addEventListener("dragover", clearWhenDragLeavesRegion);
    window.addEventListener("dragleave", clearWhenDragLeavesRegion);
    window.addEventListener("drop", clearFileDropHighlight, true);
    window.addEventListener("dragend", clearFileDropHighlight, true);
  }

  if (highlight?.element !== element) clearFileDropHighlight();
  element.setAttribute(ACTIVE_ATTRIBUTE, "");
  highlight = { element, region };
}

/** Lets a chat surface forward dropped files and folders to this composer. */
export function registerComposerFileDrop(
  form: HTMLElement,
  handler: ComposerFileDropHandler,
): () => void {
  composers.set(form, handler);

  return () => {
    if (composers.get(form) === handler) composers.delete(form);
  };
}

/**
 * Finds the chat's own composer: the one in the chat footer when there is
 * one, otherwise the only composer in the surface. Several unmarked
 * composers are ambiguous, so the drop is left alone.
 */
function findComposerForm(surface: HTMLElement): HTMLElement | null {
  const registered = Array.from(
    surface.querySelectorAll<HTMLElement>("form[data-promptbox]"),
  ).filter((form) => composers.has(form));

  const footer = registered.find((form) => form.closest(".chat-prompt-box"));
  const form = footer ?? (registered.length === 1 ? registered[0] : undefined);

  return form ?? null;
}

/**
 * Drop handlers for a chat surface: files or folders dropped anywhere in it
 * go to its composer, as if they had been dropped on the composer itself.
 * Targets inside the surface that handle a drop themselves keep it.
 */
export const chatFileDropSurfaceProps = {
  onDragOver(event: ReactDragEvent<HTMLElement>) {
    if (!isFileDrag(event.dataTransfer)) return;
    const form = findComposerForm(event.currentTarget);

    if (form === null) return;

    if (event.defaultPrevented) {
      if (
        highlight?.element === form &&
        !(event.target instanceof Node && form.contains(event.target))
      )
        clearFileDropHighlight();

      return;
    }

    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
    showFileDropHighlight(form, event.currentTarget);
  },
  onDrop(event: ReactDragEvent<HTMLElement>) {
    if (event.defaultPrevented || !isFileDrag(event.dataTransfer)) return;
    const form = findComposerForm(event.currentTarget);
    const composer = form === null ? undefined : composers.get(form);

    if (composer === undefined) return;
    event.preventDefault();
    clearFileDropHighlight();
    const files = Array.from(event.dataTransfer.files);

    if (files.length > 0) composer(files);
  },
};
