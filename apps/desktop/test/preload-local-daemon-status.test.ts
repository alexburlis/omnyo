import { beforeEach, describe, expect, it, vi } from "vitest";
import type { OmnyoDesktopApi, OmnyoDesktopInfo } from "@omnyo/desktop-contract";
import { OMNYO_DESKTOP_GET_LOCAL_DAEMON_STATUS_CHANNEL } from "../src/desktop-local-daemon-ipc.js";

const electronMock = vi.hoisted(() => {
  const desktopInfo: OmnyoDesktopInfo = {
    lastCheckedAt: null,
    latestVersion: null,
    pendingVersion: null,
    platform: "macos",
    updateAvailable: false,
    updateDownloaded: false,
    version: "0.0.0-test",
  };

  const invokeCalls: Array<{ channel: string; payload: unknown }> = [];
  let daemonStatusPayload: unknown = null;
  let daemonStatusError: Error | null = null;
  let exposedApi: OmnyoDesktopApi | null = null;

  return {
    get exposedApi() {
      return exposedApi;
    },
    invokeCalls,
    setDaemonStatusPayload(payload: unknown) {
      daemonStatusPayload = payload;
      daemonStatusError = null;
    },
    setDaemonStatusError(error: Error | null) {
      daemonStatusError = error;
    },
    reset() {
      exposedApi = null;
      invokeCalls.length = 0;
      daemonStatusPayload = null;
      daemonStatusError = null;
    },
    contextBridge: {
      exposeInMainWorld(name: string, api: unknown) {
        if (name === "omnyoDesktop") {
          exposedApi = api as OmnyoDesktopApi;
        }
      },
    },
    ipcRenderer: {
      invoke(channel: string, payload?: unknown): Promise<unknown> {
        invokeCalls.push({ channel, payload });

        if (channel === OMNYO_DESKTOP_GET_LOCAL_DAEMON_STATUS_CHANNEL) {
          if (daemonStatusError !== null) {
            return Promise.reject(daemonStatusError);
          }

          return Promise.resolve(daemonStatusPayload);
        }

        if (channel === "omnyo-desktop:get-window-state") {
          return Promise.resolve({ isFullScreen: false });
        }

        return Promise.resolve(desktopInfo);
      },
      on() {},
      send() {},
    },
    webFrame: {
      getZoomFactor: () => 1,
    },
    webUtils: {
      getPathForFile: () => "",
    },
  };
});

vi.mock("electron", () => ({
  contextBridge: electronMock.contextBridge,
  ipcRenderer: electronMock.ipcRenderer,
  webFrame: electronMock.webFrame,
  webUtils: electronMock.webUtils,
}));

async function loadPreload(): Promise<OmnyoDesktopApi> {
  electronMock.reset();
  vi.resetModules();
  process.env.OMNYO_DESKTOP_VERSION = "0.0.0-test";
  await import("../src/preload.js");

  if (electronMock.exposedApi === null) {
    throw new Error("Expected preload to expose window.omnyoDesktop.");
  }

  return electronMock.exposedApi;
}

describe("desktop preload local daemon status", () => {
  let api: OmnyoDesktopApi;

  beforeEach(async () => {
    api = await loadPreload();
  }, 30_000);

  it("invokes the local daemon status IPC channel and validates the response", async () => {
    const sampleStatus = {
      hostId: "host_qnyqim5nrp",
      connected: true,
      protocolVersion: 269,
      serverUrl: "http://127.0.0.1:38886",
      supportsNativeFolderPicker: true,
      platform: "darwin",
    };

    electronMock.setDaemonStatusPayload(sampleStatus);

    await expect(api.getLocalDaemonStatus?.(38_888)).resolves.toEqual(
      sampleStatus,
    );
    expect(electronMock.invokeCalls).toContainEqual({
      channel: OMNYO_DESKTOP_GET_LOCAL_DAEMON_STATUS_CHANNEL,
      payload: 38_888,
    });
  });

  it("returns null without invoking IPC for invalid ports, and returns null for malformed payloads or IPC errors", async () => {
    const beforeCalls = electronMock.invokeCalls.length;
    await expect(api.getLocalDaemonStatus?.(0)).resolves.toBeNull();
    await expect(api.getLocalDaemonStatus?.(70_000)).resolves.toBeNull();
    expect(electronMock.invokeCalls.length).toBe(beforeCalls);

    electronMock.setDaemonStatusPayload({ hostId: "" });
    await expect(api.getLocalDaemonStatus?.(38_888)).resolves.toBeNull();

    electronMock.setDaemonStatusError(new Error("boom"));
    await expect(api.getLocalDaemonStatus?.(38_888)).resolves.toBeNull();
  });
});
