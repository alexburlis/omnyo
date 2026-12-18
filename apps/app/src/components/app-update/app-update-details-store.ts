import type { SystemAppUpdateResult } from "@omnyo/server-contract";

type Listener = () => void;

let openResult: SystemAppUpdateResult | null = null;

let revision = 0;

const listeners = new Set<Listener>();

function emit(): void {
  revision++;

  for (const listener of listeners) listener();
}

export function openAppUpdateResultDetails(
  result: SystemAppUpdateResult,
): void {
  openResult = result;
  emit();
}

export function closeAppUpdateResultDetails(): void {
  openResult = null;
  emit();
}

export function dismissAppUpdateResultDetails(result: SystemAppUpdateResult) {
  if (openResult?.id !== result.id) return;
  closeAppUpdateResultDetails();
  const dismissedAt = revision;

  /** Rollback never reopens a result after a newer navigation. */
  return () => {
    if (revision === dismissedAt) openAppUpdateResultDetails(result);
  };
}

export function subscribeAppUpdateResultDetails(
  listener: Listener,
): () => void {
  listeners.add(listener);

  return () => {
    listeners.delete(listener);
  };
}

export function getAppUpdateResultDetailsSnapshot(): SystemAppUpdateResult | null {
  return openResult;
}
