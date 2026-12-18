import { useEffect, useRef, useState } from "react";
import { AttachmentChip } from "@omnyo/shared-ui/attachment-chip";
import { Button } from "@omnyo/shared-ui/button";
import { Card } from "@omnyo/shared-ui/card";
import { FileDropZone } from "@omnyo/shared-ui/file-drop-zone";
import { Icon } from "@omnyo/shared-ui/icon";

export type PendingFile = { id: string; name: string } & (
  | { phase: "ready" | "uploading" }
  | { phase: "failed"; message: string; canRetry: boolean }
);

const FOCUS = "[data-slot=attachment-chip] button:last-of-type, [data-attach]";

export function AttachmentsExample(props: {
  defaultFiles?: readonly PendingFile[];
}) {
  const [files, setFiles] = useState(props.defaultFiles ?? []);
  const tray = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const next = useRef<number | null>(null);

  useEffect(() => {
    const buttons = tray.current?.querySelectorAll<HTMLButtonElement>(FOCUS);

    if (next.current === null || buttons === undefined) return;

    // INVARIANT: Attach comes after every chip, so it takes focus when no chip is left.
    buttons[Math.min(next.current, Math.max(buttons.length - 2, 0))]?.focus();
    next.current = null;
  }, [files]);

  const upload = (file: PendingFile): PendingFile => {
    const ready: PendingFile = { ...file, phase: "ready" };
    const swap = (f: PendingFile) => (f.id === file.id ? ready : f);
    window.setTimeout(() => setFiles((all) => all.map(swap)), 1500);

    return { ...file, phase: "uploading" };
  };

  const add = (chosen: readonly File[]) => {
    const added = chosen.map(({ name }) =>
      upload({ id: crypto.randomUUID(), name, phase: "uploading" }),
    );

    setFiles((all) => [...all, ...added]);
  };

  const retry = (index: number) => {
    next.current = index;
    setFiles(files.map((f, at) => (at === index ? upload(f) : f)));
  };

  const remove = (index: number) => {
    next.current = index;
    setFiles(files.filter((_, at) => at !== index));
  };

  const send = () => {
    next.current = 0;
    setFiles(files.filter((f) => f.phase !== "ready"));
  };

  return (
    <div className="flex w-full max-w-xl flex-col gap-3">
      <Card ref={tray} className="flex flex-col gap-2 p-2">
        <div className="flex flex-wrap gap-1.5 empty:hidden">
          {files.map((file, index) => (
            <AttachmentChip
              key={file.id}
              name={file.name}
              status={
                file.phase === "failed" && file.canRetry
                  ? { ...file, onRetry: () => retry(index) }
                  : file
              }
              onRemove={() => remove(index)}
            />
          ))}
        </div>
        <div className="flex items-center justify-between">
          <input
            ref={inputRef}
            type="file"
            multiple
            hidden
            onChange={(event) => {
              add(Array.from(event.target.files ?? []));
              event.target.value = "";
            }}
          />
          <Button
            data-attach=""
            variant="ghost"
            size="icon"
            aria-label="Attach files"
            onClick={() => inputRef.current?.click()}
            className="text-muted-foreground"
          >
            <Icon name="Plus" aria-hidden="true" />
          </Button>
          <Button
            size="icon"
            aria-label="Send"
            disabled={!files.some((f) => f.phase === "ready")}
            onClick={send}
            className="rounded-full"
          >
            <Icon name="ArrowUp" aria-hidden="true" />
          </Button>
        </div>
      </Card>
      <FileDropZone
        multiple
        files={[]}
        onFilesSelect={add}
        onRemove={remove}
        title="Drop logs or screenshots here"
      />
    </div>
  );
}
