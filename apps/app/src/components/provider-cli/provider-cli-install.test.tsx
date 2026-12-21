// @vitest-environment jsdom

import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { ProviderCliInstallEvent } from "@omnyo/host-daemon-contract";
import { makeHost } from "@omnyo/test-helpers/domain-fixtures";
import { NativePresentationProvider } from "@omnyo/shared-ui/native-presentation-context";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OmnyoHttpError } from "@omnyo/sdk/browser";
import { sdk } from "@/lib/sdk";
import { appToast } from "@/components/ui/app-toast";
import {
  allSystemExecutionOptionsQueryKeyPrefix,
  hostProviderCliStatusQueryKey,
  hostsQueryKey,
} from "@/hooks/queries/query-keys";
import type { ProviderCliActionableIssue } from "./provider-cli-install";
import {
  ProviderCliInstallLogDialogHost,
  buildProviderCliIssue,
  useProviderCliInstallRunner,
} from "./provider-cli-install";
import {
  closeProviderCliInstallLog,
  openProviderCliInstallLog,
  PROVIDER_CLI_FAILURE_LOG_MAX_BYTES,
  PROVIDER_CLI_FAILURE_MAX_ENTRIES,
  registerProviderCliInstallQueryClient,
  resetProviderCliInstallStoreForTests,
} from "./provider-cli-install-store";

interface DeferredInstall {
  args: Parameters<typeof sdk.hosts.installProviderCli>[0];
  reject: (error: unknown) => void;
  resolve: (events: ProviderCliInstallEvent[]) => void;
}

const dialogRender = vi.hoisted(() => vi.fn());

vi.mock("@/components/dialogs/ProviderCliInstallLogDialog", () => ({
  ProviderCliInstallLogDialog: (props: unknown) => {
    dialogRender(props);

    return null;
  },
}));

vi.mock("@/components/ui/app-toast", () => ({
  appToast: {
    dismiss: vi.fn(),
    error: vi.fn(),
    loading: vi.fn(),
    message: vi.fn(),
    success: vi.fn(),
    warning: vi.fn(),
  },
}));

vi.mock("@/lib/sdk", () => {
  return {
    sdk: {
      hosts: {
        installProviderCli: vi.fn(),
      },
    },
  };
});

const installHostProviderCliMock = vi.mocked(sdk.hosts.installProviderCli);

const appToastMock = vi.mocked(appToast);

let pendingInstalls: DeferredInstall[] = [];

let queryClient: QueryClient;

