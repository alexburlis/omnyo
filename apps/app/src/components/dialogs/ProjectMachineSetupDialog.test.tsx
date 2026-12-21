// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type { ProjectSource } from "@omnyo/domain";
import { OmnyoHttpError } from "@omnyo/sdk/browser";
import { TooltipProvider } from "@omnyo/shared-ui/tooltip";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { appToast } from "@/components/ui/app-toast";
import { sdk } from "@/lib/sdk";
import {
  ProjectMachineSetupDialog,
  type ProjectMachineSetupDialogTarget,
} from "./ProjectMachineSetupDialog";

vi.mock("@/components/ui/app-toast", () => ({
  appToast: { success: vi.fn(), error: vi.fn() },
}));

vi.mock("@/lib/sdk", () => ({
  sdk: {
    hosts: {
      directory: vi.fn(),
      pathsExist: vi.fn(),
    },
    projects: {
      sources: {
        add: vi.fn(),
        inspectCheckout: vi.fn(),
        adoptCheckout: vi.fn(),
      },
    },
  },
}));

const DEFAULT_CLONE_PATH = "/Users/me/omnyo/checkouts/omnyo";

const gitTarget: ProjectMachineSetupDialogTarget = {
  projectId: "proj_test",
  projectName: "Omnyo",
  gitRemoteUrl: "git@github.com:example/omnyo.git",
  hostId: "host_studio",
  hostName: "Mac Studio",
};

const createdSource: ProjectSource = {
  id: "src_new",
  projectId: "proj_test",
  type: "local_path",
  hostId: "host_studio",
  path: DEFAULT_CLONE_PATH,
  isDefault: false,
  createdAt: 0,
  updatedAt: 0,
};

function renderDialog(target: ProjectMachineSetupDialogTarget) {
  const onComplete = vi.fn();
  const onOpenChange = vi.fn();
  render(
    <TooltipProvider>
      <QueryClientProvider
        client={
          new QueryClient({ defaultOptions: { queries: { retry: false } } })
        }
      >
        <ProjectMachineSetupDialog
          target={target}
          onOpenChange={onOpenChange}
          onComplete={onComplete}
        />
      </QueryClientProvider>
    </TooltipProvider>,
  );

  return { onComplete, onOpenChange };
}

const adopt = {
  state: "adopt" as const,
  hostId: gitTarget.hostId,
  path: DEFAULT_CLONE_PATH,
  branch: "feature",
  commit: "abc1234",
  decisionId: "approved",
  staged: 0,
  unstaged: 0,
  untracked: 0,
};

