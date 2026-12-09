import { expect, it, vi } from "vitest";
import { beginGrantedConnectOpen } from "../src/granted-connect-open.js";
import type { ConnectDesktopSessionResult } from "../src/connect-desktop-session.js";

function deferred<T>() {
  let finish!: (value: T) => void;

  const promise = new Promise<T>((resolve) => {
    finish = resolve;
  });

  return { promise, finish };
}

it("opens a previously granted target while session renewal remains unresolved", async () => {
  const renewal = deferred<ConnectDesktopSessionResult>();
  const started = deferred<boolean>();
  const revoke = vi.fn();

  const outcome = beginGrantedConnectOpen({
    authenticate: () => renewal.promise,
    hasGrant: async () => true,
    open: async (allowed) => {
      started.finish(allowed());

      return true;
    },
    isCurrent: () => true,
    revoke,
  });

  expect(await started.promise).toBe(true);
  renewal.finish({ ok: false, code: "network", detail: "unreachable" });
  expect(await (await outcome).earlyPage).toBe(true);
  expect(revoke).not.toHaveBeenCalled();
});

it("invalidates the early read immediately on confirmed denial", async () => {
  const renewal = deferred<ConnectDesktopSessionResult>();
  const started = deferred<() => boolean>();
  const revoke = vi.fn(async () => {});

  const outcome = beginGrantedConnectOpen({
    authenticate: () => renewal.promise,
    hasGrant: async () => true,
    open: async (allowed) => {
      started.finish(allowed);

      return true;
    },
    isCurrent: () => true,
    revoke,
  });

  const allowed = await started.promise;
  renewal.finish({ ok: false, code: "unauthorized", detail: "removed" });
  await outcome;
  expect(allowed()).toBe(false);
  expect(revoke).toHaveBeenCalledTimes(1);
});

it("keeps a never-authorized or switched target on ordinary authentication", async () => {
  const open = vi.fn();

  for (const [hasGrant, current] of [
    [false, true],
    [true, false],
  ]) {
    const outcome = await beginGrantedConnectOpen({
      authenticate: async () => ({ ok: true, expiresAt: 400 }),
      hasGrant: async () => Boolean(hasGrant),
      isCurrent: () => Boolean(current),
      open,
      revoke: vi.fn(),
    });

    expect(outcome.earlyPage).toBeNull();
  }

  expect(open).not.toHaveBeenCalled();
});