function Wrapper({ children }: { children: ReactNode }) {
  return (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
}

function renderRunner() {
  return renderHook(() => useProviderCliInstallRunner(), { wrapper: Wrapper });
}

function issueForProvider(
  provider: "codex" | "claude-code" | "acp-antigravity",
  kind: "install" | "update" = "update",
): ProviderCliActionableIssue {
  const displayName =
    provider === "codex"
      ? "Codex"
      : provider === "claude-code"
        ? "Claude Code"
        : "Antigravity";

  const executableName =
    provider === "codex"
      ? "codex"
      : provider === "claude-code"
        ? "claude"
        : "agy";

  const action = {
    kind,
    label: kind === "install" ? ("Install" as const) : ("Update" as const),
    command: `${executableName} ${kind}`,
  };

  return {
    provider,
    status: {
      displayName,
      executableName,
      executablePath:
        kind === "install" ? null : `/usr/local/bin/${executableName}`,
      installed: kind !== "install",
      installSource: kind === "install" ? "notInstalled" : "npmGlobal",
      currentVersion: kind === "install" ? null : "1.0.0",
      latestVersion: kind === "install" ? null : "1.0.1",
      minimumSupportedVersion: null,
      npmPackageName: null,
      npmGlobalPackageVersion: null,
      installAction: action,
      needsUpdate: kind === "update",
      versionUnsupported: false,
    },
    action,
    title:
      kind === "install"
        ? `${displayName} CLI not installed`
        : `${displayName} update available`,
    description:
      kind === "install"
        ? `Install ${displayName} so Omnyo can start ${displayName} sessions.`
        : "1.0.0 -> 1.0.1",
    fingerprint: `${provider}:${kind}`,
  };
}

function completeInstall(
  install: DeferredInstall,
  event: ProviderCliInstallEvent,
): void {
  install.resolve([event]);
}

function installAt(index: number): DeferredInstall {
  const install = pendingInstalls[index];

  if (install === undefined) {
    throw new Error(`Expected pending install at index ${index}`);
  }

  return install;
}

beforeEach(() => {
  pendingInstalls = [];
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  resetProviderCliInstallStoreForTests();
  registerProviderCliInstallQueryClient(queryClient);
  installHostProviderCliMock.mockImplementation(
    (args) =>
      new Promise<ProviderCliInstallEvent[]>((resolve, reject) => {
        pendingInstalls.push({ args, reject, resolve });
      }),
  );
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("buildProviderCliIssue", () => {
  it("keeps an external update visible when Omnyo cannot apply it", () => {
    const actionable = issueForProvider("claude-code");

    const issue = buildProviderCliIssue({
      provider: "claude-code",
      status: {
        ...actionable.status,
        installSource: "external",
        installAction: null,
      },
    });

    expect(issue).toMatchObject({
      provider: "claude-code",
      action: null,
      title: "Claude Code update available",
    });
  });

  it("describes an update without inventing a target for an unknown channel", () => {
    const actionable = issueForProvider("claude-code");

    const issue = buildProviderCliIssue({
      provider: "claude-code",
      status: {
        ...actionable.status,
        latestVersion: null,
      },
    });

    expect(issue).toMatchObject({
      description: "1.0.0; newer release available",
      title: "Claude Code update available",
    });
  });
});

describe("useProviderCliInstallRunner", () => {
  it("keeps updates non-interrupting by default and exposes pause/busy errors without forcing", async () => {
    const { result } = renderRunner();
    act(() =>
      result.current.startInstall({
        hostId: "host_1",
        issue: issueForProvider("codex"),
      }),
    );
    expect(installAt(0).args.confirmInterruptingThreads).toBe(false);
    act(() =>
      installAt(0).args.onEvent?.({
        type: "progress",
        provider: "codex",
        phase: "installing",
        message: "Updating Codex CLI.",
      }),
    );
    expect(result.current.runningPhase).toBe("installing");
    expect(result.current.runningJobKey).toBe("host_1:codex");
    await act(async () =>
      installAt(0).resolve([
        {
          type: "error",
          provider: "codex",
          message: "Close the terminal, then retry.",
          code: "runtime_update_busy",
        },
      ]),
    );
    expect(result.current.runningJobKey).toBeNull();
    expect(result.current.runningPhase).toBeNull();
    expect(
      result.current.failuresByJobKey.get("host_1:codex")?.logDialogState,
    ).toMatchObject({
      message: "Close the terminal, then retry.",
      code: "runtime_update_busy",
    });
  });

  it("captures 409 threads_running on non-forced update into pendingForceConfirmation without error toast", async () => {
    const { result } = renderRunner();
    const issue = issueForProvider("codex");
    act(() =>
      result.current.startInstall({
        hostId: "host_1",
        issue,
      }),
    );
    expect(installAt(0).args.confirmInterruptingThreads).toBe(false);

    await act(async () =>
      installAt(0).reject(
        new OmnyoHttpError({
          status: 409,
          code: "threads_running",
          message: "2 chats are running on this machine.",
          body: {
            code: "threads_running",
            message: "2 chats are running on this machine.",
            details: { runningThreadCount: 2 },
          },
        }),
      ),
    );

    expect(result.current.pendingForceConfirmation).toEqual({
      hostId: "host_1",
      hostName: null,
      issue,
      runningThreadCount: 2,
    });
    expect(appToastMock.error).not.toHaveBeenCalled();

    act(() => result.current.dismissForceConfirmation());
    expect(result.current.pendingForceConfirmation).toBeNull();
  });

  it("opens a global Force install dialog for missing Antigravity and re-runs with confirmInterruptingThreads", async () => {
    render(<ProviderCliInstallLogDialogHost />);
    const { result } = renderRunner();
    const issue = issueForProvider("acp-antigravity", "install");

    act(() =>
      result.current.startInstall({
        hostId: "host_1",
        issue,
      }),
    );
    expect(installAt(0).args.confirmInterruptingThreads).toBe(false);

    await act(async () =>
      installAt(0).reject(
        new OmnyoHttpError({
          status: 409,
          code: "threads_running",
          message: "1 chat is running on this machine.",
          body: {
            code: "threads_running",
            message: "1 chat is running on this machine.",
            details: { runningThreadCount: 1 },
          },
        }),
      ),
    );

    const dialog = await screen.findByRole("dialog");
    expect(
      within(dialog).getByText("Pause chats to install Antigravity?"),
    ).toBeDefined();
    expect(
      within(dialog).getByText(
        "1 chat is running on this machine. Force installing pauses them, installs Antigravity, and resumes them afterward.",
      ),
    ).toBeDefined();
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Force install" }),
    );

    await waitFor(() =>
      expect(installHostProviderCliMock).toHaveBeenCalledTimes(2),
    );
    expect(installAt(1).args).toMatchObject({
      hostId: "host_1",
      provider: "acp-antigravity",
      actionKind: "install",
      confirmInterruptingThreads: true,
    });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("keeps a busy worker's reason and never offers to interrupt a command", async () => {
    const { result } = renderRunner();
    const message = "Worker activity prevents a provider update: commands 1";
    act(() =>
      result.current.startInstall({
        hostId: "host_1",
        issue: issueForProvider("codex", "install"),
      }),
    );
    await act(async () =>
      installAt(0).reject(
        new OmnyoHttpError({
          status: 502,
          code: "runtime_update_busy",
          message,
          body: { code: "runtime_update_busy", message },
        }),
      ),
    );

    expect(result.current.pendingForceConfirmation).toBeNull();
    expect(result.current.failuresByJobKey.get("host_1:codex")).toMatchObject({
      kind: "command",
      logDialogState: { code: "runtime_update_busy", message },
    });
    expect(installHostProviderCliMock).toHaveBeenCalledTimes(1);
    expect(installAt(0).args.confirmInterruptingThreads).toBe(false);
  });

  it("resolves cached hostName for running chats with no reported count", async () => {
    queryClient.setQueryData(hostsQueryKey(false), [
      makeHost({ id: "host_1", name: "workstation" }),
    ]);
    render(<ProviderCliInstallLogDialogHost />);
    const { result } = renderRunner();
    const issue = issueForProvider("codex");

    act(() =>
      result.current.startInstall({
        hostId: "host_1",
        issue,
      }),
    );

    await act(async () =>
      installAt(0).reject(
        new OmnyoHttpError({
          status: 409,
          code: "threads_running",
          message: "Chats are running on this machine.",
          body: {
            code: "threads_running",
            message: "Chats are running on this machine.",
          },
        }),
      ),
    );

    expect(result.current.pendingForceConfirmation).toEqual({
      hostId: "host_1",
      hostName: "workstation",
      issue,
      runningThreadCount: null,
    });

    const dialog = await screen.findByRole("dialog");
    expect(
      within(dialog).getByText("Pause chats to update Codex?"),
    ).toBeDefined();
    expect(
      within(dialog).getByText(
        "Active work is running on workstation. Force updating pauses running chats, updates Codex, and resumes them afterward.",
      ),
    ).toBeDefined();
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Force update" }),
    );
    await waitFor(() =>
      expect(installHostProviderCliMock).toHaveBeenCalledTimes(2),
    );
    expect(installAt(1).args.confirmInterruptingThreads).toBe(true);
  });

  it("uses native confirm inside NativePresentationProvider for Force install", async () => {
    const confirm = vi.fn().mockResolvedValue({ actionId: "confirm" });

    render(
      <NativePresentationProvider value={{ haptic: vi.fn(), confirm }}>
        <ProviderCliInstallLogDialogHost />
      </NativePresentationProvider>,
    );

    const { result } = renderRunner();
    const issue = issueForProvider("acp-antigravity", "install");

    act(() =>
      result.current.startInstall({
        hostId: "host_1",
        hostName: "workstation",
        issue,
      }),
    );

    await act(async () =>
      installAt(0).reject(
        new OmnyoHttpError({
          status: 409,
          code: "threads_running",
          message: "2 chats are running on this machine.",
          body: {
            code: "threads_running",
            message: "2 chats are running on this machine.",
            details: { runningThreadCount: 2 },
          },
        }),
      ),
    );

    await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
    expect(confirm).toHaveBeenCalledWith({
      title: "Pause chats to install Antigravity?",
      message:
        "2 chats are running on workstation. Force installing pauses them, installs Antigravity, and resumes them afterward.",
      actions: [
        { id: "cancel", label: "Cancel", style: "cancel" },
        { id: "confirm", label: "Force install", style: "destructive" },
      ],
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() =>
      expect(installHostProviderCliMock).toHaveBeenCalledTimes(2),
    );
    expect(installAt(1).args).toMatchObject({
      hostId: "host_1",
      provider: "acp-antigravity",
      actionKind: "install",
      confirmInterruptingThreads: true,
    });
  });

  it("keeps a missing CLI installation idle-safe", () => {
    const { result } = renderRunner();
    const issue = issueForProvider("codex");
    act(() =>
      result.current.startInstall({
        hostId: "host_1",
        issue: {
          ...issue,
          action: { ...issue.action, kind: "install", label: "Install" },
        },
      }),
    );
    expect(installAt(0).args.confirmInterruptingThreads).toBe(false);
  });

  it("queues a second provider CLI setup behind the active one", async () => {
    const invalidateQueries = vi.spyOn(queryClient, "invalidateQueries");
    const { result } = renderRunner();

    act(() => {
      result.current.startInstall({
        hostId: "host_1",
        issue: issueForProvider("codex"),
      });
    });

    expect(installHostProviderCliMock).toHaveBeenCalledTimes(1);
    expect(installHostProviderCliMock).toHaveBeenLastCalledWith(
      expect.objectContaining({
        provider: "codex",
        actionKind: "update",
      }),
    );

    act(() => {
      result.current.startInstall({
        hostId: "host_1",
        issue: issueForProvider("claude-code"),
      });
    });

    expect(installHostProviderCliMock).toHaveBeenCalledTimes(1);
    expect(appToastMock.message).not.toHaveBeenCalled();
    expect(appToastMock.loading).not.toHaveBeenCalled();
    expect(result.current.queuedJobKeys.has("host_1:claude-code")).toBe(true);

    await act(async () => {
      completeInstall(installAt(0), {
        type: "completed",
        provider: "codex",
        success: true,
        exitCode: 0,
        signal: null,
      });
    });

    await waitFor(() => {
      expect(installHostProviderCliMock).toHaveBeenCalledTimes(2);
    });
    expect(installHostProviderCliMock).toHaveBeenLastCalledWith(
      expect.objectContaining({
        provider: "claude-code",
        actionKind: "update",
      }),
    );
    expect(result.current.queuedJobKeys.has("host_1:claude-code")).toBe(false);

    await act(async () => {
      completeInstall(installAt(1), {
        type: "completed",
        provider: "claude-code",
        success: true,
        exitCode: 0,
        signal: null,
      });
    });

    expect(invalidateQueries).toHaveBeenCalledWith({
      queryKey: hostProviderCliStatusQueryKey("host_1"),
    });
    expect(invalidateQueries).toHaveBeenCalledWith({
      queryKey: allSystemExecutionOptionsQueryKeyPrefix(),
      predicate: expect.any(Function),
    });
    expect(appToastMock.success).not.toHaveBeenCalled();
  });

  it("keeps draining the queue after every consumer unmounts", async () => {
    const invalidateQueries = vi.spyOn(queryClient, "invalidateQueries");
    const { result, unmount } = renderRunner();

    act(() => {
      result.current.startInstall({
        hostId: "host_1",
        issue: issueForProvider("codex"),
      });
      result.current.startInstall({
        hostId: "host_1",
        issue: issueForProvider("claude-code"),
      });
    });
    expect(installHostProviderCliMock).toHaveBeenCalledTimes(1);

    unmount();

    await act(async () => {
      completeInstall(installAt(0), {
        type: "completed",
        provider: "codex",
        success: true,
        exitCode: 0,
        signal: null,
      });
    });

    await waitFor(() => {
      expect(installHostProviderCliMock).toHaveBeenCalledTimes(2);
    });
    expect(installHostProviderCliMock).toHaveBeenLastCalledWith(
      expect.objectContaining({ provider: "claude-code" }),
    );
    expect(invalidateQueries).toHaveBeenCalledWith({
      queryKey: hostProviderCliStatusQueryKey("host_1"),
    });

    const remounted = renderRunner();
    expect(remounted.result.current.runningJobKey).toBe("host_1:claude-code");
  });

  it("keeps a failed install and its stderr available for a retry", async () => {
    const { result } = renderRunner();
    const issue = issueForProvider("codex");

    act(() => {
      result.current.startInstall({
        hostId: "host_1",
        issue,
      });
    });

    await act(async () => {
      installAt(0).resolve([
        {
          type: "started",
          provider: "codex",
          command: "codex update",
        },
        {
          type: "output",
          provider: "codex",
          stream: "stderr",
          text: "permission denied\n",
        },
        {
          type: "completed",
          provider: "codex",
          success: false,
          exitCode: 1,
          signal: null,
        },
      ]);
    });

    expect(appToastMock.error).toHaveBeenCalledWith(
      "Codex update failed",
      expect.objectContaining({
        description: "Command exited with code 1",
        action: expect.objectContaining({ label: "View log" }),
      }),
    );
    expect(result.current.failuresByJobKey.get("host_1:codex")).toMatchObject({
      issueFingerprint: issue.fingerprint,
      kind: "command",
      logDialogState: {
        message: "Command exited with code 1",
        log: "$ codex update\npermission denied\n",
      },
    });

    act(() => {
      result.current.startInstall({ hostId: "host_1", issue });
    });
    expect(result.current.failuresByJobKey.has("host_1:codex")).toBe(false);
  });

  it("summarizes a dropped connection but keeps a server rejection's reason", async () => {
    const { result } = renderRunner();
    const codex = issueForProvider("codex");
    const claude = issueForProvider("claude-code");

    act(() => {
      result.current.startInstall({ hostId: "host_1", issue: codex });
      result.current.startInstall({ hostId: "host_1", issue: claude });
    });

    await act(async () => {
      installAt(0).reject(new TypeError("Failed to fetch"));
    });
    await waitFor(() => expect(pendingInstalls).toHaveLength(2));
    await act(async () => {
      installAt(1).reject(
        new OmnyoHttpError({
          status: 409,
          code: "provider_bridge_unavailable",
          message: "Provider bridge unavailable",
          body: null,
        }),
      );
    });

    expect(result.current.failuresByJobKey.get("host_1:codex")).toMatchObject({
      kind: "interrupted",
      logDialogState: { message: "Connection lost during update" },
    });
    expect(
      result.current.failuresByJobKey.get("host_1:claude-code"),
    ).toMatchObject({
      kind: "command",
      logDialogState: { message: "Provider bridge unavailable" },
    });
    expect(appToastMock.error).toHaveBeenCalledWith(
      "Claude Code update failed",
      expect.objectContaining({ description: "Provider bridge unavailable" }),
    );
  });

  it("bounds retained failures by entry count and log bytes", async () => {
    const { result } = renderRunner();
    const issue = issueForProvider("codex");

    for (let index = 0; index <= PROVIDER_CLI_FAILURE_MAX_ENTRIES; index += 1) {
      const hostId = `host_${index}`;
      act(() => {
        result.current.startInstall({ hostId, issue });
      });

      const output =
        index === PROVIDER_CLI_FAILURE_MAX_ENTRIES
          ? `first line\n${"x".repeat(PROVIDER_CLI_FAILURE_LOG_MAX_BYTES * 2)}\nlast line\n`
          : "failed\n";

      await act(async () => {
        installAt(index).resolve([
          {
            type: "started",
            provider: "codex",
            command: "codex update",
          },
          {
            type: "output",
            provider: "codex",
            stream: "stderr",
            text: output,
          },
          {
            type: "completed",
            provider: "codex",
            success: false,
            exitCode: 1,
            signal: null,
          },
        ]);
      });
    }

    expect(result.current.failuresByJobKey.size).toBe(
      PROVIDER_CLI_FAILURE_MAX_ENTRIES,
    );
    expect(result.current.failuresByJobKey.has("host_0:codex")).toBe(false);

    const newestFailure = result.current.failuresByJobKey.get(
      `host_${PROVIDER_CLI_FAILURE_MAX_ENTRIES}:codex`,
    );

    if (newestFailure === undefined) {
      throw new Error("Expected the newest provider failure to be retained");
    }

    expect(newestFailure.logDialogState.log).toContain(
      "provider update output truncated",
    );
    expect(newestFailure.logDialogState.log).toContain("$ codex update");
    expect(newestFailure.logDialogState.log).toContain("last line");
    expect(
      new TextEncoder().encode(newestFailure.logDialogState.log).byteLength,
    ).toBeLessThanOrEqual(PROVIDER_CLI_FAILURE_LOG_MAX_BYTES);
  });
});

it("loads the log dialog on demand and retains it through close and reopen", async () => {
  render(<ProviderCliInstallLogDialogHost />);
  expect(dialogRender).not.toHaveBeenCalled();

  const state = {
    displayName: "Codex",
    title: "Update failed",
    message: "Retry after reconnecting.",
    log: "Connection interrupted",
  };

  act(() => openProviderCliInstallLog(state));
  await waitFor(() =>
    expect(dialogRender).toHaveBeenLastCalledWith(
      expect.objectContaining({ state }),
    ),
  );

  act(() => closeProviderCliInstallLog());
  expect(dialogRender).toHaveBeenLastCalledWith(
    expect.objectContaining({ state: null }),
  );

  act(() => openProviderCliInstallLog(state));
  expect(dialogRender).toHaveBeenLastCalledWith(
    expect.objectContaining({ state }),
  );
});
