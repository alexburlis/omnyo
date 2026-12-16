import {
  ConnectListError,
  type DesktopSession,
  type MobileAccountSession,
} from "@omnyo/connect-client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CONNECT_PROFILE,
  createSessionCookie,
} from "../../../test/helpers/mobile-kit";
import type { ConnectServerProfile } from "../profiles/profile";
import type { CookieStoreLike, SessionCookieSpec } from "./cookie-store";
import type { SessionCacheLike, StoredSession } from "./session-cache";
import { createSessionScheduler, type SessionState } from "./session-scheduler";

const HOUR = 60 * 60 * 1000;

const MINUTE = 60 * 1000;

const DAY = 24 * HOUR;

const profile: ConnectServerProfile = {
  ...CONNECT_PROFILE,
  id: "p1",
  credential: "bbcm_secret",
};

function session(expiresAt: number, value = "sess"): DesktopSession {
  return createSessionCookie(value, expiresAt);
}

function setup(stored: Map<string, StoredSession> = new Map()) {
  const cookies: {
    url: string;
    cookie: SessionCookieSpec;
    useWebKit: boolean;
  }[] = [];

  const clearedGateUrls: string[] = [];

  const cookieStore: CookieStoreLike = {
    set: async (url, cookie, useWebKit) => {
      cookies.push({ url, cookie, useWebKit });

      return true;
    },
    clearGateCookie: async (serverUrl) => {
      clearedGateUrls.push(serverUrl);
    },
  };

  const sessionCache: SessionCacheLike = {
    read: async (profileId) => stored.get(profileId) ?? null,
    write: async (profileId, entry) => {
      stored.set(profileId, entry);
    },
    clear: async (profileId) => {
      stored.delete(profileId);
    },
  };

  const fetchSession =
    vi.fn<(c: { credential: string }) => Promise<DesktopSession>>();

  const fetchAccountSession =
    vi.fn<
      (args: {
        serverUrl: string;
        sessionToken: string;
      }) => Promise<DesktopSession>
    >();

  let currentAccountSession: MobileAccountSession | null = null;

  const onAccountSessionInvalid = vi.fn(async () => {
    currentAccountSession = null;
  });

  const states: SessionState["status"][] = [];

  const scheduler = createSessionScheduler({
    cookieStore,
    sessionCache,
    fetchSession,
    fetchAccountSession,
    getAccountSession: () => currentAccountSession,
    onAccountSessionInvalid,
  });

  scheduler.onStateChange((s) => states.push(s.status));

  return {
    cookies,
    clearedGateUrls,
    stored,
    fetchSession,
    fetchAccountSession,
    setAccountSession: (next: MobileAccountSession | null) => {
      currentAccountSession = next;
    },
    onAccountSessionInvalid,
    scheduler,
    states,
  };
}

