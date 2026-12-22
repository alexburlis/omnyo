import {
  getPromptDraftAccessor,
  movePromptDraft,
  type PromptDraftScope,
} from "@/hooks/usePromptDraftStorage";
import {
  attachmentUploadTargetKey,
  movePendingAttachmentUploads,
} from "@/components/promptbox/usePendingAttachmentUploads";
import {
  moveFailedVoiceSends,
  moveVoiceTranscriptionJobs,
} from "@/lib/voice-transcription-store";

export function movePendingChatDraft(
  projectId: string,
  threadId: string,
  destination: PromptDraftScope,
): void {
  const source: PromptDraftScope = { kind: "thread", projectId, threadId };
  const sourceKey = getPromptDraftAccessor(source).storageKey;
  const destinationKey = getPromptDraftAccessor(destination).storageKey;
  movePromptDraft(source, destination);
  movePendingAttachmentUploads(
    attachmentUploadTargetKey(projectId, sourceKey),
    attachmentUploadTargetKey(
      destination.kind === "thread" ? destination.projectId : projectId,
      destinationKey,
    ),
  );
  moveVoiceTranscriptionJobs(sourceKey, destinationKey);

  if (destination.kind === "thread") {
    moveFailedVoiceSends(threadId, destination.threadId);
  }
}
