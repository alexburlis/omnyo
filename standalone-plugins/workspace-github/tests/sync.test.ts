import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import plugin from "../server";
import hostEntry from "../host";
import { createFakePluginHost, installFakeGh } from "../testing/fake-gh";
import { createFakePluginHost as createInMemoryPluginHost } from "../testing/plugin-host";

it("retains last verified rows and exposes a failed refresh instead of showing an empty successful sync", async () => {
  const scratch = mkdtempSync(join(tmpdir(), "workspace-github-sync-"));
  const marker = join(scratch, "fail");

  const response = JSON.stringify({
    data: {
      repository: {
        nameWithOwner: "acme/widgets",
        hasIssuesEnabled: true,
        viewerPermission: "WRITE",
        openIssues: {
          nodes: [
            {
              number: 1,
              title: "Open issue",
              state: "OPEN",
              author: { __typename: "User", login: "octocat" },
              labels: { nodes: [] },
              assignees: { nodes: [] },
              url: "https://github.com/acme/widgets/issues/1",
              body: "",
              updatedAt: "2026-10-10T00:00:00Z",
            },
          ],
        },
        closedIssues: { nodes: [] },
        openPrs: {
          nodes: [
            {
              number: 2,
              title: "Open pull request",
              state: "OPEN",
              isDraft: false,
              mergeable: "CONFLICTING",
              mergeStateStatus: "DIRTY",
              reviewDecision: "APPROVED",
              author: { __typename: "Bot", login: "connector" },
              labels: { nodes: [] },
              assignees: { nodes: [] },
              url: "https://github.com/acme/widgets/pull/2",
              body: "Full description for the detail view.",
              updatedAt: "2026-10-10T00:00:00Z",
            },
          ],
        },
        closedPrs: {
          nodes: [
            {
              number: 42,
              title: "Already merged",
              state: "MERGED",
              author: { __typename: "User", login: "octocat" },
              labels: { nodes: [] },
              assignees: { nodes: [] },
              url: "https://github.com/acme/widgets/pull/42",
              body: "",
              updatedAt: "2026-10-10T00:00:00Z",
            },
          ],
        },
      },
    },
  });

  const restore = installFakeGh(
    scratch,
    `if (args[0] === "api" && args[1] === "graphql") { if (fs.existsSync(${JSON.stringify(marker)})) { err("fixture request failed"); process.exit(1); } out(${JSON.stringify(response)}); } else if (args[0] === "api" && args[1] === "user") { out('{"login":"octocat"}'); }`,
  );

  const { api, harness } = createFakePluginHost({
    settings: { extraRepos: "legacy/widgets,acme/widgets" },
    sdk: {
      projects: { list: async () => [] },
      plugins: { getSettings: async () => ({ ok: true, schema: {}, values: {} }) },
    },
  });

  try {
    await plugin(api);
    await harness.behavior.callRpc("refresh", null);
    const before = await harness.behavior.callRpc("listItems", {});
    expect(before).toMatchObject({
      items: expect.arrayContaining([
        expect.objectContaining({ repo: "acme/widgets", number: 42, state: "MERGED" }),
        expect.objectContaining({
          repo: "acme/widgets",
          number: 2,
          pullReview: "conflicts",
          pullMerge: "DIRTY",
          body: "Full description for the detail view.",
        }),
      ]),
    });
    expect(
      await harness.behavior.callRpc("listItems", { kind: "pr", includeBody: false }),
    ).toMatchObject({
      items: expect.arrayContaining([
        expect.objectContaining({ number: 2, pullMerge: "DIRTY", body: "" }),
      ]),
    });
    expect(await harness.behavior.callRpc("status", null)).toMatchObject({
      repos: [{ repo: "acme/widgets", projectId: null }],
    });
    expect(await harness.behavior.callRpc("counts", null)).toMatchObject({
      issues: 1,
      prs: 1,
      stale: false,
      lastSyncedAt: expect.any(String),
    });
    await harness.behavior.callRpc("setRepoExcluded", { repo: "LEGACY/WIDGETS", excluded: true });
    expect(await harness.behavior.callRpc("counts", null)).toMatchObject({ issues: 0, prs: 0 });
    await harness.behavior.callRpc("setRepoExcluded", { repo: "legacy/widgets", excluded: false });
    expect(await harness.behavior.callRpc("counts", null)).toMatchObject({ issues: 1, prs: 1 });
    writeFileSync(marker, "fail");
    await expect(harness.behavior.callRpc("refresh", null)).rejects.toThrow("sync failed");
    expect(await harness.behavior.callRpc("listItems", {})).toEqual(before);
    expect(await harness.behavior.callRpc("counts", null)).toMatchObject({
      issues: 1,
      prs: 1,
      stale: true,
    });
    expect(await harness.behavior.callRpc("status", null)).toMatchObject({
      warnings: [expect.stringContaining("acme/widgets")],
    });
  } finally {
    await harness.lifecycle.dispose();
    restore();
    rmSync(scratch, { recursive: true, force: true });
  }
});

