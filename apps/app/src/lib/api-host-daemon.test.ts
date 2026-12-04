import { afterEach, describe, expect, it, vi } from "vitest";
import type { OmnyoDesktopInfo } from "@omnyo/desktop-contract";
import type { StatusResponse } from "@omnyo/host-daemon-contract/local";
import { createOmnyoDesktopApi } from "@/test/omnyo-desktop-test-utils";
import { fetchHostStatus } from "./api-host-daemon";

const desktopInfo: OmnyoDesktopInfo = {
  lastCheckedAt: null,
  latestVersion: null,
  pendingVersion: null,
  platform: "macos",
  updateAvailable: false,
  updateDownloaded: false,
  version: "0.0.0-test",
};

const sampleStatus: StatusResponse = {
  hostId: "host_qnyqim5nrp",
  connected: true,
  protocolVersion: 269,
  serverUrl: "http://127.0.0.1:38886",
  supportsNativeFolderPicker: true,
  platform: "darwin",
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("fetchHostStatus", () => {
  it("resolves local daemon status via desktop IPC without HTTP fetch", async () => {
    const fetchMock = vi.fn(async () => new Response(null, { status: 403 }));
    const getLocalDaemonStatus = vi.fn(async () => sampleStatus);

    vi.stubGlobal("fetch", fetchMock);
    vi.stubGlobal("window", {
      omnyoDesktop: {
        ...createOmnyoDesktopApi(desktopInfo),
        getLocalDaemonStatus,
      },
    });

    await expect(fetchHostStatus(38888)).resolves.toEqual(sampleStatus);
    expect(getLocalDaemonStatus).toHaveBeenCalledWith(38888);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("does not silently fall back to HTTP fetch when desktop IPC returns null or rejects", async () => {
    const fetchMock = vi.fn(async () => Response.json(sampleStatus));

    const getLocalDaemonStatus = vi
      .fn<() => Promise<StatusResponse | null>>()
      .mockResolvedValueOnce(null)
      .mockRejectedValueOnce(new Error("IPC unavailable"));

    vi.stubGlobal("fetch", fetchMock);
    vi.stubGlobal("window", {
      omnyoDesktop: {
        ...createOmnyoDesktopApi(desktopInfo),
        getLocalDaemonStatus,
      },
    });

    await expect(fetchHostStatus(38888)).resolves.toBeNull();
    await expect(fetchHostStatus(38888)).resolves.toBeNull();
    expect(getLocalDaemonStatus).toHaveBeenCalledTimes(2);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("queries the local daemon HTTP endpoint in a regular browser without desktop IPC", async () => {
    const fetchMock = vi.fn<
      (input: string | URL | Request, init?: RequestInit) => Promise<Response>
    >(async () => Response.json(sampleStatus));

    vi.stubGlobal("fetch", fetchMock);
    vi.stubGlobal("window", {});

    await expect(fetchHostStatus(38888)).resolves.toEqual(sampleStatus);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const firstArg = fetchMock.mock.calls[0]?.[0];

    const requestedUrl =
      firstArg instanceof Request ? firstArg.url : String(firstArg);

    expect(requestedUrl).toBe("http://127.0.0.1:38888/status");
  });
});
