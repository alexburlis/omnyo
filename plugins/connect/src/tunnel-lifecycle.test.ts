import { afterEach, describe, expect, it, vi } from "vitest";
import { createFakePluginHost } from "@omnyo/plugin-sdk/testing";
import { ShareHostResolver } from "./hosts.js";
import { ShareRegistry } from "./shares.js";
import { TEST_ACCOUNT } from "./testing/fake-account.js";
import { HEARTBEAT_RESPONSE } from "@omnyo/tunnel-client/contract";

interface FakeWebSocketOptions {
  handshakeTimeout?: number;
  headers?: Record<string, string>;
}

interface FakeTunnelSocket {
  readyState: number;
  sent: unknown[];
  emit(eventName: string, ...args: unknown[]): boolean;
  close(code?: number, reason?: string): void;
  terminate(): void;
}

const fakeWebSockets = vi.hoisted(() => ({
  instances: [] as FakeTunnelSocket[],
  urls: [] as string[],
  options: [] as FakeWebSocketOptions[],
}));

vi.mock("ws", async (importOriginal) => {
  const actual = await importOriginal<typeof import("ws")>();
  const { EventEmitter } = await import("node:events");

  class FakeWebSocket extends EventEmitter {
    static readonly OPEN = 1;
    readyState = 0;
    sent: unknown[] = [];

    constructor(url: string, options: FakeWebSocketOptions) {
      super();
      fakeWebSockets.instances.push(this);
      fakeWebSockets.urls.push(url);
      fakeWebSockets.options.push(options);
    }

    close(): void {
      this.readyState = 2;
    }

    terminate(): void {
      this.readyState = 3;
    }

    send(data: unknown): void {
      this.sent.push(data);
    }
  }

  return { ...actual, WebSocket: FakeWebSocket };
});

import { computeNetworkFingerprint, ConnectTunnel } from "./tunnel.js";
import type { SharedCredential } from "./account-client.js";
import { DEFAULT_BASE_URL } from "@omnyo/connect-client";

const SERVER_CREDENTIAL: SharedCredential = {
  baseUrl: TEST_ACCOUNT.baseUrl,
  serverUrl: TEST_ACCOUNT.serverUrl,
  serverId: TEST_ACCOUNT.serverId,
  credential: "bbcred_server",
};

function createTunnelFixture(
  readCredential: () => Promise<SharedCredential | null> = async () =>
    SERVER_CREDENTIAL,
  extraOptions: {
    getNetworkFingerprint?: () => string;
    networkCheckIntervalMs?: number;
  } = {},
) {
  const fakeHost = createFakePluginHost({
    pluginId: "connect",
    sdk: {
      system: {
        config: async () => ({ primaryHostId: "host-server" }) as never,
      },
    },
  });

  const pluginOmnyo = fakeHost.api;
  const read = vi.fn(readCredential);
  const confirmRefused = vi.fn(async (_credential: string) => undefined);
  const onStatusChange = vi.fn();

  const shares = new ShareRegistry({
    kv: {
      get: async () => undefined,
      set: async () => {},
      delete: async () => {},
    },
    hosts: pluginOmnyo.hosts,
    hostResolver: new ShareHostResolver(() => pluginOmnyo.sdk),
    getLoopbackBaseUrl: () => "http://127.0.0.1:38886",
    getIdentity: () => tunnel.getIdentity(),
    log: pluginOmnyo.log,
  });

  const tunnel: ConnectTunnel = new ConnectTunnel({
    shares,
    readCredential: read,
    confirmRefusedCredential: confirmRefused,
    defaultBaseUrl: DEFAULT_BASE_URL,
    enabled: true,
    getLoopbackBaseUrl: () => "http://127.0.0.1:38886",
    log: pluginOmnyo.log,
    onStatusChange,
    ...extraOptions,
  });

  tunnel.setAccount(TEST_ACCOUNT);

  return { fakeHost, read, confirmRefused, onStatusChange, tunnel };
}

