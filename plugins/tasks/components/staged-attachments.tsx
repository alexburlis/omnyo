import {
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from "react";
import {
  AttachmentChip,
  type AttachmentStatus,
} from "@/components/ui/attachment-chip";
import { MAX_ATTACHMENT_SIZE_BYTES } from "../shared/attachments.js";
import { useWorkSession } from "../shell/data.js";
import { errorMessage } from "../shared/errors.js";
import { formatFileSize } from "../views/activity/time.js";
import {
  uploadAttachment,
  type AttachmentOwnerRef,
} from "../views/detail/attachments.js";

export interface StagedAttachment {
  id: number;
  file: File;
  status: "staged" | "oversized" | "failed";
  owner?: AttachmentOwnerRef;
  error?: string;
  busy?: boolean;
}

let nextStagedId = 0;

export function stageFiles(files: readonly File[]): StagedAttachment[] {
  return files.map((file) =>
    file.size > MAX_ATTACHMENT_SIZE_BYTES
      ? {
          id: nextStagedId++,
          file,
          status: "oversized" as const,
          error: `Over the 25 MB attachment limit (${formatFileSize(file.size)})`,
        }
      : { id: nextStagedId++, file, status: "staged" as const },
  );
}

export async function uploadStagedAttachments(
  staged: readonly StagedAttachment[],
  owner: AttachmentOwnerRef,
): Promise<StagedAttachment[]> {
  const failed: StagedAttachment[] = [];

  for (const entry of staged) {
    try {
      await uploadAttachment(entry.file, owner);
    } catch (cause) {
      failed.push({
        ...entry,
        status: "failed",
        owner,
        error: errorMessage(cause),
      });
    }
  }

  return failed;
}

export function settleStagedUploads(
  files: readonly StagedAttachment[],
  staged: readonly StagedAttachment[],
  failed: readonly StagedAttachment[],
): StagedAttachment[] {
  return files.flatMap((entry) => {
    const failure = failed.find((candidate) => candidate.id === entry.id);

    if (failure) return [failure];

    return staged.some((candidate) => candidate.id === entry.id) ? [] : [entry];
  });
}

export function useStagedAttachmentRetry(
  setPendingFiles: Dispatch<SetStateAction<StagedAttachment[]>>,
  onUploaded?: () => void,
) {
  const canUpload =
    useWorkSession().data?.capabilities.uploadAttachments === true;

  const retryingRef = useRef(new Set<number>());

  return async (entry: StagedAttachment) => {
    if (
      !canUpload ||
      entry.owner === undefined ||
      retryingRef.current.has(entry.id)
    )
      return;
    retryingRef.current.add(entry.id);
    setPendingFiles((files) =>
      files.map((candidate) =>
        candidate.id === entry.id ? { ...candidate, busy: true } : candidate,
      ),
    );

    try {
      await uploadAttachment(entry.file, entry.owner);
      setPendingFiles((files) =>
        files.filter((candidate) => candidate.id !== entry.id),
      );
      onUploaded?.();
    } catch (cause) {
      const message = errorMessage(cause);
      setPendingFiles((files) =>
        files.map((candidate) =>
          candidate.id === entry.id
            ? { ...candidate, busy: false, error: message }
            : candidate,
        ),
      );
    } finally {
      retryingRef.current.delete(entry.id);
    }
  };
}

/** An object URL for an image file, released when the file or chip goes away. */
function useImagePreview(file: File): string | undefined {
  const [previewUrl, setPreviewUrl] = useState<string>();
  useEffect(() => {
    if (
      !file.type.startsWith("image/") ||
      typeof URL.createObjectURL !== "function"
    ) {
      setPreviewUrl(undefined);

      return;
    }

    const url = URL.createObjectURL(file);
    setPreviewUrl(url);

    return () => URL.revokeObjectURL(url);
  }, [file]);

  return previewUrl;
}

function chipStatus(
  entry: StagedAttachment,
  onRetry: (() => void) | undefined,
): AttachmentStatus {
  if (entry.status === "staged") return { phase: "ready" };

  if (entry.busy === true) return { phase: "uploading" };

  return {
    phase: "failed",
    message: entry.error ?? "Couldn’t attach this file",
    onRetry: entry.status === "failed" ? onRetry : undefined,
  };
}

export function StagedAttachmentChip({
  entry,
  onRemove,
  onRetry,
  disabled = false,
}: {
  entry: StagedAttachment;
  onRemove: () => void;
  onRetry?: () => void;
  disabled?: boolean;
}) {
  const canUpload =
    useWorkSession().data?.capabilities.uploadAttachments === true;

  return (
    <AttachmentChip
      name={entry.file.name}
      detail={formatFileSize(entry.file.size)}
      thumbnailSrc={useImagePreview(entry.file)}
      status={chipStatus(entry, canUpload ? onRetry : undefined)}
      disabled={disabled || entry.busy === true}
      onRemove={onRemove}
    />
  );
}
