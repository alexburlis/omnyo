import { expect, it, onTestFinished } from "vitest";
import { discoveryContract } from "../host-contract";
import plugin from "../server";
import { createFakePluginHost } from "../testing/plugin-host";

const caller = {
  experimental_caller: { kind: "plugin", pluginId: "omnyo--storage-retention" },
} as const;

const method = "gitRetentionEvidence";

const request = { repo: "acme/widgets", projectId: "widgets" };

const head = "a".repeat(40);

const merge = "b".repeat(40);

const mergedAt = "2026-10-10T00:00:00Z";

const defaultHead = "c".repeat(40);

async function fixture(connectedRepos?: string[]) {
  const merged = {
    branch: "done",
    base: "main",
    number: 42,
    head,
    mergedAt,
    headRepository: { nameWithOwner: "Acme/Widgets" },
    mergeCommit: { oid: merge },
    headRef: null,
  };

  const live = {
    name: "live",
    target: { oid: head },
    branchProtectionRule: null,
  };

  const repository = {
    nameWithOwner: "Acme/Widgets",
    defaultBranchRef: { name: "main", target: { oid: defaultHead } },
    open: {
      nodes: [{ number: 55, branch: "working", base: "other", updatedAt: mergedAt }],
      pageInfo: { hasNextPage: false },
    },
    merged: {
      nodes: [
        merged,
        { ...merged, number: 43, headRepository: { nameWithOwner: "fork/widgets" } },
        { ...merged, number: 44, headRepository: null },
        { ...merged, number: 45, headRef: live, branch: "live" },
        { ...merged, number: 46, branch: "live", headRef: { ...live, target: { oid: merge } } },
        {
          ...merged,
          number: 47,
          branch: "live",
          headRef: { ...live, branchProtectionRule: { id: "rule" } },
        },
        { ...merged, number: 48, mergeCommit: null },
        { ...merged, number: 49, headRef: live },
      ],
      pageInfo: { hasNextPage: true },
    },
  };

  const state = {
    refs: [
      { name: "main", commit: { sha: defaultHead }, protected: true },
      { name: "live", commit: { sha: head }, protected: false },
    ],
    offline: false,
    environmentOnly: false,
    afterReadOffline: false,
    errors: new Array<string>(),
  };

  const queries: string[][] = [];

  const { api, harness } = createFakePluginHost({
    settings: { extraRepos: "acme/extra" },
    sdk: {
      projects: {
        list: async (input) =>
          input?.includePersonal
            ? [
                {
                  id: "widgets",
                  name: "Widgets",
                  sources: state.environmentOnly
                    ? []
                    : [{ type: "local_path", hostId: "primary", path: "/work" }],
                },
              ]
            : [],
      },
      environments: {
        list: async () =>
          state.environmentOnly
            ? [{ projectId: "widgets", status: "ready", isGitRepo: true, path: "/work/widgets" }]
            : [],
      },
      hosts: { list: async () => [] },
      system: { config: async () => ({ primaryHostId: "primary" }) },
      plugins: { getSettings: async () => ({ ok: true, schema: {}, values: {} }) },
    },
    experimental_callHostRpc: async (call) => {
      if (call.method === "discover") {
        if (state.offline || call.hostId !== "primary") throw new Error("offline");
        const { roots } = discoveryContract.discover.input.parse(call.input);
        expect(roots).toContain(state.environmentOnly ? "/work/widgets" : "/work");

        return { repos: [{ repo: request.repo, path: "/work/widgets" }], problems: [] };
      }

      if (call.method !== "gh" || call.hostId !== "primary")
        throw new Error(`Unexpected host call: ${call.method}`);
      const { args } = discoveryContract.gh.input.parse(call.input);

      if (args[1] !== "graphql") {
        expect(args).toEqual([
          "api",
          "repos/acme/widgets/branches?per_page=100",
          "--hostname",
          "github.com",
          "--paginate",
          "--slurp",
        ]);

        return { stdout: JSON.stringify([state.refs]) };
      }

      queries.push(args);

      if (state.afterReadOffline) state.offline = true;

      return { stdout: JSON.stringify({ data: { repository }, errors: state.errors }) };
    },
  });

  onTestFinished(() => harness.lifecycle.dispose());

  if (connectedRepos) {
    Object.defineProperty(api.server, "experimental_githubApp", {
      value: {
        status: async () => ({
          connected: true,
          repositories: connectedRepos,
          appSlug: "test",
          personalFallbackAllowed: false,
        }),
        issue: async () => {
          throw new Error("Unapproved repository requested");
        },
      },
    });
  }

  await plugin(api);

  return {
    harness,
    repository,
    state,
    queries,
    read: () => harness.behavior.callRpc(method, request, caller),
  };
}

