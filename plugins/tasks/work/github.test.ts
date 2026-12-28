import { randomUUID } from "node:crypto";
import { createFakePluginHost } from "@omnyo/plugin-sdk/testing";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildPullRequestQuery,
  createGhRunner,
  createWorkGitHubRunner,
  type GitHubAppTokenProvider,
  fetchPullRequests,
  ghAuthStatus,
  ghFailureMessage,
  parseGitHubPullRequestUrl,
  parsePullRequestNode,
  resetGhBinaryCacheForTests,
  type GhRunner,
  type GhFailure,
} from "./github";

const { execute } = vi.hoisted(() => ({ execute: vi.fn() }));

vi.mock("node:child_process", () => ({ execFile: execute }));

const at = "2026-12-05T12:00:00.000Z";

function node(overrides: Record<string, unknown> = {}) {
  return {
    number: 9,
    url: "https://github.com/o/r/pull/" + String(overrides.number ?? 9),
    title: "Work",
    state: "OPEN",
    isDraft: false,
    mergedAt: null,
    updatedAt: at,
    headRefName: "feature/work",
    baseRefName: "main",
    reviewDecision: null,
    mergeCommit: null,
    reviewRequests: { nodes: [] },
    timelineItems: { nodes: [] },
    commits: { nodes: [] },
    ...overrides,
  };
}

function response(nodes: Record<string, unknown>, errors?: unknown[]) {
  return JSON.stringify({
    data: { repository: nodes },
    ...(errors ? { errors } : {}),
  });
}

beforeEach(() => {
  execute.mockReset();
  resetGhBinaryCacheForTests();
});

describe("GitHub pull request parsing", () => {
  it.each([
    ["OPEN", false, "open"],
    ["OPEN", true, "draft"],
    ["MERGED", false, "merged"],
    ["CLOSED", false, "closed"],
  ])("maps %s draft=%s to %s", (state, isDraft, expected) => {
    expect(parsePullRequestNode(node({ state, isDraft })).state).toBe(expected);
  });
  it("keeps request completeness separate from submitted reviews and unresolved threads", () => {
    const review = {
      id: "review",
      state: "APPROVED",
      submittedAt: at,
      url: "https://github.com/o/r/pull/9#pullrequestreview-1",
    };

    const parsed = parsePullRequestNode(
      node({
        id: "PR_9",
        repository: { databaseId: 42 },
        reviews: {
          nodes: [
            review,
            { ...review, id: "pending", state: "PENDING", submittedAt: null },
          ],
        },
        reviewRequests: { nodes: [], pageInfo: { hasNextPage: false } },
        reviewThreads: {
          nodes: [
            { id: "resolved", isResolved: true },
            { id: "open", isResolved: false },
          ],
          pageInfo: { hasNextPage: true },
        },
      }),
    );

    expect(parsed).toMatchObject({
      repositoryId: 42,
      prNodeId: "PR_9",
      reviewRequests: [],
      reviewRequestsComplete: true,
    });
    expect(JSON.parse(parsed.reviewSummary!)).toEqual({
      submitted: [review],
      unresolved: ["open"],
      threadsComplete: false,
      requestsComplete: true,
    });
  });
  it("counts all failing checks and takes the latest matching user review request", () => {
    const parsed = parsePullRequestNode(
      node({
        mergeCommit: { oid: "abc" },
        state: "MERGED",
        mergedAt: at,
        reviewRequests: {
          nodes: [
            { requestedReviewer: { __typename: "User", login: "Priya" } },
            { requestedReviewer: { __typename: "Team", slug: "reviewers" } },
            { requestedReviewer: { __typename: "User", login: "Sam" } },
          ],
        },
        timelineItems: {
          nodes: [
            {
              createdAt: "2026-12-04T12:00:00.000Z",
              requestedReviewer: { __typename: "User", login: "priya" },
            },
            {
              createdAt: at,
              requestedReviewer: { __typename: "User", login: "Priya" },
            },
          ],
        },
        commits: {
          nodes: [
            {
              commit: {
                statusCheckRollup: {
                  state: "FAILURE",
                  contexts: {
                    totalCount: 10,
                    checkRunCountsByState: [
                      { state: "SUCCESS", count: 2 },
                      { state: "TIMED_OUT", count: 1 },
                      { state: "FAILURE", count: 2 },
                      { state: "CANCELLED", count: 1 },
                      { state: "ACTION_REQUIRED", count: 1 },
                      { state: "STARTUP_FAILURE", count: 1 },
                    ],
                    statusContextCountsByState: [
                      { state: "ERROR", count: 1 },
                      { state: "FAILURE", count: 1 },
                    ],
                  },
                },
              },
            },
          ],
        },
      }),
    );

    expect(parsed).toMatchObject({
      mergeCommitSha: "abc",
      checksState: "failing",
      checksFailed: 8,
      checksTotal: 10,
    });
    expect(parsed.reviewRequests).toEqual([
      { kind: "user", login: "Priya", requestedAt: at },
      { kind: "team", login: "reviewers", requestedAt: null },
      { kind: "user", login: "Sam", requestedAt: null },
    ]);
    expect(parsePullRequestNode(node())).toMatchObject({
      checksState: "none",
      checksFailed: 0,
      checksTotal: 0,
    });
  });
  it.each([
    ["SUCCESS", "passing"],
    ["ERROR", "failing"],
    ["PENDING", "pending"],
    ["EXPECTED", "pending"],
  ])("maps rollup %s", (state, expected) => {
    expect(
      parsePullRequestNode(
        node({
          commits: {
            nodes: [
              {
                commit: {
                  statusCheckRollup: {
                    state,
                    contexts: {
                      totalCount: 0,
                      checkRunCountsByState: [],
                      statusContextCountsByState: [],
                    },
                  },
                },
              },
            ],
          },
        }),
      ).checksState,
    ).toBe(expected);
  });
  it.each([
    ["https://github.com/o/r/pull/12", { repo: "o/r", number: 12 }],
    ["https://github.com/o/r/issues/12", null],
    ["https://example.com/o/r/pull/12", null],
    ["https://github.com/o/r/pull/0", null],
    ["https://github.com/o/r/pull/12/files", null],
    ["https://user@github.com/o/r/pull/12", null],
    ["http://github.com/o/r/pull/12", null],
    ["https://github.com/o/r/pull/9007199254740992", null],
    ["bad url", null],
  ])("validates PR URL %s", (url, expected) => {
    expect(parseGitHubPullRequestUrl(url)).toEqual(expected);
  });
  it("rejects query injection through PR numbers", () => {
    expect(() => buildPullRequestQuery([NaN])).toThrow(
      "Invalid pull request number",
    );
    expect(buildPullRequestQuery([1, 2])).toContain(
      "pr2: pullRequest(number: 2)",
    );
  });
});

