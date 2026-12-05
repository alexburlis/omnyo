// @vitest-environment jsdom

import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import type { Environment, Host, Thread } from "@omnyo/domain";
import type { EnvironmentDisplayHostContext } from "@omnyo/domain/core-ui";
import type {
  SystemEnvironmentProvider,
  SystemMachineProvider,
} from "@omnyo/server-contract";
import { systemEnvironmentProvidersQueryKey } from "@/hooks/queries/environment-provider-queries";
import {
  hostsQueryKey,
  systemMachineProvidersQueryKey,
} from "@/hooks/queries/query-keys";
import { TooltipProvider } from "@omnyo/shared-ui/tooltip";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ComponentProps, ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { focusWithKeyboard } from "@/test/keyboard-focus";
import {
  makeEnvironment,
  makeHost,
  makeThread as makeThreadFixture,
} from "@omnyo/test-helpers/domain-fixtures";
import {
  makeWorkspaceMergeBase,
  makeWorkspaceStatus,
} from "@omnyo/test-helpers";
import {
  EnvironmentProvisioningFailureRow,
  EnvironmentRow,
  formatBranchComparison,
  GitStatusRow,
  ThreadMetadataCard,
  ThreadMetadataContent,
} from "./ThreadMetadataContent";

import {
  baseProps,
  STORY_DIRTY_WORKING_TREE,
  STORY_AHEAD_COMMITS,
  STORY_COMMITTED_MERGE_BASE,
} from "./ThreadMetadataContent.fixtures";
import {
  buildThreadGit,
  ThreadGitProvider,
} from "@/views/thread-detail/ThreadGitContext";
import { makeSidebarBootstrapResponse } from "@/test/fixtures/projects";
import { makePluginRegistrationSet } from "@/test/fixtures/plugins";
import {
  resetPluginSlotStoreForTest,
  setPluginSlotRegistrations,
} from "@/lib/plugin-slots";
import {
  sidebarNavigationQueryKey,
  threadListQueryKey,
} from "@/hooks/queries/query-keys";

const localHost = { locality: "local", identity: null } as const;

const connectedLocalHost: EnvironmentDisplayHostContext = {
  locality: "local",
  identity: { name: "Michael-M4", connected: true },
};

