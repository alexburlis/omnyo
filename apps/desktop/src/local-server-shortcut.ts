export function isLoopbackHost(hostname: string): boolean {
  const normalized = hostname
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/gu, "");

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

export type RemoteTargetResolution =
  | {
      kind: "connect-authenticated";
      url: string;
      handle: string;
    }
  | {
      kind: "custom-remote";
      url: string;
    };

export function resolveRemoteTargetRoute(
  target:
    | { kind: "connect"; url: string; handle: string }
    | { kind: "custom"; url: string },
): RemoteTargetResolution {
  if (target.kind === "connect") {
    return {
      kind: "connect-authenticated",
      url: target.url,
      handle: target.handle,
    };
  }

  return {
    kind: "custom-remote",
    url: target.url,
  };
}
