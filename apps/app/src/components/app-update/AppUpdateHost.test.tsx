// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type { MouseEvent, ReactNode } from "react";
import { MemoryRouter, useLocation } from "react-router-dom";
import type { OmnyoDesktopInfo } from "@omnyo/desktop-contract";
import type {
  SystemAppUpdateAvailable,
  SystemAppUpdateResult,
  SystemAppUpdateStatus,
} from "@omnyo/server-contract";
import { afterEach, describe, expect, it, vi } from "vitest";
import { focusManager } from "@tanstack/react-query";
import { createDeferredPromise } from "@omnyo/test-helpers";
import { appToast } from "@/components/ui/app-toast";
import { systemAppUpdateQueryKey } from "@/hooks/queries/query-keys";
import { nativeShellServerSummary } from "@/lib/native-shell";
import { sdk } from "@/lib/sdk";
import { createOmnyoDesktopApi } from "@/test/omnyo-desktop-test-utils";
import { createQueryClientTestHarness } from "@/test/queryClientTestHarness";
import { AppUpdateHost } from "./AppUpdateHost";
import {
  closeAppUpdateResultDetails,
  getAppUpdateResultDetailsSnapshot,
  openAppUpdateResultDetails,
} from "./app-update-details-store";

vi.mock("@/lib/sdk", () => ({
  sdk: {
    system: {
      acknowledgeAppUpdate: vi.fn(),
      applyAppUpdate: vi.fn(),
      appUpdate: vi.fn(),
    },
  },
}));

vi.mock("@/lib/native-shell", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/native-shell")>()),
  nativeShellServerSummary: vi.fn(() => null),
}));

vi.mock("@/lib/ws", () => ({
  wsManager: {
    subscribe: vi.fn(),
    unsubscribe: vi.fn(),
    getConnectionState: () => "connected",
    onConnectionStateChange: () => () => {},
  },
}));

vi.mock("@/components/ui/app-toast", async () =>
  (await import("@/test/mocks/toast")).createAppToastMock(),
);

function status(
  overrides: Partial<SystemAppUpdateStatus> = {},
): SystemAppUpdateStatus {
  return {
    activity: { phase: "idle" },
    available: null,
    blocked: null,
    current: { commit: null, version: "1.1.0" },
    installsWhenIdle: false,
    lastResult: null,
    newTurnsPausedForUpdate: false,
    runningThreadCount: 0,
    support: { kind: "supported", mode: "private" },
    ...overrides,
  };
}

function result(
  overrides: Partial<SystemAppUpdateResult> = {},
): SystemAppUpdateResult {
  return {
    acknowledged: false,
    finishedAt: "2026-09-23T00:00:00.000Z",
    from: { commit: null, version: "1.0.0" },
    id: "update-1",
    logTail: [],
    message: null,
    outcome: "updated",
    phase: null,
    to: { commit: null, version: "1.1.0" },
    ...overrides,
  };
}

function LocationProbe() {
  const location = useLocation();

  return <div data-testid="location-pathname">{location.pathname}</div>;
}

function renderHost(props: Parameters<typeof AppUpdateHost>[0] = {}) {
  const harness = createQueryClientTestHarness();

  const wrapper = ({ children }: { children: ReactNode }) => (
    <MemoryRouter>
      <harness.wrapper>
        {children}
        <LocationProbe />
      </harness.wrapper>
    </MemoryRouter>
  );

  const view = render(<AppUpdateHost {...props} />, { wrapper });

  return { ...harness, ...view };
}

function installDesktop(info: OmnyoDesktopInfo) {
  const listeners = new Set<(next: OmnyoDesktopInfo) => void>();

  window.omnyoDesktop = {
    ...createOmnyoDesktopApi(info),
    onChange(listener) {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },
  };

  return {
    emit(next: OmnyoDesktopInfo) {
      act(() => {
        for (const listener of listeners) listener(next);
      });
    },
  };
}

