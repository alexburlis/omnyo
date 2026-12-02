import type { ServerProbeResult } from "./server-probe.js";

const DEFAULT_SHORTCUT_PROBE_TIMEOUT_MS = 1_000;

export function isLoopbackHost(hostname: string): boolean {
  const normalized = hostname.trim().toLowerCase().replace(/^\[|\]$/gu, "");

  return (
    normalized === "localhost" ||
    normalized === "::1" ||
    normalized === "127.0.0.1" ||
    normalized.startsWith("127.")
  );
}

export function normalizeOrigin(url: string): string | null {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

export interface LocalShortcutMatch {
  localServerUrl: string;
  matchedRemoteOrigin: string;
}

export async function resolveLocalShortcutForRemoteTarget(args: {
  builtinServerUrl: string;
  localServerMove: unknown;
  probeServer: (probeArgs: {
    serverUrl: string;
    timeoutMs: number;
  }) => Promise<ServerProbeResult>;
  remoteServerUrl: string;
  timeoutMs?: number;
}): Promise<LocalShortcutMatch | null> {
  if (args.localServerMove !== null) {
    return null;
  }

  let targetUrl: URL;

  try {
    targetUrl = new URL(args.remoteServerUrl);
  } catch {
    return null;
  }

  if (isLoopbackHost(targetUrl.hostname)) {
    return null;
  }

  const probe = await args.probeServer({
    serverUrl: args.builtinServerUrl,
    timeoutMs: args.timeoutMs ?? DEFAULT_SHORTCUT_PROBE_TIMEOUT_MS,
  });

  if (probe.kind !== "compatible" || probe.connectServerUrl === null) {
    return null;
  }

  const localConnectOrigin = normalizeOrigin(probe.connectServerUrl);

  if (localConnectOrigin === null || localConnectOrigin !== targetUrl.origin) {
    return null;
  }

  return {
    localServerUrl: probe.serverUrl,
    matchedRemoteOrigin: targetUrl.origin,
  };
}
