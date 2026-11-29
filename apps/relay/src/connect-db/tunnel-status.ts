export type TunnelConnectedLookup = (
  routingKey: string,
) => Promise<boolean | null>;

export function isLive(args: {
  lastSeenMs: number | null;
  now: number;
  offlineAfterMs: number;
  tunnelConnected: boolean | null;
}): boolean {
  if (args.tunnelConnected !== null) return args.tunnelConnected;

  return (
    args.lastSeenMs !== null && args.now - args.lastSeenMs < args.offlineAfterMs
  );
}
