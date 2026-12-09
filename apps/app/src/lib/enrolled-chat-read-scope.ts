import { getNativeShell } from "./native-shell/native-shell";
import { getOmnyoDesktopInfo } from "./omnyo-desktop";

const observers = new Set<() => void>();

let scope: string | null = null;

type ScopeStatus = "pending" | "authorized" | "denied";

let status: ScopeStatus = "pending";

let generation = 0;

let disconnect: (() => void) | undefined;

function publish(next: string | null, phase: ScopeStatus): void {
  if (scope === next && status === phase) return;
  scope = next;
  status = phase;

  for (const observer of observers) observer();
}

export function denyEnrolledChatReadScope(): void {
  generation++;

  if (typeof window !== "undefined")
    window.dispatchEvent(new Event("omnyo-saved-read-revoked"));
  publish(null, "denied");
}

function verifiedScope(value: unknown): string | null {
  if (typeof value !== "object" || value === null) return null;
  const origin: unknown = Reflect.get(value, "serverOrigin");
  const identity: unknown = Reflect.get(value, "serverIdentity");

  if (
    origin !== window.location.origin ||
    typeof identity !== "string" ||
    !identity.trim() ||
    identity.length > 4096
  )
    return null;

  return JSON.stringify([origin, identity]);
}

function connect(): () => void {
  const desktop = getOmnyoDesktopInfo();
  const native = getNativeShell();

  const request =
    desktop?.getReadReplicaScope && desktop.onReadReplicaScopeChange
      ? () => desktop.getReadReplicaScope!()
      : native?.has("read-replica-scope")
        ? () => native.request("read-replica-scope", {})
        : null;

  if (!request) {
    publish(null, "denied");

    return () => {};
  }

  function invalidate(): void {
    generation++;
    publish(null, "pending");
  }

  async function refresh(): Promise<void> {
    invalidate();
    const starting = generation;

    try {
      const reply = await request!();

      if (starting === generation) {
        const next = verifiedScope(reply);
        publish(next, next === null ? "denied" : "authorized");
      }
    } catch {
      if (starting === generation) publish(null, "pending");
    }
  }

  const unsubscribe =
    desktop?.getReadReplicaScope && desktop.onReadReplicaScopeChange
      ? desktop.onReadReplicaScopeChange((revoked) =>
          revoked ? denyEnrolledChatReadScope() : void refresh(),
        )
      : native?.subscribe((event) => {
          if (event.type === "read-replica-scope-changed") {
            if (event.revoked) denyEnrolledChatReadScope();
            else void refresh();
          }
        });

  window.addEventListener("pagehide", invalidate);
  window.addEventListener("pageshow", refresh);
  void refresh();

  return () => {
    unsubscribe?.();
    window.removeEventListener("pagehide", invalidate);
    window.removeEventListener("pageshow", refresh);
    invalidate();
  };
}

export function getEnrolledChatReadScopeStatus(): ScopeStatus {
  return status;
}

export function getEnrolledChatReadScope(): string | null {
  return scope;
}

export function subscribeEnrolledChatReadScope(
  observer: () => void,
): () => void {
  observers.add(observer);

  if (!disconnect) disconnect = connect();

  return () => {
    observers.delete(observer);

    if (observers.size === 0) {
      disconnect?.();
      disconnect = undefined;
      status = "pending";
    }
  };
}
