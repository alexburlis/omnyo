import {
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent,
} from "react";
import { cn } from "../../lib/utils";
import { Button } from "./button";
import { Icon } from "./icon";
import { CONTROL_HOVER_TRANSITION } from "./motion";

export interface ChosenFile {
  name: string;
  size: number;
}

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;

  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`;
  }

  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function matchesAccept(file: File, accept: string | undefined): boolean {
  if (accept === undefined || accept.trim() === "") return true;

  const name = file.name.toLowerCase();
  const type = file.type.toLowerCase();

  return accept
    .split(",")
    .map((entry) => entry.trim().toLowerCase())
    .filter((entry) => entry !== "")
    .some((entry) => {
      if (entry.startsWith(".")) return name.endsWith(entry);

      if (entry.endsWith("/*")) return type.startsWith(entry.slice(0, -1));

      return type === entry;
    });
}

function countOf(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

/** Names up to three files, and counts the rest. */
function listNames(files: readonly File[]): string {
  const names = files.map((file) => file.name);

  const shown =
    names.length > 3
      ? [...names.slice(0, 2), countOf(names.length - 2, "other")]
      : names;

  return shown.length === 1
    ? (shown[0] ?? "")
    : `${shown.slice(0, -1).join(", ")} and ${shown.at(-1)}`;
}

/**
 * Splits dropped or chosen files into those to keep and one message that
 * names what was left out and why.
 */
function checkFiles(
  candidates: readonly File[],
  {
    accept,
    maxBytes,
    hint,
    room,
    maxFiles,
  }: {
    accept?: string;
    maxBytes?: number;
    hint?: string;
    room: number;
    maxFiles?: number;
  },
): { kept: File[]; message: string | undefined } {
  const unsupported = candidates.filter((file) => !matchesAccept(file, accept));
  const supported = candidates.filter((file) => matchesAccept(file, accept));

  const tooLarge = supported.filter(
    (file) => maxBytes !== undefined && file.size > maxBytes,
  );

  const fitting = supported.filter((file) => !tooLarge.includes(file));
  const kept = fitting.slice(0, room);
  const leftOut = fitting.length - kept.length;
  const sentences: string[] = [];

  if (unsupported.length > 0) {
    sentences.push(
      unsupported.length === 1
        ? `${listNames(unsupported)} is not a supported file.`
        : `${listNames(unsupported)} are not supported files.`,
    );
  }

  const [onlyTooLarge] = tooLarge;

  if (maxBytes !== undefined && onlyTooLarge !== undefined) {
    sentences.push(
      tooLarge.length === 1
        ? `${onlyTooLarge.name} is ${formatFileSize(onlyTooLarge.size)}. Choose a file no larger than ${formatFileSize(maxBytes)}.`
        : `${listNames(tooLarge)} are larger than ${formatFileSize(maxBytes)}.`,
    );
  }

  if (leftOut > 0 && maxFiles !== undefined) {
    sentences.push(
      `You can add ${countOf(maxFiles, "file")} at most, so ${leftOut} ${leftOut === 1 ? "was" : "were"} left out.`,
    );

    if (kept.length === 0) sentences.push("Remove a file to add another.");
  }

  // INVARIANT: The hint is last, because hints do not end with a period.
  if (unsupported.length > 0 && hint !== undefined) sentences.push(hint);

  return {
    kept,
    message: sentences.length === 0 ? undefined : sentences.join(" "),
  };
}

/** Keeps a row's identity when another one goes, also for two equal files. */
function rowKeys(files: readonly ChosenFile[]): string[] {
  const seen = new Map<string, number>();

  return files.map(({ name, size }) => {
    const id = `${size}:${name}`;
    const copy = seen.get(id) ?? 0;
    seen.set(id, copy + 1);

    return `${copy}:${id}`;
  });
}

type PendingFocus =
  | { after: "choose" }
  | { after: "remove"; index: number; count: number };

interface FileDropZoneSharedProps {
  /** Extensions, types or groups such as `image/*`, separated by commas. */
  accept?: string;
  maxBytes?: number;
  /** Called once per drop or choice, after the files that pass are selected. */
  onFileReject?: (message: string) => void;
  disabled?: boolean;
  busy?: boolean;
  title?: string;
  hint?: string;
  className?: string;
}

interface SingleFileDropZoneProps extends FileDropZoneSharedProps {
  multiple?: false;
  file: ChosenFile | null;
  onFileSelect: (file: File) => void;
  onClear?: () => void;
  files?: never;
  onFilesSelect?: never;
  onRemove?: never;
  maxFiles?: never;
}

