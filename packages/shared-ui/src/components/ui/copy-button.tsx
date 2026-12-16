import { useCallback, useEffect, useRef, useState } from "react";
import { Button, type ButtonProps } from "./button";
import { cn } from "../../lib/utils";

export function useCopyFeedback(
  copyText: (text: string) => Promise<boolean> | boolean,
  resetMs = 1500,
) {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => () => {
      if (timerRef.current !== null) clearTimeout(timerRef.current);
    },
    [],
  );

  const copy = useCallback(
    async (text: string) => {
      const written = await copyText(text);

      if (!written) return false;
      setCopied(true);

      if (timerRef.current !== null) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => setCopied(false), resetMs);

      return true;
    },
    [copyText, resetMs],
  );

  return { copied, copy };
}

export function CopyActionButton({
  text,
  label,
  onCopyText,
  idleLabel = "Copy",
  copiedLabel = "Copied",
  variant = "ghost",
  size = "sm",
  className,
}: {
  text: string;
  label: string;
  onCopyText: (text: string) => Promise<boolean> | boolean;
  idleLabel?: string;
  copiedLabel?: string;
  variant?: ButtonProps["variant"];
  size?: ButtonProps["size"];
  className?: string;
}) {
  const { copied, copy } = useCopyFeedback(onCopyText);

  return (
    <>
      <Button
        type="button"
        variant={variant}
        size={size}
        className={cn("text-muted-foreground", className)}
        onClick={() => void copy(text)}
        aria-label={label}
      >
        {copied ? copiedLabel : idleLabel}
      </Button>
      <span role="status" className="sr-only">
        {copied ? copiedLabel : null}
      </span>
    </>
  );
}
