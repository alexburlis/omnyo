import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  isLoopbackHost,
  normalizeOrigin,
  resolveRemoteTargetRoute,
} from "../src/local-server-shortcut.js";
import {
  countElectronLoopbackOutboxEntries,
  loopbackIndexedDbDirectory,
  recoverPendingLoopbackOutbox,
} from "../src/loopback-outbox-recovery.js";

const dirs: string[] = [];

afterEach(() => {
  while (dirs.length > 0) {
    const dir = dirs.pop();

    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  }
});

describe("remote target origin isolation and loopback outbox recovery", () => {
  it("keeps connect and custom targets on their configured authenticated HTTPS origin without local shortcutting", () => {
    expect(isLoopbackHost("127.0.0.1")).toBe(true);
    expect(isLoopbackHost("alexb.omnyo.link")).toBe(false);
    expect(normalizeOrigin("https://alexb.omnyo.link/threads/1")).toBe(
      "https://alexb.omnyo.link",
    );

    expect(
      resolveRemoteTargetRoute({
        kind: "connect",
        url: "https://alexb.omnyo.link",
        handle: "alexb",
      }),
    ).toEqual({
      kind: "connect-authenticated",
      url: "https://alexb.omnyo.link",
      handle: "alexb",
    });

    expect(
      resolveRemoteTargetRoute({
        kind: "custom",
        url: "https://alexb.omnyo.link",
      }),
    ).toEqual({
      kind: "custom-remote",
      url: "https://alexb.omnyo.link",
    });
  });

  it("detects a pending send left in loopback IndexedDB on remote upgrade without replaying it and offers safe local recovery", async () => {
    const userDataPath = mkdtempSync(join(tmpdir(), "omnyo-outbox-upgrade-"));
    dirs.push(userDataPath);

    const dbDir = loopbackIndexedDbDirectory({
      userDataPath,
      builtinServerUrl: "http://127.0.0.1:38886",
    });

    expect(dbDir).not.toBeNull();
    mkdirSync(dbDir!, { recursive: true });

    const switchToBuiltin = vi.fn(async () => {});
    const promptUser = vi.fn(async () => "switch-builtin" as const);

    const switched = await recoverPendingLoopbackOutbox({
      builtinServerUrl: "http://127.0.0.1:38886",
      remoteServerUrl: "https://alexb.omnyo.link",
      userDataPath,
      countPendingEntries: async () => 1,
      promptUser,
      switchToBuiltin,
      isCurrent: () => true,
    });

    expect(switched).toEqual({
      checked: true,
      waitingCount: 1,
      action: "switched",
    });
    expect(promptUser).toHaveBeenCalledWith(1);
    expect(switchToBuiltin).toHaveBeenCalledTimes(1);

    const switchSkipped = vi.fn(async () => {});
    const keepPrompt = vi.fn(async () => "keep-remote" as const);

    const kept = await recoverPendingLoopbackOutbox({
      builtinServerUrl: "http://127.0.0.1:38886",
      remoteServerUrl: "https://alexb.omnyo.link",
      userDataPath,
      countPendingEntries: async () => 2,
      promptUser: keepPrompt,
      switchToBuiltin: switchSkipped,
      isCurrent: () => true,
    });

    expect(kept).toEqual({
      checked: true,
      waitingCount: 2,
      action: "kept",
    });
    expect(switchSkipped).not.toHaveBeenCalled();
  });

  it("reads loopback IndexedDB via in-memory protocol interception without making any TCP request", async () => {
    const bypassFetch = vi.fn(async () => {
      throw new Error("Unexpected network fetch");
    });

    let registeredHandler:
      | ((request: Request) => Promise<Response> | Response)
      | undefined;

    const loadedUrls: string[] = [];
    const destroyed = vi.fn();

    const count = await countElectronLoopbackOutboxEntries({
      builtinOrigin: "http://127.0.0.1:38886",
      protocol: {
        isProtocolHandled: () => false,
        handle: (_scheme, handler) => {
          registeredHandler = handler;
        },
        unhandle: vi.fn(),
      },
      bypassFetch,
      createWindow: () => ({
        loadURL: async (url) => {
          loadedUrls.push(url);
          const response = await registeredHandler!(new Request(url));
          expect(response.status).toBe(200);
        },
        webContents: {
          executeJavaScript: async () => 1,
        },
        destroy: destroyed,
      }),
    });

    expect(count).toBe(1);
    expect(loadedUrls).toHaveLength(1);
    expect(loadedUrls[0]).toMatch(
      /^http:\/\/127\.0\.0\.1:38886\/__omnyo_outbox_probe_/u,
    );
    expect(bypassFetch).not.toHaveBeenCalled();
    expect(destroyed).toHaveBeenCalledTimes(1);
  });
});
