import { beforeEach, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";

const state = vi.hoisted(() => ({
  entries: new Map<string, string>(),
  issue: vi.fn(),
}));

vi.mock("expo-crypto", () => ({
  CryptoDigestAlgorithm: { SHA256: "sha256" },
  randomUUID: () => String(Math.random()).slice(2),
  digestStringAsync: async (_: string, value: string) =>
    createHash("sha256").update(value).digest("hex"),
}));

vi.mock("./expo-secure-storage", () => ({
  expoSecureStorage: {
    getItem: async (k: string) => state.entries.get(k) ?? null,
    setItem: async (k: string, v: string) => {
      state.entries.set(k, v);
    },
    deleteItem: async (k: string) => {
      state.entries.delete(k);
    },
  },
}));

vi.mock("@omnyo/client-core/mobile-bridge", async (original) => ({
  ...(await original<object>()),
  fetchNativeReadGrant: state.issue,
}));

import {
  clearNativeReadGrant,
  nativeReadGrantRequest,
  subscribeNativeReadGrantRevocation,
} from "./read-grant";

const profile = {
  id: "one",
  label: "fixture",
  createdAt: 0,
  mode: "connect",
  serverUrl: "https://paired.test",
  handle: "fixture",
  credential: "test-only-credential",
} as const;

const grant = {
  serverOrigin: profile.serverUrl,
  serverIdentity: "mobile-profile:one@https://paired.test",
  memberId: "owner",
  runtimeId: "runtime",
  projectIds: ["project"],
  threadIds: ["thread"],
  issuedAt: Date.now() - 100,
  expiresAt: Date.now() + 10000,
};

const fetchImpl = vi.fn<typeof fetch>();

beforeEach(() => {
  state.entries.clear();
  state.issue.mockReset();
  fetchImpl.mockReset();
});

it("earns a native grant then reads it offline without any coordinator call", async () => {
  const current = () => ({ profile, fetchImpl, authRevoked: false });
  state.issue.mockResolvedValue({ kind: "authorized", grant });
  expect(
    await nativeReadGrantRequest("refresh", profile.serverUrl, current),
  ).toEqual(grant);
  state.issue.mockClear();
  expect(
    await nativeReadGrantRequest("get", profile.serverUrl, () => ({
      ...current(),
      fetchImpl: null,
    })),
  ).toEqual(grant);
  expect(state.issue).not.toHaveBeenCalled();
  expect(
    await nativeReadGrantRequest("get", "https://foreign.test", current),
  ).toBeNull();
  expect(
    await nativeReadGrantRequest("get", profile.serverUrl, () => ({
      ...current(),
      profile: { ...profile, credential: "reenrolled" },
    })),
  ).toBeNull();
});

it("retains an earned grant on network failure but clears it on denial", async () => {
  const current = () => ({ profile, fetchImpl, authRevoked: false });
  state.issue.mockResolvedValue({ kind: "authorized", grant });
  await nativeReadGrantRequest("refresh", profile.serverUrl, current);
  state.issue.mockResolvedValue({ kind: "unavailable" });
  expect(
    await nativeReadGrantRequest("refresh", profile.serverUrl, current),
  ).toEqual(grant);
  state.issue.mockResolvedValue({ kind: "revoked" });
  expect(
    await nativeReadGrantRequest("refresh", profile.serverUrl, current),
  ).toBeNull();
  expect(state.entries.size).toBe(0);
});

it("discards refresh completion after a profile change", async () => {
  let active = true;
  let done: (value: unknown) => void = () => {};

  state.issue.mockReturnValue(
    new Promise((resolve) => {
      done = resolve;
    }),
  );

  const pending = nativeReadGrantRequest("refresh", profile.serverUrl, () => ({
    profile: active ? profile : null,
    fetchImpl,
    authRevoked: false,
  }));

  await vi.waitFor(() => expect(state.issue).toHaveBeenCalled());
  active = false;
  done({ kind: "authorized", grant });
  expect(await pending).toBeNull();
  expect(state.entries.size).toBe(0);
});

it("does not resurrect access after clear wins over a pending refresh", async () => {
  let resolve: (value: unknown) => void = () => {};

  state.issue.mockReturnValue(
    new Promise((done) => {
      resolve = done;
    }),
  );
  const current = () => ({ profile, fetchImpl, authRevoked: false });
  const pending = nativeReadGrantRequest("refresh", profile.serverUrl, current);
  await vi.waitFor(() => expect(state.issue).toHaveBeenCalled());
  await nativeReadGrantRequest("clear", profile.serverUrl, current);
  resolve({ kind: "authorized", grant });
  expect(await pending).toBeNull();
  expect(
    await nativeReadGrantRequest("get", profile.serverUrl, current),
  ).toBeNull();
});

it("keeps newer reduced access when an older refresh finishes last", async () => {
  let resolve: (value: unknown) => void = () => {};

  state.issue.mockReturnValueOnce(
    new Promise((done) => {
      resolve = done;
    }),
  );
  const current = () => ({ profile, fetchImpl, authRevoked: false });
  const old = nativeReadGrantRequest("refresh", profile.serverUrl, current);
  await vi.waitFor(() => expect(state.issue).toHaveBeenCalled());
  const reduced = { ...grant, threadIds: [] };
  state.issue.mockResolvedValueOnce({ kind: "authorized", grant: reduced });
  expect(
    await nativeReadGrantRequest("refresh", profile.serverUrl, current),
  ).toEqual(reduced);
  resolve({ kind: "authorized", grant });
  expect(await old).toBeNull();
  expect(
    await nativeReadGrantRequest("get", profile.serverUrl, current),
  ).toEqual(reduced);
});

it("returns earned offline access while an independent refresh stalls", async () => {
  const current = () => ({ profile, fetchImpl, authRevoked: false });
  state.issue.mockResolvedValueOnce({ kind: "authorized", grant });
  await nativeReadGrantRequest("refresh", profile.serverUrl, current);
  const get = nativeReadGrantRequest("get", profile.serverUrl, current);
  let done: (value: unknown) => void = () => {};

  state.issue.mockReturnValueOnce(
    new Promise((resolve) => {
      done = resolve;
    }),
  );
  const refresh = nativeReadGrantRequest("refresh", profile.serverUrl, current);
  expect(await get).toEqual(grant);
  await vi.waitFor(() => expect(state.issue).toHaveBeenCalledTimes(2));
  done({ kind: "unavailable" });
  expect(await refresh).toEqual(grant);
});

it("does not resurrect access after native profile removal clears a pending refresh", async () => {
  let done: (value: unknown) => void = () => {};

  state.issue.mockReturnValueOnce(
    new Promise((resolve) => {
      done = resolve;
    }),
  );
  const current = () => ({ profile, fetchImpl, authRevoked: false });
  const pending = nativeReadGrantRequest("refresh", profile.serverUrl, current);
  await vi.waitFor(() => expect(state.issue).toHaveBeenCalled());
  await clearNativeReadGrant(profile.id);
  done({ kind: "authorized", grant });
  expect(await pending).toBeNull();
  expect(
    await nativeReadGrantRequest("get", profile.serverUrl, current),
  ).toBeNull();
});

it("notifies all mounted readers synchronously when native profile access clears", async () => {
  const first = vi.fn();
  const second = vi.fn();
  const stopFirst = subscribeNativeReadGrantRevocation(profile.id, first);
  const stopSecond = subscribeNativeReadGrantRevocation(profile.id, second);
  const clear = clearNativeReadGrant(profile.id);

  expect(first).toHaveBeenCalledOnce();
  expect(second).toHaveBeenCalledOnce();
  await clear;
  stopFirst();
  await clearNativeReadGrant(profile.id);
  expect(first).toHaveBeenCalledOnce();
  expect(second).toHaveBeenCalledTimes(2);
  stopSecond();
});

it("revokes every mounted reader before committing a reduced ACL", async () => {
  const current = () => ({ profile, fetchImpl, authRevoked: false });
  state.issue.mockResolvedValueOnce({ kind: "authorized", grant });
  await nativeReadGrantRequest("refresh", profile.serverUrl, current);
  const visible = [true, true];

  const unsubscribe = visible.map((_, index) =>
    subscribeNativeReadGrantRevocation(profile.id, () => {
      visible[index] = false;
    }),
  );

  try {
    const reduced = { ...grant, threadIds: [] };
    state.issue.mockResolvedValueOnce({ kind: "authorized", grant: reduced });
    expect(
      await nativeReadGrantRequest("refresh", profile.serverUrl, current),
    ).toEqual(reduced);
    expect(visible).toEqual([false, false]);
    expect(
      await nativeReadGrantRequest("get", profile.serverUrl, current),
    ).toEqual(reduced);
  } finally {
    for (const stop of unsubscribe) stop();
  }
});

it("clears durable access and notifies healthy readers when another observer throws", async () => {
  const current = () => ({ profile, fetchImpl, authRevoked: false });
  state.issue.mockResolvedValueOnce({ kind: "authorized", grant });
  await nativeReadGrantRequest("refresh", profile.serverUrl, current);

  const stopFailing = subscribeNativeReadGrantRevocation(profile.id, () => {
    throw new Error("teardown");
  });

  const healthy = vi.fn();
  const stopHealthy = subscribeNativeReadGrantRevocation(profile.id, healthy);
  const report = vi.spyOn(console, "error").mockImplementation(() => {});

  try {
    await clearNativeReadGrant(profile.id);
    expect(healthy).toHaveBeenCalledOnce();
    expect(state.entries.size).toBe(0);
    expect(report).toHaveBeenCalledOnce();
  } finally {
    stopFailing();
    stopHealthy();
    report.mockRestore();
  }
});

it.each(["clear", "denied", "shrink"] as const)(
  "preserves durable %s when the request observer throws",
  async (mode) => {
    const current = () => ({ profile, fetchImpl, authRevoked: false });
    state.issue.mockResolvedValueOnce({ kind: "authorized", grant });
    await nativeReadGrantRequest("refresh", profile.serverUrl, current);
    const healthy = vi.fn();
    const stop = subscribeNativeReadGrantRevocation(profile.id, healthy);
    const report = vi.spyOn(console, "error").mockImplementation(() => {});
    const reduced = { ...grant, threadIds: [] };
    state.issue.mockResolvedValueOnce(
      mode === "shrink"
        ? { kind: "authorized", grant: reduced }
        : { kind: "revoked" },
    );

    try {
      const result = await nativeReadGrantRequest(
        mode === "clear" ? "clear" : "refresh",
        profile.serverUrl,
        current,
        () => {
          throw new Error("teardown");
        },
      );

      expect(result).toEqual(mode === "shrink" ? reduced : null);
      expect(healthy).toHaveBeenCalledOnce();
      expect(
        await nativeReadGrantRequest("get", profile.serverUrl, current),
      ).toEqual(mode === "shrink" ? reduced : null);
      expect(report).toHaveBeenCalledOnce();
    } finally {
      stop();
      report.mockRestore();
    }
  },
);
