import {
  createFakePluginHost,
  makeThreadResponse,
} from "@omnyo/plugin-sdk/testing";
import { expect, it, onTestFinished, vi } from "vitest";
import { makeSystemConfig } from "../../../../apps/app/src/test/fixtures/system-config.js";
import plugin from "../server.js";
import type { Evidence } from "./retention-policy.js";
import { INITIAL_SCAN_DELAY_MS } from "./server.js";

const owner = {
  callerSurface: "app",
  experimental_callerUser: { userId: "local-owner", role: "owner" },
} as const;

const onboarding = { revision: 0, change: { kind: "onboarding" } };

const projectId = "proj_fixture";

const projectName = "Fixture";

const optOut = {
  revision: 1,
  change: {
    kind: "project",
    projectId,
    branches: false,
    folders: false,
    protectedBranches: [],
  },
};

const repo = "/fixture/repo";

const githubRepo = "owner/repo";

const hostId = "host_fixture";

const defaultHead = "a".repeat(40);

const pull = {
  number: 42,
  branch: "topic",
  base: "main",
  head: "b".repeat(40),
  merge: "c".repeat(40),
  mergedAt: "2026-12-01T10:00:00Z",
  live: false,
};

const proof: Evidence = {
  repo: githubRepo,
  defaultBranch: pull.base,
  defaultHead,
  merged: [pull],
  open: [],
  hasOlderMerges: false,
};

const item = {
  projectId,
  projectName,
  repo,
  kind: "branch",
  target: pull.branch,
  head: pull.head,
  base: pull.base,
  estimatedBytes: null,
};

function branch(name: string, head: string) {
  return {
    name,
    head,
    lastActivityAt: Date.parse(pull.mergedAt) - 60_000,
    ahead: 1,
    behind: 1,
    worktrees: [],
    deleteReady: false,
    deleteBase: null,
    reasons: ["Not merged into another retained local branch"],
  };
}

function fixture() {
  const state = { hostId, activeChat: false, skipReason: "" };

  const entry = {
    projectId,
    projectName,
    path: repo,
    error: null,
    repo: {
      path: repo,
      githubRepo,
      base: pull.base,
      branches: [
        branch(pull.base, defaultHead),
        branch(pull.branch, pull.head),
      ],
      worktrees: [],
    },
  };

  const entries = [entry];
  const github = vi.fn(async (): Promise<unknown> => proof);

  const { api, harness } = createFakePluginHost({
    pluginId: "omnyo--storage-retention",
    experimental_hostEntry: true,
    sdk: {
      system: {
        config: async () => makeSystemConfig({ primaryHostId: state.hostId }),
      },
      projects: {
        list: async () => [
          {
            id: projectId,
            name: projectName,
            sources: [{ hostId, path: repo }],
          },
        ],
      },
      environments: { list: async () => [] },
      threads: {
        list: async (input) =>
          state.activeChat && !input?.archived
            ? [
                {
                  ...makeThreadResponse({ id: "thr_fresh" }),
                  environmentHostId: hostId,
                  environmentPath: "/worktrees/fresh",
                  environmentBranchName: "fresh",
                },
              ]
            : [],
      },
      plugins: {
        callRpc: async ({ outputSchema }) => outputSchema.parse(await github()),
      },
    },
    experimental_callHostRpc: ({ method }) => {
      if (method === "inventory")
        return { entries, issues: [], scannedAt: new Date().toISOString() };

      if (method === "cleanIntegrated")
        return state.skipReason
          ? { removed: [], skipped: [{ ...item, reason: state.skipReason }] }
          : { removed: [{ ...item, freedBytes: null }], skipped: [] };

      throw new Error("Unexpected host request");
    },
  });

  plugin(api);
  onTestFinished(() => harness.lifecycle.dispose());
  const rpc = harness.behavior;

  return {
    rpc,
    state,
    github,
    entries,
    inspection: harness.inspection,
    enable: () => rpc.callRpc("setGitRetention", onboarding, owner),
    disableProject: () => rpc.callRpc("setGitRetention", optOut, owner),
    run: () => rpc.runSchedule("scan"),
    review: () => rpc.callRpc("getGitReview", null),
  };
}