function withQueryClient(
  children: ReactNode,
  registeredProviders?: readonly SystemEnvironmentProvider[],
  machines?: {
    hosts: readonly Host[];
    providers: readonly SystemMachineProvider[];
  },
): ReactNode {
  const queryClient = new QueryClient();
  queryClient.setQueryData(hostsQueryKey(), machines?.hosts ?? []);
  queryClient.setQueryData(
    systemMachineProvidersQueryKey(),
    machines?.providers ?? [],
  );

  if (registeredProviders !== undefined) {
    queryClient.setQueryData(
      systemEnvironmentProvidersQueryKey({}),
      registeredProviders,
    );
  }

  return (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
}

const worktreeProvider: SystemEnvironmentProvider = {
  machineProviderId: null,
  id: "git-worktree",
  displayName: "Worktree",
  description: "Prepare a workspace for this thread.",
  icon: "GitBranch",
  logoUrl: null,
  pluginId: "environment-git-worktree",
  acceptsEmptyInputs: true,
  machineAvailability: {},
  availability: null,
  requires: {
    projectCheckout: true,
    gitCheckout: true,
    gitRemote: false,
    projectless: false,
  },
  inputs: null,
};

const modalProvider: SystemEnvironmentProvider = {
  machineProviderId: null,
  id: "modal-sandbox",
  displayName: "Modal sandbox",
  description: "Prepare a workspace for this thread.",
  icon: "Cloud",
  logoUrl: null,
  pluginId: "environment-modal-sandbox",
  acceptsEmptyInputs: true,
  machineAvailability: {},
  availability: null,
  requires: {
    projectCheckout: false,
    gitCheckout: false,
    gitRemote: true,
    projectless: false,
  },
  inputs: null,
};

const personalProvider: SystemEnvironmentProvider = {
  machineProviderId: null,
  id: "personal-workspace",
  displayName: "Personal workspace",
  description: "Prepare a workspace for this thread.",
  icon: "Folder",
  logoUrl: null,
  pluginId: "environment-personal-workspace",
  acceptsEmptyInputs: true,
  machineAvailability: {},
  availability: null,
  requires: {
    projectCheckout: false,
    gitCheckout: false,
    gitRemote: false,
    projectless: true,
  },
  inputs: null,
};

function makeThread(overrides: Partial<Thread> = {}): Thread {
  return makeThreadFixture({
    title: null,
    titleFallback: null,
    lastReadAt: null,
    latestAttentionAt: 0,
    updatedAt: 0,
    ...overrides,
  });
}

function renderEnvironmentRow(
  environment: Environment,
  registeredProviders?: readonly SystemEnvironmentProvider[],
  environmentDisplayHost: EnvironmentDisplayHostContext = localHost,
  machines?: {
    hosts: readonly Host[];
    providers: readonly SystemMachineProvider[];
  },
): string {
  return renderToStaticMarkup(
    withQueryClient(
      <TooltipProvider>
        <MemoryRouter>
          <EnvironmentRow
            thread={makeThread({ environmentId: environment.id })}
            environment={environment}
            environmentDisplayHost={environmentDisplayHost}
          />
        </MemoryRouter>
      </TooltipProvider>,
      registeredProviders,
      machines,
    ),
  );
}

afterEach(() => {
  cleanup();
  resetPluginSlotStoreForTest();
  vi.useRealTimers();
});

describe("ThreadMetadataCard", () => {
  it("leaves scrollbar visibility to the system", () => {
    const { container } = render(
      <ThreadMetadataCard>
        <div>Thread information</div>
      </ThreadMetadataCard>,
    );

    const scrollArea = container.querySelector("dl");

    if (!(scrollArea instanceof HTMLElement)) {
      throw new Error("missing info scroll area");
    }

    expect(scrollArea.classList).not.toContain("transient-scrollbar");
    expect(scrollArea.hasAttribute("data-scrollbar-scrolling")).toBe(false);

    fireEvent.scroll(scrollArea);
    expect(scrollArea.hasAttribute("data-scrollbar-scrolling")).toBe(false);
  });
});

describe("EnvironmentRow", () => {
  it("shows an unregistered provider id as not installed", () => {
    const markup = renderEnvironmentRow(
      makeEnvironment({ environmentProviderId: "retired-cloud" }),
      [],
      connectedLocalHost,
    );

    expect(markup).toContain("retired-cloud (not installed)");
  });

  it("shows the provider icon and host name without provider kind text", () => {
    const environment = makeEnvironment({ hostId: "host_modal" });

    const markup = renderEnvironmentRow(
      environment,
      [],
      {
        locality: "remote",
        identity: { name: "Modal sandbox abc123", connected: true },
      },
      {
        hosts: [
          makeHost({
            id: "host_modal",
            name: "Modal sandbox abc123",
            type: "ephemeral",
            machineProviderId: "modal-sandbox",
          }),
        ],
        providers: [
          {
            id: "modal-sandbox",
            displayName: "Modal machine",
            description: "Run a machine for development.",
            icon: "Cloud",
            logoUrl: null,
            pluginId: "environment-modal-sandbox",
            inputs: null,
            acceptsEmptyInputs: true,
            supportsSuspend: true,
          },
        ],
      },
    );

    expect(markup).toContain("Modal sandbox abc123");
    expect(markup).toContain('data-icon="Cloud"');
    expect(markup).not.toContain("Modal machine");
  });

  it("marks a removed machine and hides execution on a retained environment", () => {
    const markup = renderEnvironmentRow(
      makeEnvironment({ status: "ready", hostLifecycle: "removed" }),
      [],
      {
        locality: "remote",
        identity: { name: "Old laptop", connected: false },
      },
    );

    expect(markup).toContain("Unavailable — machine removed");
    expect(markup).toContain("Old laptop");
    expect(markup).not.toContain("(offline)");
    expect(markup).not.toContain('aria-label="New thread in environment"');
  });

  it("explains the create-thread action in a tooltip", async () => {
    render(
      withQueryClient(
        <TooltipProvider delayDuration={0}>
          <MemoryRouter>
            <EnvironmentRow
              thread={makeThread()}
              environment={makeEnvironment()}
              environmentDisplayHost={localHost}
            />
          </MemoryRouter>
        </TooltipProvider>,
      ),
    );

    focusWithKeyboard(
      screen.getByRole("button", {
        name: "New thread in environment",
      }),
    );

    expect((await screen.findByRole("tooltip")).textContent).toBe(
      "New thread in environment",
    );
  });

  it("hides the create-thread action while an environment is provisioning", () => {
    const markup = renderEnvironmentRow(
      makeEnvironment({
        status: "provisioning",
        path: null,
      }),
    );

    expect(markup).not.toContain('aria-label="New thread in environment"');
  });

  it("hides the create-thread action before an environment has a path", () => {
    const markup = renderEnvironmentRow(
      makeEnvironment({
        path: null,
      }),
    );

    expect(markup).not.toContain('aria-label="New thread in environment"');
  });

  it("offers the create-thread action on a project's own checkout", () => {
    const markup = renderEnvironmentRow(
      makeEnvironment({ environmentProviderId: null }),
    );

    expect(markup).toContain('aria-label="New thread in environment"');
  });

  it("shows a custom provider label with its machine", () => {
    const markup = renderEnvironmentRow(
      makeEnvironment({ environmentProviderId: "modal-sandbox" }),
      [modalProvider],
      connectedLocalHost,
    );

    expect(markup).toContain("Modal sandbox");
    expect(markup).toContain("Michael-M4");
  });

  it("shows a personal environment with the project folder icon and machine", () => {
    const markup = renderEnvironmentRow(
      makeEnvironment({
        environmentProviderId: "personal-workspace",
      }),
      [personalProvider],
      connectedLocalHost,
    );

    expect(markup).toContain(">Personal workspace<");
    expect(markup).toContain("Michael-M4");
    expect(markup).toContain('data-icon="Folder"');
  });

  it("shows the provider and machine without the custom environment name", () => {
    const markup = renderEnvironmentRow(
      makeEnvironment({ name: "Design system polish" }),
      [worktreeProvider],
      connectedLocalHost,
    );

    expect(markup).not.toContain("Design system polish");
    expect(markup).toContain("Michael-M4");
    expect(markup).toContain("Worktree");
  });

  it("shows no provider id while the registered provider list is still loading", () => {
    const markup = renderEnvironmentRow(
      makeEnvironment({ environmentProviderId: "modal-sandbox" }),
    );

    expect(markup).not.toContain("modal-sandbox");
  });
});

describe("EnvironmentProvisioningFailureRow", () => {
  it("shows a short provisioning status without the failure detail", () => {
    const markup = renderToStaticMarkup(
      <EnvironmentProvisioningFailureRow failed />,
    );

    expect(markup).toContain("Environment");
    expect(markup).toContain("Not created");
    expect(markup).toContain("provisioning failed");
  });
});

describe("GitStatusRow", () => {
  it("qualifies counts when squash detection is incomplete", () => {
    const markup = renderToStaticMarkup(
      <TooltipProvider>
        <GitStatusRow
          thread={makeThread()}
          environment={null}
          workspaceStatus={makeWorkspaceStatus({
            mergeBase: makeWorkspaceMergeBase({
              aheadCount: 3,
              squashMergeCheckComplete: false,
            }),
          })}
          workspaceStatusError={null}
        />
      </TooltipProvider>,
    );

    expect(markup).toContain("3 ahead of main");
    expect(markup).toContain(
      'aria-label="Squash-merge check incomplete; counts may include already-merged commits."',
    );
    expect(markup).not.toContain(">Squash-merge check incomplete");
  });

  it("shows no live git status for an archived attached checkout", () => {
    const markup = renderToStaticMarkup(
      <GitStatusRow
        thread={makeThread({ archivedAt: 10, environmentId: "env_checkout" })}
        environment={makeEnvironment({
          id: "env_checkout",
          environmentProviderId: "project-checkout",
          managed: false,
        })}
        workspaceStatus={undefined}
        workspaceStatusError={new Error("should not have queried")}
      />,
    );

    expect(markup).toBe("");
  });

  it("compares the branch with the merge base the daemon reported", () => {
    const render = (
      mergeBase: ReturnType<typeof makeWorkspaceMergeBase> | null,
    ) =>
      renderToStaticMarkup(
        <GitStatusRow
          thread={makeThread()}
          environment={null}
          workspaceStatus={makeWorkspaceStatus({ mergeBase })}
          workspaceStatusError={null}
        />,
      );

    expect(
      render(
        makeWorkspaceMergeBase({ mergeBaseBranch: "release", aheadCount: 2 }),
      ),
    ).toContain("2 ahead of release");
    expect(render(null)).toBe("");
  });

  it("keeps the last known comparison when a refresh fails and flags it as stale", () => {
    const render = (workspaceStatusError: Error | null) =>
      renderToStaticMarkup(
        <TooltipProvider>
          <GitStatusRow
            thread={makeThread()}
            environment={null}
            workspaceStatus={makeWorkspaceStatus({
              mergeBase: makeWorkspaceMergeBase({
                mergeBaseBranch: "main",
                aheadCount: 3,
              }),
            })}
            workspaceStatusError={workspaceStatusError}
          />
        </TooltipProvider>,
      );

    const stale = render(new Error("relay hit a temporary problem"));
    expect(stale).toContain("3 ahead of main");
    expect(stale).toContain(
      "Couldn&#x27;t refresh: Workspace status unavailable. Showing the last known status.",
    );
    expect(render(null)).not.toContain("Couldn&#x27;t refresh");
  });

  it("shows the failure when no status has loaded", () => {
    const markup = renderToStaticMarkup(
      <GitStatusRow
        thread={makeThread()}
        environment={null}
        workspaceStatus={undefined}
        workspaceStatusError={new Error("relay hit a temporary problem")}
      />,
    );

    expect(markup).toContain("Workspace status unavailable");
  });

  it("phrases the branch comparison against its merge base", () => {
    const compare = (aheadCount: number, behindCount: number) =>
      formatBranchComparison({ aheadCount, behindCount, baseBranch: "main" });

    expect(compare(0, 0)).toBe("Even with main");
    expect(compare(6, 0)).toBe("6 ahead of main");
    expect(compare(0, 3)).toBe("3 behind main");
    expect(compare(4, 2)).toBe("4 ahead, 2 behind main");
  });
});

describe("ThreadMetadataContent inspector", () => {
  function renderInspector(
    commit: (() => void) | null = null,
    overrides: Partial<ComponentProps<typeof ThreadMetadataContent>> = {},
  ) {
    const openDiffPanel = vi.fn();

    const status =
      overrides.workspaceStatus ??
      makeWorkspaceStatus({
        workingTree: {
          ...STORY_DIRTY_WORKING_TREE,
          state: "dirty_and_committed_unmerged",
        },
        mergeBase: {
          ...STORY_COMMITTED_MERGE_BASE,
          commits: STORY_AHEAD_COMMITS,
        },
      });

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, staleTime: Infinity } },
    });

    queryClient.setQueryData(
      sidebarNavigationQueryKey(),
      makeSidebarBootstrapResponse(),
    );
    queryClient.setQueryData(
      threadListQueryKey({
        projectId: baseProps.thread.projectId,
        sourceThreadId: baseProps.thread.id,
        originKind: "fork",
        archived: false,
      }),
      [],
    );

    const git = buildThreadGit({
      phase: "ready",
      workspaceStatus: status,
      pullRequest: null,
      pullRequestHandlers: {
        isPending: false,
        mergeMethod: "squash",
        onMarkReady: () => {},
        onMerge: () => {},
        onConvertToDraft: () => {},
      },
      onCommit: commit,
      onOpenChangedFile: () => {},
      onOpenDiffPanel: openDiffPanel,
    });

    render(
      <QueryClientProvider client={queryClient}>
        <TooltipProvider>
          <MemoryRouter>
            <ThreadGitProvider value={{ git, mergeBase: null }}>
              <ThreadMetadataContent
                {...baseProps}
                environment={null}
                workspaceStatus={status}
                canAssignToParent={false}
                {...overrides}
              />
            </ThreadGitProvider>
          </MemoryRouter>
        </TooltipProvider>
      </QueryClientProvider>,
    );

    return { openDiffPanel };
  }

  it("leads with Changes, invokes the existing Git actions, and omits absent Schedule", () => {
    const commit = vi.fn();
    const { openDiffPanel } = renderInspector(commit);
    const changes = screen.getByTestId("thread-info-changes");
    expect(changes.parentElement?.firstElementChild).toBe(changes);
    expect(
      within(changes).getByRole("heading", { name: /Uncommitted files.*3/ }),
    ).toBeTruthy();

    const headings = within(changes)
      .getAllByRole("heading")
      .map((heading) => heading.textContent);

    expect(headings).toEqual([
      "Changes",
      "Uncommitted files3",
      `Commits${STORY_AHEAD_COMMITS.length}`,
    ]);
    fireEvent.click(
      within(changes).getByRole("button", { name: "View changes" }),
    );
    fireEvent.click(
      within(changes).getByRole("button", { name: "Ask chat to commit" }),
    );
    expect(openDiffPanel).toHaveBeenCalledOnce();
    expect(commit).toHaveBeenCalledOnce();
    expect(screen.queryByRole("heading", { name: "Schedule" })).toBeNull();
    expect(
      screen.getByRole("heading", { name: "Details" }).className,
    ).toContain("text-[12px]");
  });

  it("merges Changes and Uncommitted files into a single heading when there are no ahead commits", () => {
    const workspaceStatus = makeWorkspaceStatus({
      workingTree: {
        ...STORY_DIRTY_WORKING_TREE,
        state: "dirty_uncommitted",
      },
      mergeBase: makeWorkspaceMergeBase({
        aheadCount: 0,
        behindCount: 0,
        hasCommittedUnmergedChanges: false,
        commits: [],
        fileCount: 0,
        files: [],
        insertions: 0,
        deletions: 0,
      }),
    });

    renderInspector(null, { workspaceStatus });
    const changes = screen.getByTestId("thread-info-changes");

    const headings = within(changes)
      .getAllByRole("heading")
      .map((heading) => heading.textContent);

    expect(headings).toEqual(["Changes"]);
    expect(
      within(changes).getByRole("heading", { name: "Changes" }).parentElement
        ?.textContent,
    ).toBe(`Changes${STORY_DIRTY_WORKING_TREE.fileCount}`);
    expect(
      within(changes).queryByRole("heading", { name: /Uncommitted files/ }),
    ).toBeNull();
  });

  it("shows the contributed Schedule after Changes and respects unavailable commit authority", () => {
    setPluginSlotRegistrations(
      "automations",
      makePluginRegistrationSet({
        threadInfoSections: [
          {
            id: "schedule",
            component: ({ threadId, projectId }) =>
              threadId === baseProps.thread.id &&
              projectId === baseProps.thread.projectId ? (
                <section aria-label="Schedule">
                  <h3>Schedule</h3>
                  <p>Every weekday</p>
                </section>
              ) : null,
          },
        ],
      }),
    );
    renderInspector();
    const changes = screen.getByTestId("thread-info-changes");
    const schedule = screen.getByRole("region", { name: "Schedule" });
    expect(changes.nextElementSibling).toBe(
      schedule.closest("[data-omnyo-plugin-root]"),
    );
    expect(
      schedule.closest("[data-omnyo-plugin-root]")?.nextElementSibling,
    ).toBe(screen.getByRole("region", { name: "Details" }));
    expect(
      screen.queryByRole("button", { name: "Ask chat to commit" }),
    ).toBeNull();
    expect(screen.getByRole("button", { name: "View changes" })).toBeTruthy();
  });
  it("renders a schedule-only Info contribution without empty Changes or Details headings", () => {
    setPluginSlotRegistrations(
      "automations",
      makePluginRegistrationSet({
        threadInfoSections: [
          {
            id: "schedule",
            component: () => (
              <section aria-label="Schedule">
                <h3>Schedule</h3>
                <p>Every weekday</p>
              </section>
            ),
          },
        ],
      }),
    );
    renderInspector(null, {
      environment: null,
      workspaceStatus: undefined,
      selectedMergeBaseBranch: undefined,
      canAssignToParent: false,
      canTakeOverThread: false,
      thread: {
        ...baseProps.thread,
        parentThreadId: null,
        environmentId: null,
        archivedAt: null,
      },
    });
    expect(screen.getByRole("heading", { name: "Schedule" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Details" })).toBeNull();
    expect(screen.queryByTestId("thread-info-changes")).toBeNull();
    expect(screen.queryByText("No thread details available.")).toBeNull();
  });
  it("renders no section heading or placeholder when a sparse thread's contribution returns null", () => {
    setPluginSlotRegistrations(
      "automations",
      makePluginRegistrationSet({
        threadInfoSections: [{ id: "schedule", component: () => null }],
      }),
    );
    renderInspector(null, {
      environment: null,
      workspaceStatus: undefined,
      selectedMergeBaseBranch: undefined,
      canAssignToParent: false,
      canTakeOverThread: false,
      thread: {
        ...baseProps.thread,
        parentThreadId: null,
        environmentId: null,
        archivedAt: null,
      },
    });
    expect(screen.queryByRole("heading")).toBeNull();
    expect(screen.queryByText("No thread details available.")).toBeNull();
  });
});
