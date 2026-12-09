import { LoadError } from "@omnyo/shared-ui/load-error";
import { CanvasLoadingSkeleton } from "./loading-skeleton";

export function CanvasLoadStatus({
  label,
  error,
  onRetry,
  compact = false,
}: {
  label: string;
  error?: string | null;
  onRetry: () => void;
  compact?: boolean;
}) {
  return error ? (
    <LoadError
      title={`Couldn't load ${label}`}
      message={error}
      onRetry={onRetry}
      className="cnv-load-card pointer-events-auto min-w-0"
    />
  ) : (
    <CanvasLoadingSkeleton label={label} variant={compact ? "list" : "section"} rows={1} />
  );
}
