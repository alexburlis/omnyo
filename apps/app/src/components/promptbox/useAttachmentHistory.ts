import { useCallback, useEffect, useMemo, useRef, type RefObject } from "react";
import { CommandManager } from "@tiptap/core";
import { closeHistory } from "@tiptap/pm/history";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { TextSelection } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import type { Editor } from "@tiptap/react";
import { PROMPT_ATTACHMENT_MAX_BYTES } from "@omnyo/domain";
import { nanoid } from "nanoid";
import {
  isSamePromptDraftAttachment,
  nextPromptImageAlias,
  resolvePromptImageAnchor,
  type PromptDraftAttachment,
} from "@omnyo/client-core";
import { appToast } from "@/components/ui/app-toast";
import { useLatestRef } from "@/hooks/useLatestRef";
import {
  registerLocalAttachmentPreview,
  releaseLocalAttachmentPreview,
} from "@/lib/attachment-local-previews";
import {
  carryAttachmentObservation,
  noteAttachmentNativePath,
} from "@/lib/attachment-diagnostics";
import {
  getNativeFileResolver,
  hasNativeFilePaths,
  rememberNativeSelection,
  partitionNativeFiles,
} from "@/lib/native-files";
import {
  AttachmentHistoryStep,
  attachmentHistoryTransaction,
} from "./editor/attachment-history";
import {
  collectPromptImageAnchors,
  isPendingImageAnchorPath,
  markPromptImageAnchorSync,
  pendingImageAnchorPath,
  promptImageAnchorContent,
  type PromptImageAnchorRef,
  type PromptImageAnchorSyncHandlers,
} from "./editor/prompt-image-anchor";
import {
  promptEditorInlineContentFromValue,
  promptEditorValueFromDoc,
  type PromptEditorValue,
} from "./editor/prompt-editor-serialization";
import { promptAttachmentKey } from "./attachment-anchor-focus";
import {
  pendingImageAnchorPathFor,
  registerPendingImageAnchor,
  uploadedAttachmentSource,
  type PendingAttachmentUpload,
} from "./usePendingAttachmentUploads";

export interface AttachmentHistoryEntry {
  attachments: PromptDraftAttachment[] | null;
  aliases: string[];
  pendingPath?: string;
  draftKey: string | null;
  positions: number[];
  present: boolean;
}

const settledPendingImageAnchors = new Map<
  string,
  PromptImageAnchorRef | "failed"
>();

const livePendingImageBatches = new Set<string>();

const pendingImageAnchorAliases = new Map<string, string>();

export function withPendingImageAlias(
  attachment: PromptDraftAttachment,
): PromptDraftAttachment {
  if (attachment.type !== "localImage" || attachment.alias !== undefined) {
    return attachment;
  }

  const anchorPath = pendingImageAnchorPathFor(attachment);

  if (anchorPath === null) return attachment;

  const alias = pendingImageAnchorAliases.get(anchorPath);

  return alias === undefined ? attachment : { ...attachment, alias };
}

const pendingImageAnchorListenersByDraft = new Map<
  string | null,
  Set<() => void>
>();

function notifyPendingImageAnchorListeners(draftKey: string | null): void {
  const listeners = pendingImageAnchorListenersByDraft.get(draftKey);

  if (!listeners) return;

  for (const listener of listeners) listener();
}

function schedulePendingPreviewRelease(path: string): void {
  if (typeof window !== "undefined") {
    window.setTimeout(() => releaseLocalAttachmentPreview(path), 100);
  } else {
    releaseLocalAttachmentPreview(path);
  }
}

export const UNCLEAR_IMAGE_MESSAGE =
  "An image link is unclear. Remove it and add the image again.";

export function recordAttachmentHistory(
  view: EditorView,
  id: string,
  present: boolean,
): void {
  view.dispatch(attachmentHistoryTransaction(view.state.tr, id, present));
  view.dispatch(closeHistory(view.state.tr));
}

