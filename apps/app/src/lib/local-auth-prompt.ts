type LocalAccess =
  | { kind: "ready" }
  | { kind: "boot" | "live"; preserved: Promise<boolean> };

let access: LocalAccess = { kind: "ready" };

const listeners = new Set<(required: boolean) => void>();

export function localAccess() {
  return access;
}

export function isLocalAuthRequired() {
  return access.kind !== "ready";
}

export function subscribeLocalAuthRequired(
  listener: (required: boolean) => void,
) {
  listeners.add(listener);

  return () => {
    listeners.delete(listener);
  };
}

async function preserveWork() {
  if (typeof window === "undefined") return true;

  try {
    await Promise.all([
      import("./clear-boot-caches").then(({ clearLastKnownCaches }) =>
        clearLastKnownCaches(),
      ),
      import("./boot-snapshot-store").then(({ indexedDbBootSnapshotStore }) =>
        indexedDbBootSnapshotStore.clear(location.origin),
      ),
      import("./browser-approval").then(async ({ localBrowser }) => {
        if (!localBrowser()) return;

        const { holdPendingSends } =
          await import("./send-outbox/send-outbox-store");

        await holdPendingSends();
      }),
    ]);

    return true;
  } catch {
    return false;
  }
}

export function requireLocalAuth(kind: "boot" | "live") {
  if (access.kind !== "ready") return;
  access = { kind, preserved: preserveWork() };

  for (const listener of listeners) listener(true);
}

export function isLocalAuthResponse(text: string) {
  try {
    return (
      (JSON.parse(text) as { code?: unknown } | null)?.code ===
      "local_auth_required"
    );
  } catch {
    return false;
  }
}

export async function checkLocalAuthRequired(
  response: Response,
): Promise<boolean> {
  if (
    response.status !== 401 ||
    response.headers.get("x-omnyo-gate-reauth") === "1"
  )
    return false;

  try {
    if (!isLocalAuthResponse(await response.clone().text())) return false;
    requireLocalAuth("live");

    return true;
  } catch {
    return false;
  }
}
