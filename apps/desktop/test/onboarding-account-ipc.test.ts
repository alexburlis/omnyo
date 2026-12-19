import { describe, expect, it, vi } from "vitest";
import {
  createOnboardingAccountController,
  isAllowedConnectServer,
} from "../src/onboarding-account-ipc.js";
import type { ServerTargetStore } from "../src/server-target.js";

function createMockTargetStore(): ServerTargetStore {
  let target: ReturnType<ServerTargetStore["getTarget"]> = { kind: "builtin" };
  let connectServer: ReturnType<ServerTargetStore["getConnectServer"]> = null;

  return {
    getConnectServer: () => connectServer,
    getCustomServerUrl: () => null,
    getCustomServerUrls: () => [],
    getTarget: () => target,
    load: vi.fn().mockResolvedValue(undefined),
    refreshConnectServer: vi.fn().mockResolvedValue(false),
    setConnectServer: vi.fn(async (server) => {
      connectServer = server;
    }),
    setCustomServerUrl: vi.fn().mockResolvedValue(undefined),
    setTarget: vi.fn(async (kind) => {
      if (kind === "connect" && connectServer) {
        target = { kind: "connect", server: connectServer };
      } else {
        target = { kind: "builtin" };
      }

      return true;
    }),
  };
}

describe("isAllowedConnectServer", () => {
  it("accepts matching omnyo.link handle URLs and rejects spoofed hosts", () => {
    expect(
      isAllowedConnectServer(
        {
          handle: "studio",
          name: "Studio",
          url: "https://studio.omnyo.link",
        },
        { NODE_ENV: "production" },
      ),
    ).toBe(true);

    expect(
      isAllowedConnectServer(
        {
          handle: "studio",
          name: "Evil",
          url: "https://evil.example.com",
        },
        { NODE_ENV: "production" },
      ),
    ).toBe(false);
  });
});

