import { appToast } from "@/components/ui/app-toast";

let isChecking = false;

const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of listeners) {
    listener();
  }
}

export function subscribeAppUpdateCheck(listener: () => void): () => void {
  listeners.add(listener);

  return () => {
    listeners.delete(listener);
  };
}

export function getAppUpdateCheckSnapshot(): boolean {
  return isChecking;
}

export function checkErrorDescription(error: unknown): string {
  if (error instanceof Error && error.message.length > 0) {
    return error.message;
  }

  return "The update check did not complete.";
}

export const DEFAULT_APP_UPDATE_CHECK_TIMEOUT_MS = 20_000;

export function startAppUpdateCheck(
  check: () => Promise<void>,
  options: { timeoutMs?: number } = {},
): void {
  if (isChecking) {
    return;
  }

  const timeoutMs = options.timeoutMs ?? DEFAULT_APP_UPDATE_CHECK_TIMEOUT_MS;

  isChecking = true;
  notify();

  let timeoutHandle: ReturnType<typeof setTimeout> | null = null;

  const timedCheck = Promise.race([
    check(),
    new Promise<never>((_resolve, reject) => {
      timeoutHandle = setTimeout(() => {
        reject(new Error("Timed out checking for updates."));
      }, timeoutMs);
    }),
  ]).finally(() => {
    if (timeoutHandle !== null) clearTimeout(timeoutHandle);
  });

  void timedCheck
    .catch((error: unknown) => {
      appToast.error("Update check failed", {
        description: checkErrorDescription(error),
      });
    })
    .finally(() => {
      isChecking = false;
      notify();
    });
}

export function resetAppUpdateCheckStoreForTests(): void {
  isChecking = false;
  listeners.clear();
}
