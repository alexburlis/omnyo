import {
  MAX_ATTACHMENT_BYTES,
  MAX_UPLOAD_CHUNK_BYTES,
  type AttachmentSummary,
} from "../contract-shared";

export interface UploadProgress {
  localId: string;
  fileName: string;
  sizeBytes: number;
  uploadedBytes: number;
  status: "uploading" | "staged" | "error";
  errorMessage: string | null;
  attachment: AttachmentSummary | null;
  localPreviewUrl?: string;
}

export async function uploadAttachmentChunked(args: {
  channelId: string;
  file: File;
  onProgress?: (uploadedBytes: number) => void;
}): Promise<AttachmentSummary> {
  if (args.file.size <= 0) {
    throw new Error(`"${args.file.name}" is empty`);
  }

  if (args.file.size > MAX_ATTACHMENT_BYTES) {
    throw new Error(`"${args.file.name}" exceeds the 25 MB limit`);
  }

  if (args.file.size <= MAX_UPLOAD_CHUNK_BYTES) {
    const singleRes = await fetch(
      "/api/v1/plugins/team-chat/http/attachments/upload",
      {
        method: "POST",
        headers: {
          "x-omnyo-upload": "1",
          "x-channel-id": args.channelId,
          "x-file-name": encodeURIComponent(args.file.name || "pasted-file"),
          "x-file-mime": args.file.type || "application/octet-stream",
          "content-type": "application/octet-stream",
        },
        body: args.file,
      },
    );

    if (singleRes.ok) {
      const result = (await singleRes.json()) as {
        attachment: AttachmentSummary;
      };

      args.onProgress?.(args.file.size);

      return result.attachment;
    }

    if (singleRes.status !== 404) {
      const body = (await singleRes.json().catch(() => null)) as {
        error?: string;
      } | null;

      throw new Error(body?.error ?? "Failed to upload attachment");
    }
  }

  const initRes = await fetch(
    "/api/v1/plugins/team-chat/http/attachments/upload-init",
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        channelId: args.channelId,
        fileName: args.file.name || "pasted-file",
        mime: args.file.type || "application/octet-stream",
        sizeBytes: args.file.size,
      }),
    },
  );

  if (!initRes.ok) {
    const body = (await initRes.json().catch(() => null)) as {
      error?: string;
    } | null;

    throw new Error(body?.error ?? "Failed to initialize upload");
  }

  const { attachmentId, maxChunkBytes } = (await initRes.json()) as {
    attachmentId: string;
    maxChunkBytes?: number;
  };

  const chunkSize = Math.min(
    maxChunkBytes ?? MAX_UPLOAD_CHUNK_BYTES,
    MAX_UPLOAD_CHUNK_BYTES,
  );

  let offset = 0;

  while (offset < args.file.size) {
    const end = Math.min(offset + chunkSize, args.file.size);
    const slice = args.file.slice(offset, end);

    const chunkRes = await fetch(
      `/api/v1/plugins/team-chat/http/attachments/upload-chunk?attachmentId=${encodeURIComponent(attachmentId)}`,
      {
        method: "POST",
        headers: {
          "x-omnyo-upload": "1",
          "x-attachment-id": attachmentId,
          "content-type": "application/octet-stream",
        },
        body: slice,
      },
    );

    if (!chunkRes.ok) {
      const body = (await chunkRes.json().catch(() => null)) as {
        error?: string;
      } | null;

      throw new Error(body?.error ?? "Failed to upload file chunk");
    }

    offset = end;
    args.onProgress?.(offset);
  }

  const completeRes = await fetch(
    "/api/v1/plugins/team-chat/http/attachments/upload-complete",
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ attachmentId }),
    },
  );

  if (!completeRes.ok) {
    const body = (await completeRes.json().catch(() => null)) as {
      error?: string;
    } | null;

    throw new Error(body?.error ?? "Failed to finalize attachment");
  }

  const result = (await completeRes.json()) as {
    attachment: AttachmentSummary;
  };

  return result.attachment;
}