describe("createSessionScheduler", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-08-18T10:00:00Z"));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("mints, installs the cookie in both stores, and renews 5 minutes before expiry without leaving authenticated", async () => {
    const { cookies, fetchSession, scheduler, states } = setup();
    fetchSession.mockResolvedValueOnce(session(Date.now() + HOUR, "one"));
    const state = await scheduler.start(profile);
    expect(state).toEqual({
      status: "authenticated",
      expiresAt: Date.now() + HOUR,
      restored: false,
      authKind: "machine",
    });
    expect(fetchSession).toHaveBeenCalledWith({
      serverUrl: profile.serverUrl,
      handle: "bee",
      credential: "bbcm_secret",
    });
    expect(cookies.map((c) => c.useWebKit)).toEqual([false, true]);
    expect(cookies[1]).toEqual({ ...cookies[0], useWebKit: true });
    expect(cookies[0]).toMatchObject({
      url: "https://bee.example.test",
      cookie: {
        name: "omnyo_desktop_session",
        value: "one",
        domain: ".example.test",
        path: "/",
        secure: true,
        httpOnly: true,
        expires: "2026-08-18T11:00:00.000+00:00",
      },
    });

    fetchSession.mockResolvedValueOnce(
      session(Date.now() + 55 * MINUTE + HOUR, "two"),
    );
    await vi.advanceTimersByTimeAsync(55 * MINUTE - 1);
    expect(fetchSession).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(fetchSession).toHaveBeenCalledTimes(2);
    expect(cookies.at(-1)?.cookie.value).toBe("two");
    expect(states).toEqual([
      "idle",
      "authenticating",
      "authenticated",
      "authenticated",
    ]);
  });

  it("verifySession re-mints on an auth failure: fresh cookie, or auth-required when the gate refuses", async () => {
    const { cookies, stored, fetchSession, scheduler, states } = setup();
    fetchSession.mockResolvedValueOnce(session(Date.now() + HOUR, "one"));
    await scheduler.start(profile);

    vi.setSystemTime(Date.now() + 10 * MINUTE);
    fetchSession.mockResolvedValueOnce(session(Date.now() + HOUR, "two"));
    expect(await scheduler.verifySession()).toEqual({
      status: "authenticated",
      expiresAt: Date.now() + HOUR,
      restored: false,
      authKind: "machine",
    });
    expect(cookies.slice(-2).map((c) => c.cookie.value)).toEqual([
      "two",
      "two",
    ]);
    expect(states).toEqual([
      "idle",
      "authenticating",
      "authenticated",
      "authenticated",
    ]);

    fetchSession.mockRejectedValueOnce(new TypeError("Network request failed"));
    expect(await scheduler.verifySession()).toEqual({
      status: "authenticated",
      expiresAt: Date.now() + HOUR,
      restored: false,
      authKind: "machine",
    });
    expect(scheduler.getState().status).toBe("authenticated");
    fetchSession.mockResolvedValueOnce(session(Date.now() + 2 * HOUR, "three"));
    await vi.advanceTimersByTimeAsync(55 * MINUTE);
    expect(cookies.at(-1)?.cookie.value).toBe("three");

    expect(stored.has("p1")).toBe(true);
    fetchSession.mockRejectedValueOnce(
      new ConnectListError("unauthorized", "revoked"),
    );
    expect(await scheduler.verifySession()).toEqual({
      status: "auth-required",
      detail: "revoked",
    });
    expect(stored.has("p1")).toBe(false);
    const calls = fetchSession.mock.calls.length;
    await vi.advanceTimersByTimeAsync(3 * HOUR);
    expect(fetchSession).toHaveBeenCalledTimes(calls);
    expect(await scheduler.verifySession()).toEqual({
      status: "auth-required",
      detail: "revoked",
    });
    expect(fetchSession).toHaveBeenCalledTimes(calls);
  });

  it("verifySession coalesces with a renewal in flight and is a no-op before start()", async () => {
    const { fetchSession, scheduler } = setup();
    expect(await scheduler.verifySession()).toEqual({ status: "idle" });
    expect(fetchSession).not.toHaveBeenCalled();
    let resolve!: (s: DesktopSession) => void;
    fetchSession.mockReturnValueOnce(
      new Promise<DesktopSession>((r) => (resolve = r)),
    );
    const started = scheduler.start(profile);
    const verified = scheduler.verifySession();
    expect(verified).toBe(started);
    resolve(session(Date.now() + HOUR));
    await started;
    expect(fetchSession).toHaveBeenCalledTimes(1);
  });

  it("reinstalls the stored session on the next launch without minting", async () => {
    const stored = new Map<string, StoredSession>();
    const first = setup(stored);
    first.fetchSession.mockResolvedValueOnce(
      session(Date.now() + 7 * DAY, "one"),
    );
    await first.scheduler.start(profile);
    first.scheduler.stop();

    vi.setSystemTime(Date.now() + DAY);
    const relaunch = setup(stored);
    expect(await relaunch.scheduler.start(profile)).toEqual({
      status: "authenticated",
      expiresAt: Date.UTC(2026, 7, 25, 10),
      restored: true,
      authKind: "machine",
    });
    expect(relaunch.fetchSession).not.toHaveBeenCalled();
    expect(relaunch.states).toEqual([
      "idle",
      "authenticating",
      "authenticated",
    ]);
    expect(relaunch.cookies.map((c) => [c.cookie.value, c.useWebKit])).toEqual([
      ["one", false],
      ["one", true],
    ]);

    relaunch.fetchSession.mockResolvedValueOnce(
      session(Date.now() + 7 * DAY, "two"),
    );
    await vi.advanceTimersByTimeAsync(6 * DAY - 5 * MINUTE - 1);
    expect(relaunch.fetchSession).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(relaunch.fetchSession).toHaveBeenCalledTimes(1);
  });

  it("mints a new session after re-pairing the same profile", async () => {
    const { cookies, fetchSession, scheduler } = setup();
    fetchSession.mockResolvedValueOnce(session(Date.now() + DAY, "old"));
    await scheduler.start(profile);
    scheduler.stop();
    cookies.length = 0;

    fetchSession.mockResolvedValueOnce(session(Date.now() + DAY, "new"));
    await scheduler.start({ ...profile, credential: "bbcm_repaired" });

    expect(fetchSession).toHaveBeenCalledTimes(2);
    expect(fetchSession).toHaveBeenLastCalledWith({
      serverUrl: profile.serverUrl,
      handle: profile.handle,
      credential: "bbcm_repaired",
    });
    expect(cookies.map((c) => c.cookie.value)).toEqual(["new", "new"]);
  });

  it("mints on launch when the stored session is due or belongs to a moved server", async () => {
    const stored = (overrides: Partial<StoredSession>): StoredSession => ({
      serverUrl: profile.serverUrl,
      credential: profile.credential,
      session: session(Date.now() + DAY, "old"),
      ...overrides,
    });

    for (const entry of [
      stored({ session: session(Date.now() + 5 * MINUTE, "old") }),
      stored({ serverUrl: "https://moved.example.test" }),
    ]) {
      const { cookies, fetchSession, scheduler } = setup(
        new Map([["p1", entry]]),
      );

      fetchSession.mockResolvedValueOnce(session(Date.now() + 7 * DAY, "new"));
      await scheduler.start(profile);
      expect(fetchSession).toHaveBeenCalledTimes(1);
      expect(cookies.map((c) => c.cookie.value)).toEqual(["new", "new"]);
    }
  });

  it("stops retrying when the credential is revoked (auth-required)", async () => {
    const { fetchSession, scheduler } = setup();
    fetchSession.mockRejectedValueOnce(
      new ConnectListError("unauthorized", "revoked"),
    );
    expect(await scheduler.start(profile)).toEqual({
      status: "auth-required",
      detail: "revoked",
    });
    await vi.advanceTimersByTimeAsync(2 * HOUR);
    expect(fetchSession).toHaveBeenCalledTimes(1);
    scheduler.renewIfDue();
    expect(fetchSession).toHaveBeenCalledTimes(1);
  });

  it("retries transient failures after 30s and on renewIfDue", async () => {
    const { fetchSession, scheduler } = setup();
    fetchSession.mockRejectedValueOnce(
      new ConnectListError("network", "offline"),
    );
    const state = await scheduler.start(profile);
    expect(state).toEqual({
      status: "error",
      detail: "offline",
      retryAt: Date.now() + 30_000,
    });

    fetchSession.mockRejectedValueOnce(new TypeError("Network request failed"));
    await vi.advanceTimersByTimeAsync(30_000);
    expect(fetchSession).toHaveBeenCalledTimes(2);

    fetchSession.mockResolvedValueOnce(session(Date.now() + HOUR));
    scheduler.renewIfDue();
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchSession).toHaveBeenCalledTimes(3);
    expect(scheduler.getState().status).toBe("authenticated");
  });

  it("renewIfDue renews only when the session is within the lead window", async () => {
    const { fetchSession, scheduler } = setup();
    fetchSession.mockResolvedValueOnce(session(Date.now() + HOUR));
    await scheduler.start(profile);
    scheduler.renewIfDue();
    expect(fetchSession).toHaveBeenCalledTimes(1);

    vi.setSystemTime(Date.now() + 57 * MINUTE);
    fetchSession.mockResolvedValueOnce(session(Date.now() + HOUR));
    scheduler.renewIfDue();
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchSession).toHaveBeenCalledTimes(2);
  });

  it("coalesces concurrent renewals and ignores results after stop()", async () => {
    const { cookies, fetchSession, scheduler } = setup();
    let resolve!: (s: DesktopSession) => void;
    fetchSession.mockReturnValueOnce(
      new Promise<DesktopSession>((r) => (resolve = r)),
    );
    const first = scheduler.start(profile);
    const second = scheduler.renewNow();
    expect(second).toBe(first);
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchSession).toHaveBeenCalledTimes(1);

    scheduler.stop();
    resolve(session(Date.now() + HOUR));
    await first;
    expect(cookies).toEqual([]);
    expect(scheduler.getState()).toEqual({ status: "idle" });
    await vi.advanceTimersByTimeAsync(2 * HOUR);
    expect(fetchSession).toHaveBeenCalledTimes(1);
  });

  it("start() for another profile while the first mint is in flight mints for the new profile", async () => {
    const { cookies, fetchSession, scheduler } = setup();
    let resolveFirst!: (s: DesktopSession) => void;
    fetchSession.mockReturnValueOnce(
      new Promise<DesktopSession>((r) => (resolveFirst = r)),
    );
    const first = scheduler.start(profile);
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchSession).toHaveBeenCalledTimes(1);

    const secondProfile = {
      ...profile,
      id: "p2",
      handle: "other",
      credential: "bbcm_2",
    };

    fetchSession.mockResolvedValueOnce(session(Date.now() + HOUR, "two"));
    const second = scheduler.start(secondProfile);
    expect(second).not.toBe(first);
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchSession).toHaveBeenCalledTimes(2);
    expect(fetchSession.mock.calls[1]?.[0]).toMatchObject({
      credential: "bbcm_2",
    });
    expect(await second).toEqual({
      status: "authenticated",
      expiresAt: Date.now() + HOUR,
      restored: false,
      authKind: "machine",
    });
    resolveFirst(session(Date.now() + HOUR, "one"));
    await first;
    expect(cookies.map((c) => c.cookie.value)).toEqual(["two", "two"]);
    expect(scheduler.getState().status).toBe("authenticated");
    fetchSession.mockResolvedValueOnce(session(Date.now() + 2 * HOUR, "three"));
    await scheduler.renewNow();
    expect(cookies.at(-1)?.cookie.value).toBe("three");
  });

  it("start() for another profile retires the previous session's timer", async () => {
    const { fetchSession, scheduler } = setup();
    fetchSession.mockResolvedValueOnce(session(Date.now() + HOUR));
    await scheduler.start(profile);
    fetchSession.mockResolvedValueOnce(session(Date.now() + 2 * HOUR));
    await scheduler.start({
      ...profile,
      id: "p2",
      handle: "other",
      credential: "bbcm_2",
    });
    await vi.advanceTimersByTimeAsync(56 * MINUTE);
    expect(fetchSession).toHaveBeenCalledTimes(2);
    fetchSession.mockResolvedValueOnce(session(Date.now() + 3 * HOUR));
    await vi.advanceTimersByTimeAsync(HOUR);
    expect(fetchSession).toHaveBeenCalledTimes(3);
    expect(fetchSession.mock.calls[2]?.[0]).toMatchObject({
      credential: "bbcm_2",
    });
  });
});

