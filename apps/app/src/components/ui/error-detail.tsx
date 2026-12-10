import { cn } from "@omnyo/shared-ui/lib/utils";
import { CopyButton } from "@/components/ui/copy-button";

/**
 * The raw error text of a failure banner, always visible, selectable and
 * copyable. Long output scrolls inside the block instead of being hidden
 * behind a disclosure.
 */
export function ErrorDetail({
  text,
  copyLabel = "Copy error",
  className,
}: {
  text: string;
  copyLabel?: string;
  className?: string;
}) {
  return (
    <div
      data-error-detail=""
      className={cn(
        "group/error-detail relative min-w-0 rounded-md border border-border/70 bg-surface-sunken",
        className,
      )}
    >
      <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-words py-1.5 pl-2.5 pr-8 font-mono text-2xs leading-4 text-foreground/85 select-text [overflow-wrap:anywhere]">
        {text}
      </pre>
      <CopyButton
        text={text}
        label={copyLabel}
        successMessage={null}
        className="absolute right-1 top-1 rounded"
      />
    </div>
  );
}
