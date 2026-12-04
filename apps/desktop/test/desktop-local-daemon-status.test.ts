import { ipcMain } from "electron";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  fetchLocalDaemonStatusFromMain,
  registerDesktopLocalDaemonStatusIpc,
} from "../src/desktop-local-daemon-status.js";
import { OMNYO_DESKTOP_GET_LOCAL_DAEMON_STATUS_CHANNEL } from "../src/desktop-local-daemon-ipc.js";
import { asFakeIpcMain, createFakeIpcEvent } from "./helpers/fake-electron.js";

vi.mock("electron", async () => {
  const { createFakeIpcMain } = await import("./helpers/fake-electron.js");

  return {
    ipcMain: createFakeIpcMain(),
  };
});

const fakeIpc = asFakeIpcMain(ipcMain);

const sampleStatus = {
  hostId: "host_qnyqim5nrp",
  connected: true,
  protocolVersion: 269,
  serverUrl: "http://127.0.0.1:38886",
  supportsNativeFolderPicker: true,
  platform: "darwin" as const,
};

describe("fetchLocalDaemonStatusFromMain", () => {
  it("queries 127.0.0.1:<port>/status without an Origin header and parses valid status", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () =>
      Response.json(sampleStatus),
    );

    await expect(
      fetchLocalDaemonStatusFromMain(38_888, { fetchImpl }),
    ).resolves.toEqual(sampleStatus);

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0] ?? [];
    expect(url).toBe("http://127.0.0.1:38888/status");
    const headers = new Headers(init?.headers);
    expect(headers.has("origin")).toBe(false);
    expect(init?.redirect).toBe("error");
  });

  it("returns null for invalid ports without calling fetch", async () => {
    const fetchImpl = vi.fn(async () => Response.json(sampleStatus));

    for (const port of [0, -1, 65_536, 1.5, Number.NaN, "38888", null]) {
      await expect(
        fetchLocalDaemonStatusFromMain(port, { fetchImpl }),
      ).resolves.toBeNull();
    }

    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("returns null on HTTP errors, malformed JSON, schema mismatch, or network errors", async () => {
    await expect(
      fetchLocalDaemonStatusFromMain(38_888, {
        fetchImpl: async () => new Response(null, { status: 403 }),
      }),
    ).resolves.toBeNull();

    await expect(
      fetchLocalDaemonStatusFromMain(38_888, {
        fetchImpl: async () => new Response("not json", { status: 200 }),
      }),
    ).resolves.toBeNull();

    await expect(
      fetchLocalDaemonStatusFromMain(38_888, {
        fetchImpl: async () => Response.json({ hostId: "" }),
      }),
    ).resolves.toBeNull();

    await expect(
      fetchLocalDaemonStatusFromMain(38_888, {
        fetchImpl: async () => {
          throw new Error("ECONNREFUSED");
        },
      }),
    ).resolves.toBeNull();
  });
});

describe("registerDesktopLocalDaemonStatusIpc", () => {
  let allowedOrigin = "https://alexb.omnyo.link";
  const fetchStatus = vi.fn(async () => sampleStatus);

  beforeEach(() => {
    vi.clearAllMocks();
    allowedOrigin = "https://alexb.omnyo.link";
    fakeIpc.clear();
    registerDesktopLocalDaemonStatusIpc(
      {
        applicationWindowWebContentsIds: new Set([42]),
        getAllowedAppOrigin: () => allowedOrigin,
      },
      { fetchStatus },
    );
  });

  it.each([
    "https://alexb.omnyo.link",
    "https://app.omnyo.link",
    "https://omnyo.example.com",
  ])(
    "allows the trusted Omnyo main frame on %s",
    async (origin) => {
      allowedOrigin = origin;

      const result = await fakeIpc.invoke(
        OMNYO_DESKTOP_GET_LOCAL_DAEMON_STATUS_CHANNEL,
        createFakeIpcEvent(42, { url: `${origin}/threads/thr_1` }),
        38_888,
      );

      expect(result).toEqual(sampleStatus);
      expect(fetchStatus).toHaveBeenCalledWith(38_888);
    },
  );

  it("rejects untrusted origins, subframes, and unknown webContents", async () => {
    await expect(
      fakeIpc.invoke(
        OMNYO_DESKTOP_GET_LOCAL_DAEMON_STATUS_CHANNEL,
        createFakeIpcEvent(99, {
          url: "https://alexb.omnyo.link/threads/thr_1",
        }),
        38_888,
      ),
    ).rejects.toThrow("Local daemon status is limited to Omnyo windows");

    await expect(
      fakeIpc.invoke(
        OMNYO_DESKTOP_GET_LOCAL_DAEMON_STATUS_CHANNEL,
        createFakeIpcEvent(42, {
          url: "https://alexb.omnyo.link/threads/thr_1",
          subframe: true,
        }),
        38_888,
      ),
    ).rejects.toThrow("Local daemon status is limited to Omnyo windows");

    await expect(
      fakeIpc.invoke(
        OMNYO_DESKTOP_GET_LOCAL_DAEMON_STATUS_CHANNEL,
        createFakeIpcEvent(42, { url: "https://evil.example/" }),
        38_888,
      ),
    ).rejects.toThrow("Local daemon status is limited to Omnyo windows");

    expect(fetchStatus).not.toHaveBeenCalled();
  });
});
