import { useState } from "react";
import { Button } from "@omnyo/shared-ui/button";
import {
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

export function RenameDialogExample(props: { defaultOpen?: boolean }) {
  const [open, setOpen] = useState(props.defaultOpen ?? false);
  const check = useNameValidation({ emptyMessage: "Name cannot be empty." });

  return (
    <>
      <Button variant="outline" onClick={() => setOpen(true)}>
        Rename
      </Button>
      <RenameDialog open={open} onOpenChange={setOpen}>
        {(inputRef) => (
          <form
            className="grid gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              const name = check.validate(inputRef.current?.value ?? "");

              if (name !== null) setOpen(false);
            }}
          >
            <DialogHeader>
              <DialogTitle>Rename thread</DialogTitle>
              <DialogDescription>Choose a new name.</DialogDescription>
            </DialogHeader>
            <Input
              ref={inputRef}
              aria-label="Thread name"
              aria-invalid={check.validationMessage !== null}
              defaultValue="Design system library"
              onChange={check.clearMessage}
            />
            {check.validationMessage === null ? null : (
              <p role="alert" className="text-sm text-destructive-text">
                {check.validationMessage}
              </p>
            )}
            <DialogFooter>
              <Button type="submit">Rename thread</Button>
            </DialogFooter>
          </form>
        )}
      </RenameDialog>
    </>
  );
}
