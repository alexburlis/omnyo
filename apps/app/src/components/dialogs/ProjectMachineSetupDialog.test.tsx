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
import { afterEach, describe, expect, it, vi } from "vitest";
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
      cloneDefaultPath: vi.fn(),
      directory: vi.fn(),
      pathsExist: vi.fn(),
    },
    projects: { sources: { add: vi.fn() } },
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

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("ProjectMachineSetupDialog", () => {
  it("defaults to cloning from the remote into the host's default path", async () => {
    vi.mocked(sdk.hosts.cloneDefaultPath).mockResolvedValue({
      path: DEFAULT_CLONE_PATH,
    });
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
    });
    expect(onComplete).toHaveBeenCalledWith({
      hostId: "host_studio",
      clonePath: DEFAULT_CLONE_PATH,
    });
  });

  it("sends the edited destination as targetPath", async () => {
    vi.mocked(sdk.hosts.cloneDefaultPath).mockResolvedValue({
      path: DEFAULT_CLONE_PATH,
    });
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
    fireEvent.click(screen.getByRole("button", { name: "Clone & continue" }));

    await waitFor(() => expect(sdk.projects.sources.add).toHaveBeenCalled());
    expect(sdk.projects.sources.add).toHaveBeenCalledWith({
      projectId: "proj_test",
      type: "clone",
      hostId: "host_studio",
      targetPath: "/Users/me/elsewhere/omnyo",
    });
  });

  it("reports a background error after closing", async () => {
    vi.mocked(sdk.hosts.cloneDefaultPath).mockResolvedValue({
      path: DEFAULT_CLONE_PATH,
    });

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
    vi.mocked(sdk.hosts.cloneDefaultPath).mockResolvedValue({
      path: DEFAULT_CLONE_PATH,
    });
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

  it("submits an existing browsed folder as a local_path source", async () => {
    vi.mocked(sdk.hosts.cloneDefaultPath).mockResolvedValue({
      path: DEFAULT_CLONE_PATH,
    });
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
    const { onComplete } = renderDialog(gitTarget);

    fireEvent.click(screen.getByText("Use an existing folder on Mac Studio"));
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
