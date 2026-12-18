import { useState } from "react";
import {
  AttachmentChip,
  type AttachmentStatus,
} from "@omnyo/shared-ui/attachment-chip";

interface Attachment {
  id: string;
  name: string;
  detail: string;
  status: AttachmentStatus;
}

const READY: AttachmentStatus = { phase: "ready" };

export function AttachmentChipExample() {
  const [files, setFiles] = useState<Attachment[]>([
    { id: "1", name: "error-log.txt", detail: "18 KB", status: READY },
    {
      id: "2",
      name: "trace.json",
      detail: "2.4 MB",
      status: {
        phase: "failed",
        message: "Upload failed",
        onRetry: () => setStatus("2", READY),
      },
    },
  ]);

  function setStatus(id: string, status: AttachmentStatus) {
    setFiles((current) =>
      current.map((file) => (file.id === id ? { ...file, status } : file)),
    );
  }

  return (
    <div className="flex flex-wrap gap-2">
      {files.map((file) => (
        <AttachmentChip
          key={file.id}
          name={file.name}
          detail={file.detail}
          status={file.status}
          onRemove={() =>
            setFiles((current) => current.filter(({ id }) => id !== file.id))
          }
        />
      ))}
    </div>
  );
}