describe("GitHub fetch batches", () => {
  it("chunks 60 PR aliases into 25, 25 and 10 and forwards cancellation", async () => {
    const signal = new AbortController().signal;
    const sizes: number[] = [];

    const run = vi.fn(
      async (args: string[], options: { signal?: AbortSignal }) => {
        const query = args.find((arg) => arg.startsWith("query=")) ?? "";

        const numbers = [...query.matchAll(/pr(\d+):/g)].map((match) =>
          Number(match[1]),
        );

        sizes.push(numbers.length);
        expect(options.signal).toBe(signal);
        expect(args).toContain("owner=o");
        expect(args).toContain("name=r");

        return {
          ok: true as const,
          stdout: response(
            Object.fromEntries(
              numbers.map((number) => [`pr${number}`, node({ number })]),
            ),
          ),
        };
      },
    );

    const result = await fetchPullRequests(
      { run },
      "o/r",
      Array.from({ length: 60 }, (_, index) => index + 1),
      signal,
    );

    expect(sizes).toEqual([25, 25, 10]);
    expect(result.size).toBe(60);
    expect(result.get(60)).toMatchObject({ state: "open" });
  });
  it("retains successful aliases from nonzero partial GraphQL output", async () => {
    const gh: GhRunner = {
      run: async () => ({
        ok: false,
        kind: "http",
        message: "private provider diagnostic",
        stdout: response({ pr9: node(), pr999999: null }, [
          { path: ["repository", "pr999999"] },
        ]),
      }),
    };

    const result = await fetchPullRequests(gh, "o/r", [9, 999999]);
    expect(result.get(9)).toMatchObject({ state: "open" });
    expect(result.get(999999)).toEqual({
      ok: false,
      kind: "http",
      message: "PR status unavailable",
    });
  });
  it("fails only malformed aliases and safely fails a chunk without usable data", async () => {
    const malformed = await fetchPullRequests(
      {
        run: async () => ({
          ok: true,
          stdout: response({ pr1: {}, pr9: node() }),
        }),
      },
      "o/r",
      [1, 9],
    );

    expect(malformed.get(1)).toEqual({
      ok: false,
      kind: "http",
      message: "PR status unavailable",
    });
    expect(malformed.get(9)).toMatchObject({ state: "open" });

    const failed = await fetchPullRequests(
      {
        run: async () => ({
          ok: false,
          kind: "timeout",
          message: "do not expose stderr",
        }),
      },
      "o/r",
      [1, 9],
    );

    expect([...failed.values()]).toEqual(
      Array(2).fill({
        ok: false,
        kind: "timeout",
        message: "GitHub did not answer in time",
      }),
    );
  });
  it("does not call gh for an empty selection", async () => {
    const run = vi.fn();
    expect(await fetchPullRequests({ run }, "o/r", [])).toEqual(new Map());
    expect(run).not.toHaveBeenCalled();
  });
});

