import { useState } from "react";
import { FileDropZone, type ChosenFile } from "@omnyo/shared-ui/file-drop-zone";

export function FileDropZoneMultipleExample() {
  const [files, setFiles] = useState<ChosenFile[]>([]);
  const [message, setMessage] = useState("");

  return (
    <div className="flex w-full max-w-md flex-col gap-2">
      <FileDropZone
        multiple
        accept=".log,.txt,image/*"
        maxBytes={5 * 1024 * 1024}
        maxFiles={4}
        files={files}
        title="Drop logs or screenshots here"
        hint="Logs, text or images, up to 5 MB each and 4 in all"
        onFilesSelect={(added) => {
          setMessage("");
          setFiles((current) => [
            ...current,
            ...added.map(({ name, size }) => ({ name, size })),
          ]);
        }}
        onFileReject={setMessage}
        onRemove={(index) => {
          setMessage("");
          setFiles((current) => current.filter((_, at) => at !== index));
        }}
      />
      {message === "" ? null : (
        <p role="alert" className="text-xs text-destructive-text">
          {message}
        </p>
      )}
    </div>
  );
}