interface MultipleFileDropZoneProps extends FileDropZoneSharedProps {
  multiple: true;
  files: readonly ChosenFile[];
  onFilesSelect: (files: File[]) => void;
  onRemove: (index: number) => void;
  maxFiles?: number;
  file?: never;
  onFileSelect?: never;
  onClear?: never;
}

export type FileDropZoneProps =
  | SingleFileDropZoneProps
  | MultipleFileDropZoneProps;

function ChosenFileRow({
  file,
  busy,
  onRemove,
  removeRef,
  className,
}: {
  file: ChosenFile;
  busy: boolean;
  onRemove?: (focused: boolean) => void;
  removeRef?: (button: HTMLButtonElement | null) => void;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "flex min-w-0 items-center gap-3 rounded-lg border border-border bg-surface-raised px-3 py-2.5 shadow-control",
        className,
      )}
    >
      <span className="grid size-8 shrink-0 place-items-center rounded-md bg-state-hover text-muted-foreground">
        <Icon
          name={busy ? "Spinner" : "FileText"}
          aria-hidden="true"
          className={cn("size-4", busy && "animate-spin")}
        />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium text-foreground">
          {file.name}
        </span>
        <span className="block text-xs text-subtle-foreground">
          {busy ? "Checking…" : formatFileSize(file.size)}
        </span>
      </span>
      {onRemove === undefined ? null : (
        <Button
          ref={removeRef}
          type="button"
          variant="ghost"
          size="icon-xs"
          disabled={busy}
          aria-label={`Remove ${file.name}`}
          onClick={(event) =>
            onRemove(document.activeElement === event.currentTarget)
          }
          className="text-muted-foreground"
        >
          <Icon name="X" aria-hidden="true" />
        </Button>
      )}
    </div>
  );
}

/**
 * Takes one file, or several with `multiple`. In single mode a chosen file
 * replaces the zone; in multiple mode the zone stays and the files are listed
 * under it.
 */
