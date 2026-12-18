import { createContext, useContext, useRef, type ReactNode } from "react";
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
import { useReturnFocus } from "./hooks/use-return-focus";
import { Icon } from "./icon";

import {
  useNativePresentation,
  useNativePresentationRequest,
  type NativePresentation,
} from "./native-presentation-context";

const NativeConfirmHost = createContext<Omit<
  ConfirmDeleteDialogProps,
  "children"
> | null>(null);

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

function WebConfirmDeleteDialogContent({
  title,
  description,
  confirmLabel,
  pending,
  confirmDisabled = false,
  intent = "consequence",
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
          aria-busy={pending || undefined}
          onClick={onConfirm}
        >
          {pending ? (
            <Icon name="Spinner" aria-hidden="true" className="animate-spin" />
          ) : null}
          {confirmLabel}
        </Button>
      </DialogFooter>
    </>
  );
}

interface ConfirmDeleteDialogProps {
  nativePresentation?: boolean;
  className?: string;
  modal?: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  children: ReactNode;
}

function WebConfirmDeleteDialog({
  className,
  modal = true,
  open,
  onOpenChange,
  children,
}: ConfirmDeleteDialogProps) {
  const contentRef = useRef<HTMLDivElement>(null);
  const { captureFocus, returnFocus } = useReturnFocus();

  return (
    <Dialog open={open} onOpenChange={onOpenChange} modal={modal}>
      <DialogContent
        ref={contentRef}
        className={className}
        hideCloseButton
        onPointerDownOutside={(event) => event.preventDefault()}
        onAfterCloseAutoFocus={returnFocus}
        onOpenAutoFocus={(event) => {
          captureFocus();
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

export function ConfirmDeleteDialog(props: ConfirmDeleteDialogProps) {
  const { confirm } = useNativePresentation();

  if (!confirm || props.nativePresentation === false)
    return <WebConfirmDeleteDialog {...props} />;
  const { children, ...host } = props;

  return (
    <NativeConfirmHost.Provider value={host}>
      {props.open ? children : null}
    </NativeConfirmHost.Provider>
  );
}

export function ConfirmDeleteDialogContent(
  props: ConfirmDeleteDialogContentProps,
) {
  const host = useContext(NativeConfirmHost);
  const { confirm } = useNativePresentation();

  if (
    host &&
    confirm &&
    typeof props.description === "string" &&
    !props.pending &&
    !props.confirmDisabled
  ) {
    return (
      <NativeConfirmContent
        {...props}
        description={props.description}
        confirm={confirm}
        host={host}
      />
    );
  }

  const content = <WebConfirmDeleteDialogContent {...props} />;

  return host ? (
    <WebConfirmDeleteDialog {...host}>{content}</WebConfirmDeleteDialog>
  ) : (
    content
  );
}

function NativeConfirmContent({
  confirm,
  host,
  ...props
}: ConfirmDeleteDialogContentProps & {
  description: string;
  confirm: NonNullable<NativePresentation["confirm"]>;
  host: Omit<ConfirmDeleteDialogProps, "children">;
}) {
  const cancel = () => {
    host.onOpenChange(false);
    props.onCancel?.();
  };

  const { error, retry } = useNativePresentationRequest({
    enabled: host.open,
    request: async () => {
      const result = await confirm({
        title: props.title,
        message: props.description,
        actions: [
          { id: "cancel", label: "Cancel", style: "cancel" },
          {
            id: "confirm",
            label: props.confirmLabel,
            style:
              (props.intent ?? "consequence") === "consequence"
                ? "destructive"
                : "default",
          },
        ],
      });

      if (result.actionId !== "confirm" && result.actionId !== "cancel")
        throw new Error("Native confirmation returned an unknown action");

      return result;
    },
    onResult: ({ actionId }) => {
      if (actionId === "cancel") cancel();
      else {
        host.onOpenChange(false);
        props.onConfirm();
      }
    },
  });

  return error ? (
    <WebConfirmDeleteDialog {...host}>
      <DialogHeader>
        <DialogTitle>{props.title}</DialogTitle>
        <DialogDescription>
          The native confirmation could not be opened.
        </DialogDescription>
      </DialogHeader>
      <DialogFooter>
        <Button variant="outline" onClick={cancel}>
          Cancel
        </Button>
        <Button onClick={retry}>Retry</Button>
      </DialogFooter>
    </WebConfirmDeleteDialog>
  ) : null;
}