it("renews an existing profile on the new relay instead of installing its old-origin session", async () => {
  const old = { ...profile, serverUrl: "https://bee.slashnew.com" };
  const migrated = { ...old, serverUrl: "https://bee.omnyo.link" };

  const cached = {
    serverUrl: old.serverUrl,
    credential: old.credential,
    session: {
      cookie: {
        ...session(Date.now() + DAY, "old").cookie,
        domain: ".slashnew.com",
      },
    },
  };

  const { cookies, fetchSession, scheduler } = setup(
    new Map([[old.id, cached]]),
  );

  fetchSession.mockResolvedValueOnce({
    cookie: {
      ...session(Date.now() + DAY, "new").cookie,
      domain: ".omnyo.link",
    },
  });

  try {
    await expect(scheduler.start(migrated)).resolves.toMatchObject({
      status: "authenticated",
      restored: false,
      authKind: "machine",
    });
    expect(fetchSession).toHaveBeenCalledWith({
      serverUrl: migrated.serverUrl,
      credential: old.credential,
      handle: old.handle,
    });
    expect(cookies.map((entry) => [entry.url, entry.cookie.value])).toEqual([
      [migrated.serverUrl, "new"],
      [migrated.serverUrl, "new"],
    ]);
  } finally {
    scheduler.stop();
  }
});