describe("bounded gh runner", () => {
  type Callback = (
    error: (Error & { code?: string | number; killed?: boolean }) | null,
    stdout: string,
    stderr: string,
  ) => void;

  function mockExecution(result: {
    error?: Error & { code?: string | number; killed?: boolean };
    stdout?: string;
    stderr?: string;
  }) {
    execute.mockImplementation(
      (
        _file: string,
        args: string[],
        _options: unknown,
        callback: Callback,
      ) => {
        if (args[0] === "--version") callback(null, "gh version test", "");
        else
          callback(
            result.error ?? null,
            result.stdout ?? "",
            result.stderr ?? "",
          );
      },
    );
  }

  it("resolves once, sets bounds and forwards signal without prompting", async () => {
    mockExecution({ stdout: "{}" });
    const runner = createGhRunner();
    const signal = new AbortController().signal;
    await runner.run(["api", "graphql"], { signal, timeoutMs: 123 });
    await runner.run(["api", "graphql"], {});
    expect(
      execute.mock.calls.filter((call) => call[1][0] === "--version"),
    ).toHaveLength(1);
    const secondRunner = createGhRunner();
    await secondRunner.run(["api", "graphql"], {});
    expect(
      execute.mock.calls.filter((call) => call[1][0] === "--version"),
    ).toHaveLength(1);
    expect(execute.mock.calls[1]?.[2]).toMatchObject({
      signal,
      timeout: 123,
      maxBuffer: 16 * 1024 * 1024,
      windowsHide: true,
      env: expect.objectContaining({
        GH_HOST: "github.com",
        GH_PROMPT_DISABLED: "1",
      }),
    });
    expect(execute.mock.calls[2]?.[2].timeout).toBe(30_000);
  });
  it("tries all fixed candidates only for missing binaries", async () => {
    execute.mockImplementation(
      (
        _file: string,
        _args: string[],
        _options: unknown,
        callback: Callback,
      ) => {
        callback(
          Object.assign(new Error("not found"), { code: "ENOENT" }),
          "",
          "",
        );
      },
    );
    expect(await createGhRunner().run(["api"], {})).toEqual({
      ok: false,
      kind: "missing",
      message: "GitHub CLI unavailable on the server",
    });
    expect(execute.mock.calls.map((call) => call[0])).toEqual([
      "gh",
      "/opt/homebrew/bin/gh",
      "/usr/local/bin/gh",
    ]);
  });
  it.each([
    [{ code: 1 }, "Run gh auth login", "signed_out"],
    [{ code: 1 }, "provider rejected", "http"],
    [{ killed: true }, "", "timeout"],
  ] as const)("classifies a process failure", async (fields, stderr, kind) => {
    mockExecution({
      error: Object.assign(new Error("failed"), fields),
      stderr,
      stdout: '{"data":null}',
    });
    expect(await createGhRunner().run(["api", "graphql"], {})).toMatchObject({
      ok: false,
      kind,
      stdout: '{"data":null}',
    });
  });
  it.each([true, false])(
    "discards auth output on success=%s",
    async (success) => {
      mockExecution({
        ...(success
          ? {}
          : { error: Object.assign(new Error("failed"), { code: 1 }) }),
        stdout: "auth material must never escape",
        stderr: "auth diagnostics must never escape",
      });
      const runner = createGhRunner();

      const result = await runner.run(
        ["auth", "status", "--hostname", "github.com"],
        {},
      );

      expect(JSON.stringify(result)).not.toContain("must never escape");
      expect(await ghAuthStatus(runner)).toEqual(
        success
          ? { status: "ready", message: null }
          : {
              status: "gh_signed_out",
              message: "GitHub CLI is signed out on the server",
            },
      );
    },
  );
  it.each([
    ["missing", "gh_missing"],
    ["signed_out", "gh_signed_out"],
    ["http", "error"],
    ["timeout", "error"],
  ] satisfies Array<[GhFailure["kind"], string]>)(
    "uses only fixed auth copy for %s",
    async (kind, status) => {
      expect(
        await ghAuthStatus({
          run: async () => ({
            ok: false,
            kind,
            message: "raw stderr",
            stdout: "raw stdout",
          }),
        }),
      ).toEqual({ status, message: ghFailureMessage(kind) });
    },
  );
});

