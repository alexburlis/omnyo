import { describe, expect, it, vi } from "vitest";
import {
  isLoopbackHost,
  normalizeOrigin,
  resolveLocalShortcutForRemoteTarget,
} from "../src/local-server-shortcut.js";
import type { ServerProbeResult } from "../src/server-probe.js";

describe("local server shortcut", () => {
  it("recognizes loopback hosts", () => {
    expect(isLoopbackHost("127.0.0.1")).toBe(true);
    expect(isLoopbackHost("127.0.0.42")).toBe(true);
    expect(isLoopbackHost("localhost")).toBe(true);
    expect(isLoopbackHost("::1")).toBe(true);
    expect(isLoopbackHost("[::1]")).toBe(true);
    expect(isLoopbackHost("alexb.omnyo.link")).toBe(false);
    expect(isLoopbackHost("app.omnyo.link")).toBe(false);
  });

  it("shortcuts a matching remote Connect origin to loopback", async () => {
    const probeServer = vi.fn<
      (args: { serverUrl: string; timeoutMs: number }) => Promise<ServerProbeResult>
    >(async () => ({
      connectServerUrl: "https://alexb.omnyo.link",
      dataDir: "/Users/developer/.omnyo",
      kind: "compatible",
      serverUrl: "http://127.0.0.1:38886",
    }));

    const result = await resolveLocalShortcutForRemoteTarget({
      builtinServerUrl: "http://127.0.0.1:38886",
      localServerMove: null,
      probeServer,
      remoteServerUrl: "https://alexb.omnyo.link/threads/123",
    });

    expect(result).toEqual({
      localServerUrl: "http://127.0.0.1:38886",
      matchedRemoteOrigin: "https://alexb.omnyo.link",
    });
    expect(probeServer).toHaveBeenCalledWith({
      serverUrl: "http://127.0.0.1:38886",
      timeoutMs: 1_000,
    });
  });

  it("does not shortcut app.omnyo.link or another server origin", async () => {
    const probeServer = vi.fn<
      (args: { serverUrl: string; timeoutMs: number }) => Promise<ServerProbeResult>
    >(async () => ({
      connectServerUrl: "https://alexb.omnyo.link",
      dataDir: "/Users/developer/.omnyo",
      kind: "compatible",
      serverUrl: "http://127.0.0.1:38886",
    }));

    await expect(
      resolveLocalShortcutForRemoteTarget({
        builtinServerUrl: "http://127.0.0.1:38886",
        localServerMove: null,
        probeServer,
        remoteServerUrl: "https://app.omnyo.link",
      }),
    ).resolves.toBeNull();

    await expect(
      resolveLocalShortcutForRemoteTarget({
        builtinServerUrl: "http://127.0.0.1:38886",
        localServerMove: null,
        probeServer,
        remoteServerUrl: "https://other.omnyo.link",
      }),
    ).resolves.toBeNull();
  });

  it("does not probe when targeting loopback or when a server move is active", async () => {
    const probeServer = vi.fn<
      (args: { serverUrl: string; timeoutMs: number }) => Promise<ServerProbeResult>
    >();

    await expect(
      resolveLocalShortcutForRemoteTarget({
        builtinServerUrl: "http://127.0.0.1:38886",
        localServerMove: null,
        probeServer,
        remoteServerUrl: "http://127.0.0.1:38886",
      }),
    ).resolves.toBeNull();

    await expect(
      resolveLocalShortcutForRemoteTarget({
        builtinServerUrl: "http://127.0.0.1:38886",
        localServerMove: { toHostName: "mac-studio" },
        probeServer,
        remoteServerUrl: "https://alexb.omnyo.link",
      }),
    ).resolves.toBeNull();

    expect(probeServer).not.toHaveBeenCalled();
  });

  it("returns null when loopback server is unavailable or incompatible", async () => {
    const probeUnavailable = vi.fn<
      (args: { serverUrl: string; timeoutMs: number }) => Promise<ServerProbeResult>
    >(async () => ({
      kind: "unavailable",
      reason: "ECONNREFUSED",
      serverUrl: "http://127.0.0.1:38886",
    }));

    await expect(
      resolveLocalShortcutForRemoteTarget({
        builtinServerUrl: "http://127.0.0.1:38886",
        localServerMove: null,
        probeServer: probeUnavailable,
        remoteServerUrl: "https://alexb.omnyo.link",
      }),
    ).resolves.toBeNull();

    expect(normalizeOrigin("not a url")).toBeNull();
  });
});
