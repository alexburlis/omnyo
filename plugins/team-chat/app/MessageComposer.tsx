import {
  memo,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  experimental_Icon as Icon,
  experimental_VoiceInputTextarea as VoiceInputTextarea,
  useRpc,
} from "@omnyo/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import { Notice } from "@/components/ui/notice";
import {
  Popover,
  PopoverAnchor,
  PopoverContent,
  PopoverTrigger,
} from "@omnyo/shared-ui/popover";
import type { teamChatRpcContract } from "../contract";
import type {
  AttachmentSummary,
  MessageSummary,
  ChannelSummary,
  TeamProfile,
  UserGroupSummary,
} from "../contract-shared";
import { BotPanel, botName, useRoomBots } from "./BotPanel";
import { COMMON_PICKER_EMOJIS } from "./picker-emojis";
import { formatBytes } from "./types";
import { teamChatImageThumbUrl } from "./image-urls";
import { uploadAttachmentChunked, type UploadProgress } from "./upload";

interface MessageComposerProps {
  botUserId?: string;
  roomMessages?: readonly MessageSummary[];
  channelId: string;
  rootMessageId?: string | null;
  placeholder: string;
  profiles: readonly TeamProfile[];
  channels: readonly ChannelSummary[];
  userGroups?: readonly UserGroupSummary[];
  showAlsoSendToChannel?: boolean;
  onSend: (args: {
    body: string;
    attachmentIds: string[];
    broadcastToChannel?: boolean;
  }) => Promise<void>;
  onSendWithAttachments?: (args: {
    body: string;
    attachmentIds: string[];
    attachments: AttachmentSummary[];
    resolveAttachments?: () => Promise<AttachmentSummary[]>;
    broadcastToChannel?: boolean;
  }) => Promise<void>;
}

function draftStorageKey(
  channelId: string,
  rootMessageId?: string | null,
): string {
  return rootMessageId
    ? `team-chat:draft:${channelId}:t:${rootMessageId}`
    : `team-chat:draft:${channelId}`;
}

function readDraft(key: string): string {
  try {
    return window.localStorage.getItem(key) ?? "";
  } catch {
    return "";
  }
}

function writeDraft(key: string, value: string): void {
  try {
    if (value.length === 0) {
      window.localStorage.removeItem(key);
    } else {
      window.localStorage.setItem(key, value);
    }
  } catch {}
}