const desktopDownloaded: OmnyoDesktopInfo = {
  downloadState: "downloaded",
  lastCheckedAt: "2026-12-28T10:00:00.000Z",
  latestVersion: "0.46.20",
  pendingVersion: "0.46.20",
  platform: "macos",
  updateAvailable: true,
  updateDownloaded: true,
  updateImpact: "desktop-only",
  version: "0.46.19",
};

const SERVER_LATER_KEY = "omnyo.serverUpdateLaterVersion";

function availableUpdate(version = "1.2.0"): SystemAppUpdateAvailable {
  return {
    channel: "public",
    commit: null,
    commitCount: null,
    subjects: [],
    version,
  };
}

function latestServerUpdateToastCall() {
  return [...vi.mocked(appToast.message).mock.calls]
    .reverse()
    .find(([, options]) => options?.id === "server-update-available");
}

function clickToastAction(action: unknown) {
  if (
    typeof action === "object" &&
    action !== null &&
    "onClick" in action &&
    typeof action.onClick === "function"
  ) {
    action.onClick({} as MouseEvent<HTMLButtonElement>);
  }
}

afterEach(() => {
  act(() => closeAppUpdateResultDetails());
  cleanup();
  window.localStorage.clear();
  delete window.omnyoDesktop;
  vi.mocked(nativeShellServerSummary).mockReturnValue(null);
  vi.clearAllMocks();
});