describe("account session owner priority", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-08-18T10:00:00Z"));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const accountSession: MobileAccountSession = {
    sessionId: "ms_1",
    sessionToken: "omnyoms_owner_1",
    expiresAt: Date.UTC(2026, 9, 1),
    user: {
      id: "u1",
      name: "Owner",
      email: "owner@example.com",
      githubLogin: "owner",
    },
  };

  it("prefers the Omnyo account session over machine credentials and clears gate cookies", async () => {
    const {
      cookies,
      clearedGateUrls,
      stored,
      fetchSession,
      fetchAccountSession,
      setAccountSession,
      scheduler,
    } = setup();

    setAccountSession(accountSession);
    fetchAccountSession.mockResolvedValueOnce(
      session(Date.now() + HOUR, "owner-cookie"),
    );

    const state = await scheduler.start(profile);
    expect(state).toEqual({
      status: "authenticated",
      expiresAt: Date.now() + HOUR,
      restored: false,
      authKind: "session",
    });
    expect(fetchAccountSession).toHaveBeenCalledWith({
      serverUrl: profile.serverUrl,
      sessionToken: accountSession.sessionToken,
    });
    expect(fetchSession).not.toHaveBeenCalled();
    expect(clearedGateUrls).toEqual([profile.serverUrl]);
    expect(cookies.map((c) => c.cookie.value)).toEqual([
      "owner-cookie",
      "owner-cookie",
    ]);
    expect(stored.get(profile.id)).toMatchObject({
      authKind: "session",
      authKey: "session:ms_1",
    });

    scheduler.stop();
  });

  it("ignores legacy cached machine sessions once an account session is available", async () => {
    const storedMap = new Map<string, StoredSession>([
      [
        profile.id,
        {
          serverUrl: profile.serverUrl,
          credential: profile.credential,
          session: session(Date.now() + 7 * DAY, "legacy-machine"),
        },
      ],
    ]);

    const { fetchSession, fetchAccountSession, setAccountSession, scheduler } =
      setup(storedMap);

    setAccountSession(accountSession);
    fetchAccountSession.mockResolvedValueOnce(
      session(Date.now() + HOUR, "upgraded-owner"),
    );

    const state = await scheduler.start(profile);
    expect(state).toMatchObject({
      status: "authenticated",
      restored: false,
      authKind: "session",
    });
    expect(fetchAccountSession).toHaveBeenCalledOnce();
    expect(fetchSession).not.toHaveBeenCalled();

    scheduler.stop();
  });

  it("clears invalid account sessions on 401 and falls back to machine credentials when present", async () => {
    const {
      fetchSession,
      fetchAccountSession,
      setAccountSession,
      onAccountSessionInvalid,
      scheduler,
    } = setup();

    setAccountSession(accountSession);
    fetchAccountSession.mockRejectedValueOnce(
      new ConnectListError("unauthorized", "revoked", 401),
    );
    fetchSession.mockResolvedValueOnce(
      session(Date.now() + HOUR, "machine-fallback"),
    );

    const state = await scheduler.start(profile);
    expect(onAccountSessionInvalid).toHaveBeenCalledWith(
      "https://example.test",
    );
    expect(fetchSession).toHaveBeenCalledOnce();
    expect(state).toEqual({
      status: "authenticated",
      expiresAt: Date.now() + HOUR,
      restored: false,
      authKind: "machine",
    });

    scheduler.stop();
  });

  it("retains the account session on 403 and falls back or blocks account-only profiles", async () => {
    const {
      fetchSession,
      fetchAccountSession,
      setAccountSession,
      onAccountSessionInvalid,
      scheduler,
    } = setup();

    setAccountSession(accountSession);
    fetchAccountSession.mockRejectedValueOnce(
      new ConnectListError("unauthorized", "forbidden", 403),
    );
    fetchSession.mockResolvedValueOnce(
      session(Date.now() + HOUR, "machine-fallback"),
    );

    const hybrid = await scheduler.start(profile);
    expect(onAccountSessionInvalid).not.toHaveBeenCalled();
    expect(hybrid).toMatchObject({
      status: "authenticated",
      authKind: "machine",
    });

    const accountOnlyProfile: ConnectServerProfile = {
      id: "p_account",
      mode: "connect",
      label: "bee",
      serverUrl: profile.serverUrl,
      handle: profile.handle,
      createdAt: profile.createdAt,
    };

    fetchAccountSession.mockRejectedValueOnce(
      new ConnectListError("unauthorized", "forbidden", 403),
    );
    const blocked = await scheduler.start(accountOnlyProfile);
    expect(onAccountSessionInvalid).not.toHaveBeenCalled();
    expect(blocked).toEqual({
      status: "auth-required",
      detail:
        "Your signed-in Omnyo account does not have access to this server.",
    });

    scheduler.stop();
  });

  it("retries network errors without downgrading to machine credentials and recovers account-only profiles on renewNow", async () => {
    const { fetchSession, fetchAccountSession, setAccountSession, scheduler } =
      setup();

    setAccountSession(accountSession);
    fetchAccountSession.mockRejectedValueOnce(
      new ConnectListError("network", "offline"),
    );

    const errored = await scheduler.start(profile);
    expect(errored).toMatchObject({ status: "error", detail: "offline" });
    expect(fetchSession).not.toHaveBeenCalled();

    setAccountSession(null);

    const accountOnlyProfile: ConnectServerProfile = {
      id: "p_account",
      mode: "connect",
      label: "bee",
      serverUrl: profile.serverUrl,
      handle: profile.handle,
      createdAt: profile.createdAt,
    };

    expect(await scheduler.start(accountOnlyProfile)).toEqual({
      status: "auth-required",
      detail: "Sign in to your Omnyo account to reconnect.",
    });

    setAccountSession(accountSession);
    fetchAccountSession.mockResolvedValueOnce(
      session(Date.now() + HOUR, "recovered"),
    );
    expect(await scheduler.renewNow()).toEqual({
      status: "authenticated",
      expiresAt: Date.now() + HOUR,
      restored: false,
      authKind: "session",
    });

    scheduler.stop();
  });
});
