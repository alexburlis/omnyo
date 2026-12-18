// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type {
  SystemAppUpdateResult,
  SystemAppUpdateStatus,
} from "@omnyo/server-contract";
import { afterEach, describe, expect, it, vi } from "vitest";
import { focusManager } from "@tanstack/react-query";
import { createDeferredPromise } from "@omnyo/test-helpers";
import { appToast } from "@/components/ui/app-toast";
import { systemAppUpdateQueryKey } from "@/hooks/queries/query-keys";
import { sdk } from "@/lib/sdk";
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
      appUpdate: vi.fn(),
    },
  },
}));

vi.mock("@/lib/ws", () => ({
  wsManager: {
    subscribe: vi.fn(),
    unsubscribe: vi.fn(),
    getConnectionState: () => "connected",
    onConnectionStateChange: () => () => {},
  },
}));

vi.mock("@/components/ui/app-toast", () => ({
  appToast: { error: vi.fn(), success: vi.fn(), message: vi.fn() },
}));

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

function renderHost(props: Parameters<typeof AppUpdateHost>[0] = {}) {
  const harness = createQueryClientTestHarness();
  render(<AppUpdateHost {...props} />, { wrapper: harness.wrapper });

  return harness;
}

afterEach(() => {
  act(() => closeAppUpdateResultDetails());
  cleanup();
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
          { badge: true },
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
});
