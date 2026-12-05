import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildPullRequestQuery,
  createGhRunner,
  fetchPullRequests,
  ghAuthStatus,
  ghFailureMessage,
  parseGitHubPullRequestUrl,
  parsePullRequestNode,
  type GhRunner,
  type GhFailure,
} from "./github";

const { execute } = vi.hoisted(() => ({ execute: vi.fn() }));

vi.mock("node:child_process", () => ({ execFile: execute }));

const at = "2026-12-05T12:00:00.000Z";

function node(overrides: Record<string, unknown> = {}) {
  return {
    number: 9,
    url: "https://github.com/o/r/pull/9",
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