export const MessageComposer = memo(function MessageComposer({
  channelId,
  botUserId,
  roomMessages = [],
  rootMessageId = null,
  placeholder,
  profiles,
  channels,
  userGroups = [],
  showAlsoSendToChannel = false,
  onSend,
  onSendWithAttachments,
}: MessageComposerProps) {
  const rpc = useRpc<typeof teamChatRpcContract>();
  const bots = useRoomBots(channelId, botUserId);
  const storageKey = draftStorageKey(channelId, rootMessageId);
  const [body, setBody] = useState(() => readDraft(storageKey));
  const [uploads, setUploads] = useState<UploadProgress[]>([]);
  const [voiceActive, setVoiceActive] = useState(false);
  const [broadcastToChannel, setBroadcastToChannel] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [draggingOver, setDraggingOver] = useState(false);
  const [selectedMentionIndex, setSelectedMentionIndex] = useState(0);
  const [autocompleteDismissed, setAutocompleteDismissed] = useState(false);
  const [toolbarOpen, setToolbarOpen] = useState(false);
  const [emojiPickerOpen, setEmojiPickerOpen] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const composerRef = useRef<HTMLDivElement>(null);

  const composerAnchor = useMemo(
    () => ({
      current: {
        get contextElement() {
          return composerRef.current ?? undefined;
        },
        getBoundingClientRect: () =>
          composerRef.current?.getBoundingClientRect() ?? new DOMRect(),
      },
    }),
    [],
  );

  const suggestionsId = useId();

  const pendingSelectionRef = useRef<{
    start: number;
    end: number;
  } | null>(null);

  const retryFilesRef = useRef<Map<string, File>>(new Map());
  const localPreviewUrlsRef = useRef<Map<string, string>>(new Map());

  const uploadPromisesRef = useRef<Map<string, Promise<AttachmentSummary>>>(
    new Map(),
  );

  const submittedLocalIdsRef = useRef<Set<string>>(new Set());
  const dragCounterRef = useRef(0);
  const stagedToCleanRef = useRef<Set<string>>(new Set());
  const storageKeyRef = useRef(storageKey);
  storageKeyRef.current = storageKey;
  const bodyRef = useRef(body);
  bodyRef.current = body;
  const uploadsRef = useRef(uploads);
  uploadsRef.current = uploads;

  const failedSendRef = useRef<{
    body: string;
    attachmentIds: string[];
    attachments: AttachmentSummary[];
    resolveAttachments?: () => Promise<AttachmentSummary[]>;
    broadcastToChannel?: boolean;
  } | null>(null);

  useEffect(() => {
    setBody(readDraft(storageKey));
    setSendError(null);
    failedSendRef.current = null;
    setSelectedMentionIndex(0);
    setAutocompleteDismissed(false);
    setEmojiPickerOpen(false);
    setUploads([]);
    retryFilesRef.current.clear();

    const localPreviewUrls = localPreviewUrlsRef.current;
    const submittedLocalIds = submittedLocalIdsRef.current;

    for (const [localId, url] of localPreviewUrls.entries()) {
      if (!submittedLocalIds.has(localId)) {
        URL.revokeObjectURL(url);
        localPreviewUrls.delete(localId);
      }
    }

    const stagedToClean = stagedToCleanRef.current;
    const toDelete = [...stagedToClean];
    stagedToClean.clear();

    for (const attachmentId of toDelete) {
      void rpc
        .call("attachments.delete", { attachmentId })
        .catch(() => undefined);
    }

    return () => {
      for (const [localId, url] of localPreviewUrls.entries()) {
        if (!submittedLocalIds.has(localId)) {
          URL.revokeObjectURL(url);
          localPreviewUrls.delete(localId);
        }
      }

      const orphaned = [...stagedToClean];
      stagedToClean.clear();

      for (const attachmentId of orphaned) {
        void rpc
          .call("attachments.delete", { attachmentId })
          .catch(() => undefined);
      }
    };
  }, [rpc, storageKey]);

  useLayoutEffect(() => {
    const pending = pendingSelectionRef.current;

    if (!pending) return;
    pendingSelectionRef.current = null;
    const el = textareaRef.current;

    if (!el) return;

    if (document.activeElement !== el) {
      el.focus();
    }

    el.setSelectionRange(pending.start, pending.end);
  }, [body]);

  const updateBody = useCallback(
    (next: string) => {
      setBody(next);
      writeDraft(storageKey, next);
      setSendError(null);
      setAutocompleteDismissed(false);
      setSelectedMentionIndex(0);
    },
    [storageKey],
  );

  const insertAtCaret = useCallback(
    (snippet: string) => {
      const el = textareaRef.current;
      const start = el?.selectionStart ?? body.length;
      const end = el?.selectionEnd ?? body.length;
      const next = `${body.slice(0, start)}${snippet}${body.slice(end)}`;
      const nextCaret = start + snippet.length;
      pendingSelectionRef.current = { start: nextCaret, end: nextCaret };
      updateBody(next);
    },
    [body, updateBody],
  );

  const applyInlineWrap = useCallback(
    (prefix: string, suffix: string) => {
      const el = textareaRef.current;
      const start = el?.selectionStart ?? body.length;
      const end = el?.selectionEnd ?? body.length;
      const selected = body.slice(start, end);
      const next = `${body.slice(0, start)}${prefix}${selected}${suffix}${body.slice(end)}`;
      pendingSelectionRef.current = {
        start: start + prefix.length,
        end: start + prefix.length + selected.length,
      };
      updateBody(next);
    },
    [body, updateBody],
  );

  const applyInsertLink = useCallback(() => {
    const el = textareaRef.current;
    const start = el?.selectionStart ?? body.length;
    const end = el?.selectionEnd ?? body.length;
    const selected = body.slice(start, end);

    if (selected.length > 0) {
      const inserted = `[${selected}](https://)`;
      const urlStart = start + selected.length + 3;
      const next = `${body.slice(0, start)}${inserted}${body.slice(end)}`;
      pendingSelectionRef.current = {
        start: urlStart,
        end: urlStart + "https://".length,
      };
      updateBody(next);

      return;
    }

    const inserted = "[text](https://)";
    const next = `${body.slice(0, start)}${inserted}${body.slice(end)}`;
    pendingSelectionRef.current = {
      start: start + 1,
      end: start + 5,
    };
    updateBody(next);
  }, [body, updateBody]);

  const applyLinePrefix = useCallback(
    (kind: "bullet" | "number" | "quote") => {
      const el = textareaRef.current;
      const start = el?.selectionStart ?? body.length;
      const end = el?.selectionEnd ?? body.length;
      const lineStart = body.lastIndexOf("\n", Math.max(0, start - 1)) + 1;
      const rawLineEnd = body.indexOf("\n", end);
      const lineEnd = rawLineEnd === -1 ? body.length : rawLineEnd;
      const segment = body.slice(lineStart, lineEnd);
      const lines = segment.split("\n");

      const prefixedLines = lines.map((line, index) => {
        const prefix =
          kind === "bullet"
            ? "- "
            : kind === "number"
              ? `${index + 1}. `
              : "> ";

        return `${prefix}${line}`;
      });

      const replaced = prefixedLines.join("\n");
      const next = `${body.slice(0, lineStart)}${replaced}${body.slice(lineEnd)}`;

      if (start === end) {
        const addedLength = kind === "number" ? 3 : 2;
        pendingSelectionRef.current = {
          start: start + addedLength,
          end: start + addedLength,
        };
      } else {
        pendingSelectionRef.current = {
          start: lineStart,
          end: lineStart + replaced.length,
        };
      }

      updateBody(next);
    },
    [body, updateBody],
  );

  const applyCodeBlock = useCallback(() => {
    const el = textareaRef.current;
    const start = el?.selectionStart ?? body.length;
    const end = el?.selectionEnd ?? body.length;
    const selected = body.slice(start, end);
    const prefix = "```\n";
    const suffix = "\n```";
    const next = `${body.slice(0, start)}${prefix}${selected}${suffix}${body.slice(end)}`;
    pendingSelectionRef.current = {
      start: start + prefix.length,
      end: start + prefix.length + selected.length,
    };
    updateBody(next);
  }, [body, updateBody]);

  const indexedUserGroups = useMemo(
    () =>
      userGroups.map((g) => ({
        group: g,
        handleLower: g.handle.toLowerCase(),
        nameLower: g.name.toLowerCase(),
      })),
    [userGroups],
  );

  const indexedProfiles = useMemo(
    () =>
      profiles
        .filter((p) => (p.source ?? "omnyo") === "omnyo" && !p.revokedAt)
        .map((p) => ({
          profile: p,
          handleLower: p.handle.toLowerCase(),
          nameLower: p.displayName.toLowerCase(),
        })),
    [profiles],
  );

  const indexedChannels = useMemo(
    () =>
      channels
        .filter((c) => c.kind !== "dm")
        .map((c) => ({
          channel: c,
          nameLower: (c.name ?? "").toLowerCase(),
        })),
    [channels],
  );

  const autocomplete = useMemo(() => {
    const mentionMatch = /(?:^|\s)@([a-zA-Z0-9._-]*)$/u.exec(body);

    if (mentionMatch) {
      const q = mentionMatch[1]!.toLowerCase();

      const items = [
        ...(body.startsWith("@") && mentionMatch.index === 0
          ? bots.mine
              .filter(
                (g) =>
                  g.operations.includes("ask") &&
                  g.profile.handle.toLowerCase().includes(q),
              )
              .map((g) => ({
                kind: "bot" as const,
                token: g.grantId,
                label: "Bot · " + botName(g, bots.view!.roomName),
                hint: "Private answer",
              }))
          : []),
        ...(q === "" || "channel".startsWith(q)
          ? [
              {
                kind: "mention" as const,
                token: "@channel",
                label: "@channel",
                hint: "Notify everyone in channel",
              },
            ]
          : []),
        ...(q === "" || "here".startsWith(q)
          ? [
              {
                kind: "mention" as const,
                token: "@here",
                label: "@here",
                hint: "Notify active members",
              },
            ]
          : []),
        ...(q === "" || "everyone".startsWith(q)
          ? [
              {
                kind: "mention" as const,
                token: "@everyone",
                label: "@everyone",
                hint: "Notify everyone",
              },
            ]
          : []),
        ...indexedUserGroups
          .filter((g) => g.handleLower.includes(q) || g.nameLower.includes(q))
          .slice(0, 4)
          .map(({ group: g }) => ({
            kind: "mention" as const,
            token: `@${g.handle}`,
            label: `${g.name}`,
            hint: `@${g.handle} (${g.memberUserIds.length})`,
          })),
        ...indexedProfiles
          .filter((p) => p.handleLower.includes(q) || p.nameLower.includes(q))
          .slice(0, 6)
          .map(({ profile: p }) => ({
            kind: "mention" as const,
            token: `@${p.handle}`,
            label: `${p.displayName}`,
            hint: `@${p.handle}`,
          })),
      ];

      return items.length > 0 ? { prefix: "@", items } : null;
    }

    const channelMatch = /(?:^|\s)#([a-zA-Z0-9._-]*)$/u.exec(body);

    if (channelMatch) {
      const q = channelMatch[1]!.toLowerCase();

      const items = indexedChannels
        .filter((c) => c.nameLower.includes(q))
        .slice(0, 6)
        .map(({ channel: c }) => ({
          kind: "channel" as const,
          token: `#${c.slug ?? c.name ?? c.id}`,
          label: `#${c.name ?? c.id}`,
          hint: c.topic ?? c.description ?? "",
        }));

      return items.length > 0 ? { prefix: "#", items } : null;
    }

    return null;
  }, [
    body,
    indexedChannels,
    indexedProfiles,
    indexedUserGroups,
    bots.mine,
    bots.view,
  ]);

  const applyAutocomplete = (token: string, prefix: string, kind: string) => {
    if (kind === "bot") {
      updateBody("");
      bots.setScreen({ kind: "conversation", id: token });

      return;
    }

    const pattern =
      prefix === "@" ? /(@[a-zA-Z0-9._-]*)$/u : /(#[a-zA-Z0-9._-]*)$/u;

    updateBody(body.replace(pattern, `${token} `));
  };

  const startFileUpload = useCallback(
    async (file: File, existingLocalId?: string) => {
      const localId =
        existingLocalId ??
        `up_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

      retryFilesRef.current.set(localId, file);

      let localPreviewUrl = localPreviewUrlsRef.current.get(localId);

      if (
        localPreviewUrl === undefined &&
        file.type.startsWith("image/") &&
        typeof URL !== "undefined" &&
        typeof URL.createObjectURL === "function"
      ) {
        localPreviewUrl = URL.createObjectURL(file);
        localPreviewUrlsRef.current.set(localId, localPreviewUrl);
      }

      setUploads((prev) => {
        const entry: UploadProgress = {
          localId,
          fileName: file.name || "pasted-image.png",
          sizeBytes: file.size,
          uploadedBytes: 0,
          status: "uploading",
          errorMessage: null,
          attachment: null,
          ...(localPreviewUrl ? { localPreviewUrl } : {}),
        };

        const exists = prev.some((u) => u.localId === localId);

        return exists
          ? prev.map((u) => (u.localId === localId ? entry : u))
          : [...prev, entry];
      });

      const uploadPromise = uploadAttachmentChunked({
        channelId,
        file,
        onProgress: (uploadedBytes) => {
          setUploads((prev) =>
            prev.map((u) =>
              u.localId === localId ? { ...u, uploadedBytes } : u,
            ),
          );
        },
      });

      uploadPromisesRef.current.set(localId, uploadPromise);

      try {
        const attachment = await uploadPromise;

        if (!submittedLocalIdsRef.current.has(localId)) {
          stagedToCleanRef.current.add(attachment.id);
        }

        setUploads((prev) =>
          prev.map((u) =>
            u.localId === localId
              ? {
                  ...u,
                  uploadedBytes: file.size,
                  status: "staged",
                  attachment,
                }
              : u,
          ),
        );
      } catch (err) {
        setUploads((prev) =>
          prev.map((u) =>
            u.localId === localId
              ? {
                  ...u,
                  status: "error",
                  errorMessage:
                    err instanceof Error ? err.message : "Upload failed",
                }
              : u,
          ),
        );
      }
    },
    [channelId],
  );

  const enqueueFiles = (fileList: FileList | readonly File[]) => {
    for (const file of Array.from(fileList)) {
      void startFileUpload(file);
    }
  };

  const removeUpload = async (
    localId: string,
    attachment: AttachmentSummary | null,
  ) => {
    retryFilesRef.current.delete(localId);
    uploadPromisesRef.current.delete(localId);
    const localPreviewUrl = localPreviewUrlsRef.current.get(localId);

    if (localPreviewUrl !== undefined) {
      URL.revokeObjectURL(localPreviewUrl);
      localPreviewUrlsRef.current.delete(localId);
    }

    setUploads((prev) => prev.filter((u) => u.localId !== localId));

    if (attachment) {
      stagedToCleanRef.current.delete(attachment.id);
      await rpc
        .call("attachments.delete", { attachmentId: attachment.id })
        .catch(() => undefined);
    }
  };

  const stagedAttachments = uploads
    .filter((u) => u.status === "staged" && u.attachment !== null)
    .map((u) => u.attachment!);

  const hasUploading = uploads.some((u) => u.status === "uploading");
  const hasErrorUpload = uploads.some((u) => u.status === "error");

  const canSend =
    !voiceActive &&
    !hasErrorUpload &&
    (onSendWithAttachments !== undefined
      ? body.trim().length > 0 || uploads.length > 0
      : !hasUploading &&
        (body.trim().length > 0 || stagedAttachments.length > 0));

  const dispatchSend = (payload: {
    body: string;
    attachmentIds: string[];
    attachments: AttachmentSummary[];
    resolveAttachments?: () => Promise<AttachmentSummary[]>;
    uploadsSnapshot: UploadProgress[];
    broadcastToChannel?: boolean;
    submittedAtKey: string;
  }) => {
    const request = onSendWithAttachments
      ? onSendWithAttachments({
          body: payload.body,
          attachmentIds: payload.attachmentIds,
          attachments: payload.attachments,
          ...(payload.resolveAttachments
            ? { resolveAttachments: payload.resolveAttachments }
            : {}),
          broadcastToChannel: payload.broadcastToChannel,
        })
      : onSend({
          body: payload.body,
          attachmentIds: payload.attachmentIds,
          broadcastToChannel: payload.broadcastToChannel,
        });

    void request.then(
      () => {
        for (const item of payload.uploadsSnapshot) {
          submittedLocalIdsRef.current.delete(item.localId);
          uploadPromisesRef.current.delete(item.localId);
          retryFilesRef.current.delete(item.localId);
          const url = localPreviewUrlsRef.current.get(item.localId);

          if (url !== undefined) {
            URL.revokeObjectURL(url);
            localPreviewUrlsRef.current.delete(item.localId);
          }
        }
      },
      (err) => {
        for (const id of payload.attachmentIds) {
          if (!id.startsWith("up_")) {
            stagedToCleanRef.current.add(id);
          }
        }

        if (storageKeyRef.current === payload.submittedAtKey) {
          failedSendRef.current = {
            body: payload.body,
            attachmentIds: payload.attachmentIds,
            attachments: payload.attachments,
            ...(payload.resolveAttachments
              ? { resolveAttachments: payload.resolveAttachments }
              : {}),
            broadcastToChannel: payload.broadcastToChannel,
          };

          if (bodyRef.current === "") {
            writeDraft(payload.submittedAtKey, payload.body);
            setBody(payload.body);
          }

          if (
            uploadsRef.current.length === 0 &&
            payload.uploadsSnapshot.length > 0
          ) {
            setUploads(payload.uploadsSnapshot);
          }

          if (payload.broadcastToChannel) {
            setBroadcastToChannel(true);
          }

          setSendError(err instanceof Error ? err.message : "Failed to send");
        } else {
          writeDraft(payload.submittedAtKey, payload.body);
        }
      },
    );
  };

  const handleSubmit = () => {
    if (!canSend) return;
    setSendError(null);
    failedSendRef.current = null;
    const trimmed = body;
    const uploadsSnapshot = uploads;

    const hasPendingUploads = uploadsSnapshot.some(
      (u) => u.attachment === null,
    );

    const provisionalAttachments: AttachmentSummary[] = uploadsSnapshot.map(
      (up) => {
        if (up.attachment) {
          return up.attachment;
        }

        const file = retryFilesRef.current.get(up.localId);

        return {
          id: up.localId,
          channelId,
          messageId: null,
          uploaderUserId: "",
          status: "staged",
          fileName: up.fileName,
          mime: file?.type || "application/octet-stream",
          sizeBytes: up.sizeBytes,
          width: null,
          height: null,
          isImage: Boolean(
            up.localPreviewUrl || file?.type.startsWith("image/"),
          ),
          downloadUrl: up.localPreviewUrl ?? "",
        };
      },
    );

    const attachmentIds = stagedAttachments.map((a) => a.id);

    const submittedBroadcast = showAlsoSendToChannel
      ? broadcastToChannel
      : undefined;

    const submittedAtKey = storageKey;

    for (const item of uploadsSnapshot) {
      submittedLocalIdsRef.current.add(item.localId);

      if (item.attachment) {
        stagedToCleanRef.current.delete(item.attachment.id);
      }
    }

    const resolveAttachments = hasPendingUploads
      ? async (): Promise<AttachmentSummary[]> => {
          const resolved: AttachmentSummary[] = [];

          for (const item of uploadsSnapshot) {
            if (item.attachment) {
              stagedToCleanRef.current.delete(item.attachment.id);
              resolved.push(item.attachment);
              continue;
            }

            const promise = uploadPromisesRef.current.get(item.localId);

            if (promise) {
              const att = await promise;
              stagedToCleanRef.current.delete(att.id);
              resolved.push(att);
            }
          }

          return resolved;
        }
      : undefined;

    writeDraft(storageKey, "");
    setBody("");
    setUploads([]);
    setBroadcastToChannel(false);

    dispatchSend({
      body: trimmed,
      attachmentIds,
      attachments: provisionalAttachments,
      ...(resolveAttachments ? { resolveAttachments } : {}),
      uploadsSnapshot,
      broadcastToChannel: submittedBroadcast,
      submittedAtKey,
    });
  };

  const visibleAutocomplete =
    autocompleteDismissed || emojiPickerOpen ? null : autocomplete;

  const activeMentionIndex =
    visibleAutocomplete && visibleAutocomplete.items.length > 0
      ? selectedMentionIndex % visibleAutocomplete.items.length
      : 0;

  useEffect(() => {
    if (visibleAutocomplete) {
      document
        .getElementById(`${suggestionsId}-${activeMentionIndex}`)
        ?.scrollIntoView?.({ block: "nearest" });
    }
  }, [activeMentionIndex, suggestionsId, visibleAutocomplete]);

  if (bots.screen)
    return (
      <BotPanel
        bots={bots}
        profiles={profiles}
        messages={roomMessages}
        close={() => {
          bots.setScreen(null);
          requestAnimationFrame(() => textareaRef.current?.focus());
        }}
      />
    );

  return (
    <div
      ref={composerRef}
      data-testid="team-chat-composer"
      onDragEnter={(e) => {
        e.preventDefault();
        dragCounterRef.current += 1;
        setDraggingOver(true);
      }}
      onDragOver={(e) => {
        e.preventDefault();
      }}
      onDragLeave={(e) => {
        if (
          e.relatedTarget instanceof Node &&
          e.currentTarget.contains(e.relatedTarget)
        ) {
          return;
        }

        dragCounterRef.current = Math.max(0, dragCounterRef.current - 1);

        if (dragCounterRef.current === 0) {
          setDraggingOver(false);
        }
      }}
      onDrop={(e) => {
        e.preventDefault();
        dragCounterRef.current = 0;
        setDraggingOver(false);

        if (e.dataTransfer.files.length > 0) {
          enqueueFiles(e.dataTransfer.files);
        }
      }}
      className={`relative @container rounded-2xl border bg-surface-elevated shadow-md transition-colors duration-(--motion-duration-fast) focus-within:border-ring/60 ${
        draggingOver ? "border-foreground/50 bg-state-hover" : "border-border"
      }`}
    >
      {bots.view?.available &&
      (bots.view.admin ||
        bots.mine.length > 0 ||
        bots.view.reviews.length > 0) ? (
        <Button
          variant="ghost"
          className="pointer-coarse:min-h-11"
          onClick={() => bots.setScreen({ kind: "list" })}
        >
          Bot access
          {bots.view.reviews.length
            ? " · " + bots.view.reviews.length + " to review"
            : ""}
        </Button>
      ) : bots.view === null ? (
        <Button variant="ghost" onClick={bots.reload}>
          Retry bot access
        </Button>
      ) : null}
      {draggingOver ? (
        <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center rounded-2xl border-2 border-dashed border-foreground/40 bg-surface-scrim text-xs font-medium text-foreground">
          Drop files to attach
        </div>
      ) : null}
      <Popover
        open={visibleAutocomplete !== null}
        onOpenChange={(open) => {
          if (!open) setAutocompleteDismissed(true);
        }}
        presentation="floating"
      >
        <PopoverAnchor virtualRef={composerAnchor} />
        {visibleAutocomplete ? (
          <PopoverContent
            id={suggestionsId}
            role="listbox"
            aria-label="Suggestions"
            side="top"
            align="start"
            sideOffset={6}
            collisionPadding={8}
            hideWhenDetached
            updatePositionStrategy="always"
            onOpenAutoFocus={(event) => event.preventDefault()}
            onCloseAutoFocus={(event) => event.preventDefault()}
            onInteractOutside={(event) => {
              if (event.target === textareaRef.current) event.preventDefault();
            }}
            className="max-h-[min(12rem,var(--radix-popover-content-available-height))] w-72 max-w-(--radix-popover-content-available-width) overflow-y-auto overscroll-contain rounded-xl border border-border bg-card p-1 shadow-md"
          >
            {visibleAutocomplete.items.map((item, idx) => (
              <button
                key={item.token}
                id={`${suggestionsId}-${idx}`}
                type="button"
                tabIndex={-1}
                role="option"
                aria-selected={idx === activeMentionIndex}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() =>
                  applyAutocomplete(
                    item.token,
                    visibleAutocomplete.prefix,
                    item.kind,
                  )
                }
                className={`flex w-full items-center justify-between rounded-md px-2 py-1.5 text-left text-xs ${item.kind === "bot" ? "min-h-7 [overflow-wrap:anywhere] pointer-coarse:min-h-11" : ""} ${
                  idx === activeMentionIndex
                    ? "bg-state-active text-foreground"
                    : "hover:bg-state-hover"
                }`}
              >
                <span className="min-w-0 font-medium text-foreground [overflow-wrap:anywhere]">
                  {item.label}
                </span>
                <span className="truncate text-muted-foreground">
                  {item.hint}
                </span>
              </button>
            ))}
          </PopoverContent>
        ) : null}
      </Popover>

      {toolbarOpen ? (
        <div
          role="toolbar"
          aria-label="Formatting"
          className="flex flex-wrap items-center gap-0.5 border-b border-border-hairline px-3 py-1.5"
        >
          <button
            type="button"
            aria-label="Bold"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => applyInlineWrap("**", "**")}
            className="inline-flex h-6 min-w-6 items-center justify-center rounded-md px-1.5 text-xs font-bold text-muted-foreground transition-colors duration-(--motion-duration-fast) hover:bg-state-hover hover:text-foreground"
          >
            B
          </button>
          <button
            type="button"
            aria-label="Italic"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => applyInlineWrap("*", "*")}
            className="inline-flex h-6 min-w-6 items-center justify-center rounded-md px-1.5 font-serif text-xs italic text-muted-foreground transition-colors duration-(--motion-duration-fast) hover:bg-state-hover hover:text-foreground"
          >
            I
          </button>
          <button
            type="button"
            aria-label="Strikethrough"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => applyInlineWrap("~~", "~~")}
            className="inline-flex h-6 min-w-6 items-center justify-center rounded-md px-1.5 text-xs line-through text-muted-foreground transition-colors duration-(--motion-duration-fast) hover:bg-state-hover hover:text-foreground"
          >
            S
          </button>
          <span
            className="mx-1 h-3.5 w-px bg-border-hairline"
            aria-hidden="true"
          />
          <button
            type="button"
            aria-label="Insert link"
            onMouseDown={(e) => e.preventDefault()}
            onClick={applyInsertLink}
            className="inline-flex size-6 items-center justify-center rounded-md text-muted-foreground transition-colors duration-(--motion-duration-fast) hover:bg-state-hover hover:text-foreground"
          >
            <Icon name="Link" className="size-3.5" />
          </button>
          <button
            type="button"
            aria-label="Bulleted list"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => applyLinePrefix("bullet")}
            className="inline-flex size-6 items-center justify-center rounded-md text-muted-foreground transition-colors duration-(--motion-duration-fast) hover:bg-state-hover hover:text-foreground"
          >
            <Icon name="ListView" className="size-3.5" />
          </button>
          <button
            type="button"
            aria-label="Numbered list"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => applyLinePrefix("number")}
            className="inline-flex size-6 items-center justify-center rounded-md text-muted-foreground transition-colors duration-(--motion-duration-fast) hover:bg-state-hover hover:text-foreground"
          >
            <Icon name="SortingOneNine" className="size-3.5" />
          </button>
          <button
            type="button"
            aria-label="Blockquote"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => applyLinePrefix("quote")}
            className="inline-flex size-6 items-center justify-center rounded-md text-muted-foreground transition-colors duration-(--motion-duration-fast) hover:bg-state-hover hover:text-foreground"
          >
            <Icon name="AlignLeft" className="size-3.5" />
          </button>
          <span
            className="mx-1 h-3.5 w-px bg-border-hairline"
            aria-hidden="true"
          />
          <button
            type="button"
            aria-label="Inline code"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => applyInlineWrap("`", "`")}
            className="inline-flex size-6 items-center justify-center rounded-md text-muted-foreground transition-colors duration-(--motion-duration-fast) hover:bg-state-hover hover:text-foreground"
          >
            <Icon name="Code" className="size-3.5" />
          </button>
          <button
            type="button"
            aria-label="Code block"
            onMouseDown={(e) => e.preventDefault()}
            onClick={applyCodeBlock}
            className="inline-flex size-6 items-center justify-center rounded-md text-muted-foreground transition-colors duration-(--motion-duration-fast) hover:bg-state-hover hover:text-foreground"
          >
            <Icon name="Terminal" className="size-3.5" />
          </button>
        </div>
      ) : null}

      {sendError ? (
        <Notice
          role="alert"
          tone="error"
          className="mx-3 mt-2.5"
          actions={
            <Button
              type="button"
              size="xs"
              variant="soft"
              onClick={() => {
                const failed = failedSendRef.current;

                if (failed && !canSend) {
                  setSendError(null);
                  failedSendRef.current = null;

                  for (const id of failed.attachmentIds) {
                    stagedToCleanRef.current.delete(id);
                  }

                  dispatchSend({
                    ...failed,
                    uploadsSnapshot: [],
                    submittedAtKey: storageKey,
                  });

                  return;
                }

                handleSubmit();
              }}
            >
              Retry
            </Button>
          }
        >
          {sendError}
        </Notice>
      ) : null}

      {uploads.length > 0 ? (
        <div className="mx-3 mt-2.5 flex flex-wrap gap-2">
          {uploads.map((up) => {
            const uploadPct = Math.min(
              100,
              Math.round((up.uploadedBytes / Math.max(1, up.sizeBytes)) * 100),
            );

            return (
              <div
                key={up.localId}
                className="flex items-center gap-2 rounded-lg bg-surface-recessed px-2.5 py-1.5 text-xs"
              >
                {up.localPreviewUrl || up.attachment?.isImage ? (
                  <img
                    src={
                      up.localPreviewUrl ??
                      teamChatImageThumbUrl(
                        up.attachment!.downloadUrl,
                        up.attachment!.mime,
                        320,
                      )
                    }
                    alt={up.fileName}
                    decoding="async"
                    className="size-8 rounded-md object-cover"
                  />
                ) : (
                  <Icon
                    name="FileText"
                    className="size-4 text-muted-foreground"
                  />
                )}
                <div className="min-w-0 max-w-44">
                  <p className="truncate font-medium">{up.fileName}</p>
                  {up.status === "uploading" ? (
                    <div className="mt-0.5 space-y-1">
                      <p className="text-2xs text-muted-foreground">
                        Uploading {uploadPct}%
                      </p>
                      <div className="h-1 w-full overflow-hidden rounded-full bg-background">
                        <div
                          className="h-full rounded-full bg-primary"
                          style={{ width: `${uploadPct}%` }}
                        />
                      </div>
                    </div>
                  ) : up.status === "error" ? (
                    <p className="text-2xs text-destructive-text">
                      {up.errorMessage ?? "Failed"}
                    </p>
                  ) : (
                    <p className="text-2xs text-muted-foreground">
                      {formatBytes(up.sizeBytes)}
                    </p>
                  )}
                </div>
                {up.status === "error" ? (
                  <button
                    type="button"
                    onClick={() => {
                      const file = retryFilesRef.current.get(up.localId);

                      if (file) void startFileUpload(file, up.localId);
                    }}
                    className="rounded-md px-1.5 py-0.5 text-caption font-medium text-foreground hover:bg-state-hover"
                  >
                    Retry
                  </button>
                ) : null}
                <button
                  type="button"
                  aria-label={`Remove ${up.fileName}`}
                  onClick={() => {
                    void removeUpload(up.localId, up.attachment);
                  }}
                  className="rounded-md p-0.5 text-muted-foreground hover:text-foreground"
                >
                  <Icon name="X" className="size-3.5" />
                </button>
              </div>
            );
          })}
        </div>
      ) : null}

      <VoiceInputTextarea
        ref={textareaRef}
        value={body}
        onValueChange={updateBody}
        onVoiceInputActiveChange={setVoiceActive}
        placeholder={placeholder}
        rows={2}
        aria-autocomplete="list"
        aria-controls={visibleAutocomplete ? suggestionsId : undefined}
        aria-activedescendant={
          visibleAutocomplete
            ? `${suggestionsId}-${activeMentionIndex}`
            : undefined
        }
        className="w-full resize-none bg-transparent px-3.5 pt-3 pb-2 text-sm leading-relaxed text-foreground placeholder:text-muted-foreground focus:outline-none"
        onPaste={(e) => {
          const items = e.clipboardData?.files;

          if (items && items.length > 0) {
            e.preventDefault();
            enqueueFiles(items);
          }
        }}
        onKeyDown={(e) => {
          if (visibleAutocomplete && visibleAutocomplete.items.length > 0) {
            if (e.key === "ArrowDown") {
              e.preventDefault();
              setSelectedMentionIndex(
                (prev) => (prev + 1) % visibleAutocomplete.items.length,
              );

              return;
            }

            if (e.key === "ArrowUp") {
              e.preventDefault();
              setSelectedMentionIndex(
                (prev) =>
                  (prev - 1 + visibleAutocomplete.items.length) %
                  visibleAutocomplete.items.length,
              );

              return;
            }

            if ((e.key === "Enter" && !e.shiftKey) || e.key === "Tab") {
              e.preventDefault();
              const chosen = visibleAutocomplete.items[activeMentionIndex];

              if (chosen) {
                applyAutocomplete(
                  chosen.token,
                  visibleAutocomplete.prefix,
                  chosen.kind,
                );
              }

              return;
            }
          }

          if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            handleSubmit();
          }
        }}
      />

      <div className="px-3 pb-2.5 pt-1">
        {showAlsoSendToChannel ? (
          <div className="mb-1.5 flex items-center">
            <label className="flex cursor-pointer items-center gap-1.5 text-xs text-muted-foreground">
              <input
                type="checkbox"
                checked={broadcastToChannel}
                onChange={(e) => setBroadcastToChannel(e.target.checked)}
              />
              Also send to channel
            </label>
          </div>
        ) : null}
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1">
            <input
              ref={fileInputRef}
              type="file"
              multiple
              className="hidden"
              onChange={(e) => {
                if (e.target.files) enqueueFiles(e.target.files);
                e.target.value = "";
              }}
            />
            <Button
              type="button"
              size="icon-sm"
              variant="ghost"
              aria-label="Attach files"
              onClick={() => fileInputRef.current?.click()}
            >
              <Icon name="Paperclip" className="size-4" />
            </Button>
            <Button
              type="button"
              size="icon-sm"
              variant="ghost"
              aria-label="Toggle formatting toolbar"
              aria-pressed={toolbarOpen}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => setToolbarOpen((open) => !open)}
              className="text-xs font-semibold"
            >
              Aa
            </Button>
            {!showAlsoSendToChannel ? (
              <>
                <Popover
                  open={emojiPickerOpen}
                  onOpenChange={(open) => {
                    setEmojiPickerOpen(open);

                    if (open) setAutocompleteDismissed(true);
                  }}
                  presentation="floating"
                >
                  <PopoverTrigger asChild>
                    <Button
                      type="button"
                      size="icon-sm"
                      variant="ghost"
                      aria-label="Insert emoji"
                      onMouseDown={(e) => e.preventDefault()}
                    >
                      <span aria-hidden="true" className="text-sm leading-none">
                        ☺︎
                      </span>
                    </Button>
                  </PopoverTrigger>
                  <PopoverContent
                    aria-label="Emoji picker"
                    side="top"
                    align="start"
                    sideOffset={6}
                    collisionPadding={8}
                    hideWhenDetached
                    updatePositionStrategy="always"
                    onCloseAutoFocus={(event) => {
                      if (document.activeElement === textareaRef.current)
                        event.preventDefault();
                    }}
                    className="max-h-(--radix-popover-content-available-height) w-60 max-w-(--radix-popover-content-available-width) overflow-y-auto overscroll-contain rounded-xl border border-border bg-card p-2 shadow-md"
                  >
                    <div className="grid grid-cols-8 gap-1">
                      {COMMON_PICKER_EMOJIS.map((item) => (
                        <button
                          key={item.name}
                          type="button"
                          aria-label={`:${item.name}:`}
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={() => {
                            insertAtCaret(item.emoji);
                            setEmojiPickerOpen(false);
                          }}
                          className="rounded-md p-1 text-sm hover:bg-state-hover"
                        >
                          {item.emoji}
                        </button>
                      ))}
                    </div>
                  </PopoverContent>
                </Popover>
                <Button
                  type="button"
                  size="icon-sm"
                  variant="ghost"
                  aria-label="Mention someone"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => insertAtCaret("@")}
                  className="text-sm font-medium"
                >
                  @
                </Button>
              </>
            ) : null}
          </div>
          <div className="flex items-center gap-2">
            {!showAlsoSendToChannel ? (
              <span className="hidden @md:inline text-caption text-muted-foreground">
                Enter to send · Shift+Enter for new line
              </span>
            ) : null}
            <Button
              type="button"
              size="sm"
              disabled={!canSend}
              onClick={handleSubmit}
            >
              <Icon name="Sent" className="size-3.5" />
              <span>Send</span>
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
});
