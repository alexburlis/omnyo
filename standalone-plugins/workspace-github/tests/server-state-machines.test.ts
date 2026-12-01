import { createFakePluginHost } from "@omnyo/plugin-sdk/testing";
import { expect, it, vi } from "vitest";
import hostEntry from "../host";
import plugin, { githubRpcContract } from "../server";

function deferred<Value>() {
  let resolve: (value: Value) => void = () => {};

  const promise = new Promise<Value>((done) => {
    resolve = done;
  });

  return { promise, resolve };
}

it("does not cache stale repos when extraRepos changes mid-discovery", async () => {
  const hostDiscovery = deferred<{ repos: { repo: string; path: string }[]; problems: string[] }>();
  let discoverCalls = 0;

  const { api, harness } = createFakePluginHost({
    settings: { extraRepos: "acme/initial" },
    sdk: {
      projects: {
        list: async () => [
          {
            id: "proj",
            name: "Proj",
            sources: [{ type: "local_path", hostId: "mac", path: "/work" }],
          },
        ],
      },
      hosts: { list: async () => [] },
      system: { config: async () => ({ primaryHostId: "mac" }) },
      plugins: { getSettings: async () => ({ ok: true, schema: {}, values: {} }) },
    },
    experimental_callHostRpc: async (call) => {
      if (call.method === "authStatus") return { state: "ready", error: null };

      if (call.method === "discover") {
        discoverCalls += 1;

        return discoverCalls === 1
          ? hostDiscovery.promise
          : { repos: [{ repo: "acme/local", path: "/work/app" }], problems: [] };
      }

      throw new Error(`Unexpected host call: ${call.method}`);
    },
  });

  try {
    await plugin(api);

    const first = harness.behavior.callRpc("status", null);
    await vi.waitFor(() => expect(discoverCalls).toBe(1));

    await harness.behavior.setSettings({ extraRepos: "acme/updated" });
    const second = harness.behavior.callRpc("status", null);

    hostDiscovery.resolve({
      repos: [{ repo: "acme/local", path: "/work/app" }],
      problems: [],
    });

    await first;
    const latest = githubRpcContract.status.output.parse(await second);
    expect(latest.repos.map((entry) => entry.repo)).toEqual(["acme/local", "acme/updated"]);

    const cached = githubRpcContract.status.output.parse(
      await harness.behavior.callRpc("status", null),
    );

    expect(cached.repos.map((entry) => entry.repo)).toEqual(["acme/local", "acme/updated"]);
  } finally {
    await harness.lifecycle.dispose();
  }
});

it("clears cached primaryHostId on transport failure so subsequent calls resolve the new host", async () => {
  let primaryHostId = "host-a";
  let failHostA = false;
  const hostsSeen: string[] = [];

  const { api, harness } = createFakePluginHost({
    sdk: {
      projects: { list: async () => [] },
      hosts: { list: async () => [] },
      system: { config: async () => ({ primaryHostId }) },
      plugins: { getSettings: async () => ({ ok: true, schema: {}, values: {} }) },
    },
    experimental_callHostRpc: async (call) => {
      hostsSeen.push(`${call.method}@${call.hostId}`);

      if (call.hostId === "host-a" && failHostA) throw new Error("host-a disconnected");

      if (call.method === "authStatus") return { state: "ready", error: null };

      if (call.method === "gh") return { stdout: '{"login":"octocat"}' };

      return { repos: [], problems: [] };
    },
  });

  try {
    await plugin(api);
    expect(await harness.behavior.callRpc("viewer", null)).toEqual({ login: "octocat" });

    failHostA = true;
    primaryHostId = "host-b";
    await expect(
      harness.behavior.callRpc("getIssue", { repo: "acme/widgets", number: 1 }),
    ).rejects.toThrow();

    await expect(
      harness.behavior.callRpc("getIssue", { repo: "acme/widgets", number: 1 }),
    ).rejects.toThrow();
    expect(hostsSeen.at(-1)).toBe("gh@host-b");
  } finally {
    await harness.lifecycle.dispose();
  }
});

