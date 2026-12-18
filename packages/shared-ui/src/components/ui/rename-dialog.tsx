import {
  useCallback,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { Dialog, DialogContent } from "./dialog";
import { usePointerCoarse } from "./hooks/use-pointer-coarse";
import { useReturnFocus } from "./hooks/use-return-focus";

interface NameMaxLengthRule {
  limit: number;
  message: string;
}

interface UseNameValidationArgs {
  emptyMessage: string;
  maxLength?: NameMaxLengthRule;
}

interface UseNameValidationResult {
  validationMessage: string | null;
  validate: (value: string) => string | null;
  clearMessage: () => void;
}

export function useNameValidation({
  emptyMessage,
  maxLength,
}: UseNameValidationArgs): UseNameValidationResult {
  const [validationMessage, setValidationMessage] = useState<string | null>(
    null,
  );

  const validate = useCallback(
    (value: string): string | null => {
      const trimmed = value.trim();

      if (!trimmed) {
        setValidationMessage(emptyMessage);

        return null;
      }

      if (maxLength && trimmed.length > maxLength.limit) {
        setValidationMessage(maxLength.message);

        return null;
      }

      return trimmed;
    },
    [emptyMessage, maxLength],
  );

  const clearMessage = useCallback(() => setValidationMessage(null), []);

  return { validationMessage, validate, clearMessage };
}

interface RenameDialogAutoFocus {
  inputRef: RefObject<HTMLInputElement | null>;
  handleOpenAutoFocus: (event: Event) => void;
}

export function useRenameDialogAutoFocus(): RenameDialogAutoFocus {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const isPointerCoarse = usePointerCoarse();

  const handleOpenAutoFocus = useCallback(
    (event: Event) => {
      event.preventDefault();

      if (isPointerCoarse) return;

      const input = inputRef.current;

      if (input) {
        input.focus();
        input.select();
      }
    },
    [isPointerCoarse],
  );

  return { inputRef, handleOpenAutoFocus };
}

interface RenameDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  shellClassName?: string;
  children: (inputRef: RefObject<HTMLInputElement | null>) => ReactNode;
}

export function RenameDialog({
  open,
  onOpenChange,
  shellClassName,
  children,
}: RenameDialogProps) {
  const { inputRef, handleOpenAutoFocus: focusInputOnOpen } =
    useRenameDialogAutoFocus();

  const { captureFocus, returnFocus } = useReturnFocus();

  const handleOpenAutoFocus = useCallback(
    (event: Event) => {
      captureFocus();
      focusInputOnOpen(event);
    },
    [captureFocus, focusInputOnOpen],
  );

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className={shellClassName}
        onOpenAutoFocus={handleOpenAutoFocus}
        onAfterCloseAutoFocus={returnFocus}
      >
        {children(inputRef)}
      </DialogContent>
    </Dialog>
  );
}