async function socketCount(count: number): Promise<void> {
  await vi.waitFor(() => {
    expect(fakeWebSockets.instances).toHaveLength(count);
  });
}

describe("ConnectTunnel socket lifecycle", () => {
  it("does not dial an old identity with a credential read after relay rebind", async () => {
    let resolve!: (value: SharedCredential) => void;

    const pending = new Promise<SharedCredential>((release) => {
      resolve = release;
    });

    let reads = 0;

    const { fakeHost, tunnel } = createTunnelFixture(async () => {
      reads += 1;

      return reads === 1 ? pending : SERVER_CREDENTIAL;
    });

    tunnel.setAccount({
      ...TEST_ACCOUNT,
      baseUrl: "https://slashnew.com",
      serverUrl: "https://sawyer.slashnew.com",
    });

    try {
      await tunnel.start();
      resolve(SERVER_CREDENTIAL);
      await Promise.resolve();
      await Promise.resolve();
      expect(fakeWebSockets.urls).toEqual([]);
      tunnel.setAccount(TEST_ACCOUNT);
      await socketCount(1);
      expect(new URL(fakeWebSockets.urls[0]!).hostname).toBe(
        "sawyer.omnyo.link",
      );
    } finally {
      await tunnel.stop();
      await fakeHost.harness.dispose();
    }
  });

  afterEach(() => {
    fakeWebSockets.instances.length = 0;
    fakeWebSockets.urls.length = 0;
    fakeWebSockets.options.length = 0;
  });

  it("dials the account's tunnel URL with the server credential from Omnyo account", async () => {
    const { fakeHost, read, tunnel } = createTunnelFixture();

    try {
      await tunnel.start();
      await socketCount(1);
      expect(read).toHaveBeenCalledTimes(1);
      expect(fakeWebSockets.options[0]?.headers).toEqual({
        authorization: "Bearer bbcred_server",
      });
      const url = new URL(fakeWebSockets.urls[0]!);
      expect(`${url.origin}${url.pathname}`).toBe(
        "wss://sawyer.omnyo.link/__tunnel",
      );
      expect(url.searchParams.get("v")).toBe("3");
      expect(url.searchParams.size).toBe(1);
    } finally {
      tunnel.stop();
      await fakeHost.harness.dispose();
    }
  });

  it("ignores events from a socket after the tunnel stops", async () => {
    const { fakeHost, onStatusChange, tunnel } = createTunnelFixture();

    try {
      await tunnel.start();
      await socketCount(1);

      tunnel.stop();
      onStatusChange.mockClear();
      const socket = fakeWebSockets.instances[0]!;
      socket.emit("open");
      socket.emit("unexpected-response", {}, { statusCode: 401, resume() {} });
      socket.emit("error", new Error("late socket error"));
      socket.emit("close", 1006, Buffer.from("late close"));

      expect(onStatusChange).not.toHaveBeenCalled();
      expect(tunnel.getIdentity()?.handle).toBe("sawyer");
      expect(tunnel.status().lastError).toBeNull();
    } finally {
      tunnel.stop();
      await fakeHost.harness.dispose();
    }
  });

  it("does not let a replaced socket close the current session", async () => {
    const { fakeHost, tunnel } = createTunnelFixture();

    try {
      await tunnel.start();
      await socketCount(1);
      const replacedSocket = fakeWebSockets.instances[0]!;

      tunnel.stop();
      await tunnel.start();
      await socketCount(2);
      const currentSocket = fakeWebSockets.instances[1]!;
      currentSocket.emit("open");
      expect(tunnel.status().state).toBe("connected");

      replacedSocket.emit("close", 1006, Buffer.from("late close"));

      expect(tunnel.status().state).toBe("connected");
    } finally {
      tunnel.stop();
      await fakeHost.harness.dispose();
    }
  });

  it("sets a bounded opening handshake timeout", async () => {
    const { fakeHost, tunnel } = createTunnelFixture();

    try {
      await tunnel.start();
      await socketCount(1);

      expect(fakeWebSockets.options[0]?.handshakeTimeout).toEqual(
        expect.any(Number),
      );
      expect(fakeWebSockets.options[0]!.handshakeTimeout).toBeGreaterThan(0);
    } finally {
      tunnel.stop();
      await fakeHost.harness.dispose();
    }
  });

  it("retries a stalled handshake and reads the credential again", async () => {
    vi.useFakeTimers();
    const { fakeHost, read, tunnel } = createTunnelFixture();

    try {
      await tunnel.start();
      await vi.advanceTimersByTimeAsync(0);
      const socket = fakeWebSockets.instances[0]!;
      const terminate = vi.spyOn(socket, "terminate");

      await vi.advanceTimersByTimeAsync(9_999);
      expect(terminate).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);

      expect(terminate).toHaveBeenCalledOnce();
      expect(tunnel.status().lastError).toContain("handshake timed out");
      const nextRetryAt = tunnel.status().nextRetryAt;
      expect(nextRetryAt).not.toBeNull();

      await vi.advanceTimersByTimeAsync(nextRetryAt! - Date.now());
      expect(fakeWebSockets.instances).toHaveLength(2);
      expect(read).toHaveBeenCalledTimes(2);
      expect(fakeWebSockets.options[1]?.headers).toEqual({
        authorization: "Bearer bbcred_server",
      });
    } finally {
      tunnel.stop();
      vi.useRealTimers();
      await fakeHost.harness.dispose();
    }
  });

  it("closes an open tunnel cleanly on stop so the gate treats it as offline at once", async () => {
    vi.useFakeTimers();
    const { fakeHost, tunnel } = createTunnelFixture();

    try {
      await tunnel.start();
      await vi.advanceTimersByTimeAsync(0);
      const socket = fakeWebSockets.instances[0]!;
      socket.readyState = 1;
      socket.emit("open");
      const close = vi.spyOn(socket, "close");
      const terminate = vi.spyOn(socket, "terminate");

      tunnel.stop();

      expect(close).toHaveBeenCalledWith(1000, "tunnel closed by Omnyo");
      expect(terminate).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1_000);
      expect(terminate).toHaveBeenCalledOnce();
    } finally {
      tunnel.stop();
      vi.useRealTimers();
      await fakeHost.harness.dispose();
    }
  });

  it("backs off for minutes when another Omnyo takes over the tunnel", async () => {
    vi.useFakeTimers();
    const { fakeHost, tunnel } = createTunnelFixture();

    try {
      await tunnel.start();
      await vi.advanceTimersByTimeAsync(0);
      const socket = fakeWebSockets.instances[0]!;
      socket.readyState = 1;
      socket.emit("open");

      socket.emit(
        "close",
        1000,
        Buffer.from("replaced by a new tunnel connection"),
      );

      expect(tunnel.status().lastError).toContain("another Omnyo connected");
      await vi.advanceTimersByTimeAsync(60_000);
      expect(fakeWebSockets.instances).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(4 * 60_000);
      expect(fakeWebSockets.instances).toHaveLength(2);
    } finally {
      tunnel.stop();
      vi.useRealTimers();
      await fakeHost.harness.dispose();
    }
  });

  it("keeps a healthy tunnel's status when a replaced socket from a reconnect closes late", async () => {
    vi.useFakeTimers();
    const { fakeHost, tunnel } = createTunnelFixture();

    try {
      await tunnel.start();
      await vi.advanceTimersByTimeAsync(0);
      const replaced = fakeWebSockets.instances[0]!;
      replaced.readyState = 1;
      replaced.emit("open");
      tunnel.stop();
      await tunnel.start();
      await vi.advanceTimersByTimeAsync(0);
      const current = fakeWebSockets.instances[1]!;
      current.readyState = 1;
      current.emit("open");

      replaced.emit(
        "close",
        1000,
        Buffer.from("replaced by a new tunnel connection"),
      );

      expect(tunnel.status().lastError).toBeNull();
      expect(tunnel.status().nextRetryAt).toBeNull();
    } finally {
      tunnel.stop();
      vi.useRealTimers();
      await fakeHost.harness.dispose();
    }
  });

  it("redials within seconds after an ordinary close", async () => {
    vi.useFakeTimers();
    const { fakeHost, tunnel } = createTunnelFixture();

    try {
      await tunnel.start();
      await vi.advanceTimersByTimeAsync(0);
      const socket = fakeWebSockets.instances[0]!;
      socket.readyState = 1;
      socket.emit("open");

      socket.emit("close", 1006, Buffer.from(""));

      await vi.advanceTimersByTimeAsync(2_000);
      expect(fakeWebSockets.instances).toHaveLength(2);
    } finally {
      tunnel.stop();
      vi.useRealTimers();
      await fakeHost.harness.dispose();
    }
  });

  it("logs the transport error and heartbeat age for each connection without carrying them across retries", async () => {
    vi.useFakeTimers();

    const monotonicClock = vi
      .spyOn(performance, "now")
      .mockImplementation(() => Date.now());

    const { fakeHost, tunnel } = createTunnelFixture();

    try {
      await tunnel.start();
      await vi.advanceTimersByTimeAsync(0);
      const socket = fakeWebSockets.instances[0]!;
      socket.readyState = 1;
      socket.emit("open");
      await vi.advanceTimersByTimeAsync(10_000);
      socket.emit("message", Buffer.from(HEARTBEAT_RESPONSE), false);

      vi.setSystemTime(Date.now() + 90_000);
      await vi.advanceTimersByTimeAsync(20_000);
      socket.emit(
        "error",
        Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET" }),
      );
      socket.emit("close", 1006, Buffer.from(""));

      const disconnect = fakeHost.harness.logEntries.find((entry) =>
        entry.message.startsWith("tunnel closed"),
      );

      expect(disconnect).toMatchObject({
        level: "warn",
        message: expect.stringContaining(
          '"transportError":{"message":"read ECONNRESET","code":"ECONNRESET"}',
        ),
      });
      expect(disconnect?.message).toContain('"connectedDurationMs":120000');
      expect(disconnect?.message).toContain('"lastHeartbeatAckAgeMs":110000');

      await vi.advanceTimersByTimeAsync(
        tunnel.status().nextRetryAt! - Date.now(),
      );
      const next = fakeWebSockets.instances[1]!;
      next.readyState = 1;
      next.emit("open");
      await vi.advanceTimersByTimeAsync(1_000);
      next.emit("close", 1006, Buffer.from(""));

      expect(fakeHost.harness.logEntries.at(-1)).toMatchObject({
        level: "warn",
        message: expect.stringContaining(
          '"transportError":null,"connectedDurationMs":1000,"lastHeartbeatAckAgeMs":null',
        ),
      });
    } finally {
      tunnel.stop();
      monotonicClock.mockRestore();
      vi.useRealTimers();
      await fakeHost.harness.dispose();
    }
  });

  it("retries an HTTP rejection without waiting for close", async () => {
    vi.useFakeTimers();
    const { fakeHost, confirmRefused, tunnel } = createTunnelFixture();

    try {
      await tunnel.start();
      await vi.advanceTimersByTimeAsync(0);
      const socket = fakeWebSockets.instances[0]!;
      const response = { statusCode: 500, resume: vi.fn() };

      socket.emit("unexpected-response", {}, response);

      expect(response.resume).toHaveBeenCalledOnce();
      expect(tunnel.status().lastError).toBe("tunnel rejected: HTTP 500");
      expect(confirmRefused).not.toHaveBeenCalled();
      const nextRetryAt = tunnel.status().nextRetryAt;
      expect(nextRetryAt).not.toBeNull();

      await vi.advanceTimersByTimeAsync(nextRetryAt! - Date.now());

      expect(fakeWebSockets.instances).toHaveLength(2);
      expect(tunnel.status().nextRetryAt).toBeNull();
    } finally {
      tunnel.stop();
      vi.useRealTimers();
      await fakeHost.harness.dispose();
    }
  });

  it("asks Omnyo account to check a refused credential and backs off instead of dialing in a loop", async () => {
    vi.useFakeTimers();
    const { fakeHost, confirmRefused, tunnel } = createTunnelFixture();

    try {
      await tunnel.start();
      await vi.advanceTimersByTimeAsync(0);
      fakeWebSockets.instances[0]!.emit(
        "unexpected-response",
        {},
        { statusCode: 401, resume: vi.fn() },
      );
      expect(tunnel.status()).toMatchObject({
        state: "reconnecting",
        lastError: "the gate refused this Omnyo's server credential (HTTP 401)",
      });
      expect(confirmRefused).toHaveBeenCalledExactlyOnceWith("bbcred_server");
      const firstDelay = tunnel.status().nextRetryAt! - Date.now();
      await vi.advanceTimersByTimeAsync(firstDelay);
      fakeWebSockets.instances[1]!.emit(
        "unexpected-response",
        {},
        { statusCode: 401, resume: vi.fn() },
      );
      expect(tunnel.status().nextRetryAt! - Date.now()).toBeGreaterThan(
        firstDelay,
      );
      expect(confirmRefused).toHaveBeenCalledTimes(2);
    } finally {
      tunnel.stop();
      vi.useRealTimers();
      await fakeHost.harness.dispose();
    }
  });

  it("schedules one retry when rejection is followed by close", async () => {
    vi.useFakeTimers();
    const { fakeHost, tunnel } = createTunnelFixture();

    try {
      await tunnel.start();
      await vi.advanceTimersByTimeAsync(0);
      const socket = fakeWebSockets.instances[0]!;
      socket.emit(
        "unexpected-response",
        {},
        {
          statusCode: 500,
          resume: vi.fn(),
        },
      );
      const nextRetryAt = tunnel.status().nextRetryAt;
      expect(nextRetryAt).not.toBeNull();

      socket.emit("close", 1006, Buffer.from("late close"));

      expect(tunnel.status().nextRetryAt).toBe(nextRetryAt);
      await vi.advanceTimersByTimeAsync(nextRetryAt! - Date.now());
      expect(fakeWebSockets.instances).toHaveLength(2);
    } finally {
      tunnel.stop();
      vi.useRealTimers();
      await fakeHost.harness.dispose();
    }
  });

  it("waits without retrying while the account is signed out", async () => {
    vi.useFakeTimers();
    const { fakeHost, read, tunnel } = createTunnelFixture(async () => null);

    try {
      await tunnel.start();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(read).toHaveBeenCalledTimes(1);
      expect(fakeWebSockets.instances).toHaveLength(0);
      expect(tunnel.status()).toMatchObject({
        state: "reconnecting",
        nextRetryAt: null,
        lastError: expect.stringContaining("isn't signed in"),
      });
    } finally {
      tunnel.stop();
      vi.useRealTimers();
      await fakeHost.harness.dispose();
    }
  });

  it("backs off while Omnyo account can't hand over the credential, then dials", async () => {
    vi.useFakeTimers();
    let failures = 1;

    const { fakeHost, read, tunnel } = createTunnelFixture(async () => {
      if (failures > 0) {
        failures -= 1;
        throw new Error("Omnyo account isn't running (HTTP 503)");
      }

      return SERVER_CREDENTIAL;
    });

    try {
      await tunnel.start();
      await vi.advanceTimersByTimeAsync(0);
      expect(fakeWebSockets.instances).toHaveLength(0);
      expect(tunnel.status().lastError).toContain(
        "can't read this Omnyo's server credential",
      );
      const nextRetryAt = tunnel.status().nextRetryAt;
      expect(nextRetryAt).not.toBeNull();

      await vi.advanceTimersByTimeAsync(nextRetryAt! - Date.now());
      expect(read).toHaveBeenCalledTimes(2);
      expect(fakeWebSockets.options[0]?.headers).toEqual({
        authorization: "Bearer bbcred_server",
      });
    } finally {
      tunnel.stop();
      vi.useRealTimers();
      await fakeHost.harness.dispose();
    }
  });

  it("closes on sign-out or when remote access turns off, and redials when it turns back on", async () => {
    const { fakeHost, read, tunnel } = createTunnelFixture();

    try {
      await tunnel.start();
      await socketCount(1);
      const first = fakeWebSockets.instances[0]!;
      first.emit("open");
      const terminate = vi.spyOn(first, "terminate");

      tunnel.setEnabled(false);
      expect(terminate).toHaveBeenCalledOnce();
      expect(tunnel.status()).toMatchObject({
        paired: true,
        enabled: false,
        state: "disconnected",
      });

      tunnel.setEnabled(true);
      await socketCount(2);
      expect(read).toHaveBeenCalledTimes(2);
      const second = fakeWebSockets.instances[1]!;
      const terminateSecond = vi.spyOn(second, "terminate");

      tunnel.setAccount(null);
      expect(terminateSecond).toHaveBeenCalledOnce();
      expect(tunnel.status()).toMatchObject({
        paired: false,
        state: "disconnected",
        url: null,
      });
    } finally {
      tunnel.stop();
      await fakeHost.harness.dispose();
    }
  });

  it("computes deterministic non-internal network fingerprints", () => {
    const fingerprint = computeNetworkFingerprint({
      lo0: [
        {
          address: "127.0.0.1",
          netmask: "255.0.0.0",
          family: "IPv4",
          mac: "00:00:00:00:00:00",
          internal: true,
          cidr: "127.0.0.1/8",
        },
      ],
      en0: [
        {
          address: "192.168.1.50",
          netmask: "255.255.255.0",
          family: "IPv4",
          mac: "aa:bb:cc:dd:ee:ff",
          internal: false,
          cidr: "192.168.1.50/24",
        },
      ],
    });

    expect(fingerprint).toBe("en0:IPv4:192.168.1.50");
  });

  it("ignores ephemeral interfaces, link-local addresses, and rotating IPv6 privacy suffixes", () => {
    const base = computeNetworkFingerprint({
      awdl0: [
        {
          address: "fe80::1",
          netmask: "ffff:ffff:ffff:ffff::",
          family: "IPv6",
          mac: "00:00:00:00:00:01",
          internal: false,
          cidr: "fe80::1/64",
          scopeid: 1,
        },
      ],
      llw0: [
        {
          address: "fe80::2",
          netmask: "ffff:ffff:ffff:ffff::",
          family: "IPv6",
          mac: "00:00:00:00:00:02",
          internal: false,
          cidr: "fe80::2/64",
          scopeid: 2,
        },
      ],
      anpi0: [
        {
          address: "169.254.1.1",
          netmask: "255.255.0.0",
          family: "IPv4",
          mac: "00:00:00:00:00:03",
          internal: false,
          cidr: "169.254.1.1/16",
        },
      ],
      anri0: [
        {
          address: "10.9.8.7",
          netmask: "255.255.255.0",
          family: "IPv4",
          mac: "00:00:00:00:00:04",
          internal: false,
          cidr: "10.9.8.7/24",
        },
      ],
      bridge100: [
        {
          address: "192.168.64.1",
          netmask: "255.255.255.0",
          family: "IPv4",
          mac: "00:00:00:00:00:05",
          internal: false,
          cidr: "192.168.64.1/24",
        },
      ],
      en0: [
        {
          address: "169.254.9.9",
          netmask: "255.255.0.0",
          family: "IPv4",
          mac: "aa:bb:cc:dd:ee:ff",
          internal: false,
          cidr: "169.254.9.9/16",
        },
        {
          address: "fe80::abcd:1234",
          netmask: "ffff:ffff:ffff:ffff::",
          family: "IPv6",
          mac: "aa:bb:cc:dd:ee:ff",
          internal: false,
          cidr: "fe80::abcd:1234/64",
          scopeid: 5,
        },
        {
          address: "2001:db8:abcd:1234:1111:2222:3333:4444",
          netmask: "ffff:ffff:ffff:ffff::",
          family: "IPv6",
          mac: "aa:bb:cc:dd:ee:ff",
          internal: false,
          cidr: "2001:db8:abcd:1234:1111:2222:3333:4444/64",
          scopeid: 0,
        },
        {
          address: "2001:db8:abcd:1234:aaaa:bbbb:cccc:dddd",
          netmask: "ffff:ffff:ffff:ffff::",
          family: "IPv6",
          mac: "aa:bb:cc:dd:ee:ff",
          internal: false,
          cidr: "2001:db8:abcd:1234:aaaa:bbbb:cccc:dddd/64",
          scopeid: 0,
        },
        {
          address: "192.168.1.50",
          netmask: "255.255.255.0",
          family: "IPv4",
          mac: "aa:bb:cc:dd:ee:ff",
          internal: false,
          cidr: "192.168.1.50/24",
        },
      ],
    });

    const rotatedPrivacy = computeNetworkFingerprint({
      en0: [
        {
          address: "2001:db8:abcd:1234:9999:8888:7777:6666",
          netmask: "ffff:ffff:ffff:ffff::",
          family: "IPv6",
          mac: "aa:bb:cc:dd:ee:ff",
          internal: false,
          cidr: "2001:db8:abcd:1234:9999:8888:7777:6666/64",
          scopeid: 0,
        },
        {
          address: "192.168.1.50",
          netmask: "255.255.255.0",
          family: "IPv4",
          mac: "aa:bb:cc:dd:ee:ff",
          internal: false,
          cidr: "192.168.1.50/24",
        },
      ],
    });

    expect(base).toBe(
      "en0:IPv4:192.168.1.50|en0:IPv6:2001:0db8:abcd:1234::/64",
    );
    expect(rotatedPrivacy).toBe(base);
  });

  it("probes immediately when network interfaces change while connected", async () => {
    vi.useFakeTimers();
    let fingerprint = "en0:IPv4:192.168.1.10";

    const { fakeHost, tunnel } = createTunnelFixture(
      async () => SERVER_CREDENTIAL,
      {
        getNetworkFingerprint: () => fingerprint,
        networkCheckIntervalMs: 1_000,
      },
    );

    try {
      await tunnel.start();
      await vi.advanceTimersByTimeAsync(0);
      const socket = fakeWebSockets.instances[0]!;
      socket.readyState = 1;
      socket.emit("open");
      const terminateSpy = vi.spyOn(socket, "terminate");

      fingerprint = "en0:IPv4:10.0.0.25";
      await vi.advanceTimersByTimeAsync(1_000);
      expect(socket.sent.length).toBeGreaterThanOrEqual(1);

      await vi.advanceTimersByTimeAsync(5_000);
      expect(terminateSpy).toHaveBeenCalledTimes(1);
    } finally {
      tunnel.stop();
      vi.useRealTimers();
      await fakeHost.harness.dispose();
    }
  });

  it("cancels backoff and dials immediately when network interfaces change", async () => {
    vi.useFakeTimers();
    let fingerprint = "en0:IPv4:192.168.1.10";

    const { fakeHost, tunnel } = createTunnelFixture(
      async () => SERVER_CREDENTIAL,
      {
        getNetworkFingerprint: () => fingerprint,
        networkCheckIntervalMs: 1_000,
      },
    );

    try {
      await tunnel.start();
      await vi.advanceTimersByTimeAsync(0);
      const first = fakeWebSockets.instances[0]!;
      first.emit("close", 1006, Buffer.from(""));
      expect(tunnel.status().nextRetryAt).not.toBeNull();

      fingerprint = "en0:IPv4:172.20.10.3";
      await vi.advanceTimersByTimeAsync(1_000);
      expect(fakeWebSockets.instances).toHaveLength(2);
    } finally {
      tunnel.stop();
      vi.useRealTimers();
      await fakeHost.harness.dispose();
    }
  });
});
