import { Extension } from "@tiptap/core";
import { closeHistory } from "@tiptap/pm/history";
import { dropCursor } from "@tiptap/pm/dropcursor";
import type { EditorView } from "@tiptap/pm/view";
import { nanoid } from "nanoid";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import {
  Plugin,
  PluginKey,
  TextSelection,
  type Transaction,
} from "@tiptap/pm/state";
import type { JSONContent } from "@tiptap/react";
import {
  promptImageAliasNumber,
  promptImageAnchorText,
} from "@omnyo/client-core";
import { AttachmentHistoryStep } from "./attachment-history";
import { parsePromptEditorMentionAttrs } from "./prompt-editor-serialization";

export const PENDING_IMAGE_ANCHOR_PREFIX = "pending-image:";

export const IMAGE_ANCHOR_DRAG_TYPE = "application/x-omnyo-image-anchor";

const promptImageAnchorSyncKey = new PluginKey<boolean>(
  "promptImageAnchorSync",
);

const IMAGE_MOVE_TYPE = "application/x-omnyo-move-image-anchor";

const imageMoves = new WeakMap<
  EditorView,
  { id: string; getPos: () => number | undefined; node: ProseMirrorNode }
>();

export function beginImageMove(
  view: EditorView,
  getPos: () => number | undefined,
  transfer: DataTransfer,
) {
  const pos = getPos();
  const node = pos === undefined ? null : view.state.doc.nodeAt(pos);

  if (!view.editable || !node || !promptImageAnchorFromAttrs(node.attrs))
    return;
  const id = nanoid();
  imageMoves.set(view, { id, getPos, node });
  transfer.effectAllowed = "move";
  transfer.setData(IMAGE_MOVE_TYPE, id);
}

export function endImageMove(view: EditorView) {
  imageMoves.delete(view);
}

function dropImageMove(view: EditorView, event: DragEvent): boolean {
  const id = event.dataTransfer?.getData(IMAGE_MOVE_TYPE);

  if (!id) return false;
  event.preventDefault();
  const move = imageMoves.get(view);

  if (!view.editable || move?.id !== id) return true;
  endImageMove(view);
  const from = move.getPos();

  const target = view.posAtCoords({
    left: event.clientX,
    top: event.clientY,
  })?.pos;

  if (
    from === undefined ||
    target === undefined ||
    view.state.doc.nodeAt(from) !== move.node
  )
    return true;
  const end = from + move.node.nodeSize;

  if (target >= from && target <= end) return true;

  const tr = closeHistory(view.state.tr).delete(from, end);
  const to = tr.mapping.map(target);

  if (!tr.doc.resolve(to).parent.inlineContent) return true;
  tr.insert(to, move.node);
  tr.setSelection(TextSelection.near(tr.doc.resolve(to + move.node.nodeSize)));
  view.dispatch(tr.setMeta("uiEvent", "drop").scrollIntoView());
  view.dispatch(closeHistory(view.state.tr));
  view.focus();

  return true;
}

export interface PromptImageAnchorRef {
  label: string;
  path: string;
}

export interface PromptImageAnchorSyncHandlers {
  resolvePending: (path: string) => PromptImageAnchorRef | "failed" | null;
  onAnchorsRemoved: (anchors: PromptImageAnchorRef[]) => string[];
  onAnchorsAdded: (anchors: PromptImageAnchorRef[]) => string[];
}

export function promptImageAnchorFromAttrs(
  attrs: ProseMirrorNode["attrs"],
): PromptImageAnchorRef | null {
  const parsed = parsePromptEditorMentionAttrs(attrs);

  if (!parsed || parsed.resource.kind !== "attachment") return null;
  const { label, path } = parsed.resource;

  return promptImageAliasNumber(label) !== null &&
    parsed.serializedText === promptImageAnchorText(label)
    ? { label, path }
    : null;
}

export function promptImageAnchorContent(
  anchor: PromptImageAnchorRef,
): JSONContent {
  return {
    type: "mention",
    attrs: {
      resource: { kind: "attachment", path: anchor.path, label: anchor.label },
      serializedText: promptImageAnchorText(anchor.label),
    },
  };
}

export function pendingImageAnchorPath(batchId: string, index: number): string {
  return `${PENDING_IMAGE_ANCHOR_PREFIX}${batchId}:${index}`;
}

export function isPendingImageAnchorPath(path: string): boolean {
  return path.startsWith(PENDING_IMAGE_ANCHOR_PREFIX);
}

interface PositionedAnchor {
  pos: number;
  node: ProseMirrorNode;
  anchor: PromptImageAnchorRef;
}

const imageAnchors = new WeakMap<
  ProseMirrorNode,
  readonly PositionedAnchor[]
>();