it.each(["first empty sync", "unchanged recovery", "authentication failure"])(
  "notifies count subscribers after background %s",
  async (scenario) => {
    const scratch = mkdtempSync(join(tmpdir(), "workspace-github-freshness-"));
    const marker = join(scratch, "failure");

    const response = JSON.stringify({
      data: {
        repository: {
          nameWithOwner: "acme/widgets",
          hasIssuesEnabled: true,
          viewerPermission: "READ",
          openIssues: { nodes: [] },
          closedIssues: { nodes: [] },
          openPrs: { nodes: [] },
          closedPrs: { nodes: [] },
        },
      },
    });

    const restore = installFakeGh(
      scratch,
      `
      const failure = fs.existsSync(${JSON.stringify(marker)}) ? fs.readFileSync(${JSON.stringify(marker)}, "utf8") : "";
      if (args[0] === "auth" && args[1] === "status" && failure === "auth") { err("authentication temporarily unavailable"); process.exit(1); }
      if (args[0] === "api" && args[1] === "graphql") {
        if (failure === "fetch") { err("fixture request failed"); process.exit(1); }
        out(${JSON.stringify(response)});
      }
      if (args[0] === "api" && args[1] === "user") out('{"login":"octocat"}');
    `,
    );

    const { api, harness } = createFakePluginHost({
      settings: { extraRepos: "acme/widgets" },
      sdk: {
        projects: { list: async () => [] },
        plugins: { getSettings: async () => ({ ok: true, schema: {}, values: {} }) },
      },
    });

    let service: ReturnType<typeof harness.behavior.runService> | null = null;

    try {
      await plugin(api);

      if (scenario !== "first empty sync") await harness.behavior.callRpc("refresh", null);

      if (scenario === "unchanged recovery") {
        writeFileSync(marker, "fetch");
        await expect(harness.behavior.callRpc("refresh", null)).rejects.toThrow("sync failed");
        expect(await harness.behavior.callRpc("counts", null)).toMatchObject({ stale: true });
        rmSync(marker);
      } else if (scenario === "authentication failure") writeFileSync(marker, "auth");
      const signalCount = harness.inspection.realtimeSignals.length;
      const logCount = harness.inspection.logEntries.length;
      service = harness.behavior.runService("sync");
      await expect
        .poll(
          () =>
            harness.inspection.logEntries
              .slice(logCount)
              .some(
                (entry) =>
                  entry.message.startsWith("synced ") ||
                  entry.message.startsWith("sync failed (retry"),
              ),
          { timeout: 10_000 },
        )
        .toBe(true);
      service.controller.abort();
      await service.done;
      expect(harness.inspection.realtimeSignals.slice(signalCount)).toContainEqual({
        channel: "data-changed",
        payload: expect.any(Object),
      });
      expect(await harness.behavior.callRpc("counts", null)).toMatchObject({
        issues: 0,
        prs: 0,
        lastSyncedAt: expect.any(String),
        stale: scenario === "authentication failure",
      });
    } finally {
      service?.controller.abort();
      await service?.done;
      await harness.lifecycle.dispose();
      restore();
      rmSync(scratch, { recursive: true, force: true });
    }
  },
);

function emptyRepoGraphqlResponse(repo: string) {
  return JSON.stringify({
    data: {
      repository: {
        nameWithOwner: repo,
        hasIssuesEnabled: true,
        viewerPermission: "WRITE",
        openIssues: { nodes: [] },
        closedIssues: { nodes: [] },
        openPrs: { nodes: [] },
        closedPrs: { nodes: [] },
      },
    },
  });
}

