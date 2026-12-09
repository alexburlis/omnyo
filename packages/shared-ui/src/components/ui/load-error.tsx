import { cn } from "../../lib/utils";
import { Button } from "./button";
import { Icon } from "./icon";

interface LoadErrorProps {
  title: string;
  message: string;
  onRetry?: () => void;
  retryLabel?: string;
  retryDisabled?: boolean;
  className?: string;
}

function diagnosticParts(message: string) {
  const match = / · Error ID ([a-f0-9]{32})$/i.exec(message);

  if (!match) return { reason: message, operation: null, id: null };

  const detail = message.slice(0, match.index);
  const separator = detail.indexOf(" — ");

  return {
    reason: separator < 0 ? detail : detail.slice(separator + 3),
    operation: separator < 0 ? null : detail.slice(0, separator),
    id: match[1],
  };
}

export function LoadError({
  title,
  message,
  onRetry,
  retryLabel = "Retry",
  retryDisabled,
  className,
}: LoadErrorProps) {
  const { reason, operation, id } = diagnosticParts(message);

  return (
    <div
      role="alert"
      className={cn(
        "pointer-events-auto grid min-w-0 grid-cols-[auto_minmax(0,1fr)] items-start gap-x-2.5 rounded-lg border border-border-hairline bg-surface-raised p-3 text-left text-foreground",
        className,
      )}
    >
      <Icon
        name="AlertCircle"
        aria-hidden
        className="mt-0.5 size-4 text-warning-text"
      />
      <div className="min-w-0 space-y-1">
        <p className="text-sm font-medium leading-5">{title}</p>
        <p className="text-xs leading-relaxed text-muted-foreground [overflow-wrap:anywhere]">
          {reason}
        </p>
        {id ? (
          <div className="space-y-0.5 pt-1 text-caption leading-normal text-subtle-foreground">
            {operation ? (
              <p className="[overflow-wrap:anywhere]">{operation}</p>
            ) : null}
            <p>
              Error ID{" "}
              <code className="select-all font-mono [overflow-wrap:anywhere]">
                {id}
              </code>
            </p>
          </div>
        ) : null}
        {onRetry ? (
          <div className="pt-1.5">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={retryDisabled}
              onClick={onRetry}
            >
              <Icon name="RotateCcw" aria-hidden />
              {retryLabel}
            </Button>
          </div>
        ) : null}
      </div>
    </div>
  );
}