it("only lets the owner opt in from the app and rejects stale changes", async () => {
  const f = fixture();

  for (const context of [
    { callerSurface: "app" },
    { ...owner, experimental_callerUser: { userId: "other", role: "admin" } },
    { ...owner, callerSurface: "cli" },
    { ...owner, experimental_caller: { kind: "plugin", pluginId: "other" } },
  ] as const)
    await expect(
      f.rpc.callRpc("setGitRetention", onboarding, context),
    ).rejects.toThrow(/workspace owner/);

  await expect(f.enable()).resolves.toMatchObject({
    revision: 1,
    defaults: { branches: true, folders: true },
  });
  await expect(f.enable()).rejects.toThrow(/settings changed/i);
  await expect(f.rpc.callRpc("getGitRetention", null)).resolves.toMatchObject({
    revision: 1,
    defaults: { branches: true, folders: true },
  });
});

it("only inventories locally by default and when the project opts out", async () => {
  const f = fixture();
  await expect(f.rpc.callRpc("getGitRetention", null)).resolves.toEqual({
    revision: 0,
    defaults: { branches: false, folders: false, protectedBranches: [] },
    projects: [],
  });

  await f.run();
  await f.enable();
  await f.disableProject();
  await f.run();

  expect(f.github).not.toHaveBeenCalled();
  expect(f.inspection.experimental_hostRpcCalls).toMatchObject([
    { method: "inventory" },
    { method: "inventory" },
  ]);
  await expect(f.review()).resolves.toBeNull();
});

it("keeps startup and manual scans read-only even after opt-in", async () => {
  const f = fixture();
  await f.enable();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

  try {
    const initialScan = f.rpc.runService("initial-scan").done;
    await vi.advanceTimersByTimeAsync(INITIAL_SCAN_DELAY_MS);
    await initialScan;
  } finally {
    vi.useRealTimers();
  }

  await f.rpc.callRpc("rescan", null);
  await f.rpc.callRpc("inventory", null);

  expect(f.github).not.toHaveBeenCalled();
  const calls = f.inspection.experimental_hostRpcCalls;
  expect(calls.length).toBeGreaterThanOrEqual(2);
  expect(calls.every((call) => call.method === "inventory")).toBe(true);
});

it("verifies the scheduled scan against GitHub and refreshes chat leases before host cleanup", async () => {
  const f = fixture();
  await f.enable();
  f.github.mockImplementationOnce(async () => {
    f.state.activeChat = true;

    return proof;
  });

  await f.run();

  expect(f.inspection.sdk.callsTo("plugins.callRpc")).toMatchObject([
    [
      {
        pluginId: "workspace-github",
        method: "gitRetentionEvidence",
        input: { repo: githubRepo, projectId },
      },
    ],
  ]);
  expect(f.inspection.experimental_hostRpcCalls).toMatchObject([
    { method: "inventory", hostId, input: { metadata: { chatTargets: [] } } },
    {
      method: "cleanIntegrated",
      hostId,
      input: {
        request: {
          projectId,
          projectName,
          repo,
          githubRepo,
          pull,
          retainedHead: defaultHead,
          folder: null,
          removeBranch: true,
        },
        metadata: {
          hostId,
          projects: [{ id: projectId, repositories: [repo] }],
          chatTargets: expect.arrayContaining([
            "thr_fresh",
            "/worktrees/fresh",
            "fresh",
          ]),
        },
      },
    },
  ]);
  await expect(f.rpc.callRpc("savedScan", null)).resolves.toMatchObject({
    snapshot: { entries: [{ repo: { branches: [{ name: "main" }] } }] },
    lastCleanup: { removed: [{ ...item, freedBytes: null }], skipped: [] },
  });
  await expect(f.review()).resolves.toMatchObject({ items: [], issues: [] });
});

it("reports a host refusal and leaves the branch in the saved scan", async () => {
  const f = fixture();
  await f.enable();
  f.state.skipReason = "The branch is checked out.";

  await f.run();

  await expect(f.review()).resolves.toMatchObject({
    items: [
      {
        projectId,
        repo: githubRepo,
        branch: pull.branch,
        reason: f.state.skipReason,
      },
    ],
    issues: [],
  });
  await expect(f.rpc.callRpc("savedScan", null)).resolves.toMatchObject({
    snapshot: {
      entries: [
        { repo: { branches: [{ name: "main" }, { name: pull.branch }] } },
      ],
    },
    lastCleanup: {
      removed: [],
      skipped: [{ ...item, reason: f.state.skipReason }],
    },
  });
});