describe("createOnboardingAccountController", () => {
  it("discovers existing servers with an active account cookie without prompting", async () => {
    const promptAccountSignIn = vi.fn().mockResolvedValue(true);

    const controller = createOnboardingAccountController({
      env: { NODE_ENV: "production" },
      builtinDataDir: "/tmp/omnyo-test",
      fetchImpl: vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            servers: [
              { handle: "main", name: "Main Mac", live: true, role: "owner" },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      ),
      getCookies: vi
        .fn()
        .mockResolvedValue([
          { name: "__Host-omnyo.session_token", value: "s1" },
        ]),
      promptAccountSignIn,
      authenticateConnectTarget: vi.fn(),
      getServerTargetStore: () => createMockTargetStore(),
      applyServerTarget: vi.fn(),
      stopOwnedRuntime: vi.fn(),
      isLocalRuntimeRunning: () => true,
      waitForShellPath: vi.fn().mockResolvedValue(undefined),
    });

    const result = await controller.signInAndDiscoverServers();
    expect(promptAccountSignIn).not.toHaveBeenCalled();
    expect(result).toEqual({
      signedIn: true,
      servers: [
        {
          handle: "main",
          name: "Main Mac",
          url: "https://main.omnyo.link",
          live: true,
          role: "owner",
        },
      ],
    });
  });

  it("prompts sign-in on 401 and returns cancelled when user closes the window", async () => {
    const promptAccountSignIn = vi.fn().mockResolvedValue(false);

    const controller = createOnboardingAccountController({
      env: { NODE_ENV: "production" },
      builtinDataDir: "/tmp/omnyo-test",
      fetchImpl: vi.fn().mockResolvedValue(new Response("", { status: 401 })),
      getCookies: vi
        .fn()
        .mockResolvedValue([
          { name: "__Host-omnyo.session_token", value: "old" },
        ]),
      promptAccountSignIn,
      authenticateConnectTarget: vi.fn(),
      getServerTargetStore: () => createMockTargetStore(),
      applyServerTarget: vi.fn(),
      stopOwnedRuntime: vi.fn(),
      isLocalRuntimeRunning: () => true,
      waitForShellPath: vi.fn().mockResolvedValue(undefined),
    });

    const result = await controller.signInAndDiscoverServers();
    expect(promptAccountSignIn).toHaveBeenCalledTimes(1);
    expect(result).toEqual({ signedIn: false, cancelled: true, servers: [] });
  });

  it("switches to controller-only mode using setConnectServer + setTarget + applyServerTarget", async () => {
    const store = createMockTargetStore();
    const applyServerTarget = vi.fn().mockResolvedValue(undefined);

    const controller = createOnboardingAccountController({
      env: { NODE_ENV: "production" },
      builtinDataDir: "/tmp/omnyo-test",
      fetchImpl: vi.fn(),
      getCookies: vi.fn(),
      promptAccountSignIn: vi.fn(),
      authenticateConnectTarget: vi.fn(),
      getServerTargetStore: () => store,
      applyServerTarget,
      stopOwnedRuntime: vi.fn(),
      isLocalRuntimeRunning: () => true,
      waitForShellPath: vi.fn().mockResolvedValue(undefined),
    });

    const res = await controller.connectControllerOnly({
      handle: "main",
      name: "Main Mac",
      url: "https://main.omnyo.link",
    });

    expect(res).toEqual({ ok: true });
    expect(store.setConnectServer).toHaveBeenCalledWith({
      handle: "main",
      name: "Main Mac",
      url: "https://main.omnyo.link",
    });
    expect(store.setTarget).toHaveBeenCalledWith("connect");
    expect(applyServerTarget).toHaveBeenCalledWith("account");
    expect(controller.getServerMode()).toEqual({
      kind: "connect",
      serverName: "Main Mac",
      serverUrl: "https://main.omnyo.link",
      localRuntimeRunning: true,
    });
  });

  it("leaves target unchanged when worker installer fails, and switches after exit 0", async () => {
    const store = createMockTargetStore();
    const stopOwnedRuntime = vi.fn().mockResolvedValue(undefined);
    const applyServerTarget = vi.fn().mockResolvedValue(undefined);

    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);

      if (url.endsWith("/api/v1/hosts")) {
        return new Response(JSON.stringify({ id: "host_new" }), {
          status: 201,
          headers: { "content-type": "application/json" },
        });
      }

      if (url.endsWith("/enrollment-command")) {
        return new Response(
          JSON.stringify({
            command:
              "curl -H 'X-Omnyo-Enrollment: tok' https://main.omnyo.link/install.sh | sh",
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }

      if (url.endsWith("/install.sh")) {
        return new Response("#!/bin/sh\necho ok\n", { status: 200 });
      }

      return new Response("", { status: 404 });
    });

    const runInstallerScript = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, error: "node missing" })
      .mockResolvedValueOnce({ ok: true });

    const controller = createOnboardingAccountController({
      env: { NODE_ENV: "production" },
      platform: "darwin",
      builtinDataDir: "/tmp/omnyo-test",
      fetchImpl,
      getCookies: vi
        .fn()
        .mockResolvedValue([
          { name: "omnyo-connect.desktop_session", value: "s" },
        ]),
      promptAccountSignIn: vi.fn(),
      authenticateConnectTarget: vi
        .fn()
        .mockResolvedValue({ ok: true, expiresAt: Date.now() + 60_000 }),
      getServerTargetStore: () => store,
      applyServerTarget,
      stopOwnedRuntime,
      isLocalRuntimeRunning: () => false,
      waitForShellPath: vi.fn().mockResolvedValue(undefined),
      runInstallerScript,
      machineHostname: () => "Laptop",
      sleep: async () => undefined,
    });

    const server = {
      handle: "main",
      name: "Main Mac",
      url: "https://main.omnyo.link",
    };

    const fail = await controller.connectAndLinkWorker(server);
    expect(fail).toEqual({ ok: false, error: "node missing" });
    expect(store.setTarget).not.toHaveBeenCalled();
    expect(stopOwnedRuntime).not.toHaveBeenCalled();

    const ok = await controller.connectAndLinkWorker(server);
    expect(ok).toEqual({ ok: true, hostId: "host_new", hostName: "Laptop" });
    expect(stopOwnedRuntime).toHaveBeenCalledTimes(1);
    expect(store.setTarget).toHaveBeenCalledWith("connect");
    expect(applyServerTarget).toHaveBeenCalledWith("account");
  });
});