it("applies exponential repo backoff (5m, 15m, 1h, 6h) with single warn per error and resets on manual sync", async () => {
  vi.useFakeTimers();

  const repoCalls: string[] = [];
  let failRepoError: Error | null = new Error("HTTP 403: Resource not accessible");

  const { api, harness } = createInMemoryPluginHost({
    settings: { extraRepos: "acme/healthy,acme/forbidden" },
    sdk: {
      projects: { list: async () => [] },
      hosts: { list: async () => [] },
      system: { config: async () => ({ primaryHostId: "mac" }) },
      plugins: { getSettings: async () => ({ ok: true, schema: {}, values: {} }) },
    },
    experimental_callHostRpc: async (call) => {
      if (call.method === "authStatus") return { state: "ready", error: null };

      if (call.method !== "gh") throw new Error("Unexpected host method");
      const { args } = hostEntry.contract.gh.input.parse(call.input);

      if (args[0] === "api" && args[1] === "user") return { stdout: '{"login":"octocat"}' };

      const owner = args.find((a) => a.startsWith("owner="))?.slice(6);
      const name = args.find((a) => a.startsWith("name="))?.slice(5);
      const repo = `${owner}/${name}`;
      repoCalls.push(repo);

      if (repo === "acme/forbidden" && failRepoError !== null) {
        throw failRepoError;
      }

      return { stdout: emptyRepoGraphqlResponse(repo) };
    },
  });

  let service: ReturnType<typeof harness.behavior.runService> | null = null;

  const forbiddenCalls = () => repoCalls.filter((r) => r === "acme/forbidden").length;

  const forbiddenWarns = () =>
    harness.inspection.logEntries.filter(
      (e) => e.level === "warn" && e.message.includes("acme/forbidden"),
    );

  try {
    await plugin(api);

    // Cycle 1 at t=0: fails (403) -> enters 5m backoff and emits 1 warn.
    service = harness.behavior.runService("sync");
    await vi.advanceTimersByTimeAsync(100);
    expect(forbiddenCalls()).toBe(1);
    expect(forbiddenWarns()).toHaveLength(1);

    // Wait: SYNC_INTERVAL_MS is 15m, so at t=15m the 5m backoff has elapsed -> retries (failure #2 -> 15m backoff).
    // Same error message -> NO duplicate warning emitted!
    await vi.advanceTimersByTimeAsync(15 * 60_000);
    expect(forbiddenCalls()).toBe(2);
    expect(forbiddenWarns()).toHaveLength(1);

    // At t=30m (15m elapsed since t=15m): 15m backoff elapsed -> retries (failure #3 -> 1h backoff).
    // Still same error -> still 1 warn!
    await vi.advanceTimersByTimeAsync(15 * 60_000);
    expect(forbiddenCalls()).toBe(3);
    expect(forbiddenWarns()).toHaveLength(1);

    // At t=45m and t=60m and t=75m (during 1h backoff): skipped completely!
    await vi.advanceTimersByTimeAsync(45 * 60_000);
    expect(forbiddenCalls()).toBe(3);
    expect(forbiddenWarns()).toHaveLength(1);

    // At t=90m (60m elapsed since t=30m): 1h backoff elapsed -> retries with a NEW error -> failure #4 (6h cap) + new warn.
    failRepoError = new Error("HTTP 401: Bad credentials");
    await vi.advanceTimersByTimeAsync(15 * 60_000);
    expect(forbiddenCalls()).toBe(4);
    expect(forbiddenWarns()).toHaveLength(2);

    // Next 5h (5h < 6h cap): skipped across scheduled cycles!
    await vi.advanceTimersByTimeAsync(5 * 60 * 60_000);
    expect(forbiddenCalls()).toBe(4);

    // Advancing 1 more hour reaches 6h cap -> retries (failure #5 -> still capped at 6h), same error -> no extra warn.
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    expect(forbiddenCalls()).toBe(5);
    expect(forbiddenWarns()).toHaveLength(2);

    // Explicit manual sync clears backoff immediately even while in 6h cooldown.
    failRepoError = null;
    await expect(harness.behavior.callRpc("refresh", null)).resolves.toEqual({
      repos: 2,
      items: 0,
    });
    expect(forbiddenCalls()).toBe(6);
  } finally {
    service?.controller.abort();
    await service?.done;
    await harness.lifecycle.dispose();
    vi.useRealTimers();
  }
});