it.each(["unavailable evidence", "wrong repository", "changed primary host"])(
  "skips cleanup and reports %s",
  async (reason) => {
    const f = fixture();
    await f.enable();
    f.github.mockImplementationOnce(async () => {
      if (reason === "unavailable evidence") throw new Error("Unavailable");

      if (reason === "wrong repository")
        return { ...proof, repo: "owner/other" };
      f.state.hostId = "host_changed";

      return proof;
    });

    await f.run();

    expect(f.github).toHaveBeenCalledOnce();
    expect(f.inspection.experimental_hostRpcCalls).toMatchObject([
      { method: "inventory" },
    ]);
    await expect(f.review()).resolves.toMatchObject({
      items: [],
      issues: [expect.stringContaining(githubRepo)],
    });
  },
);

it("includes the GitHub reads in the evidence freshness limit", async () => {
  const f = fixture();
  await f.enable();
  const clock = vi.spyOn(Date, "now");
  onTestFinished(() => {
    clock.mockRestore();
  });
  f.github.mockImplementationOnce(async () => {
    clock.mockReturnValue(Date.now() + 60_001);

    return proof;
  });
  await f.run();
  await expect(f.review()).resolves.toMatchObject({
    issues: [expect.stringContaining("too long")],
  });
  expect(f.inspection.experimental_hostRpcCalls).toMatchObject([
    { method: "inventory" },
  ]);
});

it("reports missing GitHub App access without attempting cleanup", async () => {
  const f = fixture();
  await f.enable();
  f.github.mockResolvedValueOnce({ repo: githubRepo, blocked: "app-access" });
  await f.run();
  await expect(f.review()).resolves.toMatchObject({
    items: [],
    issues: [expect.stringContaining("GitHub App")],
  });
  expect(f.inspection.experimental_hostRpcCalls).toMatchObject([
    { method: "inventory" },
  ]);
});

it("distinguishes exclusions from failed checks", async () => {
  const f = fixture();
  await f.enable();
  f.github.mockResolvedValueOnce({ repo: githubRepo, blocked: "excluded" });
  await f.run();
  await expect(f.review()).resolves.toMatchObject({
    skipped: [{ projectId, repo: githubRepo, reason: "excluded" }],
    issues: [],
  });
  expect(f.inspection.experimental_hostRpcCalls).toMatchObject([
    { method: "inventory" },
  ]);
});

it("keeps submodules visible without treating them as standalone cleanup targets", async () => {
  const f = fixture();
  await f.enable();
  Object.assign(f.entries[0].repo, { submodule: true });
  await f.run();
  expect(f.github).not.toHaveBeenCalled();
  await expect(f.review()).resolves.toMatchObject({
    skipped: [{ projectId, repo: githubRepo, reason: "submodule" }],
    issues: [],
  });
  expect(f.inspection.experimental_hostRpcCalls).toMatchObject([
    { method: "inventory" },
  ]);
});

it.each(["duplicate entry", "shared checkout"])(
  "does not verify or remove a repository that belongs to multiple projects (%s)",
  async (conflict) => {
    const f = fixture();
    await f.enable();
    const [entry] = f.entries;

    if (conflict === "shared checkout") Object.assign(entry, { shared: true });
    else f.entries.push({ ...entry, projectId: "proj_other" });

    await f.run();

    expect(f.github).not.toHaveBeenCalled();
    expect(f.inspection.experimental_hostRpcCalls).toMatchObject([
      { method: "inventory" },
    ]);
    await expect(f.review()).resolves.toMatchObject({
      issues: expect.arrayContaining([
        expect.stringContaining("multiple projects"),
      ]),
    });
  },
);

it("discards the pending cleanup when the owner opts out during verification", async () => {
  const f = fixture();
  await f.enable();
  f.github.mockImplementationOnce(async () => {
    await f.disableProject();

    return proof;
  });

  await f.run();

  expect(f.github).toHaveBeenCalledOnce();
  await expect(f.rpc.callRpc("getGitRetention", null)).resolves.toMatchObject({
    revision: 2,
    projects: [{ projectId, branches: false, folders: false }],
  });
  expect(f.inspection.experimental_hostRpcCalls).toMatchObject([
    { method: "inventory" },
  ]);
  await expect(f.review()).resolves.toBeNull();
});