export function collectPromptImageAnchors(
  doc: ProseMirrorNode,
): readonly PositionedAnchor[] {
  const cached = imageAnchors.get(doc);

  if (cached) return cached;
  const anchors: PositionedAnchor[] = [];

  doc.descendants((node, pos) => {
    if (node.type.name !== "mention") return;
    const anchor = promptImageAnchorFromAttrs(node.attrs);

    if (anchor) anchors.push({ pos, node, anchor });
  });

  imageAnchors.set(doc, anchors);

  return anchors;
}

export function markPromptImageAnchorSync(tr: Transaction): Transaction {
  return tr.setMeta(promptImageAnchorSyncKey, true);
}

function trackedAnchors(positions: readonly PositionedAnchor[]) {
  const anchors = new Map<string, PromptImageAnchorRef>();

  for (const { anchor } of positions)
    anchors.set(`${anchor.label}\0${anchor.path}`, anchor);

  return anchors;
}

function isUserEdit(transaction: Transaction): boolean {
  return (
    transaction.getMeta("history$") === undefined &&
    transaction.getMeta("addToHistory") !== false &&
    transaction.getMeta(promptImageAnchorSyncKey) !== true
  );
}

function transactionMayAddImageAnchor(
  transaction: Transaction,
  newDoc: ProseMirrorNode,
): boolean {
  for (const step of transaction.steps) {
    if (!("slice" in step)) {
      return collectPromptImageAnchors(newDoc).length > 0;
    }

    const slice = (step as { slice?: { content?: ProseMirrorNode } }).slice;

    if (!slice?.content) continue;

    let found = false;
    slice.content.descendants((node) => {
      if (
        node.type.name === "mention" &&
        promptImageAnchorFromAttrs(node.attrs)
      ) {
        found = true;

        return false;
      }

      return true;
    });

    if (found) return true;
  }

  return false;
}

export const PromptImageAnchorSync = Extension.create<{
  handlers: PromptImageAnchorSyncHandlers | null;
}>({
  name: "promptImageAnchorSync",
  addOptions() {
    return { handlers: null };
  },
  addProseMirrorPlugins() {
    const getHandlers = () => this.options.handlers;

    return [
      dropCursor({ color: "var(--foreground)", width: 2 }),
      new Plugin<boolean>({
        key: promptImageAnchorSyncKey,
        state: {
          init: (_config, state) =>
            collectPromptImageAnchors(state.doc).length > 0,
          apply(transaction, hadAnchors, _oldState, newState) {
            if (!transaction.docChanged) return hadAnchors;

            if (hadAnchors) {
              return collectPromptImageAnchors(newState.doc).length > 0;
            }

            return transactionMayAddImageAnchor(transaction, newState.doc);
          },
        },
        props: { handleDOMEvents: { drop: dropImageMove } },
        appendTransaction(transactions, oldState, newState) {
          const handlers = getHandlers();

          if (!handlers) return null;

          const oldHasAnchors =
            promptImageAnchorSyncKey.getState(oldState) ?? false;

          const newHasAnchors =
            promptImageAnchorSyncKey.getState(newState) ?? false;

          if (!oldHasAnchors && !newHasAnchors) return null;

          const positions = collectPromptImageAnchors(newState.doc);

          if (
            transactions.some((transaction) => transaction.docChanged) &&
            transactions.every(isUserEdit)
          ) {
            const previous = collectPromptImageAnchors(oldState.doc);

            if (previous.length === 0 && positions.length === 0) return null;
            const before = trackedAnchors(previous);
            const after = trackedAnchors(positions);

            const removed = [...before].flatMap(([key, anchor]) =>
              after.has(key) ? [] : [anchor],
            );

            const added = [...after].flatMap(([key, anchor]) =>
              before.has(key) ? [] : [anchor],
            );

            const steps = [
              ...(removed.length > 0
                ? handlers.onAnchorsRemoved(removed)
                : []
              ).map((id) => new AttachmentHistoryStep(id, false)),
              ...(added.length > 0 ? handlers.onAnchorsAdded(added) : []).map(
                (id) => new AttachmentHistoryStep(id, true),
              ),
            ];

            if (steps.length > 0) {
              const tr = newState.tr;

              for (const step of steps) tr.step(step);

              return tr;
            }
          }

          if (positions.length === 0) return null;
          const tr = newState.tr;

          for (const { pos, node, anchor } of positions) {
            if (!isPendingImageAnchorPath(anchor.path)) continue;
            const resolved = handlers.resolvePending(anchor.path);

            if (resolved === null) continue;
            const from = tr.mapping.map(pos);

            if (resolved === "failed") {
              tr.delete(from, from + node.nodeSize);
              continue;
            }

            tr.setNodeMarkup(from, undefined, {
              ...node.attrs,
              ...promptImageAnchorContent(resolved).attrs,
            });
          }

          return tr.docChanged
            ? markPromptImageAnchorSync(tr.setMeta("addToHistory", false))
            : null;
        },
      }),
    ];
  },
});
