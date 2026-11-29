import { describe, expect, it, vi } from "vitest";
import type { ThreadPullRequest, WorkspaceStatus } from "@omnyo/domain";
import {
  setupCommandOutputTestEnvironment,
  getHelpOutput,
  runCliCase,
  runCommand,
  stubServerApi,
  type CommandRegistrar,
} from "../helpers/command-output-harness.js";
import * as fixtures from "../helpers/command-output-fixtures.js";
import { registerEnvironmentCommands } from "../../commands/environment.js";

describe("omnyo environment command output", () => {
  setupCommandOutputTestEnvironment();

  const register: CommandRegistrar = (program) =>
    registerEnvironmentCommands(program, () => "http://server");

  const runEnv = (args: string[], api?: Record<string, unknown>) =>
    runCliCase({ args: ["environment", ...args], register, api });

  const remoteHost = fixtures.makeHost({
    id: "host-remote",
    name: "builder",
    lastSeenAt: 1,
    updatedAt: 1,
  });

  const baseProvider = {
    displayName: "Provider",
    description: "Prepare a workspace for this thread.",
    icon: "Folder",
    pluginId: "plugin",
    acceptsEmptyInputs: true,
    inputs: null,
    requires: {
      projectCheckout: false,
      gitCheckout: false,
      gitRemote: false,
      projectless: false,
    },
  };

  const workspaceStatus: WorkspaceStatus = {
    workingTree: {
      state: "dirty_uncommitted",
      hasUncommittedChanges: true,
      files: [
        {
          path: "src/environment.ts",
          status: "M",
          insertions: 3,
          deletions: 1,
        },
      ],
      insertions: 3,
      deletions: 1,
      lineStatsComplete: true,
      fileCount: 1,
    },
    checkout: {
      kind: "branch",
      branchName: "omnyo/environment-cli",
      headSha: "abc123",
    },
    branch: {
      currentBranch: "omnyo/environment-cli",
      defaultBranch: "main",
    },
    mergeBase: {
      mergeBaseBranch: "main",
      baseRef: "def456",
      aheadCount: 2,
      behindCount: 0,
      squashMergeCheckComplete: true,
      hasCommittedUnmergedChanges: true,
      commits: [],
      files: [],
      insertions: 0,
      deletions: 0,
      lineStatsComplete: true,
      fileCount: 0,
    },
  };

  const pullRequest: ThreadPullRequest = {
    number: 701,
    title: "Environment inspection parity",
    state: "open",
    url: "https://github.com/example/omnyo/pull/701",
    baseRefName: "main",
    headRefName: "omnyo/environment-cli",
    updatedAt: "2026-07-14T12:00:00.000Z",
    autoMerge: false,
    inMergeQueue: false,
    checks: {
      state: "passing",
      totalCount: 2,
      passedCount: 2,
      failedCount: 0,
      pendingCount: 0,
    },
    review: { state: "review_required", reviewRequestCount: 1 },
    mergeability: {
      state: "mergeable",
      mergeStateStatus: "CLEAN",
      mergeable: "MERGEABLE",
    },
    attention: "ready_to_merge",
  };

  it("does not list a squash-merge command in help", async () => {
    const help = await getHelpOutput(["environment"], register);

    expect(help).not.toContain("squash-merge");
  });

  it("omnyo environment providers lists selectable ids and required inputs", async () => {
    const { lines } = await runEnv(["providers"], {
      "v1.system.environment-providers.$get": {
        providers: [
          {
            ...baseProvider,
            id: "git-worktree",
            displayName: "Worktree",
            pluginId: "environment-git-worktree",
            acceptsEmptyInputs: false,
            machineAvailability: {},
            availability: { status: "available" },
            requires: {
              ...baseProvider.requires,
              projectCheckout: true,
              gitCheckout: true,
            },
            inputs: {
              type: "object",
              properties: { branch: { type: "object" } },
              required: ["branch"],
            },
          },
          {
            ...baseProvider,
            id: "modal-sandbox",
            displayName: "Modal sandbox",
            pluginId: "environment-modal-sandbox",
            machineAvailability: {},
            availability: {
              status: "setup-required",
              message: "Add Modal credentials",
            },
            requires: { ...baseProvider.requires, gitRemote: true },
          },
        ],
      },
    });

    expect(lines()).toEqual([
      "git-worktree  Worktree  projectCheckout, gitCheckout  takes --environment-inputs",
      "modal-sandbox  Modal sandbox  gitRemote",
    ]);
  });

  it("omnyo environment providers requests eligibility for a project and machine", async () => {
    const { spies } = await runEnv(
      ["providers", "--project", "proj-1", "--machine", "builder", "--json"],
      {
        "v1.hosts.$get": [remoteHost],
        "v1.system.environment-providers.$get": { providers: [] },
      },
    );

    expect(spies["v1.system.environment-providers.$get"]).toHaveBeenCalledWith({
      query: { projectId: "proj-1", hostId: "host-remote" },
    });
  });

  it("omnyo environment providers prints each provider's availability on the chosen machine", async () => {
    const { lines } = await runEnv(
      ["providers", "--project", "proj-1", "--machine", "builder"],
      {
        "v1.hosts.$get": [remoteHost],
        "v1.system.environment-providers.$get": {
          providers: [
            {
              ...baseProvider,
              id: "ready",
              availability: { status: "available" },
              machineAvailability: { "host-remote": { status: "available" } },
            },
            {
              ...baseProvider,
              id: "blocked",
              availability: { status: "unavailable", message: "No reflinks" },
              machineAvailability: {
                "host-remote": {
                  status: "unavailable",
                  message: "No reflinks",
                },
              },
            },
            {
              ...baseProvider,
              id: "pending",
              availability: null,
              machineAvailability: { "host-remote": null },
            },
          ],
        },
      },
    );

    expect(lines()).toEqual([
      "ready  Provider  -  availability: available",
      "blocked  Provider  -  availability: unavailable (No reflinks)",
      "pending  Provider  -  availability: unknown",
    ]);
  });

  it("omnyo environment list names the provider that produced each row", async () => {
    const { lines } = await runEnv(["list"], {
      "v1.environments.$get": [
        fixtures.makeEnvironment({
          id: "env-worktree",
          projectId: "proj-1",
          hostId: "host-local",
          environmentProviderId: "git-worktree",
          path: "/tmp/worktrees/env-worktree",
        }),
        fixtures.makeEnvironment({
          id: "env-checkout",
          projectId: "proj-1",
          hostId: "host-local",
          environmentProviderId: null,
        }),
      ],
    });

    expect(lines()).toEqual([
      "env-worktree  ready  git-worktree  /tmp/worktrees/env-worktree",
      "env-checkout  ready  -  /tmp/environment",
    ]);
  });

  it.each(["--limit", "--offset"])(
    "omnyo environment list names invalid %s as a non-negative integer",
    async (flag) => {
      const list = vi.fn(async () => []);
      stubServerApi({ "v1.environments.$get": list });

      await expect(
        runCommand(["environment", "list", flag, "nope"], register),
      ).rejects.toThrow("process.exit:1");

      expect(vi.mocked(console.error).mock.calls.flat()).toContain(
        `Error: ${flag} must be a non-negative integer.`,
      );
      expect(list).not.toHaveBeenCalled();
    },
  );

  it("omnyo environment delete reports requested cleanup and its lifecycle", async () => {
    const { lines } = await runEnv(["delete", "env-delete"], {
      "v1.environments.:id.$delete": { ok: true as const },
      "v1.environments.:id.$get": fixtures.makeEnvironment({
        id: "env-delete",
        projectId: "project-delete",
        hostId: "host-delete",
        lifecycle: {
          phase: "teardown",
          retireAt: null,
          teardown: { status: "running", attempt: 1 },
        },
      }),
    });

    expect(lines()).toEqual([
      "Cleanup requested for environment env-delete.",
      "Lifecycle: teardown",
    ]);
  });

  it("omnyo environment status inspects an arbitrary environment id", async () => {
    const { lines, spies } = await runEnv(
      ["status", "env-status-only", "--merge-base-branch", "main"],
      {
        "v1.environments.:id.status.$get": {
          outcome: "available",
          workspace: workspaceStatus,
        },
      },
    );

    expect(spies["v1.environments.:id.status.$get"]).toHaveBeenCalledWith({
      param: { id: "env-status-only" },
      query: { mergeBaseBranch: "main" },
    });
    expect(lines()).toEqual(
      expect.arrayContaining([
        "State: dirty_uncommitted",
        "Branch: omnyo/environment-cli",
        "Changed files: 1",
        "Merge base: main",
        "Ahead: 2",
      ]),
    );
  });

  it("qualifies status counts when squash detection is incomplete", async () => {
    const workspace = structuredClone(workspaceStatus);

    if (!workspace.mergeBase) throw new Error("Missing comparison fixture");
    workspace.mergeBase.squashMergeCheckComplete = false;

    const { lines } = await runEnv(["status", "env-incomplete"], {
      "v1.environments.:id.status.$get": { outcome: "available", workspace },
    });

    expect(lines()).toEqual(
      expect.arrayContaining([
        "Ahead: 2",
        "Squash-merge check incomplete; counts may include already-merged commits.",
      ]),
    );
  });

  it("omnyo environment status --json preserves the canonical response", async () => {
    const response = { outcome: "available", workspace: workspaceStatus };

    const { json } = await runEnv(["status", "env-status-json", "--json"], {
      "v1.environments.:id.status.$get": response,
    });

    expect(json()).toEqual(response);
  });

  it("does not print incomplete line totals for untracked files", async () => {
    const { lines } = await runEnv(["status", "env-untracked"], {
      "v1.environments.:id.status.$get": {
        outcome: "available",
        workspace: {
          ...workspaceStatus,
          workingTree: {
            ...workspaceStatus.workingTree,
            lineStatsComplete: false,
          },
        },
      },
    });

    const printed = lines();
    expect(printed).toContain("Line stats: unavailable for untracked files");
    expect(printed.some((line) => line.startsWith("Insertions:"))).toBe(false);
    expect(printed.some((line) => line.startsWith("Deletions:"))).toBe(false);
  });

  it("omnyo environment status explains non-git environments", async () => {
    const { lines } = await runEnv(["status", "env-non-git"], {
      "v1.environments.:id.status.$get": {
        outcome: "not_applicable",
        reason: "non_git_environment",
        message: "Workspace status is not available for non-git environments",
      },
    });

    expect(lines()).toContain(
      "Status unavailable: Workspace status is not available for non-git environments",
    );
  });

  it("omnyo environment pull-request show reports absence and presence", async () => {
    const get = vi
      .fn()
      .mockResolvedValueOnce({ outcome: "absent" })
      .mockResolvedValueOnce({ outcome: "available", pullRequest });

    stubServerApi({ "v1.environments.:id.pull-request.$get": get });

    await runCommand(
      ["environment", "pull-request", "show", "env-pr-none"],
      register,
    );
    expect(vi.mocked(console.log).mock.calls.flat()).toContain(
      "No pull request found",
    );

    vi.mocked(console.log).mockClear();
    await runCommand(
      ["environment", "pull-request", "show", "env-pr-present"],
      register,
    );

    expect(get).toHaveBeenNthCalledWith(1, { param: { id: "env-pr-none" } });
    expect(get).toHaveBeenNthCalledWith(2, {
      param: { id: "env-pr-present" },
    });
    expect(
      vi.mocked(console.log).mock.calls.map((args) => args.join(" ")),
    ).toEqual(
      expect.arrayContaining([
        "Pull request: #701 open - Environment inspection parity",
        "Branch: omnyo/environment-cli -> main",
        "Checks: passing (2 passed, 0 failed, 0 pending, 2 total)",
        "Auto-merge: off",
        "Merge queue: not queued",
      ]),
    );
  });

  it("omnyo environment pull-request show --json preserves the outcome", async () => {
    const { json } = await runEnv(
      ["pull-request", "show", "env-pr-json", "--json"],
      { "v1.environments.:id.pull-request.$get": { outcome: "absent" } },
    );

    expect(json()).toEqual({ outcome: "absent" });
  });

  it("omnyo environment pull-request show reports a failed lookup", async () => {
    const { payloads } = await runEnv(["pull-request", "show", "env-pr-down"], {
      "v1.environments.:id.pull-request.$get": {
        outcome: "unavailable",
        message: "gh pr view failed: authentication required",
      },
    });

    expect(payloads()).toEqual([
      "Pull request lookup unavailable: gh pr view failed: authentication required",
    ]);
  });

  it("omnyo environment branches returns local and remote results", async () => {
    const { lines, spies } = await runEnv(
      ["branches", "env-branches-direct", "--query", "main", "--limit", "20"],
      {
        "v1.environments.:id.diff.branches.$get": {
          branches: ["main", "release"],
          branchesTruncated: false,
          remoteBranches: ["origin/main"],
          remoteBranchesTruncated: true,
          selectedBranch: null,
        },
      },
    );

    expect(
      spies["v1.environments.:id.diff.branches.$get"],
    ).toHaveBeenCalledWith({
      param: { id: "env-branches-direct" },
      query: { query: "main", limit: "20" },
    });
    expect(lines()).toEqual([
      "Local branches:",
      "  main",
      "  release",
      "Remote branches:",
      "  origin/main",
      "  (truncated)",
    ]);
  });

  it("omnyo environment paths targets the environment and path kinds", async () => {
    const { lines, spies } = await runEnv(
      [
        "paths",
        "env-paths-direct",
        "--query",
        "cli",
        "--directories",
        "--limit",
        "5",
      ],
      {
        "v1.environments.:id.paths.$get": {
          paths: [
            {
              kind: "directory",
              path: "apps/cli",
              name: "cli",
              score: 1,
              positions: [5],
            },
          ],
          truncated: true,
        },
      },
    );

    expect(spies["v1.environments.:id.paths.$get"]).toHaveBeenCalledWith({
      param: { id: "env-paths-direct" },
      query: {
        query: "cli",
        limit: "5",
        includeFiles: "false",
        includeDirectories: "true",
      },
    });
    expect(lines()).toEqual(["directory\tapps/cli", "(results truncated)"]);
  });

  it("omnyo environment diff prints summary, full diff, and truncation", async () => {
    const { lines, spies } = await runEnv(
      [
        "diff",
        "env-diff-direct",
        "--target",
        "all",
        "--merge-base-branch",
        "main",
      ],
      {
        "v1.environments.:id.diff.$get": {
          outcome: "available",
          diff: {
            files: "M\tapps/cli/src/commands/environment.ts\n",
            shortstat: "1 file changed, 3 insertions(+)",
            diff: "diff --git a/environment.ts b/environment.ts",
            truncated: true,
            mergeBaseRef: "abc123",
          },
        },
      },
    );

    expect(spies["v1.environments.:id.diff.$get"]).toHaveBeenCalledWith({
      param: { id: "env-diff-direct" },
      query: { target: "all", mergeBaseBranch: "main" },
    });
    expect(lines()).toEqual([
      "M\tapps/cli/src/commands/environment.ts",
      "1 file changed, 3 insertions(+)",
      "diff --git a/environment.ts b/environment.ts",
      "(diff truncated)",
    ]);
  });

  it("omnyo environment diff-files --json preserves binary and initial patch metadata", async () => {
    const response = {
      outcome: "available",
      files: [
        {
          path: "assets/logo.png",
          previousPath: null,
          changeKind: "modified",
          additions: 0,
          deletions: 0,
          binary: true,
          origin: "tracked",
          loadMode: "on_demand",
        },
      ],
      shortstat: "1 file changed",
      mergeBaseRef: null,
      truncated: false,
      initialPatches: [
        {
          path: "assets/logo.png",
          patch: "Binary files differ",
          truncated: true,
        },
      ],
    };

    const { json, spies } = await runEnv(
      [
        "diff-files",
        "env-diff-files-direct",
        "--target",
        "uncommitted",
        "--json",
      ],
      { "v1.environments.:id.diff.files.$get": response },
    );

    expect(spies["v1.environments.:id.diff.files.$get"]).toHaveBeenCalledWith({
      param: { id: "env-diff-files-direct" },
      query: { target: "uncommitted" },
    });
    expect(json()).toEqual(response);
  });

  it("omnyo environment diff-files reports a truncated file list", async () => {
    const { lines } = await runEnv(
      ["diff-files", "env-diff-files-truncated", "--target", "uncommitted"],
      {
        "v1.environments.:id.diff.files.$get": {
          outcome: "available",
          files: [
            {
              path: "one.txt",
              previousPath: null,
              changeKind: "added",
              additions: 1,
              deletions: 0,
              binary: false,
              origin: "untracked",
              loadMode: "auto",
            },
          ],
          shortstat: "1 file changed, 1 insertion(+)",
          mergeBaseRef: null,
          initialPatches: [],
          truncated: true,
        },
      },
    );

    expect(lines()).toEqual([
      "added\t+1 -0\tuntracked\tauto\tone.txt",
      "1 file changed, 1 insertion(+)",
      "(additional changed files omitted)",
    ]);
  });

  it("omnyo environment diff-file distinguishes text and binary content", async () => {
    const get = vi
      .fn()
      .mockResolvedValueOnce({
        path: "README.md",
        content: "hello\n",
        contentEncoding: "utf8",
        mimeType: "text/markdown",
        sizeBytes: 6,
      })
      .mockResolvedValueOnce({
        path: "assets/logo.png",
        content: "iVBORw0KGgo=",
        contentEncoding: "base64",
        mimeType: "image/png",
        sizeBytes: 8,
      });

    stubServerApi({ "v1.environments.:id.diff.file.$get": get });

    await runCommand(
      [
        "environment",
        "diff-file",
        "env-text-file",
        "--target",
        "uncommitted",
        "--path",
        "README.md",
        "--side",
        "new",
      ],
      register,
    );
    expect(
      vi.mocked(console.log).mock.calls.map((args) => args.join(" ")),
    ).toEqual(["hello\n"]);

    vi.mocked(console.log).mockClear();
    await runCommand(
      [
        "environment",
        "diff-file",
        "env-binary-file",
        "--target",
        "commit",
        "--sha",
        "abc123",
        "--path",
        "assets/logo.png",
        "--side",
        "old",
      ],
      register,
    );

    expect(get).toHaveBeenNthCalledWith(1, {
      param: { id: "env-text-file" },
      query: { target: "uncommitted", path: "README.md", side: "new" },
    });
    expect(get).toHaveBeenNthCalledWith(2, {
      param: { id: "env-binary-file" },
      query: {
        target: "commit",
        sha: "abc123",
        path: "assets/logo.png",
        side: "old",
      },
    });
    expect(
      vi.mocked(console.log).mock.calls.map((args) => args.join(" ")),
    ).toEqual([
      "Binary file: assets/logo.png",
      "Encoding: base64",
      "Size: 8 bytes",
      "MIME type: image/png",
      "iVBORw0KGgo=",
    ]);
  });

  it("omnyo environment diff-patch preserves patch paths and truncation", async () => {
    const { lines, spies } = await runEnv(
      [
        "diff-patch",
        "env-patch-direct",
        "--target",
        "branch_committed",
        "--merge-base-branch",
        "main",
        "--path",
        "src/a.ts",
        "--path",
        "src/b.ts",
      ],
      {
        "v1.environments.:id.diff.patch.$post": {
          outcome: "available",
          patches: [
            {
              path: "src/a.ts",
              patch: "@@ -1 +1 @@\n-old\n+new",
              truncated: false,
            },
            { path: "src/b.ts", patch: "@@ -1 +1 @@", truncated: true },
          ],
        },
      },
    );

    expect(spies["v1.environments.:id.diff.patch.$post"]).toHaveBeenCalledWith({
      param: { id: "env-patch-direct" },
      json: {
        target: { type: "branch_committed", mergeBaseBranch: "main" },
        paths: ["src/a.ts", "src/b.ts"],
      },
    });
    expect(lines()).toEqual([
      "File: src/a.ts",
      "@@ -1 +1 @@\n-old\n+new",
      "File: src/b.ts",
      "@@ -1 +1 @@",
      "(patch truncated)",
    ]);
  });

  it("omnyo environment diff explains non-git results", async () => {
    const { lines } = await runEnv(
      ["diff", "env-diff-non-git", "--target", "uncommitted"],
      {
        "v1.environments.:id.diff.$get": {
          outcome: "not_applicable",
          reason: "non_git_environment",
          message: "Workspace diff is not available for non-git environments",
        },
      },
    );

    expect(lines()).toContain(
      "Diff unavailable: Workspace diff is not available for non-git environments",
    );
  });

  it("rejects incompatible diff flags before calling the server", async () => {
    const get = vi.fn();
    stubServerApi({ "v1.environments.:id.diff.$get": get });

    await expect(
      runCommand(
        [
          "environment",
          "diff",
          "env-invalid-target",
          "--target",
          "commit",
          "--merge-base-branch",
          "main",
        ],
        register,
      ),
    ).rejects.toThrow("process.exit:1");

    expect(get).not.toHaveBeenCalled();
    expect(vi.mocked(console.error).mock.calls.flat()).toContain(
      "Error: --sha is required when --target commit is used.",
    );
  });

  it("preserves nonzero behavior for environment inspection errors", async () => {
    stubServerApi({
      "v1.environments.:id.diff.file.$get": vi.fn(async () => {
        throw new Error("workspace is unavailable");
      }),
    });

    await expect(
      runCommand(
        [
          "environment",
          "diff-file",
          "env-read-error",
          "--target",
          "uncommitted",
          "--path",
          "README.md",
          "--side",
          "new",
        ],
        register,
      ),
    ).rejects.toThrow("process.exit:1");

    expect(vi.mocked(console.error).mock.calls.flat()).toContain(
      "Error: workspace is unavailable",
    );
  });

  it("omnyo environment commit prefixes failures with environment context", async () => {
    stubServerApi({
      "v1.environments.:id.actions.$post": vi.fn(async () => {
        throw new Error("HTTP 500: boom");
      }),
    });

    await expect(
      runCommand(["environment", "commit", "env-1"], register),
    ).rejects.toThrow("process.exit:1");

    expect(vi.mocked(console.error).mock.calls.flat()).toContain(
      "Error: Failed to commit in environment env-1: HTTP 500: boom",
    );
  });

  it("omnyo environment commit posts the action without a thread id", async () => {
    const { spies } = await runEnv(["commit", "env-commit-1"], {
      "v1.environments.:id.actions.$post": {
        ok: true,
        action: "commit",
        message: "Created commit abc123",
        commitSha: "abc123",
        commitSubject: "omnyo: automated commit",
      },
    });

    expect(spies["v1.environments.:id.actions.$post"]).toHaveBeenCalledWith({
      param: { id: "env-commit-1" },
      json: { action: "commit" },
    });
  });

  it("omnyo environment update sets the merge base branch", async () => {
    const { lines, spies } = await runEnv(
      ["update", "env-update-1", "--merge-base-branch", "release"],
      {
        "v1.environments.:id.$patch": fixtures.makeEnvironment({
          id: "env-update-1",
          projectId: "proj-1",
          hostId: "host-1",
          mergeBaseBranch: "release",
          createdAt: 1,
          updatedAt: 2,
        }),
      },
    );

    expect(spies["v1.environments.:id.$patch"]).toHaveBeenCalledWith({
      param: { id: "env-update-1" },
      json: { mergeBaseBranch: "release" },
    });
    expect(lines()).toContain("Environment env-update-1 updated");
    expect(lines()).toContain("Merge base branch: release");
  });

  it("omnyo environment update clears the merge base branch", async () => {
    const { lines, spies } = await runEnv(
      ["update", "env-update-2", "--clear-merge-base-branch"],
      {
        "v1.environments.:id.$patch": fixtures.makeEnvironment({
          id: "env-update-2",
          projectId: "proj-1",
          hostId: "host-1",
          mergeBaseBranch: null,
          createdAt: 1,
          updatedAt: 2,
        }),
      },
    );

    expect(spies["v1.environments.:id.$patch"]).toHaveBeenCalledWith({
      param: { id: "env-update-2" },
      json: { mergeBaseBranch: null },
    });
    expect(lines()).toContain("Merge base branch cleared");
  });

  it("omnyo environment update renames the environment", async () => {
    const { lines, spies } = await runEnv(
      ["update", "env-update-name", "--name", "Review workspace"],
      {
        "v1.environments.:id.$patch": fixtures.makeEnvironment({
          id: "env-update-name",
          projectId: "proj-1",
          hostId: "host-1",
          name: "Review workspace",
          createdAt: 1,
          updatedAt: 2,
        }),
      },
    );

    expect(spies["v1.environments.:id.$patch"]).toHaveBeenCalledWith({
      param: { id: "env-update-name" },
      json: { name: "Review workspace" },
    });
    expect(lines()).toContain("Environment env-update-name updated");
    expect(lines()).toContain("Name: Review workspace");
  });

  it("omnyo environment update clears the environment name", async () => {
    const { lines, spies } = await runEnv(
      ["update", "env-clear-name", "--clear-name"],
      {
        "v1.environments.:id.$patch": fixtures.makeEnvironment({
          id: "env-clear-name",
          projectId: "proj-1",
          hostId: "host-1",
          name: null,
          createdAt: 1,
          updatedAt: 2,
        }),
      },
    );

    expect(spies["v1.environments.:id.$patch"]).toHaveBeenCalledWith({
      param: { id: "env-clear-name" },
      json: { name: null },
    });
    expect(lines()).toContain("Name cleared");
  });

  it("omnyo environment update sets name and merge base together", async () => {
    const { lines, spies } = await runEnv(
      [
        "update",
        "env-update-combined",
        "--name",
        "Review workspace",
        "--merge-base-branch",
        "release",
      ],
      {
        "v1.environments.:id.$patch": fixtures.makeEnvironment({
          id: "env-update-combined",
          projectId: "proj-1",
          hostId: "host-1",
          name: "Review workspace",
          mergeBaseBranch: "release",
          createdAt: 1,
          updatedAt: 2,
        }),
      },
    );

    expect(spies["v1.environments.:id.$patch"]).toHaveBeenCalledWith({
      param: { id: "env-update-combined" },
      json: { mergeBaseBranch: "release", name: "Review workspace" },
    });
    expect(lines()).toContain("Merge base branch: release");
    expect(lines()).toContain("Name: Review workspace");
  });

  it("omnyo environment update rejects name and clear-name together", async () => {
    const patch = vi.fn();
    stubServerApi({ "v1.environments.:id.$patch": patch });

    await expect(
      runCommand(
        [
          "environment",
          "update",
          "env-update-name-conflict",
          "--name",
          "Review workspace",
          "--clear-name",
        ],
        register,
      ),
    ).rejects.toThrow("process.exit:1");

    expect(vi.mocked(console.error)).toHaveBeenCalledWith(
      expect.stringContaining("Cannot combine --name with --clear-name."),
    );
    expect(patch).not.toHaveBeenCalled();
  });

  it("omnyo environment update rejects an empty name", async () => {
    const patch = vi.fn();
    stubServerApi({ "v1.environments.:id.$patch": patch });

    await expect(
      runCommand(
        ["environment", "update", "env-update-empty-name", "--name", ""],
        register,
      ),
    ).rejects.toThrow("process.exit:1");

    expect(vi.mocked(console.error)).toHaveBeenCalledWith(
      expect.stringContaining("Environment name cannot be empty."),
    );
    expect(patch).not.toHaveBeenCalled();
  });

  it("omnyo environment update --json prints the updated environment", async () => {
    const environment = fixtures.makeEnvironment({
      id: "env-json-update",
      projectId: "proj-1",
      hostId: "host-1",
      mergeBaseBranch: "release",
      createdAt: 1,
      updatedAt: 2,
    });

    const { json } = await runEnv(
      ["update", "env-json-update", "--merge-base-branch", "release", "--json"],
      { "v1.environments.:id.$patch": environment },
    );

    expect(json()).toEqual(environment);
  });
});