it("cancels prior merge recheck timer when a new sync starts and resets sync backoff on manual refresh", async () => {
  vi.useFakeTimers();
  const recheckQueries: string[] = [];
  let failAuth = false;

  const { api, harness } = createFakePluginHost({
    settings: { extraRepos: "acme/widgets" },
    sdk: {
      projects: { list: async () => [] },
      hosts: { list: async () => [] },
      system: { config: async () => ({ primaryHostId: "mac" }) },
      plugins: { getSettings: async () => ({ ok: true, schema: {}, values: {} }) },
    },
    experimental_callHostRpc: async (call) => {
      if (call.method === "authStatus") {
        if (failAuth) return { state: "unavailable", error: "offline" };

        return { state: "ready", error: null };
      }

      if (call.method === "gh") {
        const { args } = hostEntry.contract.gh.input.parse(call.input);

        if (args[0] === "api" && args[1] === "user") return { stdout: '{"login":"octocat"}' };

        const query = args.find((entry) => String(entry).startsWith("query="));

        if (String(query).includes("query MergeStates")) {
          recheckQueries.push(String(query));

          return {
            stdout: JSON.stringify({
              data: {
                repository: {
                  pr1: { mergeStateStatus: "CLEAN", mergeable: "MERGEABLE" },
                },
              },
            }),
          };
        }

        return {
          stdout: JSON.stringify({
            data: {
              repository: {
                nameWithOwner: "acme/widgets",
                hasIssuesEnabled: true,
                viewerPermission: "WRITE",
                openIssues: { nodes: [] },
                closedIssues: { nodes: [] },
                openPrs: {
                  nodes: [
                    {
                      number: 1,
                      title: "PR",
                      state: "OPEN",
                      isDraft: false,
                      mergeable: "UNKNOWN",
                      mergeStateStatus: "UNKNOWN",
                      reviewDecision: null,
                      author: { __typename: "User", login: "octocat" },
                      labels: { nodes: [] },
                      assignees: { nodes: [] },
                      url: "https://github.com/acme/widgets/pull/1",
                      body: "",
                      updatedAt: "2026-10-10T00:00:00Z",
                    },
                  ],
                },
                closedPrs: { nodes: [] },
              },
            },
          }),
        };
      }

      return { repos: [], problems: [] };
    },
  });

  let service: ReturnType<typeof harness.behavior.runService> | null = null;

  try {
    await plugin(api);

    await harness.behavior.callRpc("refresh", null);
    await vi.advanceTimersByTimeAsync(2_000);
    await harness.behavior.callRpc("refresh", null);
    await vi.advanceTimersByTimeAsync(4_100);
    expect(recheckQueries).toHaveLength(1);

    failAuth = true;
    service = harness.behavior.runService("sync");
    await vi.advanceTimersByTimeAsync(100);

    await vi.advanceTimersByTimeAsync(30_000);
    await vi.advanceTimersByTimeAsync(60_000);

    failAuth = false;
    await harness.behavior.callRpc("refresh", null);

    failAuth = true;
    const logStart = harness.inspection.logEntries.length;
    await vi.advanceTimersByTimeAsync(120_000);

    const retryLogs = harness.inspection.logEntries
      .slice(logStart)
      .filter((entry) => entry.message.startsWith("sync failed (retry in "));

    expect(retryLogs[0]?.message).toContain("retry in 30s");
  } finally {
    service?.controller.abort();
    await service?.done;
    await harness.lifecycle.dispose();
    vi.useRealTimers();
  }
});

it("aborts in-flight host RPCs promptly when the sync service stops without aborting plugin lifetime", async () => {
  let inflightSignal: AbortSignal | undefined;
  const ghStarted = deferred<void>();

  const { api, harness } = createFakePluginHost({
    settings: { extraRepos: "acme/widgets" },
    sdk: {
      projects: { list: async () => [] },
      hosts: { list: async () => [] },
      system: { config: async () => ({ primaryHostId: "mac" }) },
      plugins: { getSettings: async () => ({ ok: true, schema: {}, values: {} }) },
    },
    experimental_callHostRpc: async (call) => {
      if (call.method === "authStatus") return { state: "ready", error: null };

      if (call.method === "gh") {
        const signal = call.signal;

        if (signal === undefined) throw new Error("Expected abort signal");
        inflightSignal = signal;
        ghStarted.resolve();

        return new Promise((_resolve, reject) => {
          signal.addEventListener("abort", () => reject(new Error("aborted by service stop")), {
            once: true,
          });
        });
      }

      return { repos: [], problems: [] };
    },
  });

  let service: ReturnType<typeof harness.behavior.runService> | null = null;

  try {
    await plugin(api);
    service = harness.behavior.runService("sync");
    await ghStarted.promise;

    service.controller.abort();
    await service.done;

    expect(inflightSignal?.aborted).toBe(true);
    await expect(harness.behavior.callRpc("counts", null)).resolves.toMatchObject({
      issues: 0,
      prs: 0,
    });
  } finally {
    service?.controller.abort();
    await service?.done;
    await harness.lifecycle.dispose();
  }
});
