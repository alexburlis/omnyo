import { createStore } from "jotai";
import { rewriteLocalhostLinkHref } from "@omnyo/client-core";
import type { OmnyoDesktopInfo } from "@omnyo/desktop-contract";
import type { StatusResponse } from "@omnyo/host-daemon-contract/local";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createOmnyoDesktopApi } from "@/test/omnyo-desktop-test-utils";

const mocks = vi.hoisted(() => ({
  fetchSdkSystemConfig: vi.fn(async () => ({
    hostDaemonPort: 38_888,
    localHelperPorts: [38_888],
  })),
}));

vi.mock("./sdk", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./sdk")>();

  return {
    ...actual,
    sdk: {
      ...actual.sdk,
      system: {
        ...actual.sdk.system,
        config: mocks.fetchSdkSystemConfig,
      },
    },
  };
});

vi.mock("./ws", () => ({
  wsManager: {
    getConnectionState: () => "connected",
    onChanged: () => () => {},
    onConnected: () => () => {},
  },
}));

import { appQueryClient } from "./app-query-client";
import { localHostDaemonHostIdAtom } from "./system-config-atoms";

const desktopInfo: OmnyoDesktopInfo = {
  lastCheckedAt: null,
  latestVersion: null,
  pendingVersion: null,
  platform: "macos",
  updateAvailable: false,
  updateDownloaded: false,
  version: "0.0.0-test",
};

const daemonStatus: StatusResponse = {
  hostId: "host_qnyqim5nrp",
  connected: true,
  protocolVersion: 269,
  serverUrl: "http://127.0.0.1:38886",
  supportsNativeFolderPicker: true,
  platform: "darwin",
};

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  appQueryClient.clear();
  mocks.fetchSdkSystemConfig.mockClear();
  fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = input instanceof Request ? input.url : String(input);

    if (url.startsWith("http://127.0.0.1:38888")) {
      return new Response(JSON.stringify({ error: "forbidden origin" }), {
        status: 403,
      });
    }

    return new Response(null, { status: 404 });
  });
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  appQueryClient.clear();
  vi.unstubAllGlobals();
});

describe("desktop renderer on relay origin", () => {
  it("resolves hostId through desktop IPC and rewrites owner loopback links to localhost", async () => {
    const getLocalDaemonStatus = vi.fn(async () => daemonStatus);

    vi.stubGlobal("window", {
      location: {
        hostname: "alexb.omnyo.link",
        origin: "https://alexb.omnyo.link",
      },
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      omnyoDesktop: {
        ...createOmnyoDesktopApi(desktopInfo),
        getLocalDaemonStatus,
      },
    });

    const store = createStore();
    const viewerHostId = await store.get(localHostDaemonHostIdAtom);

    expect(viewerHostId).toBe("host_qnyqim5nrp");
    expect(getLocalDaemonStatus).toHaveBeenCalledWith(38_888);
    expect(fetchMock).not.toHaveBeenCalled();

    expect(
      rewriteLocalhostLinkHref({
        enabled: true,
        href: "http://127.0.0.1:61117/?story=button#top",
        sourceHostId: "host_qnyqim5nrp",
        viewerHostId,
        remoteBaseUrl: "/preview/prv_ladle",
      }),
    ).toBe("http://localhost:61117/?story=button#top");
  });

  it("keeps /preview when desktop IPC reports no local daemon", async () => {
    const getLocalDaemonStatus = vi.fn(async () => null);

    vi.stubGlobal("window", {
      location: {
        hostname: "alexb.omnyo.link",
        origin: "https://alexb.omnyo.link",
      },
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      omnyoDesktop: {
        ...createOmnyoDesktopApi(desktopInfo),
        getLocalDaemonStatus,
      },
    });

    const store = createStore();
    const viewerHostId = await store.get(localHostDaemonHostIdAtom);

    expect(viewerHostId).toBeNull();
    expect(getLocalDaemonStatus).toHaveBeenCalledWith(38_888);
    expect(fetchMock).not.toHaveBeenCalled();

    expect(
      rewriteLocalhostLinkHref({
        enabled: true,
        href: "http://127.0.0.1:61117/?story=button#top",
        sourceHostId: "host_qnyqim5nrp",
        viewerHostId,
        remoteBaseUrl: "/preview/prv_ladle",
      }),
    ).toBe("/preview/prv_ladle/?story=button#top");
  });
});
