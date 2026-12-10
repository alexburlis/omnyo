import { useState, type FormEvent, type RefObject } from "react";
import type { Host } from "@omnyo/domain";
import { Button } from "@omnyo/shared-ui/button";
import {
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@omnyo/shared-ui/dialog";
import { Input } from "@omnyo/shared-ui/input";
import { RenameDialog } from "@omnyo/shared-ui/rename-dialog";

const HOST_NAME_MAX_LENGTH = 100;

interface MachineRenameDialogProps {
  target: Host | null;
  pending: boolean;
  errorMessage: string | null;
  onOpenChange: (open: boolean) => void;
  onRename: (host: Host, name: string) => Promise<unknown> | void;
}

export function MachineRenameDialog({
  target,
  pending,
  errorMessage,
  onOpenChange,
  onRename,
}: MachineRenameDialogProps) {
  return (
    <RenameDialog open={target !== null} onOpenChange={onOpenChange}>
      {(inputRef) =>
        target ? (
          <MachineRenameDialogContent
            key={target.id}
            target={target}
            pending={pending}
            errorMessage={errorMessage}
            onClose={() => onOpenChange(false)}
            onRename={onRename}
            inputRef={inputRef}
          />
        ) : null
      }
    </RenameDialog>
  );
}

function MachineRenameDialogContent({
  target,
  pending,
  errorMessage,
  onClose,
  onRename,
  inputRef,
}: {
  target: Host;
  pending: boolean;
  errorMessage: string | null;
  onClose: () => void;
  onRename: (host: Host, name: string) => Promise<unknown> | void;
  inputRef: RefObject<HTMLInputElement | null>;
}) {
  const [nextName, setNextName] = useState(target.name);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();

    if (pending) return;

    const trimmed = nextName.trim();

    if (trimmed.length === 0) return;

    try {
      await onRename(target, trimmed);
      onClose();
    } catch {}
  };

  return (
    <>
      <DialogHeader>
        <DialogTitle>Rename machine</DialogTitle>
        <DialogDescription>
          Choose a new name for {target.name}.
        </DialogDescription>
      </DialogHeader>
      <form className="space-y-4" onSubmit={handleSubmit}>
        <div className="space-y-2">
          <Input
            ref={inputRef}
            aria-label="Machine name"
            value={nextName}
            maxLength={HOST_NAME_MAX_LENGTH}
            autoCorrect="off"
            spellCheck={false}
            onChange={(event) => setNextName(event.target.value)}
          />
          {errorMessage !== null ? (
            <p className="text-sm text-destructive-text">{errorMessage}</p>
          ) : null}
        </div>
        <DialogFooter>
          <Button
            type="submit"
            disabled={pending || nextName.trim().length === 0}
          >
            Rename machine
          </Button>
        </DialogFooter>
      </form>
    </>
  );
}
