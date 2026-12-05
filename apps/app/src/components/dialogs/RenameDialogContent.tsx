import { capitalize } from "@omnyo/thread-view";
import { useId, useRef, useState, type FormEvent, type RefObject } from "react";
import { Button } from "@omnyo/shared-ui/button";
import {
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@omnyo/shared-ui/dialog";
import { Input } from "@omnyo/shared-ui/input";
import {
  RenameDialog,
  useNameValidation,
} from "@omnyo/shared-ui/rename-dialog";
import {
  useNativePresentationRequest,
  type NativePresentation,
} from "@omnyo/shared-ui/native-presentation-context";

interface RenameDialogContentProps {
  entityLabel: string;
  initialName: string;
  pending: boolean;
  autoCapitalize: "words" | "sentences";
  compact?: boolean;
  onRename: (name: string) => void;
  inputRef: RefObject<HTMLInputElement | null>;
}

export function RenameDialogContent({
  entityLabel,
  initialName,
  pending,
  autoCapitalize,
  compact = false,
  onRename,
  inputRef,
}: RenameDialogContentProps) {
  const inputId = useId();
  const [nextName, setNextName] = useState(initialName);

  const { validationMessage, validate, clearMessage } = useNameValidation({
    emptyMessage: `${capitalize(entityLabel)} name cannot be empty.`,
  });

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();

    if (pending) return;

    const trimmedName = validate(nextName);

    if (trimmedName === null) return;

    onRename(trimmedName);
  };

  return (
    <>
      <DialogHeader>
        <DialogTitle>Rename {entityLabel}</DialogTitle>
        <DialogDescription>
          Choose a new name for this {entityLabel}.
        </DialogDescription>
      </DialogHeader>
      <form
        className={compact ? "space-y-3" : "space-y-4"}
        onSubmit={handleSubmit}
      >
        <div className={compact ? "space-y-1.5" : "space-y-2"}>
          <Input
            ref={inputRef}
            id={inputId}
            aria-label={`${capitalize(entityLabel)} name`}
            value={nextName}
            autoCapitalize={autoCapitalize}
            autoCorrect="off"
            spellCheck={false}
            disabled={pending}
            onChange={(event) => {
              setNextName(event.target.value);
              clearMessage();
            }}
          />
          {validationMessage ? (
            <p className="text-sm text-destructive-text">{validationMessage}</p>
          ) : null}
        </div>
        <DialogFooter>
          <DialogClose asChild>
            <Button type="button" variant="outline" disabled={pending}>
              Cancel
            </Button>
          </DialogClose>
          <Button type="submit" disabled={pending}>
            Rename {entityLabel}
          </Button>
        </DialogFooter>
      </form>
    </>
  );
}

export function NativeRenameDialogContent({
  entityLabel,
  initialName,
  pending,
  onRename,
  onCancel,
  prompt,
}: Pick<
  RenameDialogContentProps,
  "entityLabel" | "initialName" | "pending" | "onRename"
> & {
  onCancel: () => void;
  prompt: NonNullable<NativePresentation["prompt"]>;
}) {
  const [nextName, setNextName] = useState(initialName);

  const { validationMessage, validate } = useNameValidation({
    emptyMessage: `${capitalize(entityLabel)} name cannot be empty.`,
  });

  const retryRef = useRef<() => void>(() => {});

  const { error, retry } = useNativePresentationRequest({
    enabled: !pending,
    request: () =>
      prompt({
        title: `Rename ${entityLabel}`,
        message:
          validationMessage ?? `Choose a new name for this ${entityLabel}.`,
        defaultValue: nextName,
        actionLabel: "Rename",
      }),
    onResult: (result) => {
      if ("cancelled" in result) {
        onCancel();

        return;
      }

      const name = validate(result.value);

      if (name === null) {
        setNextName(result.value);
        retryRef.current();

        return;
      }

      onCancel();
      onRename(name);
    },
  });

  retryRef.current = retry;

  return error ? (
    <RenameDialog
      open
      onOpenChange={(open) => {
        if (!open) onCancel();
      }}
    >
      {() => (
        <>
          <DialogHeader>
            <DialogTitle>Rename {entityLabel}</DialogTitle>
            <DialogDescription>
              The native rename prompt could not be opened.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={onCancel}>
              Cancel
            </Button>
            <Button onClick={retry}>Retry</Button>
          </DialogFooter>
        </>
      )}
    </RenameDialog>
  ) : null;
}
