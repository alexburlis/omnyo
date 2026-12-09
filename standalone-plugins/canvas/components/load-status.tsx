export function CanvasLoadStatus({
  label,
  error,
  onRetry,
}: {
  label: string;
  error?: string | null;
  onRetry: () => void;
}) {
  return error ? (
    <div role="alert" className="pointer-events-auto space-y-2 p-3 text-sm">
      <p>
        {label}: {error}
      </p>
      <button type="button" className="cnv-button" onClick={onRetry}>
        Retry
      </button>
    </div>
  ) : (
    <div
      role="status"
      aria-label={`Loading ${label}`}
      className="pointer-events-auto space-y-2 p-3"
    >
      <span className="text-sm text-muted-foreground">Loading {label}…</span>
      <div aria-hidden="true" className="h-3 w-2/3 animate-pulse rounded bg-muted" />
      <div aria-hidden="true" className="h-3 w-1/2 animate-pulse rounded bg-muted" />
    </div>
  );
}
