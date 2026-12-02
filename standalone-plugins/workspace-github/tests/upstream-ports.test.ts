import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import plugin from "../server";
import { createFakePluginHost, installFakeGh } from "../testing/fake-gh";

it("answers mention searches with the newest 8 non-excluded open matches via the index", async () => {
  const scratch = mkdtempSync(join(tmpdir(), "workspace-github-mentions-"));
  const issueNodes = Array.from({ length: 10 }, (_, index) => {
    const number = index + 1;
    const day = String(10 + ((index * 7) % 10)).padStart(2, "0");
    return {
      number,
      title: `Open issue ${number}`,
      state: "OPEN",
      author: { __typename: "User", login: "octocat" },
      labels: { nodes: [] },
      assignees: { nodes: [] },
      url: `https://github.com/acme/one/issues/${number}`,
      body: "Body",
      updatedAt:
        number === 10 || number === 9
          ? "2026-11-25T00:00:00Z"
          : `2026-11-${day}T00:00:00Z`,
    };
  });

  const excludedNodes = Array.from({ length: 4 }, (_, index) => ({
    number: 100 + index,
    title: `Excluded issue ${100 + index}`,
    state: "OPEN",
    author: { __typename: "User", login: "octocat" },
    labels: { nodes: [] },
    assignees: { nodes: [] },
    url: `https://github.com/acme/excluded/issues/${100 + index}`,
    body: "Excluded",
    updatedAt: "2026-12-01T00:00:00Z",
  }));

  const restore = installFakeGh(
    scratch,
    `
    if (args[0] === "api" && args[1] === "graphql") {
      const name = args.find((arg) => arg.startsWith("name=")).slice(5);
      const isExcluded = name === "excluded";
      out(JSON.stringify({data: {repository: {
        nameWithOwner: "acme/" + name,
        hasIssuesEnabled: true,
        viewerPermission: "READ",
        openIssues: {nodes: isExcluded ? ${JSON.stringify(excludedNodes)} : ${JSON.stringify(issueNodes)}},
        closedIssues: {nodes: [{
          number: 99, title: "Closed issue", state: "CLOSED",
          author: {__typename: "User", login: "octocat"},
          labels: {nodes: []}, assignees: {nodes: []},
          url: "https://github.com/acme/one/issues/99", body: "", updatedAt: "2026-12-02T00:00:00Z"
        }]},
        openPrs: {nodes: [{
          number: 50, title: "Open PR", state: "OPEN",
          author: {__typename: "User", login: "octocat"},
          labels: {nodes: []}, assignees: {nodes: []},
          url: "https://github.com/acme/one/pull/50", body: "", updatedAt: "2026-12-02T00:00:00Z",
          isDraft: false, reviewDecision: null, mergeStateStatus: "CLEAN",
          commits: {nodes: []}
        }]},
        closedPrs: {nodes: []}
      }}}));
    } else if (args[0] === "api" && args[1] === "user") { out('{"login":"octocat"}'); }
  `,
  );

  const { api, harness } = createFakePluginHost({
    settings: { extraRepos: "acme/one,acme/excluded" },
    sdk: {
      projects: { list: async () => [] },
      plugins: { getSettings: async () => ({ ok: true, schema: {}, values: {} }) },
    },
  });

  try {
    const db = api.storage.database();
    const plans: Array<{ sql: string; details: string[] }> = [];
    const originalPrepare = db.prepare.bind(db);

    vi.spyOn(db, "prepare").mockImplementation(((sql: string) => {
      const stmt = originalPrepare(sql);

      if (sql.includes("FROM items") && sql.includes("LIMIT ?")) {
        const originalAll = stmt.all.bind(stmt);
        stmt.all = ((...params: unknown[]) => {
          const rows = originalPrepare(`EXPLAIN QUERY PLAN ${sql}`).all(...params) as Array<{
            detail: string;
          }>;
          plans.push({ sql, details: rows.map((row) => row.detail) });

          return originalAll(...params);
        }) as typeof stmt.all;
      }

      return stmt;
    }) as typeof db.prepare);

    await plugin(api);
    await harness.behavior.callRpc("refresh", null);
    await harness.behavior.callRpc("setRepoExcluded", { repo: "acme/excluded", excluded: true });

    const issueMention = harness.inspection.registrations.mentionProviders.find(
      (provider) => provider.id === "issue",
    );
    expect(issueMention).toBeDefined();

    plans.length = 0;
    const results = await issueMention!.search({
      query: "",
      trigger: "@",
      projectId: null,
      threadId: null,
    });
    expect(results).toHaveLength(8);
    expect(results.every((entry) => entry.subtitle === "acme/one")).toBe(true);
    expect(results.slice(0, 2).map((entry) => entry.id)).toEqual(["acme/one#10", "acme/one#9"]);
    expect(plans).toHaveLength(1);
    expect(plans[0]!.details.some((detail) => detail.startsWith("SEARCH items USING INDEX items_kind_state_updated_number"))).toBe(true);
    expect(plans[0]!.details.some((detail) => detail.includes("TEMP B-TREE"))).toBe(false);
  } finally {
    await harness.lifecycle.dispose();
    restore();
    rmSync(scratch, { recursive: true, force: true });
  }
});