export function recordPastedTextHistory(
  editor: Editor,
  id: string,
  value: PromptEditorValue,
): void {
  const { view } = editor;
  const insert = closeHistory(view.state.tr);
  const from = view.state.selection.from;
  new CommandManager({ editor })
    .createChain(insert, true)
    .insertContent(promptEditorInlineContentFromValue(value))
    .run();
  const inserted = view.state.applyTransaction(insert).state;

  const replaced = inserted.applyTransaction(
    attachmentHistoryTransaction(
      inserted.tr.delete(insert.mapping.map(from, -1), inserted.selection.from),
      id,
      true,
    ),
  ).state;

  view.updateState(replaced.applyTransaction(closeHistory(replaced.tr)).state);
}

function uniqueAttachmentName(
  name: string,
  takenNames: ReadonlySet<string>,
): string {
  const extensionStart = name.lastIndexOf(".");
  const stem = extensionStart > 0 ? name.slice(0, extensionStart) : name;
  const extension = extensionStart > 0 ? name.slice(extensionStart) : "";
  let candidate = name;

  for (let index = 2; takenNames.has(candidate); index += 1) {
    candidate = `${stem} ${index}${extension}`;
  }

  return candidate;
}

function withUniqueAttachmentNames(
  files: readonly File[],
  existingNames: ReadonlySet<string>,
): File[] {
  const takenNames = new Set(existingNames);

  return files.map((file) => {
    const name = uniqueAttachmentName(file.name, takenNames);
    takenNames.add(name);

    if (name === file.name) return file;

    const renamed = new File([file], name, {
      type: file.type,
      lastModified: file.lastModified,
    });

    rememberNativeSelection(renamed, file);
    carryAttachmentObservation(file, renamed);

    return renamed;
  });
}

function reservedImageAliases(
  entries: ReadonlyMap<string, AttachmentHistoryEntry>,
): string[] {
  return [...entries.values()].flatMap((entry) => [
    ...entry.aliases,
    ...(entry.attachments ?? []).flatMap((attachment) =>
      attachment.alias === undefined ? [] : [attachment.alias],
    ),
  ]);
}

function pendingImageAnchorBatch(path: string): string | null {
  return isPendingImageAnchorPath(path) ? (path.split(":")[1] ?? null) : null;
}

function recordImageAnchorHistory(
  editor: Editor,
  id: string,
  anchors: readonly PromptImageAnchorRef[],
  position: number | undefined,
): void {
  const { view } = editor;
  const tr = closeHistory(view.state.tr);

  if (position !== undefined)
    tr.setSelection(
      TextSelection.near(
        tr.doc.resolve(Math.min(Math.max(position, 0), tr.doc.content.size)),
      ),
    );

  const { $from, $to } = tr.selection;
  const before = $from.nodeBefore;
  const after = $to.nodeAfter;

  const touches = (node: ProseMirrorNode | null | undefined, edge: RegExp) =>
    node !== null &&
    node !== undefined &&
    (node.type.name === "mention" ||
      (node.isText && !edge.test(node.text ?? "")));

  const content = [
    ...(touches(before, /\s$/u) ? [{ type: "text", text: " " }] : []),
    ...anchors.flatMap((anchor, index) => [
      ...(index > 0 ? [{ type: "text", text: " " }] : []),
      promptImageAnchorContent(anchor),
    ]),
    ...(touches(after, /^\s/u) ? [{ type: "text", text: " " }] : []),
  ];

  new CommandManager({ editor })
    .createChain(tr, true)
    .insertContent(content)
    .run();
  tr.step(new AttachmentHistoryStep(id, true));
  view.dispatch(markPromptImageAnchorSync(tr));
  view.dispatch(closeHistory(view.state.tr));
}

type AttachFiles =
  | ((files: File[]) => Promise<PromptDraftAttachment[]>)
  | "local-images";