describe("AppUpdateHost", () => {
  it("does not announce or acknowledge an older launcher's superseded result", async () => {
    const preparing = status({
      activity: {
        phase: "preparing",
        code: null,
        output: [],
        startedAt: "2026-09-23T00:00:00.000Z",
        step: "Preparing replacement",
        targetVersion: "1.2.0",
      },
      lastResult: result({
        outcome: "cancelled",
        message: "Superseded by newer Omnyo update.",
      }),
    });

    vi.mocked(sdk.system.appUpdate).mockResolvedValue(preparing);
    const harness = createQueryClientTestHarness();
    harness.queryClient.setQueryData(systemAppUpdateQueryKey(), preparing);
    await act(async () => {
      render(<AppUpdateHost />, { wrapper: harness.wrapper });
    });
    expect(appToast.message).not.toHaveBeenCalled();
    expect(appToast.error).not.toHaveBeenCalled();
    expect(sdk.system.acknowledgeAppUpdate).not.toHaveBeenCalled();
  });

  it("keeps checking an idle recovery pause until new turns are admitted", async () => {
    vi.useFakeTimers();
    focusManager.setFocused(true);
    vi.mocked(sdk.system.appUpdate)
      .mockResolvedValueOnce(status({ newTurnsPausedForUpdate: true }))
      .mockResolvedValue(status());

    try {
      renderHost();
      await act(() => vi.advanceTimersByTimeAsync(0));
      expect(sdk.system.appUpdate).toHaveBeenCalledOnce();
      await act(() => vi.advanceTimersByTimeAsync(1_000));
      expect(sdk.system.appUpdate).toHaveBeenCalledTimes(2);
      await act(() => vi.advanceTimersByTimeAsync(2_000));
      expect(sdk.system.appUpdate).toHaveBeenCalledTimes(2);
    } finally {
      cleanup();
      focusManager.setFocused(undefined);
      vi.useRealTimers();
    }
  });

  it.each(["updated", "cancelled"] as const)(
    "announces a %s result once without an error and marks it seen",
    async (outcome) => {
      const completed = result({ outcome });
      vi.mocked(sdk.system.appUpdate).mockResolvedValue(
        status({ lastResult: completed }),
      );
      vi.mocked(sdk.system.acknowledgeAppUpdate).mockResolvedValue(
        status({ lastResult: { ...completed, acknowledged: true } }),
      );

      renderHost();

      await waitFor(() => {
        expect(
          outcome === "updated" ? appToast.success : appToast.message,
        ).toHaveBeenCalledWith(
          outcome === "updated"
            ? "Updated Omnyo Server to 1.1.0"
            : "Update cancelled",
        );
      });
      await waitFor(() => {
        expect(sdk.system.acknowledgeAppUpdate).toHaveBeenCalledWith({
          id: "update-1",
        });
      });
      expect(
        outcome === "updated" ? appToast.success : appToast.message,
      ).toHaveBeenCalledOnce();
      expect(appToast.error).not.toHaveBeenCalled();
    },
  );

  it("keeps a failure visible until dismissed from its details", async () => {
    const failed = result({
      errorCode: "runtime_update_busy",
      logTail: ["npm error code E404"],
      message: "npm install failed",
      outcome: "failed",
      phase: "install",
    });

    vi.mocked(sdk.system.appUpdate).mockResolvedValue(
      status({
        current: { commit: null, version: "1.0.0" },
        lastResult: failed,
      }),
    );
    vi.mocked(sdk.system.acknowledgeAppUpdate).mockResolvedValue(
      status({ lastResult: { ...failed, acknowledged: true } }),
    );

    renderHost();

    await waitFor(() => {
      expect(appToast.error).toHaveBeenCalledWith(
        "Server update to 1.1.0 failed",
        expect.objectContaining({ description: "npm install failed" }),
      );
    });
    expect(sdk.system.acknowledgeAppUpdate).not.toHaveBeenCalled();

    expect(vi.mocked(appToast.error).mock.calls[0]?.[1]?.action).toMatchObject({
      label: "Details",
    });
    act(() => openAppUpdateResultDetails(failed));
    expect(await screen.findByText("npm error code E404")).toBeDefined();
    expect(screen.getByText("runtime_update_busy")).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));

    await waitFor(() => {
      expect(sdk.system.acknowledgeAppUpdate).toHaveBeenCalledWith({
        id: "update-1",
      });
    });
  });

  it("covers the app while Omnyo restarts into the new version", async () => {
    vi.mocked(sdk.system.appUpdate).mockResolvedValue(
      status({
        activity: {
          phase: "restarting",
          startedAt: "2026-09-23T00:00:00.000Z",
          targetCommit: null,
          targetVersion: "1.2.0",
        },
      }),
    );

    renderHost();

    expect(await screen.findByText("Updating Omnyo to 1.2.0")).toBeDefined();
    expect(
      document.querySelector("[data-app-update-overlay]")?.getAttribute("role"),
    ).toBe("dialog");
  });

  it("stays quiet when there is nothing to report", async () => {
    vi.mocked(sdk.system.appUpdate).mockResolvedValue(
      status({ lastResult: result({ acknowledged: true }) }),
    );

    renderHost();

    await waitFor(() => expect(sdk.system.appUpdate).toHaveBeenCalled());
    expect(appToast.success).not.toHaveBeenCalled();
    expect(appToast.error).not.toHaveBeenCalled();
    expect(document.querySelector("[data-app-update-overlay]")).toBeNull();
  });

  it("shows the source restart commit when no update check is cached", async () => {
    vi.mocked(sdk.system.appUpdate).mockResolvedValue(
      status({
        activity: {
          phase: "restarting",
          startedAt: "2026-10-05T00:00:00.000Z",
          targetCommit: "9f4ee4d0b712345678901234567890123456789012",
          targetVersion: "0.45.0",
        },
        current: { commit: "f7c33a2c3a", version: "0.45.0" },
        support: { kind: "supported", mode: "source" },
      }),
    );

    renderHost();

    expect(await screen.findByText("Updating Omnyo to 9f4ee4d")).toBeDefined();
    expect(screen.queryByText("Updating Omnyo to 0.45.0")).toBeNull();
  });

  it("reloads the page once the server comes back on a new revision", async () => {
    vi.mocked(sdk.system.appUpdate).mockResolvedValue(
      status({ current: { commit: null, version: "1.0.0" } }),
    );
    const onRevisionChanged = vi.fn();
    const { queryClient } = renderHost({ onRevisionChanged });
    await waitFor(() =>
      expect(queryClient.getQueryData(systemAppUpdateQueryKey())).toBeDefined(),
    );

    vi.mocked(sdk.system.appUpdate).mockResolvedValue(
      status({ lastResult: result() }),
    );
    await act(() => queryClient.invalidateQueries());

    await waitFor(() => expect(onRevisionChanged).toHaveBeenCalledOnce());
    expect(appToast.success).not.toHaveBeenCalled();
    expect(sdk.system.acknowledgeAppUpdate).not.toHaveBeenCalled();
  });

  it("lets the user dismiss a restart overlay that outlasts its patience", async () => {
    vi.mocked(sdk.system.appUpdate).mockResolvedValue(
      status({
        activity: {
          phase: "restarting",
          startedAt: "2026-09-23T00:00:00.000Z",
          targetCommit: null,
          targetVersion: "1.2.0",
        },
      }),
    );

    renderHost({ restartPatienceMs: 10 });

    fireEvent.click(await screen.findByRole("button", { name: "Dismiss" }));
    expect(document.querySelector("[data-app-update-overlay]")).toBeNull();
  });

  it.each(["success", "failure", "failure with only a newer notification"])(
    "never replaces a newer result when an older dismissal ends in %s",
    async (outcome) => {
      const failed = result({ outcome: "failed" });
      const newer = result({ id: "update-2", outcome: "failed" });
      const request = createDeferredPromise<SystemAppUpdateStatus>();
      vi.mocked(sdk.system.appUpdate).mockResolvedValue(
        status({ lastResult: failed }),
      );
      vi.mocked(sdk.system.acknowledgeAppUpdate).mockReturnValue(
        request.promise,
      );
      const { queryClient } = renderHost();
      await waitFor(() => expect(appToast.error).toHaveBeenCalled());
      act(() => openAppUpdateResultDetails(failed));
      fireEvent.click(await screen.findByRole("button", { name: "Dismiss" }));
      expect(getAppUpdateResultDetailsSnapshot()).toBeNull();
      const key = systemAppUpdateQueryKey();
      await waitFor(() =>
        expect(
          queryClient.getQueryData<SystemAppUpdateStatus>(key)?.lastResult
            ?.acknowledged,
        ).toBe(true),
      );
      act(() => {
        queryClient.setQueryData(key, status({ lastResult: newer }));

        if (outcome !== "failure with only a newer notification")
          openAppUpdateResultDetails(newer);
      });
      await act(async () => {
        if (outcome === "success")
          request.resolve(
            status({ lastResult: { ...failed, acknowledged: true } }),
          );
        else request.reject(new Error("Offline"));
      });
      expect(getAppUpdateResultDetailsSnapshot()?.id).toBe(
        outcome === "failure with only a newer notification"
          ? undefined
          : newer.id,
      );
      expect(
        queryClient.getQueryData<SystemAppUpdateStatus>(key)?.lastResult,
      ).toEqual(newer);
    },
  );

  it("restores the details and acknowledgement when dismissing the result fails", async () => {
    const failed = result({
      message: "Server failed to start",
      outcome: "failed",
    });

    vi.mocked(sdk.system.appUpdate).mockResolvedValue(
      status({ lastResult: failed }),
    );
    vi.mocked(sdk.system.acknowledgeAppUpdate).mockRejectedValue(
      new Error("The omnyo-app launcher did not respond."),
    );
    const { queryClient } = renderHost();
    await waitFor(() => expect(appToast.error).toHaveBeenCalled());

    act(() => openAppUpdateResultDetails(failed));
    fireEvent.click(await screen.findByRole("button", { name: "Dismiss" }));
    expect(getAppUpdateResultDetailsSnapshot()).toBeNull();

    await waitFor(() => {
      expect(appToast.error).toHaveBeenCalledWith(
        "Couldn't dismiss the update result",
        expect.objectContaining({
          description: "The omnyo-app launcher did not respond.",
        }),
      );
    });
    expect(screen.getByRole("dialog")).toBeDefined();
    expect(
      queryClient.getQueryData<SystemAppUpdateStatus>(systemAppUpdateQueryKey())
        ?.lastResult,
    ).toEqual(failed);
  });

  it("suppresses a stale failure when a newer server update supersedes it", async () => {
    const staleFailed = result({
      message: "Transient launchd error",
      outcome: "failed",
      to: { commit: null, version: "1.0.5" },
    });

    vi.mocked(sdk.system.appUpdate).mockResolvedValue(
      status({
        available: {
          channel: "latest",
          commit: null,
          commitCount: null,
          subjects: [],
          version: "1.2.0",
        },
        current: { commit: null, version: "1.0.0" },
        lastResult: staleFailed,
      }),
    );

    renderHost();

    await waitFor(() => expect(sdk.system.appUpdate).toHaveBeenCalled());
    expect(appToast.error).not.toHaveBeenCalled();
  });

  it("shows a persistent server update toast when promptable", async () => {
    vi.mocked(sdk.system.appUpdate).mockResolvedValue(
      status({
        available: availableUpdate("1.2.0"),
        runningThreadCount: 2,
      }),
    );

    renderHost();

    await waitFor(() => {
      expect(appToast.message).toHaveBeenCalledWith(
        "Server 1.2.0 available",
        expect.objectContaining({
          action: expect.objectContaining({ label: "Update" }),
          cancel: expect.objectContaining({ label: "Later" }),
          description:
            "2 chats pause now and resume automatically after restart.",
          duration: Infinity,
          id: "server-update-available",
        }),
      );
    });
  });

  it("suppresses the server update toast when deferred and re-prompts for a newer version", async () => {
    window.localStorage.setItem(SERVER_LATER_KEY, "1.2.0");
    vi.mocked(sdk.system.appUpdate).mockResolvedValue(
      status({ available: availableUpdate("1.2.0") }),
    );

    const { queryClient } = renderHost();
    await waitFor(() => expect(sdk.system.appUpdate).toHaveBeenCalled());
    expect(latestServerUpdateToastCall()).toBeUndefined();

    act(() => {
      queryClient.setQueryData(
        systemAppUpdateQueryKey(),
        status({ available: availableUpdate("1.3.0") }),
      );
    });

    await waitFor(() => {
      expect(appToast.message).toHaveBeenCalledWith(
        "Server 1.3.0 available",
        expect.objectContaining({ id: "server-update-available" }),
      );
    });
  });

  it.each(["cancel", "close", "dismiss"] as const)(
    "persists omnyo.serverUpdateLaterVersion on %s",
    async (trigger) => {
      vi.mocked(sdk.system.appUpdate).mockResolvedValue(
        status({ available: availableUpdate("1.2.0") }),
      );

      renderHost();
      await waitFor(() => expect(latestServerUpdateToastCall()).toBeDefined());

      const options = latestServerUpdateToastCall()?.[1];
      act(() => {
        if (trigger === "cancel") clickToastAction(options?.cancel);
        else if (trigger === "close") options?.onCloseClick?.();
        else options?.onDismiss?.({ id: "server-update-available" } as never);
      });

      expect(window.localStorage.getItem(SERVER_LATER_KEY)).toBe("1.2.0");
    },
  );

  it("opens UpdateOmnyoNowDialog on Update without poisoning Later and offers Update when idle for busy managed servers", async () => {
    vi.mocked(sdk.system.appUpdate).mockResolvedValue(
      status({
        available: availableUpdate("1.2.0"),
        runningThreadCount: 2,
        support: { kind: "supported", mode: "public" },
      }),
    );
    vi.mocked(sdk.system.applyAppUpdate).mockResolvedValue(
      status({
        activity: {
          code: null,
          output: [],
          phase: "preparing",
          startedAt: "2026-12-28T10:00:00.000Z",
          step: "Waiting for idle",
          targetVersion: "1.2.0",
        },
        available: availableUpdate("1.2.0"),
        installsWhenIdle: true,
        runningThreadCount: 2,
        support: { kind: "supported", mode: "public" },
      }),
    );

    renderHost();
    await waitFor(() => expect(latestServerUpdateToastCall()).toBeDefined());

    const options = latestServerUpdateToastCall()?.[1];
    act(() => {
      clickToastAction(options?.action);
      options?.onDismiss?.({ id: "server-update-available" } as never);
    });

    expect(window.localStorage.getItem(SERVER_LATER_KEY)).toBeNull();
    expect(
      await screen.findByRole("dialog", { name: "Update Omnyo to 1.2.0?" }),
    ).toBeDefined();
    expect(
      screen.getByRole("button", { name: "Update when idle" }),
    ).toBeDefined();
    expect(screen.getByRole("button", { name: "Update now" })).toBeDefined();

    fireEvent.click(screen.getByRole("button", { name: "Update when idle" }));

    await waitFor(() => {
      expect(sdk.system.applyAppUpdate).toHaveBeenCalledWith({
        confirmInterruptingThreads: false,
      });
    });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("supports Update now with confirmInterruptingThreads and hides Update when idle when idle or non-managed", async () => {
    vi.mocked(sdk.system.appUpdate).mockResolvedValue(
      status({
        available: availableUpdate("1.2.0"),
        runningThreadCount: 1,
        support: { kind: "supported", mode: "private" },
      }),
    );
    vi.mocked(sdk.system.applyAppUpdate).mockResolvedValue(
      status({
        activity: {
          phase: "restarting",
          startedAt: "2026-12-28T10:00:00.000Z",
          targetCommit: null,
          targetVersion: "1.2.0",
        },
        available: availableUpdate("1.2.0"),
        support: { kind: "supported", mode: "private" },
      }),
    );

    renderHost();
    await waitFor(() => expect(latestServerUpdateToastCall()).toBeDefined());

    act(() => clickToastAction(latestServerUpdateToastCall()?.[1]?.action));
    fireEvent.click(await screen.findByRole("button", { name: "Update now" }));

    await waitFor(() => {
      expect(sdk.system.applyAppUpdate).toHaveBeenCalledWith({
        confirmInterruptingThreads: true,
      });
    });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    cleanup();
    vi.clearAllMocks();
    vi.mocked(sdk.system.appUpdate).mockResolvedValue(
      status({
        available: availableUpdate("1.3.0"),
        runningThreadCount: 0,
        support: { kind: "supported", mode: "public" },
      }),
    );

    renderHost();
    await waitFor(() => expect(latestServerUpdateToastCall()).toBeDefined());
    act(() => clickToastAction(latestServerUpdateToastCall()?.[1]?.action));
    await screen.findByRole("dialog", { name: "Update Omnyo to 1.3.0?" });
    expect(
      screen.queryByRole("button", { name: "Update when idle" }),
    ).toBeNull();
  });

  it("auto-closes UpdateOmnyoNowDialog if available disappears or activity leaves idle", async () => {
    vi.mocked(sdk.system.appUpdate).mockResolvedValue(
      status({ available: availableUpdate("1.2.0") }),
    );

    const { queryClient } = renderHost();
    await waitFor(() => expect(latestServerUpdateToastCall()).toBeDefined());
    act(() => clickToastAction(latestServerUpdateToastCall()?.[1]?.action));
    await screen.findByRole("dialog", { name: "Update Omnyo to 1.2.0?" });

    act(() => {
      queryClient.setQueryData(
        systemAppUpdateQueryKey(),
        status({ available: null }),
      );
    });

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(window.localStorage.getItem(SERVER_LATER_KEY)).toBeNull();

    act(() => {
      queryClient.setQueryData(
        systemAppUpdateQueryKey(),
        status({ available: availableUpdate("1.2.0") }),
      );
    });
    await waitFor(() => expect(appToast.message).toHaveBeenCalledTimes(2));
    act(() => clickToastAction(latestServerUpdateToastCall()?.[1]?.action));
    await screen.findByRole("dialog", { name: "Update Omnyo to 1.2.0?" });

    act(() => {
      queryClient.setQueryData(
        systemAppUpdateQueryKey(),
        status({
          activity: {
            phase: "draining",
            startedAt: "2026-12-28T10:00:00.000Z",
            stopsRunningChatsAt: "2026-12-28T10:05:00.000Z",
            targetVersion: "1.2.0",
          },
          available: availableUpdate("1.2.0"),
        }),
      );
    });

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(window.localStorage.getItem(SERVER_LATER_KEY)).toBeNull();
  });

  it("preempts the server update toast when a desktop update prompt is active without poisoning Later", async () => {
    const desktop = installDesktop({
      ...desktopDownloaded,
      downloadState: "idle",
      updateDownloaded: false,
    });

    vi.mocked(sdk.system.appUpdate).mockResolvedValue(
      status({ available: availableUpdate("1.2.0") }),
    );

    renderHost();
    await waitFor(() => expect(latestServerUpdateToastCall()).toBeDefined());
    const initialOptions = latestServerUpdateToastCall()?.[1];

    desktop.emit(desktopDownloaded);

    await waitFor(() => {
      expect(appToast.dismiss).toHaveBeenCalledWith("server-update-available");
    });

    act(() => {
      initialOptions?.onDismiss?.({ id: "server-update-available" } as never);
    });
    expect(window.localStorage.getItem(SERVER_LATER_KEY)).toBeNull();

    desktop.emit({
      ...desktopDownloaded,
      downloadState: "idle",
      updateDownloaded: false,
    });

    await waitFor(() => {
      expect(appToast.message).toHaveBeenCalledTimes(2);
    });
  });

  it("routes Connect mobile View action to /settings/updates without opening the dialog or poisoning Later", async () => {
    vi.mocked(nativeShellServerSummary).mockReturnValue({
      host: "server.example",
      mode: "connect",
    });
    vi.mocked(sdk.system.appUpdate).mockResolvedValue(
      status({ available: availableUpdate("1.2.0") }),
    );

    renderHost();
    await waitFor(() => expect(latestServerUpdateToastCall()).toBeDefined());

    const options = latestServerUpdateToastCall()?.[1];
    expect(options?.action).toMatchObject({ label: "View" });

    act(() => {
      clickToastAction(options?.action);
      options?.onDismiss?.({ id: "server-update-available" } as never);
    });

    expect(screen.getByTestId("location-pathname").textContent).toBe(
      "/settings/updates",
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(window.localStorage.getItem(SERVER_LATER_KEY)).toBeNull();
  });

  it("dismisses cleanly on unmount and status transition without poisoning Later", async () => {
    vi.mocked(sdk.system.appUpdate).mockResolvedValue(
      status({ available: availableUpdate("1.2.0") }),
    );

    const { queryClient, unmount } = renderHost();
    await waitFor(() => expect(latestServerUpdateToastCall()).toBeDefined());
    const firstOptions = latestServerUpdateToastCall()?.[1];

    act(() => {
      queryClient.setQueryData(
        systemAppUpdateQueryKey(),
        status({
          available: availableUpdate("1.2.0"),
          newTurnsPausedForUpdate: true,
        }),
      );
    });

    await waitFor(() => {
      expect(appToast.dismiss).toHaveBeenCalledWith("server-update-available");
    });
    act(() => {
      firstOptions?.onDismiss?.({ id: "server-update-available" } as never);
    });
    expect(window.localStorage.getItem(SERVER_LATER_KEY)).toBeNull();

    act(() => {
      queryClient.setQueryData(
        systemAppUpdateQueryKey(),
        status({ available: availableUpdate("1.2.0") }),
      );
    });
    await waitFor(() => expect(appToast.message).toHaveBeenCalledTimes(2));
    const secondOptions = latestServerUpdateToastCall()?.[1];

    unmount();
    expect(appToast.dismiss).toHaveBeenCalledTimes(2);
    act(() => {
      secondOptions?.onDismiss?.({ id: "server-update-available" } as never);
    });
    expect(window.localStorage.getItem(SERVER_LATER_KEY)).toBeNull();
  });
});
