import { vi } from "vitest";

const originalNotificationLocks = Object.getOwnPropertyDescriptor(
  navigator,
  "locks",
);

export function notificationLocksFixture() {
  const pending = new Map<string, Promise<unknown>>();

  return {
    request: vi.fn(
      <T>(name: string, callback: (lock: Lock) => T | PromiseLike<T>) => {
        const lock: Lock = { name, mode: "exclusive" };

        const operation = (pending.get(name) ?? Promise.resolve()).then(() =>
          callback(lock),
        );

        pending.set(
          name,
          operation.catch(() => undefined),
        );

        return operation;
      },
    ),
  };
}

export function restoreNotificationLocks() {
  if (originalNotificationLocks === undefined)
    Reflect.deleteProperty(navigator, "locks");
  else Object.defineProperty(navigator, "locks", originalNotificationLocks);
}