describe("Work GitHub App boundary", () => {
  function setup(provider?: GitHubAppTokenProvider) {
    const { api, harness } = createFakePluginHost({ pluginId: "tasks" });

    if (provider)
      Object.assign(api.server, { experimental_githubApp: provider });

    const legacy = {
      run: vi.fn(async () => ({ ok: true as const, stdout: "legacy" })),
    };

    return { runner: createWorkGitHubRunner(api, legacy), legacy, harness };
  }

  function provider(
    overrides: Partial<GitHubAppTokenProvider> = {},
  ): GitHubAppTokenProvider {
    return {
      status: async () => ({
        connected: true,
        repositories: ["o/r"],
        appSlug: "work-bot",
        personalFallbackAllowed: false,
      }),
      issue: async () => ({
        token: randomUUID(),
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        appId: "123",
        appSlug: "work-bot",
      }),
      ...overrides,
    };
  }

  const args = [
    "api",
    "graphql",
    "-f",
    `query=${buildPullRequestQuery([9])}`,
    "-f",
    "owner=o",
    "-f",
    "name=r",
  ];

  it("fails closed without a provider or when provider status fails", async () => {
    for (const app of [
      undefined,
      provider({
        status: async () => {
          throw new Error("private diagnostic");
        },
      }),
    ]) {
      const { runner, legacy, harness } = setup(app);
      expect((await runner.run(args, {})).ok).toBe(false);
      expect(legacy.run).not.toHaveBeenCalled();
      await harness.dispose();
    }
  });

  it("allows only explicitly authorized local legacy fallback", async () => {
    for (const allowed of [true, false]) {
      const { runner, legacy, harness } = setup(
        provider({
          status: async () => ({
            connected: false,
            repositories: [],
            appSlug: null,
            personalFallbackAllowed: allowed,
          }),
        }),
      );

      expect((await runner.run(args, {})).ok).toBe(allowed);
      expect(legacy.run).toHaveBeenCalledTimes(allowed ? 1 : 0);
      await harness.dispose();
    }
  });

  it("reports App status without executing gh or issuing a token and observes disconnection", async () => {
    let connected = true;
    const issue = vi.fn(provider().issue);

    const { runner, legacy, harness } = setup(
      provider({
        issue,
        status: async () => ({
          connected,
          repositories: ["o/r"],
          appSlug: "work-bot",
          personalFallbackAllowed: false,
        }),
      }),
    );

    expect(await ghAuthStatus(runner)).toEqual({
      status: "ready",
      message: null,
    });
    connected = false;
    expect((await ghAuthStatus(runner)).status).toBe("gh_signed_out");
    expect(issue).not.toHaveBeenCalled();
    expect(legacy.run).not.toHaveBeenCalled();
    await harness.dispose();
  });

  it("rejects unselected repositories and arbitrary commands before issuing", async () => {
    const issue = vi.fn(provider().issue);
    const { runner, legacy, harness } = setup(provider({ issue }));

    for (const command of [
      ["api", "user"],
      ["auth", "token"],
      ["pr", "merge", "9"],
      [...args.slice(0, 7), "name=other"],
      [...args, "--method", "POST"],
      [
        "api",
        "graphql",
        "-f",
        "query=mutation { dangerous }",
        ...args.slice(4),
      ],
    ])
      expect((await runner.run(command, {})).ok).toBe(false);
    expect(issue).not.toHaveBeenCalled();
    expect(legacy.run).not.toHaveBeenCalled();
    await harness.dispose();
  });

  it("never falls back after issuance failure or an expired grant", async () => {
    for (const issue of [
      async () => {
        throw new Error("private diagnostic");
      },
      async () => ({
        token: randomUUID(),
        expiresAt: new Date(0).toISOString(),
        appId: "123",
        appSlug: "work-bot",
      }),
    ]) {
      const { runner, legacy, harness } = setup(provider({ issue }));
      const result = await runner.run(args, {});
      expect(result.ok).toBe(false);
      expect(JSON.stringify(result)).not.toContain("private diagnostic");
      expect(legacy.run).not.toHaveBeenCalled();
      await harness.dispose();
    }
  });

  it("issues scoped short-lived authority into only the fixed child command", async () => {
    const token = randomUUID();

    const issue = vi.fn(
      async (_input: Parameters<GitHubAppTokenProvider["issue"]>[0]) => ({
        token,
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        appId: "123",
        appSlug: "work-bot",
      }),
    );

    execute.mockImplementation(
      (
        _file: string,
        childArgs: string[],
        _options: unknown,
        callback: (error: null, stdout: string, stderr: string) => void,
      ) =>
        callback(
          null,
          childArgs[0] === "--version" ? "version" : `output ${token}`,
          "",
        ),
    );
    const { runner, legacy, harness } = setup(provider({ issue }));
    const result = await runner.run(args, {});
    expect(issue).toHaveBeenCalledWith({
      repository: "o/r",
      operation: "pr-read",
      runId: expect.stringMatching(/^tasks-work-/),
    });
    expect(result).toEqual({ ok: true, stdout: "output [redacted]" });
    const command = execute.mock.calls.find((call) => call[1][0] === "api");
    expect(command?.[1]).toEqual(args);
    expect(command?.[1].join(" ")).not.toContain(token);
    expect(command?.[2].env).toMatchObject({
      GH_TOKEN: token,
      GH_HOST: "github.com",
    });
    expect(command?.[2].env.HOME).toBeUndefined();
    expect(command?.[2].env.SSH_AUTH_SOCK).toBeUndefined();
    expect(command?.[2].env.GITHUB_TOKEN).toBeUndefined();
    execute.mockImplementation(
      (
        _file: string,
        childArgs: string[],
        _options: unknown,
        callback: (error: Error | null, stdout: string, stderr: string) => void,
      ) =>
        childArgs[0] === "--version"
          ? callback(null, "version", "")
          : callback(
              Object.assign(new Error("failed"), { code: 1 }),
              token,
              token,
            ),
    );
    const failure = await runner.run(args, {});
    expect(failure.ok).toBe(false);
    expect(JSON.stringify(failure)).not.toContain(token);
    expect(legacy.run).not.toHaveBeenCalled();
    await harness.dispose();
  });

  it("uses deployments-read authority for environment, deployment and ancestry reads", async () => {
    const {
      fetchEnvironments,
      fetchDeployments,
      checkDeploymentSource,
      commitContains,
    } = await import("./deploys");

    const issue = vi.fn(provider().issue);
    execute.mockImplementation(
      (
        _file: string,
        _args: string[],
        _options: unknown,
        callback: (error: null, stdout: string, stderr: string) => void,
      ) => callback(null, "{}", ""),
    );
    const { runner, harness } = setup(provider({ issue }));
    await fetchEnvironments(runner, "o/r");
    await fetchDeployments(runner, "o/r", "production");
    await checkDeploymentSource(runner, "o/r", "production");
    await commitContains(runner, "o/r", "abc", "def");
    expect(issue).toHaveBeenCalledTimes(4);
    expect(
      issue.mock.calls.every(
        ([input]) =>
          input.operation === "deployments-read" && input.repository === "o/r",
      ),
    ).toBe(true);
    expect(new Set(issue.mock.calls.map(([input]) => input.runId)).size).toBe(
      4,
    );
    await harness.dispose();
  });
});
