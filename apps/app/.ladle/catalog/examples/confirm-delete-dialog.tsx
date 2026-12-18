import { useState } from "react";
import { Button } from "@omnyo/shared-ui/button";
import {
  ConfirmDeleteDialog,
  ConfirmDeleteDialogContent,
} from "@omnyo/shared-ui/confirm-delete-dialog";

export function ConfirmDeleteDialogExample(props: { defaultOpen?: boolean }) {
  const [isOpen, setIsOpen] = useState(props.defaultOpen ?? false);
  const [isPending, setIsPending] = useState(false);

  function remove() {
    setIsPending(true);
    window.setTimeout(() => {
      setIsPending(false);
      setIsOpen(false);
    }, 1200);
  }

  return (
    <>
      <Button variant="outline" onClick={() => setIsOpen(true)}>
        Remove project
      </Button>
      <ConfirmDeleteDialog open={isOpen} onOpenChange={setIsOpen}>
        <ConfirmDeleteDialogContent
          title="Remove project?"
          description='Remove "design-system" and all of its threads? This cannot be undone.'
          confirmLabel="Remove project"
          pending={isPending}
          onConfirm={remove}
        />
      </ConfirmDeleteDialog>
    </>
  );
}