it("returns fresh repository-bound evidence for local cleanup without modifying remote refs", async () => {
  const { harness, read, repository, queries } = await fixture();
  expect(harness.inspection.registrations.experimental_publishedRpcMethods).toEqual([
    expect.objectContaining({ method }),
  ]);
  expect(await read()).toEqual({
    repo: request.repo,
    defaultBranch: "main",
    defaultHead,
    open: repository.open.nodes,
    merged: [
      { number: 42, branch: "done", base: "main", head, mergedAt, merge, live: false },
      { number: 45, branch: "live", base: "main", head, mergedAt, merge, live: true },
    ],
    hasOlderMerges: true,
  });

  repository.open.nodes.length = 0;
  repository.merged.nodes.length = 0;
  await expect(read()).resolves.toMatchObject({ open: [], merged: [] });
  expect(queries).toHaveLength(2);

  for (const args of queries) {
    expect(args).toEqual([
      "api",
      "graphql",
      "--hostname",
      "github.com",
      "-f",
      expect.stringMatching(/^query=query GitRetentionEvidence/),
      "-f",
      "owner=acme",
      "-f",
      "name=widgets",
    ]);
    expect(args[5]).not.toMatch(/\bmutation\b/i);
  }
});

it("keeps live refs covered by a ruleset or moved since the PR read", async () => {
  const { read, state } = await fixture();
  state.refs[1].protected = true;
  await expect(read()).resolves.toMatchObject({ merged: [{ branch: "done" }] });
  state.refs[1].protected = false;
  state.refs[1].commit.sha = merge;
  await expect(read()).resolves.toMatchObject({ merged: [{ branch: "done" }] });
  state.refs[0].commit.sha = merge;
  await expect(read()).rejects.toThrow("Branch list changed");
});

it("keeps all merges for a reused branch out of cleanup when the live tip disappears", async () => {
  const { read, state, repository } = await fixture();
  const deleted = repository.merged.nodes[0];
  repository.merged.nodes.push({ ...deleted, number: 50, branch: "live" });
  state.refs.pop();
  await expect(read()).resolves.toMatchObject({ merged: [{ branch: "done" }] });
});

it("rechecks removed heads even when GraphQL reported no live merged branches", async () => {
  const { read, state, repository } = await fixture();
  repository.merged.nodes.length = 1;
  state.refs.push({ name: "done", commit: { sha: head }, protected: false });
  await expect(read()).resolves.toMatchObject({ merged: [] });
});

it("refuses ambiguous branch protection responses", async () => {
  const { read, state } = await fixture();
  state.refs.push(state.refs[1]);
  await expect(read()).rejects.toThrow("Branch list changed");
  state.refs.pop();
  Reflect.deleteProperty(state.refs[1], "protected");
  await expect(read()).rejects.toThrow();
});

it("requires a live origin before and after the query, including personal environment sources", async () => {
  const { read, state, queries } = await fixture();
  state.environmentOnly = true;
  await expect(read()).resolves.toMatchObject({ repo: request.repo });
  state.afterReadOffline = true;
  await expect(read()).rejects.toThrow("offline");
  expect(queries).toHaveLength(2);
});

it("refuses other callers, projects, extras, offline snapshots and excluded repositories", async () => {
  const { harness, read, state, queries } = await fixture();
  const rpc = harness.behavior;
  await expect(rpc.callRpc(method, request)).rejects.toThrow("Only Storage");
  await expect(
    rpc.callRpc(method, request, {
      experimental_caller: { kind: "plugin", pluginId: "other" },
    }),
  ).rejects.toThrow("Only Storage");
  await expect(rpc.callRpc(method, { ...request, query: "extra" }, caller)).rejects.toThrow();
  await expect(rpc.callRpc(method, { ...request, projectId: "other" }, caller)).rejects.toThrow(
    "enabled origin",
  );
  await expect(rpc.callRpc(method, { ...request, repo: "acme/extra" }, caller)).rejects.toThrow(
    "enabled origin",
  );
  state.offline = true;
  await expect(read()).rejects.toThrow("offline");
  state.offline = false;
  await rpc.callRpc("repositorySettings", { refresh: true });
  await rpc.callRpc("setRepoExcluded", { repo: request.repo, excluded: true });
  await expect(read()).resolves.toEqual({ repo: request.repo, blocked: "excluded" });
  expect(queries).toHaveLength(0);
});

it("identifies denied repositories without trying a personal credential", async () => {
  const { read, queries } = await fixture(["acme/other"]);
  await expect(read()).resolves.toEqual({ repo: request.repo, blocked: "app-access" });
  expect(queries).toHaveLength(0);
});

it("refuses incomplete open lists, repository redirects and partial GraphQL failures", async () => {
  const { read, repository, state } = await fixture();
  repository.open.pageInfo.hasNextPage = true;
  await expect(read()).rejects.toThrow("more than 100 open");
  repository.open.pageInfo.hasNextPage = false;
  repository.nameWithOwner = "acme/renamed";
  await expect(read()).rejects.toThrow("repository changed");
  repository.nameWithOwner = request.repo;
  state.errors.push("unavailable");
  await expect(read()).rejects.toThrow();
});
