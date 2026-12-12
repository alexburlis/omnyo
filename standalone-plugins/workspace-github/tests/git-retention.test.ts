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

async function fixture() {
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
      queries.push(discoveryContract.gh.input.parse(call.input).args);

      if (state.afterReadOffline) state.offline = true;

      return { stdout: JSON.stringify({ data: { repository }, errors: state.errors }) };
    },
  });

  onTestFinished(() => harness.lifecycle.dispose());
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
  await expect(read()).rejects.toThrow("enabled origin");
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
