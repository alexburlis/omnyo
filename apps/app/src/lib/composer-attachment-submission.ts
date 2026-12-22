import {
  promptDraftToInput,
  type PromptDraftAttachment,
  type PromptDraftState,
} from "@omnyo/client-core";
import {
  pendingImageAnchorPathForFile,
  uploadedAttachmentSource,
} from "@/components/promptbox/usePendingAttachmentUploads";
import type { PromptInput } from "@omnyo/domain";
import type { CapturedAttachmentUploads } from "@/components/promptbox/usePendingAttachmentUploads";
import type { PromptDraftScope } from "@/hooks/usePromptDraftStorage";
import type {
  CapturedVoiceTranscriptions,
  OptimisticVoiceMeta,
} from "@/lib/voice-transcription-store";
import {
  addConversationInput,
  type EmbeddedConversation,
} from "./embedded-conversation";
import { beginComposerSubmission } from "./composer-submission-journal";

function bindUploadedImageAnchors(
  draft: PromptDraftState,
  attachments: readonly PromptDraftAttachment[],
): PromptDraftState {
  const bound = new Map<string, PromptDraftAttachment>();

  const uploaded = attachments.flatMap((attachment) => {
    const file = uploadedAttachmentSource(attachment);
    const pendingPath = file ? pendingImageAnchorPathForFile(file) : null;

    const anchor = draft.mentions.find(
      (mention) =>
        mention.resource.kind === "attachment" &&
        mention.resource.path === pendingPath,
    )?.resource;

    if (pendingPath === null || attachment.type !== "localImage")
      return [attachment];

    if (anchor?.kind !== "attachment") return [];
    const aliased = { ...attachment, alias: anchor.label };
    bound.set(pendingPath, aliased);

    return [aliased];
  });

  return {
    ...draft,
    mentions: draft.mentions.map((mention) => {
      if (mention.resource.kind !== "attachment") return mention;
      const attachment = bound.get(mention.resource.path);

      return attachment
        ? {
            ...mention,
            resource: { ...mention.resource, path: attachment.path },
          }
        : mention;
    }),
    attachments: [...draft.attachments, ...uploaded],
  };
}

export function appendPromptText(
  draft: PromptDraftState,
  text: string,
): PromptDraftState {
  const separator = draft.text.length > 0 && !/\s$/.test(draft.text) ? " " : "";

  return { ...draft, text: `${draft.text}${separator}${text}` };
}

export function prepareComposerAttachmentSubmission({
  draft,
  scope,
  uploads,
  conversation,
  pendingVoice,
}: {
  draft: PromptDraftState;
  scope: PromptDraftScope;
  uploads: CapturedAttachmentUploads | null;
  conversation?: EmbeddedConversation;
  pendingVoice?: CapturedVoiceTranscriptions | null;
}) {
  let acceptedDraft = draft;
  let journal = beginComposerSubmission({ scope, draft });
  const knownInput = promptDraftToInput(draft);

  const acceptDraft = (next: PromptDraftState) => {
    acceptedDraft = next;
    const nextJournal = beginComposerSubmission({ scope, draft: next });
    journal.complete();
    journal = nextJournal;
  };

  const voiceMeta: OptimisticVoiceMeta | null = pendingVoice
    ? {
        jobIds: pendingVoice.ids,
        durationMs: pendingVoice.durationMs,
        hasUploads: uploads !== null,
      }
    : null;

  const input: PromptInput[] = pendingVoice
    ? knownInput.length > 0
      ? addConversationInput(knownInput, conversation)
      : addConversationInput([], conversation)
    : knownInput.length > 0 || uploads === null
      ? addConversationInput(knownInput, conversation)
      : [
          {
            type: "text",
            text: `Uploading ${uploads.files.map((file) => file.name).join(", ")}`,
            mentions: [],
          },
        ];

  let uploadsResolved = false;

  const runPrepare = async (
    activeVoice: CapturedVoiceTranscriptions | null,
  ): Promise<PromptInput[]> => {
    const [upload, transcript] = await Promise.allSettled([
      (async () => {
        if (uploads === null || uploadsResolved) return;
        const result = await uploads.wait();
        uploadsResolved = true;
        acceptDraft(
          bindUploadedImageAnchors(acceptedDraft, result.attachments),
        );

        if (result.error !== null) throw new Error(result.error);
      })(),
      (async () => {
        if (!activeVoice) return;
        const text = await activeVoice.wait();
        acceptDraft(appendPromptText(acceptedDraft, text));
      })(),
    ]);

    if (transcript.status === "rejected") throw transcript.reason;

    if (upload.status === "rejected") throw upload.reason;

    const preparedInput = promptDraftToInput(acceptedDraft);

    if (preparedInput.length === 0)
      throw new Error("The attachment did not finish uploading.");

    return addConversationInput(preparedInput, conversation);
  };

  const prepareInput =
    uploads === null && !pendingVoice
      ? undefined
      : () => runPrepare(pendingVoice ?? null);

  const prepareWithVoice = pendingVoice
    ? (nextVoice: CapturedVoiceTranscriptions) => runPrepare(nextVoice)
    : undefined;

  return {
    input,
    pendingVoice: voiceMeta,
    prepareInput,
    prepareWithVoice,
    getDraft: () => acceptedDraft,
    complete: () => journal.complete(),
    restoreFailed(restore: (failedDraft: PromptDraftState) => void) {
      uploads?.restore();
      restore(acceptedDraft);
      journal.complete();
    },
  };
}