it.each([
  { failure: "bad gateway", synced: 0 },
  { failure: "HTTP 403: Forbidden", synced: 2 },
  { failure: "HTTP 404: Not Found", synced: 2 },
  { failure: "unknown failure with private data", synced: 2 },
  { failure: "HTTP 429: Too Many Requests", synced: 0 },
  {
    failure: "gh: Resource not accessible by integration (repository.openPrs.nodes.0.commits)",
    synced: 4,
  },
])(
  "isolates repository errors and stops only on service failures or throttling ($failure)",
  async ({ failure, synced }) => {
    const scratch = mkdtempSync(join(tmpdir(), "workspace-github-app-breaker-"));
    const readModeFile = join(scratch, "mode");
    writeFileSync(readModeFile, "fail");

    const attemptedRepos: string[] = [];

    const restore = installFakeGh(
      scratch,
      `
      const mode = fs.readFileSync(${JSON.stringify(readModeFile)}, "utf8");
      if (args[0] === "api" && args[1] === "graphql") {
        const name = args.find((a) => a.startsWith("name="))?.slice(5);
        const owner = args.find((a) => a.startsWith("owner="))?.slice(6);
        const repo = owner + "/" + name;
        if (args.some(arg => arg.startsWith("viewer="))) process.exit(1);
        if (mode === "fail" && ["one","two"].includes(name) && args.some(arg => arg.includes("statusCheckRollup"))) {
          out('{"title":"HTTP 429"}');

          err(${JSON.stringify(failure)});
          process.exit(1);
        }
        err("a harmless CLI warning");
        out(JSON.stringify({
          data: {
            repository: {
              nameWithOwner: repo,
              hasIssuesEnabled: true,
              viewerPermission: "WRITE",
              openIssues: { nodes: [] },
              closedIssues: { nodes: [] },
              openPrs: { nodes: [{
                number: 7, title: "Readable", state:"OPEN", isDraft:false,
                author:{__typename:"User",login:"octocat"}, labels:{nodes:[]}, assignees:{nodes:[]},
                url:"https://github.com/"+repo+"/pull/7",body:"",updatedAt:"2026-10-10T00:00:00Z",
              }] },
              closedPrs: { nodes: [] },
            },
          },
        }));
      }
    `,
    );

    let appRepos = ["acme/one", "acme/two", "acme/three", "acme/four"];

    const { api, harness } = createFakePluginHost({
      settings: { connection: "app", extraRepos: "acme/one,acme/two,acme/three,acme/four" },
      sdk: {
        projects: { list: async () => [] },
        plugins: { getSettings: async () => ({ ok: true, schema: {}, values: {} }) },
      },
    });

    Object.defineProperty(api.server, "experimental_githubApp", {
      configurable: true,
      value: {
        status: async () => ({
          connected: true,
          repositories: appRepos,
          appSlug: "acme-bot",
          personalFallbackAllowed: false,
        }),
        issue: async ({ repository }: { repository: string }) => {
          attemptedRepos.push(repository);

          return {
            token: "tok_test",
            expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
            appId: "42",
            appSlug: "acme-bot",
          };
        },
      },
    });

    let service: ReturnType<typeof harness.behavior.runService> | null = null;

    try {
      await plugin(api);

      const first = harness.behavior.callRpc("refresh", null);

      if (!synced) await expect(first).rejects.toThrow("sync failed");
      else await expect(first).resolves.toEqual({ repos: synced, items: synced });
      const failingRepos = ["acme/one", "acme/two"];

      const expected =
        synced === 4 ? [...failingRepos, ...appRepos] : synced ? [...appRepos] : failingRepos;

      expect([...attemptedRepos].sort()).toEqual(expected.sort());
      const status = await harness.behavior.callRpc("status", null);
      expect(JSON.stringify(status)).not.toContain("private data");
      expect(await harness.behavior.callRpc("counts", null)).toMatchObject({
        prs: synced,
        stale: true,
      });

      if (synced) {
        expect(await harness.behavior.callRpc("listItems", { repo: "acme/four" })).toMatchObject({
          items: [{ number: 7, title: "Readable" }],
        });
      }

      expect(status).toMatchObject({
        warnings: expect.arrayContaining([expect.stringContaining("acme/one")]),
      });

      if (!synced) expect(JSON.stringify(status)).toContain("2 repositories");

      if (synced === 4)
        expect(JSON.stringify(status)).toContain("Checks and review status are unavailable");

      // A changed installation should clear repository cooldowns.
      writeFileSync(readModeFile, "ok");
      appRepos = ["acme/one", "acme/two", "acme/three", "acme/four", "acme/five"];

      attemptedRepos.length = 0;
      service = harness.behavior.runService("sync");
      await expect
        .poll(() => harness.behavior.callRpc("counts", null), { timeout: 10_000 })
        .toMatchObject({ stale: false, prs: 4, needsReview: null });
      service.controller.abort();
      await service.done;

      expect(attemptedRepos).toEqual(["acme/one", "acme/two", "acme/three", "acme/four"]);
    } finally {
      service?.controller.abort();
      await service?.done;
      await harness.lifecycle.dispose();
      restore();
      rmSync(scratch, { recursive: true, force: true });
    }
  },
);
