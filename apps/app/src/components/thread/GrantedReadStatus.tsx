import {
  useGrantedThreadReadOnly,
  useGrantedReadTimestamp,
} from "@/hooks/cache-owners/thread-open-read-authority";

export function GrantedReadStatus() {
  const timestamp = useGrantedReadTimestamp();
  const granted = useGrantedThreadReadOnly();

  if (!granted) return null;

  return (
    <p
      role="status"
      className="shrink-0 px-3 py-1 text-xs text-muted-foreground"
    >
      Saved copy ·{" "}
      {timestamp !== null && (
        <>
          Last synced{" "}
          <time dateTime={new Date(timestamp).toISOString()}>
            {new Date(timestamp).toLocaleString()}
          </time>
          .{" "}
        </>
      )}
      Reconnecting…
    </p>
  );
}
