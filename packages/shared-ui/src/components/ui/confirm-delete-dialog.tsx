import { useRef, type ReactNode } from "react";
import { Button, type ButtonProps } from "./button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "./dialog";

interface ConfirmDeleteDialogContentProps {
  title: string;
  description: ReactNode;
  confirmLabel: string;
  pending: boolean;
  confirmDisabled?: boolean;
  intent?: "deliberate" | "consequence";
  size?: ButtonProps["size"];
  onConfirm: () => void;
  onCancel?: () => void;
}

export function ConfirmDeleteDialogContent({
  title,
  description,
  confirmLabel,
  pending,
  confirmDisabled = false,
  intent = "deliberate",
  size,
  onConfirm,
  onCancel,
}: ConfirmDeleteDialogContentProps) {
  return (
    <>
      <DialogHeader>
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription>{description}</DialogDescription>
      </DialogHeader>
      <DialogFooter>
        <DialogClose asChild>
          <Button
            type="button"
            variant="outline"
            size={size}
            disabled={pending}
            onClick={onCancel}
          >
            Cancel
          </Button>
        </DialogClose>
        <Button
          type="button"
          variant={intent === "consequence" ? "destructive" : "default"}
          size={size}
          data-confirm-default={intent === "deliberate" ? "" : undefined}
          autoFocus={intent === "deliberate"}
          disabled={pending || confirmDisabled}
          onClick={onConfirm}
        >
          {confirmLabel}
        </Button>
      </DialogFooter>
    </>
  );
}

interface ConfirmDeleteDialogProps {
  className?: string;
  modal?: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  children: ReactNode;
}

export function ConfirmDeleteDialog({
  className,
  modal = true,
  open,
  onOpenChange,
  children,
}: ConfirmDeleteDialogProps) {
  const contentRef = useRef<HTMLDivElement>(null);

  return (
    <Dialog open={open} onOpenChange={onOpenChange} modal={modal}>
      <DialogContent
        ref={contentRef}
        className={className}
        hideCloseButton
        onPointerDownOutside={(event) => event.preventDefault()}
        onOpenAutoFocus={(event) => {
          const content = contentRef.current;

          if (!content) return;

          event.preventDefault();

          const confirm = content.querySelector<HTMLButtonElement>(
            "button[data-confirm-default]:not(:disabled)",
          );

          (confirm ?? content).focus();
        }}
      >
        {open ? children : null}
      </DialogContent>
    </Dialog>
  );
}