export function FileDropZone(props: FileDropZoneProps) {
  const {
    accept,
    maxBytes,
    onFileReject,
    disabled = false,
    busy = false,
    hint,
    className,
  } = props;

  const inputId = useId();
  const hintId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const removeButtons = useRef<(HTMLButtonElement | null)[]>([]);

  const pendingFocus = useRef<PendingFocus | null>(null);
  const dragDepth = useRef(0);
  const [dragging, setDragging] = useState(false);

  const chosen: readonly ChosenFile[] = props.multiple
    ? props.files
    : props.file === null
      ? []
      : [props.file];

  const maxFiles = props.multiple ? props.maxFiles : undefined;

  const fullTitle =
    maxFiles !== undefined && chosen.length >= maxFiles
      ? `${chosen.length} of ${countOf(maxFiles, "file")} added`
      : undefined;

  const full = fullTitle !== undefined;
  const inactive = disabled || busy;

  const title =
    props.title ?? (props.multiple ? "Drop files here" : "Drop a file here");

  /**
   * A removed row takes its Remove button with it, and a single chosen file
   * takes the zone with it, so focus moves on instead of falling to the page.
   */
  useLayoutEffect(() => {
    const pending = pendingFocus.current;

    if (pending === null || busy) return;

    if (pending.after === "choose") {
      pendingFocus.current = null;

      if (document.activeElement === document.body) {
        removeButtons.current[0]?.focus();
      }

      return;
    }

    if (chosen.length >= pending.count) return;
    pendingFocus.current = null;
    const buttons = removeButtons.current.slice(0, chosen.length);
    const next = buttons[Math.min(pending.index, buttons.length - 1)];
    (next ?? inputRef.current)?.focus();
  }, [busy, chosen.length]);

  const removeAt = (index: number, focused: boolean) => {
    pendingFocus.current = focused
      ? { after: "remove", index, count: chosen.length }
      : null;

    if (props.multiple) props.onRemove(index);
    else props.onClear?.();
  };

  const take = (candidates: readonly File[]) => {
    if (candidates.length === 0) return;

    if (!props.multiple && candidates.length > 1) {
      onFileReject?.(`Choose one file. You dropped ${candidates.length}.`);

      return;
    }

    const { kept, message } = checkFiles(candidates, {
      accept,
      maxBytes,
      hint,
      maxFiles,
      room:
        maxFiles === undefined
          ? candidates.length
          : Math.max(0, maxFiles - chosen.length),
    });

    if (props.multiple) {
      if (kept.length > 0) props.onFilesSelect(kept);
    } else if (kept[0] !== undefined) {
      if (document.activeElement === inputRef.current) {
        pendingFocus.current = { after: "choose" };
      }

      props.onFileSelect(kept[0]);
    }

    if (message !== undefined) onFileReject?.(message);
  };

  const onChange = (event: ChangeEvent<HTMLInputElement>) => {
    take(Array.from(event.currentTarget.files ?? []));
    event.currentTarget.value = "";
  };

  const onDragEnter = (event: DragEvent<HTMLElement>) => {
    if (inactive || !event.dataTransfer.types.includes("Files")) return;
    event.preventDefault();

    if (full) return;
    dragDepth.current += 1;
    setDragging(true);
  };

  const onDragOver = (event: DragEvent<HTMLElement>) => {
    if (inactive || !event.dataTransfer.types.includes("Files")) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
  };

  const onDragLeave = () => {
    dragDepth.current = Math.max(0, dragDepth.current - 1);

    if (dragDepth.current === 0) setDragging(false);
  };

  const onDrop = (event: DragEvent<HTMLElement>) => {
    if (inactive) return;
    event.preventDefault();
    dragDepth.current = 0;
    setDragging(false);
    take(Array.from(event.dataTransfer.files));
  };

  if (!props.multiple && props.file !== null) {
    return (
      <ChosenFileRow
        file={props.file}
        busy={busy}
        onRemove={
          props.onClear === undefined
            ? undefined
            : (focused) => removeAt(0, focused)
        }
        removeRef={(button) => {
          removeButtons.current[0] = button;
        }}
        className={className}
      />
    );
  }

  const zone = (
    <label
      htmlFor={inputId}
      onDragEnter={onDragEnter}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
      data-dragging={dragging ? "true" : undefined}
      data-full={full ? "true" : undefined}
      className={cn(
        "group/drop flex min-w-0 cursor-pointer flex-col items-center justify-center gap-2 rounded-lg border-[1.5px] border-dashed border-border bg-surface-raised px-4 py-6 text-center hover:border-input hover:bg-state-hover has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-ring/80 data-[dragging=true]:border-foreground/50 data-[dragging=true]:bg-state-active data-[full=true]:cursor-default data-[full=true]:hover:border-border data-[full=true]:hover:bg-surface-raised",
        CONTROL_HOVER_TRANSITION,
        inactive && "pointer-events-none opacity-50",
        props.multiple ? "flex-1" : className,
      )}
    >
      <input
        ref={inputRef}
        id={inputId}
        type="file"
        accept={accept}
        multiple={props.multiple}
        disabled={inactive}
        aria-disabled={full || undefined}
        aria-describedby={hint === undefined ? undefined : hintId}
        onClick={(event) => {
          // INVARIANT: A full zone keeps its input focusable, because disabling

          if (full) event.preventDefault();
        }}
        onChange={onChange}
        className="sr-only"
      />
      <span className="grid size-9 place-items-center rounded-full bg-background text-muted-foreground shadow-control ring-1 ring-border group-data-[dragging=true]/drop:text-foreground">
        <Icon name="Download" aria-hidden="true" className="size-4" />
      </span>
      <span className="text-sm font-medium text-foreground">
        {fullTitle ??
          (dragging
            ? props.multiple
              ? "Release to add the files"
              : "Release to add the file"
            : title)}
      </span>
      <span className="text-xs text-muted-foreground">
        {full ? (
          "Remove a file to add another."
        ) : (
          <>
            or{" "}
            <span className="font-medium text-foreground underline decoration-border underline-offset-2 group-hover/drop:decoration-foreground">
              {props.multiple ? "choose files" : "choose a file"}
            </span>
          </>
        )}
      </span>
      {hint === undefined ? null : (
        <span id={hintId} className="text-xs text-subtle-foreground">
          {hint}
        </span>
      )}
    </label>
  );

  if (!props.multiple) return zone;

  const keys = rowKeys(chosen);

  return (
    <div className={cn("flex min-w-0 flex-col gap-2", className)}>
      {zone}
      {chosen.length === 0 ? null : (
        <ul aria-label="Chosen files" className="flex min-w-0 flex-col gap-2">
          {chosen.map((file, index) => (
            <li key={keys[index]}>
              <ChosenFileRow
                file={file}
                busy={busy}
                onRemove={(focused) => removeAt(index, focused)}
                removeRef={(button) => {
                  removeButtons.current[index] = button;
                }}
              />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