beforeEach(() => {
  vi.mocked(sdk.projects.sources.inspectCheckout).mockImplementation(
    async ({ hostId, targetPath }) => ({
      state: "can-clone" as const,
      hostId,
      path: targetPath ?? DEFAULT_CLONE_PATH,
      decisionId: "empty",
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("ProjectMachineSetupDialog", () => {
  it("defaults to cloning from the remote into the host's default path", async () => {
    vi.mocked(sdk.projects.sources.add).mockReturnValueOnce(
      new Promise(() => {}),
    );
    const { onComplete } = renderDialog(gitTarget);

    expect(screen.getByText("Set up Omnyo on Mac Studio")).toBeTruthy();
    expect(screen.getByText(gitTarget.gitRemoteUrl!)).toBeTruthy();
    expect(
      screen.getByText("Use an existing folder on Mac Studio"),
    ).toBeTruthy();
    expect(await screen.findByText(DEFAULT_CLONE_PATH)).toBeTruthy();

    fireEvent.submit(
      screen.getByRole("button", { name: "Clone & continue" }).closest("form")!,
    );

    await waitFor(() => expect(onComplete).toHaveBeenCalledTimes(1));
    expect(sdk.projects.sources.add).toHaveBeenCalledWith({
      projectId: "proj_test",
      type: "clone",
      hostId: "host_studio",
      targetPath: DEFAULT_CLONE_PATH,
      decisionId: "empty",
    });
    expect(onComplete).toHaveBeenCalledWith({
      hostId: "host_studio",
      clonePath: DEFAULT_CLONE_PATH,
    });
  });

  it("sends the edited destination as targetPath", async () => {
    vi.mocked(sdk.projects.sources.add).mockResolvedValue(createdSource);
    renderDialog(gitTarget);
    await screen.findByText(DEFAULT_CLONE_PATH);

    fireEvent.click(screen.getByRole("button", { name: "change" }));
    fireEvent.change(screen.getByLabelText("Clone destination"), {
      target: { value: "/Users/me/elsewhere/omnyo" },
    });
    fireEvent.keyDown(screen.getByLabelText("Clone destination"), {
      key: "Enter",
    });
    expect(sdk.projects.sources.inspectCheckout).toHaveBeenCalledTimes(2);
    expect(sdk.projects.sources.add).not.toHaveBeenCalled();
    fireEvent.click(
      await screen.findByRole("button", { name: "Clone & continue" }),
    );

    await waitFor(() => expect(sdk.projects.sources.add).toHaveBeenCalled());
    expect(sdk.projects.sources.add).toHaveBeenCalledWith({
      projectId: "proj_test",
      type: "clone",
      hostId: "host_studio",
      targetPath: "/Users/me/elsewhere/omnyo",
      decisionId: "empty",
    });
  });

  it("reports a background error after closing", async () => {
    const gitStderr =
      "git clone failed: fatal: could not read Username for 'https://github.com'";

    vi.mocked(sdk.projects.sources.add).mockRejectedValue(
      new OmnyoHttpError({
        status: 502,
        code: "git_command_failed",
        message: gitStderr,
        body: { code: "git_command_failed", message: gitStderr },
      }),
    );
    renderDialog(gitTarget);
    await screen.findByText(DEFAULT_CLONE_PATH);

    fireEvent.click(screen.getByRole("button", { name: "Clone & continue" }));

    await waitFor(() =>
      expect(appToast.error).toHaveBeenCalledWith(
        expect.stringContaining("Mac Studio"),
        { description: gitStderr },
      ),
    );
  });

  it("suggests another path or the folder option when the target is not empty", async () => {
    vi.mocked(sdk.projects.sources.add).mockRejectedValue(
      new OmnyoHttpError({
        status: 409,
        code: "target_not_empty",
        message: "Target directory is not empty",
        body: {
          code: "target_not_empty",
          message: "Target directory is not empty",
        },
      }),
    );
    renderDialog(gitTarget);
    await screen.findByText(DEFAULT_CLONE_PATH);

    fireEvent.click(screen.getByRole("button", { name: "Clone & continue" }));

    await waitFor(() =>
      expect(appToast.error).toHaveBeenCalledWith(expect.any(String), {
        description: expect.stringContaining("existing folder"),
      }),
    );
  });

  it("only submits a browsed non-Git folder as a local_path source", async () => {
    vi.mocked(sdk.hosts.directory).mockResolvedValue({
      directory: "/Users/me/code/omnyo",
      parent: "/Users/me/code",
      entries: [],
    });
    vi.mocked(sdk.hosts.pathsExist).mockResolvedValue({
      existence: { "/Users/me/code/omnyo": true },
    });
    vi.mocked(sdk.projects.sources.add).mockResolvedValue({
      ...createdSource,
      path: "/Users/me/code/omnyo",
    });
    const { onComplete } = renderDialog({ ...gitTarget, gitRemoteUrl: null });
    expect(sdk.projects.sources.inspectCheckout).not.toHaveBeenCalled();
    await screen.findByText("This folder is empty.");

    const submit = await screen.findByRole("button", {
      name: "Use folder & continue",
    });

    await waitFor(() => expect(submit.hasAttribute("disabled")).toBe(false));

    fireEvent.click(submit);

    await waitFor(() => expect(onComplete).toHaveBeenCalledTimes(1));
    expect(sdk.projects.sources.add).toHaveBeenCalledWith({
      projectId: "proj_test",
      type: "local_path",
      hostId: "host_studio",
      path: "/Users/me/code/omnyo",
    });
  });

  it.each([
    { staged: 0, untracked: 0, label: "Use existing checkout", dirty: false },
    { staged: 1, untracked: 3, label: "Use with local changes", dirty: true },
  ])(
    "requires explicit $label for a matching checkout",
    async ({ staged, untracked, label, dirty }) => {
      vi.mocked(sdk.projects.sources.inspectCheckout).mockResolvedValueOnce({
        ...adopt,
        staged,
        untracked,
      });
      vi.mocked(sdk.projects.sources.adoptCheckout).mockResolvedValueOnce(
        createdSource,
      );
      const { onComplete } = renderDialog(gitTarget);
      const button = await screen.findByRole("button", { name: label });
      expect(screen.getByText(/feature.*abc1234/)).toBeTruthy();

      if (dirty) expect(screen.getByText(/1 staged.*3 untracked/)).toBeTruthy();
      expect(screen.queryByRole("button", { name: /Clone/ })).toBeNull();
      expect(sdk.projects.sources.adoptCheckout).not.toHaveBeenCalled();
      fireEvent.click(button);
      await waitFor(() =>
        expect(onComplete).toHaveBeenCalledWith({
          hostId: gitTarget.hostId,
          source: createdSource,
        }),
      );
      expect(sdk.projects.sources.adoptCheckout).toHaveBeenCalledWith({
        projectId: gitTarget.projectId,
        hostId: gitTarget.hostId,
        targetPath: DEFAULT_CLONE_PATH,
        decisionId: "approved",
        allowChanges: dirty,
      });
      expect(sdk.projects.sources.add).not.toHaveBeenCalled();
    },
  );

  it("does not submit or revive a stale default during a destination edit", async () => {
    let finish!: (value: typeof adopt) => void;
    vi.mocked(sdk.projects.sources.inspectCheckout).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    renderDialog(gitTarget);
    const change = await screen.findByRole("button", { name: "change" });
    fireEvent.submit(change.closest("form")!);
    expect(sdk.projects.sources.add).not.toHaveBeenCalled();
    fireEvent.click(change);
    const input = screen.getByLabelText("Clone destination");
    fireEvent.change(input, { target: { value: "/work" } });
    fireEvent.change(input, { target: { value: "/work/new" } });
    expect(sdk.projects.sources.inspectCheckout).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(input, { key: "Enter" });
    await screen.findByText("/work/new");
    finish(adopt);
    fireEvent.click(
      await screen.findByRole("button", { name: "Clone & continue" }),
    );
    await waitFor(() =>
      expect(sdk.projects.sources.add).toHaveBeenCalledWith(
        expect.objectContaining({
          targetPath: "/work/new",
          decisionId: "empty",
        }),
      ),
    );
    expect(sdk.projects.sources.adoptCheckout).not.toHaveBeenCalled();
  });

  it("keeps browsing available on lookup failure and blocks unverified Git folders", async () => {
    vi.mocked(sdk.projects.sources.inspectCheckout)
      .mockRejectedValueOnce(new Error("Cannot inspect the default"))
      .mockResolvedValueOnce({
        hostId: gitTarget.hostId,
        path: "/work/partial",
        state: "blocked",
        reason: "incomplete",
        message: "Missing index",
      });
    vi.mocked(sdk.hosts.directory).mockResolvedValue({
      directory: "/work/partial",
      parent: "/work",
      entries: [],
    });
    renderDialog(gitTarget);
    await screen.findByText(/Cannot inspect the default/);
    fireEvent.click(screen.getByText("Use an existing folder on Mac Studio"));
    await screen.findByText("Missing index");
    expect(
      screen.queryByRole("button", {
        name: /Clone|Use folder|Use existing checkout/,
      }),
    ).toBeNull();
    expect(sdk.projects.sources.add).not.toHaveBeenCalled();
  });

  it("uses the registered path only after checking it and confirming the choice", async () => {
    const registered = "/work/registered";
    vi.mocked(sdk.projects.sources.inspectCheckout)
      .mockResolvedValueOnce({
        state: "conflict",
        hostId: gitTarget.hostId,
        path: DEFAULT_CLONE_PATH,
        registeredPath: registered,
        reason: "source",
        message: "Another checkout is registered.",
      })
      .mockResolvedValueOnce({
        state: "registered",
        hostId: gitTarget.hostId,
        path: registered,
        decisionId: "existing",
      });
    vi.mocked(sdk.projects.sources.adoptCheckout).mockResolvedValueOnce({
      ...createdSource,
      path: registered,
    });
    const { onComplete } = renderDialog(gitTarget);
    fireEvent.click(
      await screen.findByRole("button", { name: /Check registered checkout/ }),
    );

    const button = await screen.findByRole("button", {
      name: "Use registered checkout",
    });

    expect(sdk.projects.sources.add).not.toHaveBeenCalled();
    expect(onComplete).not.toHaveBeenCalled();
    fireEvent.click(button);
    await waitFor(() =>
      expect(onComplete).toHaveBeenCalledWith(
        expect.objectContaining({
          source: expect.objectContaining({ path: registered }),
        }),
      ),
    );
  });

  it("requires a fresh check and explicit consent after a stale decision", async () => {
    vi.mocked(sdk.projects.sources.inspectCheckout)
      .mockResolvedValueOnce(adopt)
      .mockResolvedValueOnce({ ...adopt, decisionId: "changed", unstaged: 2 });
    vi.mocked(sdk.projects.sources.adoptCheckout).mockRejectedValueOnce(
      new Error("Checkout changed."),
    );
    const { onComplete } = renderDialog(gitTarget);

    const button = await screen.findByRole("button", {
      name: "Use existing checkout",
    });

    fireEvent.click(button);
    fireEvent.click(button);
    await screen.findByText("Checkout changed.");
    expect(onComplete).not.toHaveBeenCalled();
    expect(
      screen.queryByRole("button", { name: "Use existing checkout" }),
    ).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Recheck" }));
    await screen.findByRole("button", { name: "Use with local changes" });
    expect(sdk.projects.sources.adoptCheckout).toHaveBeenCalledTimes(1);
  });

  it.each(["offline", "busy", "blocked"] as const)(
    "never clones while the decision is %s",
    async (state) => {
      vi.mocked(sdk.projects.sources.inspectCheckout).mockResolvedValueOnce({
        hostId: gitTarget.hostId,
        path: DEFAULT_CLONE_PATH,
        state,
        message: "Check again later.",
        reason: "unknown",
      });
      const { onComplete } = renderDialog(gitTarget);
      await screen.findByText("Check again later.");
      fireEvent.submit(
        screen.getByRole("button", { name: "Recheck" }).closest("form")!,
      );
      expect(sdk.projects.sources.add).not.toHaveBeenCalled();
      expect(onComplete).not.toHaveBeenCalled();
      expect(sdk.projects.sources.inspectCheckout).toHaveBeenCalledTimes(1);
    },
  );

  it("offers only the folder option for a project without a git remote", () => {
    vi.mocked(sdk.hosts.directory).mockResolvedValue({
      directory: "/Users/me",
      parent: null,
      entries: [],
    });
    renderDialog({ ...gitTarget, gitRemoteUrl: null });

    expect(screen.queryByText("Clone from the project remote")).toBeNull();
    expect(screen.queryByRole("radio")).toBeNull();
    expect(
      screen.getByRole("button", { name: "Use folder & continue" }),
    ).toBeTruthy();
  });
});
