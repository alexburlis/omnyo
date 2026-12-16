// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { STORAGE_RETENTION_PLUGIN_ID } from "@/components/onboarding/onboarding-model";
import { appToast } from "@/components/ui/app-toast";
import { sdk } from "@/lib/sdk";
import { createQueryClientTestHarness } from "@/test/queryClientTestHarness";
import {
  ARCHIVE_STORAGE_BANNER_DISMISSED_AT_KEY,
  ARCHIVE_STORAGE_BANNER_DISMISS_MS,
  ARCHIVE_STORAGE_BANNER_THRESHOLD_BYTES,
  ArchiveStorageCleanupBannerHost,
} from "./ArchiveStorageCleanupBannerHost";

const mocks = vi.hoisted(() => ({
  plugins: [
    {
      id: "omnyo--storage-retention",
      name: "Storage & retention",
      description: null,
      icon: null,
      enabled: true,
      status: "running",
    },
  ],
  isError: false,
}));

vi.mock("@/hooks/queries/plugin-settings-queries", () => ({
  usePluginList: () => ({
    data: { plugins: mocks.plugins },
    isError: mocks.isError,
  }),
}));

vi.mock("@/components/ui/app-toast", () => ({
  appToast: {
    success: vi.fn(),
    error: vi.fn(),
    message: vi.fn(),
    warning: vi.fn(),
    loading: vi.fn(),
    dismiss: vi.fn(),
  },
}));

vi.mock("@/lib/sdk", () => ({
  sdk: {
    plugins: {
      callRpc: vi.fn(),
    },
  },
}));

function policy(deleteStorageOnArchive: boolean) {
  return {
    archiveAfterDays: 30,
    deleteAfterDays: 90,
    deleteStorageOnArchive,
    deleteDevDataOnCheckoutRemoval: false,
  };
}

function setupRpc(options: {
  deleteStorageOnArchive: boolean;
  hostBytes: number;
  managedAllocations?: Array<{ phase: string; logicalBytes: number }>;
  failHosts?: boolean;
}) {
  let currentPolicy = policy(options.deleteStorageOnArchive);
  const callRpc = vi.mocked(sdk.plugins.callRpc);

  callRpc.mockImplementation(async ({ pluginId, method, input }) => {
    expect(pluginId).toBe(STORAGE_RETENTION_PLUGIN_ID);

    switch (method) {
      case "state":
        return { policy: currentPolicy, lastRun: null };
      case "hosts":
        if (options.failHosts) throw new Error("hosts unavailable");

        return {
          hosts: [
            {
              hostId: "host_mac",
              report: {
                activeThreadBytes: options.hostBytes,
                archivedThreadBytes: 0,
                orphanBytes: 0,
                developerStorage: { sizeBytes: 0 },
              },
            },
          ],
        };
      case "managedState":
        return {
          allocations: (options.managedAllocations ?? []).map((entry) => ({
            phase: entry.phase,
            snapshot: { logicalBytes: entry.logicalBytes },
          })),
        };
      case "configure":
        currentPolicy = input as typeof currentPolicy;

        return { policy: currentPolicy, lastRun: null };
      default:
        throw new Error(`Unexpected RPC ${method}`);
    }
  });

  return callRpc;
}

