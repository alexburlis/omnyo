import { useState } from "react";
import { FileDropZone, type ChosenFile } from "@omnyo/shared-ui/file-drop-zone";

export function FileDropZoneExample() {
  const [file, setFile] = useState<ChosenFile | null>(null);
  const [message, setMessage] = useState("");

  return (
    <div className="flex w-full max-w-md flex-col gap-2">
      <FileDropZone
        accept=".omnyoworkflow"
        maxBytes={256 * 1024}
        file={file}
        title="Drop a workflow file here"
        hint=".omnyoworkflow, up to 256 KB"
        onFileSelect={(next) => {
          setMessage("");
          setFile({ name: next.name, size: next.size });
        }}
        onFileReject={setMessage}
        onClear={() => setFile(null)}
      />
      {message === "" ? null : (
        <p role="alert" className="text-xs text-destructive-text">
          {message}
        </p>
      )}
    </div>
  );
}