it("returns each project's own repositories in threadRepos including shared checkouts", async () => {
  const scratch = mkdtempSync(join(tmpdir(), "workspace-github-thread-repos-"));
  const restore = installFakeGh(scratch, "");

  const { api, harness } = createFakePluginHost({
    sdk: {
      plugins: { getSettings: async () => ({ ok: true, schema: {}, values: {} }) },
      projects: {
        list: async () => [
          {
            id: "proj-a",
            name: "Project A",
            sources: [{ type: "local_path", hostId: "mac", path: "/work/shared" }],
          },
          {
            id: "proj-b",
            name: "Project B",
            sources: [
              { type: "local_path", hostId: "mac", path: "/work/shared" },
              { type: "local_path", hostId: "mac", path: "/work/extra" },
            ],
          },
          {
            id: "proj-none",
            name: "No Repo",
            sources: [],
          },
        ],
      },
      threads: {
        get: async ({ threadId }: { threadId: string }) =>
          ({
            id: threadId,
            projectId:
              threadId === "thr-a" ? "proj-a" : threadId === "thr-b" ? "proj-b" : "proj-none",
          }) as never,
      },
    },
    experimental_callHostRpc: async () => ({
      repos: [
        { repo: "acme/shared", path: "/work/shared" },
        { repo: "acme/extra", path: "/work/extra" },
      ],
      problems: [],
    }),
  });

  try {
    await plugin(api);
    expect(await harness.behavior.callRpc("threadRepos", { threadId: "thr-a" })).toEqual({
      repos: ["acme/shared"],
    });
    expect(await harness.behavior.callRpc("threadRepos", { threadId: "thr-b" })).toEqual({
      repos: ["acme/shared", "acme/extra"],
    });
    expect(await harness.behavior.callRpc("threadRepos", { threadId: "thr-none" })).toEqual({
      repos: [],
    });
  } finally {
    await harness.lifecycle.dispose();
    restore();
    rmSync(scratch, { recursive: true, force: true });
  }
});

it("keeps UTF-16 surrogate pairs intact when truncating spawned thread titles", async () => {
  const scratch = mkdtempSync(join(tmpdir(), "workspace-github-utf16-"));
  const restore = installFakeGh(
    scratch,
    `
    if (args[0] === "api" && args[1] === "graphql") {
      out(JSON.stringify({data: {repository: {
        nameWithOwner: "acme/widgets",
        hasIssuesEnabled: true,
        viewerPermission: "READ",
        openIssues: {nodes: [{
          number: 1,
          title: "${"a".repeat(104)}😀 trailing",
          state: "OPEN",
          author: {__typename: "User", login: "octocat"},
          labels: {nodes: []}, assignees: {nodes: []},
          url: "https://github.com/acme/widgets/issues/1",
          body: "Details", updatedAt: "2026-11-25T00:00:00Z"
        }]},
        closedIssues: {nodes: []},
        openPrs: {nodes: []},
        closedPrs: {nodes: []}
      }}}));
    } else if (args[0] === "api" && args[1] === "user") { out('{"login":"octocat"}'); }
  `,
  );

  const spawnedTitles: string[] = [];
  const { api, harness } = createFakePluginHost({
    settings: { extraRepos: "acme/widgets", defaultProject: "proj-1" },
    sdk: {
      plugins: { getSettings: async () => ({ ok: true, schema: {}, values: {} }) },
      projects: { list: async () => [{ id: "proj-1", name: "Widgets", sources: [] }] as never },
      threads: {
        spawn: async (input) => {
          spawnedTitles.push(input.title ?? "");
          return { id: "thr-spawned" } as never;
        },
      },
    },
  });

  try {
    await plugin(api);
    await harness.behavior.callRpc("refresh", null);
    await harness.behavior.callRpc("startWork", { repo: "acme/widgets", number: 1 });
    expect(spawnedTitles).toHaveLength(1);
    expect(Buffer.from(spawnedTitles[0]!, "utf8").toString("utf8")).toBe(spawnedTitles[0]!);
    expect(spawnedTitles[0]!.length).toBeLessThanOrEqual(120);
  } finally {
    await harness.lifecycle.dispose();
    restore();
    rmSync(scratch, { recursive: true, force: true });
  }
});