describe("ArchiveStorageCleanupBannerHost", () => {
  beforeEach(() => {
    window.localStorage.clear();
    mocks.plugins = [
      {
        id: STORAGE_RETENTION_PLUGIN_ID,
        name: "Storage & retention",
        description: null,
        icon: null,
        enabled: true,
        status: "running",
      },
    ];
    mocks.isError = false;
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("stays hidden when combined Omnyo storage is at or below 30 GB", async () => {
    const callRpc = setupRpc({
      deleteStorageOnArchive: false,
      hostBytes: ARCHIVE_STORAGE_BANNER_THRESHOLD_BYTES,
      managedAllocations: [{ phase: "removed", logicalBytes: 10_000_000_000 }],
    });

    const { wrapper } = createQueryClientTestHarness();
    render(<ArchiveStorageCleanupBannerHost />, { wrapper });

    await waitFor(() => {
      expect(callRpc).toHaveBeenCalledWith(
        expect.objectContaining({ method: "hosts" }),
      );
    });

    expect(
      screen.queryByRole("region", {
        name: "Automatic archive storage cleanup",
      }),
    ).toBeNull();
  });

  it("stays hidden when deleteStorageOnArchive is already true even above 30 GB", async () => {
    const callRpc = setupRpc({
      deleteStorageOnArchive: true,
      hostBytes: 45_000_000_000,
    });

    const { wrapper } = createQueryClientTestHarness();
    render(<ArchiveStorageCleanupBannerHost />, { wrapper });

    await waitFor(() => {
      expect(callRpc).toHaveBeenCalledWith(
        expect.objectContaining({ method: "state" }),
      );
    });

    expect(callRpc).not.toHaveBeenCalledWith(
      expect.objectContaining({ method: "hosts" }),
    );
    expect(
      screen.queryByRole("region", {
        name: "Automatic archive storage cleanup",
      }),
    ).toBeNull();
  });

  it("renders bottom-right banner above 30 GB and turns on archive cleanup while preserving other policy settings", async () => {
    const callRpc = setupRpc({
      deleteStorageOnArchive: false,
      hostBytes: 25_000_000_000,
      managedAllocations: [{ phase: "kept", logicalBytes: 7_400_000_000 }],
    });

    const { wrapper } = createQueryClientTestHarness();
    render(<ArchiveStorageCleanupBannerHost />, { wrapper });

    const region = await screen.findByRole("region", {
      name: "Automatic archive storage cleanup",
    });

    expect(region.textContent).toContain("Omnyo is using 32.4 GB");

    fireEvent.click(screen.getByRole("button", { name: "Turn on" }));

    await waitFor(() => {
      expect(callRpc).toHaveBeenCalledWith(
        expect.objectContaining({
          method: "configure",
          input: {
            archiveAfterDays: 30,
            deleteAfterDays: 90,
            deleteStorageOnArchive: true,
            deleteDevDataOnCheckoutRemoval: false,
          },
        }),
      );
    });

    await waitFor(() => {
      expect(
        screen.queryByRole("region", {
          name: "Automatic archive storage cleanup",
        }),
      ).toBeNull();
    });

    expect(appToast.success).toHaveBeenCalledOnce();
  });

  it("snoozes for 7 days on Not now and reappears after expiry", async () => {
    vi.spyOn(Date, "now").mockReturnValue(1_000_000);
    setupRpc({
      deleteStorageOnArchive: false,
      hostBytes: 35_000_000_000,
    });

    const first = createQueryClientTestHarness();

    const { unmount } = render(<ArchiveStorageCleanupBannerHost />, {
      wrapper: first.wrapper,
    });

    await screen.findByRole("region", {
      name: "Automatic archive storage cleanup",
    });

    fireEvent.click(screen.getByRole("button", { name: "Not now" }));

    expect(
      window.localStorage.getItem(ARCHIVE_STORAGE_BANNER_DISMISSED_AT_KEY),
    ).toBe("1000000");
    expect(
      screen.queryByRole("region", {
        name: "Automatic archive storage cleanup",
      }),
    ).toBeNull();

    unmount();

    const second = createQueryClientTestHarness();
    render(<ArchiveStorageCleanupBannerHost />, { wrapper: second.wrapper });
    expect(
      screen.queryByRole("region", {
        name: "Automatic archive storage cleanup",
      }),
    ).toBeNull();

    cleanup();
    vi.spyOn(Date, "now").mockReturnValue(
      1_000_000 + ARCHIVE_STORAGE_BANNER_DISMISS_MS + 1,
    );

    const third = createQueryClientTestHarness();
    render(<ArchiveStorageCleanupBannerHost />, { wrapper: third.wrapper });

    await screen.findByRole("region", {
      name: "Automatic archive storage cleanup",
    });
  });

  it.each(["running", "degraded", "needs-configuration"])(
    "waits for the storage plugin before its first read and resumes when %s",
    async (status) => {
      const plugin = mocks.plugins[0]!;
      mocks.plugins = [{ ...plugin, status: "starting" }];

      const callRpc = setupRpc({
        deleteStorageOnArchive: false,
        hostBytes: 40_000_000_000,
      });

      const { wrapper } = createQueryClientTestHarness();
      const view = render(<ArchiveStorageCleanupBannerHost />, { wrapper });
      expect(callRpc).not.toHaveBeenCalled();

      mocks.plugins = [{ ...plugin, status }];
      view.rerender(<ArchiveStorageCleanupBannerHost />);
      await screen.findByRole("region", {
        name: "Automatic archive storage cleanup",
      });
      expect(callRpc.mock.calls.map(([args]) => args.method).sort()).toEqual([
        "hosts",
        "managedState",
        "state",
      ]);
    },
  );

  it("stays silent when storage-retention is disabled or host storage RPC fails", async () => {
    mocks.plugins = [
      {
        id: STORAGE_RETENTION_PLUGIN_ID,
        name: "Storage & retention",
        description: null,
        icon: null,
        enabled: false,
        status: "disabled",
      },
    ];

    const disabledCallRpc = setupRpc({
      deleteStorageOnArchive: false,
      hostBytes: 40_000_000_000,
    });

    const first = createQueryClientTestHarness();

    const { unmount } = render(<ArchiveStorageCleanupBannerHost />, {
      wrapper: first.wrapper,
    });

    expect(disabledCallRpc).not.toHaveBeenCalled();
    expect(
      screen.queryByRole("region", {
        name: "Automatic archive storage cleanup",
      }),
    ).toBeNull();

    unmount();

    mocks.plugins = [
      {
        id: STORAGE_RETENTION_PLUGIN_ID,
        name: "Storage & retention",
        description: null,
        icon: null,
        enabled: true,
        status: "running",
      },
    ];

    const failingRpc = setupRpc({
      deleteStorageOnArchive: false,
      hostBytes: 40_000_000_000,
      failHosts: true,
    });

    const second = createQueryClientTestHarness();
    render(<ArchiveStorageCleanupBannerHost />, { wrapper: second.wrapper });

    await waitFor(() => {
      expect(failingRpc).toHaveBeenCalledWith(
        expect.objectContaining({ method: "hosts" }),
      );
    });

    expect(
      screen.queryByRole("region", {
        name: "Automatic archive storage cleanup",
      }),
    ).toBeNull();
    expect(appToast.error).not.toHaveBeenCalled();
  });
});