interface UseAttachmentHistoryArgs {
  editorRef: RefObject<Editor | null>;
  skipEditorChangeRef: RefObject<boolean>;
  attachments: PromptDraftAttachment[];
  pendingUploads: readonly PendingAttachmentUpload[] | undefined;
  attachmentTargetHostId: string | null;
  localHostId: string | null;
  draftKey: string | null;
  highWater?: number;
  getHighWater?: () => number;
  onAttachFiles: AttachFiles | undefined;
  onUpdateAttachments:
    | ((
        updater: (current: PromptDraftAttachment[]) => PromptDraftAttachment[],
      ) => void)
    | undefined;
}

export function useAttachmentHistory({
  editorRef,
  skipEditorChangeRef,
  attachments,
  pendingUploads,
  attachmentTargetHostId,
  localHostId,
  draftKey,
  highWater,
  getHighWater,
  onAttachFiles,
  onUpdateAttachments,
}: UseAttachmentHistoryArgs) {
  const attachmentTargetHostIdRef = useLatestRef(attachmentTargetHostId);
  const localAttachmentHostIdRef = useLatestRef(localHostId);
  const imageAliasHighWaterRef = useLatestRef(highWater ?? 0);
  const getHighWaterRef = useLatestRef(getHighWater);
  const onAttachFilesRef = useLatestRef(onAttachFiles);
  const onUpdateAttachmentsRef = useLatestRef(onUpdateAttachments);
  const attachmentDraftKeyRef = useLatestRef(draftKey);
  const attachmentItemsRef = useLatestRef(attachments);

  const attachmentNames = useMemo<ReadonlySet<string>>(
    () =>
      new Set([
        ...attachments.map((attachment) => attachment.name),
        ...(pendingUploads ?? []).map((upload) => upload.file.name),
      ]),
    [attachments, pendingUploads],
  );

  const attachmentNamesRef = useLatestRef(attachmentNames);
  const nativeFilePathsRef = useRef(new WeakMap<File, string | null>());

  const attachmentHistoryRef = useRef(
    new Map<string, AttachmentHistoryEntry>(),
  );

  const pendingImageAnchorsRef = useRef(settledPendingImageAnchors);

  const removeHistoryAttachments = useCallback(
    (entry: AttachmentHistoryEntry, itemsToRemove: PromptDraftAttachment[]) => {
      const update = onUpdateAttachmentsRef.current;

      if (!update || itemsToRemove.length === 0) return;
      entry.positions = itemsToRemove.map((attachment) =>
        attachmentItemsRef.current.findIndex((item) =>
          isSamePromptDraftAttachment(item, attachment),
        ),
      );
      update((current) =>
        current.filter(
          (item) =>
            !itemsToRemove.some((attachment) =>
              isSamePromptDraftAttachment(item, attachment),
            ),
        ),
      );
    },
    [attachmentItemsRef, onUpdateAttachmentsRef],
  );

  const restoreHistoryAttachments = useCallback(
    (
      entry: AttachmentHistoryEntry,
      itemsToRestore: PromptDraftAttachment[],
    ) => {
      const update = onUpdateAttachmentsRef.current;

      if (!update || itemsToRestore.length === 0) return;

      const restored = itemsToRestore
        .map((attachment, index) => ({
          attachment,
          position: entry.positions[index] ?? -1,
        }))
        .sort((left, right) => left.position - right.position);

      update((current) => {
        const next = current.filter(
          (item) =>
            !restored.some(({ attachment }) =>
              isSamePromptDraftAttachment(attachment, item),
            ),
        );

        for (const { attachment, position } of restored) {
          next.splice(
            position < 0 ? next.length : Math.min(position, next.length),
            0,
            attachment,
          );
        }

        return next;
      });
    },
    [onUpdateAttachmentsRef],
  );

  const setAttachmentPresence = useCallback(
    (id: string, present: boolean) => {
      const entry = attachmentHistoryRef.current.get(id);

      if (
        !entry ||
        entry.present === present ||
        entry.draftKey !== attachmentDraftKeyRef.current
      )
        return;
      entry.present = present;

      if (entry.attachments === null) return;

      if (present) restoreHistoryAttachments(entry, entry.attachments);
      else removeHistoryAttachments(entry, entry.attachments);
    },
    [
      attachmentDraftKeyRef,
      removeHistoryAttachments,
      restoreHistoryAttachments,
    ],
  );

  const attachFilesWithHistory = useCallback(
    (
      files: File[],
      recordHistory?: (id: string, editor: Editor) => void,
      anchorPosition?: number,
    ) => {
      const attach = onAttachFilesRef.current;

      if (!attach || files.length === 0) return;
      const id = nanoid();
      const currentEditor = editorRef.current;

      const canAnchor =
        !recordHistory &&
        currentEditor !== null &&
        !currentEditor.isDestroyed &&
        onUpdateAttachmentsRef.current !== undefined;

      const anchors: (PromptImageAnchorRef | null)[] = files.map(() => null);

      const localImages = attach === "local-images";

      if (
        localImages &&
        files.some(
          (file) =>
            !/^image\/(png|jpeg|webp|gif)$/.test(file.type) || !file.size,
        )
      ) {
        appToast.error("Choose a PNG, JPEG, WebP or GIF image.");

        return;
      }

      if (canAnchor) {
        const reserved = reservedImageAliases(attachmentHistoryRef.current);
        const text = promptEditorValueFromDoc(currentEditor.state.doc).text;

        files.forEach((file, index) => {
          if (
            !file.type.startsWith("image/") ||
            file.size > PROMPT_ATTACHMENT_MAX_BYTES
          )
            return;

          const label = nextPromptImageAlias({
            text,
            attachments: attachmentItemsRef.current,
            highWater:
              getHighWaterRef.current?.() ?? imageAliasHighWaterRef.current,
            reservedAliases: reserved,
          });

          reserved.push(label);

          const anchorPath = localImages
            ? `draft-image:${id}:${index}`
            : pendingImageAnchorPath(id, index);

          if (!localImages) {
            registerLocalAttachmentPreview(anchorPath, file);
            pendingImageAnchorAliases.set(anchorPath, label);
          }

          anchors[index] = {
            label,
            path: anchorPath,
          };
        });
      }

      const entry: AttachmentHistoryEntry = {
        attachments: null,
        aliases: anchors.flatMap((anchor) => (anchor ? [anchor.label] : [])),
        draftKey: attachmentDraftKeyRef.current,
        positions: [],
        present: true,
      };

      attachmentHistoryRef.current.set(id, entry);

      if (localImages) {
        if (!canAnchor || !currentEditor) return;
        const placed = anchors.flatMap((anchor) => (anchor ? [anchor] : []));

        const items = placed.map(({ label, path }, index) => ({
          type: "localImage" as const,
          path,
          alias: label,
          name: files[index]!.name,
          source: files[index]!,
        }));

        entry.attachments = items;
        onUpdateAttachmentsRef.current?.((current) => [...current, ...items]);
        recordImageAnchorHistory(currentEditor, id, placed, anchorPosition);

        return;
      }

      if (anchors.some(Boolean)) livePendingImageBatches.add(id);

      if (currentEditor && !currentEditor.isDestroyed) {
        const placed = anchors.flatMap((anchor) => (anchor ? [anchor] : []));

        if (recordHistory) recordHistory(id, currentEditor);
        else if (placed.length > 0)
          recordImageAnchorHistory(currentEditor, id, placed, anchorPosition);
        else recordAttachmentHistory(currentEditor.view, id, true);
      }

      const settleAnchors = (
        settled: readonly {
          index: number;
          attachment: PromptDraftAttachment;
        }[],
        finished: boolean,
      ) => {
        for (const { index, attachment } of settled) {
          const anchor = anchors[index];

          if (!anchor) continue;
          pendingImageAnchorsRef.current.set(anchor.path, {
            label: anchor.label,
            path: attachment.path,
          });

          const removals = [...attachmentHistoryRef.current.values()].filter(
            (candidate) => candidate.pendingPath === anchor.path,
          );

          for (const removal of removals) removal.attachments = [attachment];
          const latest = removals.at(-1);

          if (latest && !latest.present)
            removeHistoryAttachments(latest, [attachment]);
        }

        if (finished)
          anchors.forEach((anchor) => {
            if (!anchor) return;

            pendingImageAnchorAliases.delete(anchor.path);

            if (!pendingImageAnchorsRef.current.has(anchor.path)) {
              pendingImageAnchorsRef.current.set(anchor.path, "failed");
              releaseLocalAttachmentPreview(anchor.path);
            } else {
              schedulePendingPreviewRelease(anchor.path);
            }
          });

        if (finished) livePendingImageBatches.delete(id);

        notifyPendingImageAnchorListeners(entry.draftKey);
      };

      const targetHostId = attachmentTargetHostIdRef.current;
      const nativeHostId = localAttachmentHostIdRef.current;

      const addFiles = async () => {
        const resolver = getNativeFileResolver();

        if (
          resolver !== null &&
          hasNativeFilePaths(files) &&
          files.some((file) => !nativeFilePathsRef.current.has(file))
        ) {
          const resolved = partitionNativeFiles(
            files,
            await resolver.resolve(files),
          );

          for (const file of resolved.files)
            nativeFilePathsRef.current.set(
              file,
              resolved.paths.get(file) ?? null,
            );
        }

        if (
          entry.draftKey !== attachmentDraftKeyRef.current ||
          targetHostId !== attachmentTargetHostIdRef.current ||
          nativeHostId !== localAttachmentHostIdRef.current
        ) {
          appToast.error("The draft changed. Attach the files again.");
          settleAnchors([], true);

          return [];
        }

        const named = withUniqueAttachmentNames(
          files,
          attachmentNamesRef.current,
        );

        const local: PromptDraftAttachment[] = [];
        const localIndexes: number[] = [];
        const uploads: File[] = [];
        const uploadIndexes: number[] = [];
        files.forEach((file, index) => {
          const path = nativeFilePathsRef.current.get(file);
          const anchor = anchors[index];

          if (
            path &&
            targetHostId !== null &&
            targetHostId === nativeHostId &&
            onUpdateAttachmentsRef.current
          ) {
            const attachment: PromptDraftAttachment = {
              type:
                file.type.startsWith("image/") &&
                file.size <= PROMPT_ATTACHMENT_MAX_BYTES
                  ? "localImage"
                  : "localFile",
              path,
              hostId: targetHostId,
              name: named[index]!.name,
              sizeBytes: file.size,
              mimeType: file.type || undefined,
              ...(anchor ? { alias: anchor.label } : {}),
            };

            if (anchor) registerPendingImageAnchor(attachment, anchor.path);

            if (attachment.type === "localImage")
              registerLocalAttachmentPreview(path, file);
            local.push(attachment);
            localIndexes.push(index);
          } else {
            noteAttachmentNativePath(named[index]!, Boolean(path));

            if (anchor) registerPendingImageAnchor(named[index]!, anchor.path);
            uploads.push(named[index]!);
            uploadIndexes.push(index);
          }
        });
        entry.attachments = local;

        if (local.length > 0 && entry.present)
          onUpdateAttachmentsRef.current?.((current) => [...current, ...local]);
        settleAnchors(
          local.map((attachment, position) => ({
            index: localIndexes[position]!,
            attachment,
          })),
          uploads.length === 0,
        );

        if (uploads.length === 0) return local;
        const uploaded = await attach(uploads);

        const settled = uploaded.flatMap((attachment) => {
          const source = uploadedAttachmentSource(attachment);

          const index =
            source === null
              ? undefined
              : uploadIndexes[uploads.indexOf(source)];

          return index === undefined ? [] : [{ index, attachment }];
        });

        if (
          anchors.some(Boolean) &&
          uploaded.some(
            (attachment) =>
              !settled.some((item) => item.attachment === attachment),
          )
        )
          appToast.error(
            "An uploaded image could not be matched to its label. Add it again.",
          );

        const aliased = uploaded.map((attachment) => {
          const index = settled.find(
            (item) => item.attachment === attachment,
          )?.index;

          const anchor = index === undefined ? undefined : anchors[index];

          if (!anchor || attachment.type !== "localImage") return attachment;
          const item = { ...attachment, alias: anchor.label };
          registerPendingImageAnchor(item, anchor.path);

          return item;
        });

        if (aliased.some((attachment, index) => attachment !== uploaded[index]))
          onUpdateAttachmentsRef.current?.((current) => {
            let changed = false;

            const next = current.map((item) => {
              const match = uploaded.findIndex((attachment) =>
                isSamePromptDraftAttachment(item, attachment),
              );

              if (match < 0) return item;

              const replacement = aliased[match]!;

              if (item.alias === replacement.alias) return item;
              changed = true;

              return replacement;
            });

            return changed ? next : current;
          });

        settleAnchors(
          settled.map(({ index, attachment }) => ({
            index,
            attachment: aliased[uploaded.indexOf(attachment)] ?? attachment,
          })),
          true,
        );

        return [...local, ...aliased];
      };

      void addFiles()
        .then((added) => {
          entry.attachments = added;

          if (!entry.present) removeHistoryAttachments(entry, added);
        })
        .catch(() => {
          settleAnchors([], true);
          appToast.error("The files could not be attached. Try again.");
        });
    },
    [
      attachmentDraftKeyRef,
      attachmentItemsRef,
      attachmentNamesRef,
      attachmentTargetHostIdRef,
      editorRef,
      getHighWaterRef,
      imageAliasHighWaterRef,
      localAttachmentHostIdRef,
      onAttachFilesRef,
      onUpdateAttachmentsRef,
      removeHistoryAttachments,
    ],
  );

  const removeAttachment = useCallback(
    (target: PromptDraftAttachment) => {
      const items = attachmentItemsRef.current;

      const attachment = items.find((item) =>
        isSamePromptDraftAttachment(item, target),
      );

      if (!attachment) return;
      const id = nanoid();

      const entry: AttachmentHistoryEntry = {
        attachments: [attachment],
        aliases: [],
        draftKey: attachmentDraftKeyRef.current,
        positions: [],
        present: false,
      };

      attachmentHistoryRef.current.set(id, entry);
      removeHistoryAttachments(entry, [attachment]);
      const currentEditor = editorRef.current;

      if (!currentEditor || currentEditor.isDestroyed) return;
      const { view } = currentEditor;
      const tr = closeHistory(view.state.tr);

      for (const { pos, node, anchor } of collectPromptImageAnchors(tr.doc)
        .slice()
        .reverse()) {
        const binding = resolvePromptImageAnchor(items, anchor);

        if (
          binding.status === "bound" &&
          isSamePromptDraftAttachment(binding.attachment, attachment)
        )
          tr.delete(pos, pos + node.nodeSize);
      }

      tr.step(new AttachmentHistoryStep(id, false));
      view.dispatch(markPromptImageAnchorSync(tr));
      view.dispatch(closeHistory(view.state.tr));
    },
    [
      attachmentDraftKeyRef,
      attachmentItemsRef,
      editorRef,
      removeHistoryAttachments,
    ],
  );

  const imageAnchorHandlersRef = useLatestRef<PromptImageAnchorSyncHandlers>({
    resolvePending: (path) => {
      const settled = pendingImageAnchorsRef.current.get(path);

      if (settled !== undefined) return settled;
      const batch = pendingImageAnchorBatch(path);

      return batch !== null && livePendingImageBatches.has(batch)
        ? null
        : "failed";
    },
    onAnchorsRemoved: (anchors) => {
      if (skipEditorChangeRef.current || !onUpdateAttachmentsRef.current)
        return [];

      return anchors.flatMap((anchor) => {
        if (isPendingImageAnchorPath(anchor.path)) {
          const id = nanoid();
          attachmentHistoryRef.current.set(id, {
            attachments: null,
            aliases: [anchor.label],
            pendingPath: anchor.path,
            draftKey: attachmentDraftKeyRef.current,
            positions: [],
            present: true,
          });

          return [id];
        }

        const binding = resolvePromptImageAnchor(
          attachmentItemsRef.current,
          anchor,
        );

        if (binding.status !== "bound") return [];
        const id = nanoid();
        attachmentHistoryRef.current.set(id, {
          attachments: [binding.attachment],
          aliases: [],
          draftKey: attachmentDraftKeyRef.current,
          positions: [],
          present: true,
        });

        return [id];
      });
    },
    onAnchorsAdded: (anchors) => {
      if (skipEditorChangeRef.current || !onUpdateAttachmentsRef.current)
        return [];

      return anchors.flatMap((anchor) => {
        if (isPendingImageAnchorPath(anchor.path)) {
          const latest = [...attachmentHistoryRef.current.values()]
            .filter((entry) => entry.pendingPath === anchor.path)
            .at(-1);

          if (!latest || latest.present) return [];
          const id = nanoid();
          attachmentHistoryRef.current.set(id, {
            ...latest,
            positions: [],
            present: false,
          });

          return [id];
        }

        if (
          resolvePromptImageAnchor(attachmentItemsRef.current, anchor)
            .status !== "missing"
        )
          return [];

        const removed = [...attachmentHistoryRef.current.values()]
          .filter(
            (entry) =>
              !entry.present &&
              entry.draftKey === attachmentDraftKeyRef.current,
          )
          .flatMap((entry) => entry.attachments ?? [])
          .find(
            (attachment) =>
              attachment.type === "localImage" &&
              attachment.alias === anchor.label &&
              attachment.path === anchor.path,
          );

        if (!removed) return [];
        const id = nanoid();
        attachmentHistoryRef.current.set(id, {
          attachments: [removed],
          aliases: [],
          draftKey: attachmentDraftKeyRef.current,
          positions: [],
          present: false,
        });

        return [id];
      });
    },
  });

  const insertImageAnchorAtPoint = useCallback(
    (key: string, left: number, top: number) => {
      const currentEditor = editorRef.current;

      const attachment = attachmentItemsRef.current.find(
        (item) =>
          item.type === "localImage" &&
          item.alias !== undefined &&
          promptAttachmentKey(item) === key,
      );

      if (!currentEditor || currentEditor.isDestroyed || !attachment?.alias)
        return false;
      const position = currentEditor.view.posAtCoords({ left, top })?.pos;

      if (position === undefined) return false;

      currentEditor
        .chain()
        .focus()
        .setTextSelection(position)
        .insertContent([
          promptImageAnchorContent({
            label: attachment.alias,
            path: attachment.path,
          }),
          { type: "text", text: " " },
        ])
        .run();

      return true;
    },
    [attachmentItemsRef, editorRef],
  );

  useEffect(() => {
    const resolvePendingAnchors = () => {
      const editor = editorRef.current;

      if (editor && !editor.isDestroyed)
        editor.view.dispatch(markPromptImageAnchorSync(editor.state.tr));
    };

    let listeners = pendingImageAnchorListenersByDraft.get(draftKey);

    if (!listeners) {
      listeners = new Set();
      pendingImageAnchorListenersByDraft.set(draftKey, listeners);
    }

    listeners.add(resolvePendingAnchors);

    return () => {
      const existing = pendingImageAnchorListenersByDraft.get(draftKey);

      if (!existing) return;
      existing.delete(resolvePendingAnchors);

      if (existing.size === 0)
        pendingImageAnchorListenersByDraft.delete(draftKey);
    };
  }, [draftKey, editorRef]);

  return {
    nativeFilePathsRef,
    attachmentTargetHostIdRef,
    attachmentDraftKeyRef,
    onAttachFilesRef,
    setAttachmentPresenceRef: useLatestRef(setAttachmentPresence),
    attachFilesWithHistory,
    attachFilesWithHistoryRef: useLatestRef(attachFilesWithHistory),
    removeAttachment,
    imageAnchorHandlersRef,
    insertImageAnchorAtPointRef: useLatestRef(insertImageAnchorAtPoint),
  };
}
