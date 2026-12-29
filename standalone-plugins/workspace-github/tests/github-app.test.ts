import { createHash, randomBytes } from "node:crypto";
import { lstat } from "node:fs/promises";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { childEnvironment, hasPositiveCheckRollup, runMarker } from "../git-auto-solve.js";
import { appReadFailure } from "../gh-failure.js";
import { GitHubAppAccess, githubAppProvider, type GitHubAppTokenProvider } from "../github-app.js";
import { branchListArgs, gitRetentionArgs } from "../git-retention.js";

const command = vi.fn<(typeof import("../git-auto-solve.js"))["execute"]>();

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const testToken = randomBytes(24).toString("hex");

const base = "b".repeat(40);

const reviewedTree = "c".repeat(40);

const publishedHead = "d".repeat(40);

const fixtureEmail = `${randomBytes(10).toString("hex")}@${["example", "test"].join(".")}`;

const commitObject = `tree ${reviewedTree}\nparent ${base}\nauthor Example <${fixtureEmail}> 1767225600 +0000\ncommitter Example <${fixtureEmail}> 1767225600 +0000\n\nfix: repair\n`;

const head = createHash("sha1")
  .update(`commit ${Buffer.byteLength(commitObject)}\0`)
  .update(commitObject)
  .digest("hex");

const runId = "run_publish";

function provider() {
  return {
    status: vi.fn(async () => ({
      connected: true,
      repositories: ["sample/repo"],
      appSlug: "sample-bot",
      personalFallbackAllowed: false,
    })),
    issue: vi.fn(async (_input: Parameters<GitHubAppTokenProvider["issue"]>[0]) => ({
      token: testToken,
      expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
      appId: "42",
      appSlug: "sample-bot",
      installationId: 501,
      repositoryId: 901,
    })),
  } satisfies GitHubAppTokenProvider;
}

it("binds the publishing App bot to the reviewed installation without write access", async () => {
  const issuer = provider();
  const api = new GitHubAppAccess(issuer, command);
  const bot = { type: "Bot", id: 7, login: "sample-bot[bot]" };
  const transport = vi.fn(async () => Response.json(bot));
  vi.stubGlobal("fetch", transport);
  const reader = await api.checkReader("sample/repo", new AbortController().signal);
  await expect(reader.publisher()).resolves.toEqual({
    actorId: 7,
    login: bot.login,
    installationId: 501,
  });
  expect(transport).toHaveBeenCalledExactlyOnceWith(
    "https://api.github.com/users/sample-bot%5Bbot%5D",
    expect.objectContaining({ method: "GET" }),
  );
  transport.mockResolvedValueOnce(Response.json({ ...bot, type: "User" }));
  await expect(reader.publisher()).rejects.toThrow();
  expect(issuer.issue.mock.calls.map(([request]) => request.operation)).toEqual(["discovery"]);
  expect(command).not.toHaveBeenCalled();
});

it("reads mentions in process with discovery access and no GitHub write or host call", async () => {
  const issuer = provider();
  const api = new GitHubAppAccess(issuer, command);
  const transport = vi.fn(async () => Response.json({ data: {} }));
  vi.stubGlobal("fetch", transport);
  const signal = new AbortController().signal;
  const query = 'query GitHubMentions { repository(owner:"sample", name:"repo"){ id } }';
  const scope = { installationId: 501, repositoryId: 901 };
  await api.readMentionQuery("sample/repo", "42", query, signal, scope);

  for (const mismatch of [{ installationId: 502 }, { repositoryId: 902 }])
    await expect(
      api.readMentionQuery("sample/repo", "42", query, signal, { ...scope, ...mismatch }),
    ).rejects.toThrow("GitHub App changed");
  await expect(
    api.readMentionQuery("sample/repo", "42", "mutation { addComment }", signal, scope),
  ).rejects.toThrow();
  expect(issuer.issue.mock.calls.map(([request]) => request.operation)).toEqual([
    "discovery",
    "discovery",
    "discovery",
  ]);
  expect(transport).toHaveBeenCalledExactlyOnceWith(
    "https://api.github.com/graphql",
    expect.objectContaining({ body: JSON.stringify({ query }), redirect: "error" }),
  );
  expect(command).not.toHaveBeenCalled();
});

function pull(overrides = {}) {
  return {
    number: 12,
    html_url: "https://github.com/sample/repo/pull/12",
    body: runMarker(runId),
    state: "open",
    draft: false,
    head: { sha: head, ref: "github/auto-repo-publish" },
    base: { ref: "main" },
    ...overrides,
  };
}

const merge = {
  repository: "sample/repo",
  runId,
  prNumber: 12,
  head,
  branch: "github/auto-repo-publish",
  baseBranch: "main",
  mergeMethod: "squash" as const,
};

type ChecksFixture = {
  total_count: number;
  check_runs: Array<{ status: string; conclusion: string | null }>;
};

type ReviewsFixture = Array<{
  state: string;
  commit_id: string;
  user: { login: string; type: string };
  author_association?: string;
}>;

function replies(checks: ChecksFixture, reviews: ReviewsFixture) {
  const requests: Array<{ url: string; method: string; body: unknown }> = [];

  const request = vi.fn(async (url: string, options: RequestInit) => {
    requests.push({
      url,
      method: options.method ?? "GET",
      body: options.body ? JSON.parse(String(options.body)) : null,
    });

    if (url.includes("/collaborators/")) return Response.json({ permission: "write" });

    if (url.endsWith("/merge")) return Response.json({ merged: true });

    if (url.includes("/check-runs?")) return Response.json(checks);

    if (url.includes("/status?")) return Response.json({ total_count: 0, statuses: [] });

    if (url.includes("/reviews?")) return Response.json(reviews);

    return Response.json(
      pull(
        requests.some((r) => r.method === "PUT") ? { merged: true, merge_commit_sha: base } : {},
      ),
    );
  });

  vi.stubGlobal("fetch", request);

  return requests;
}

const approved = [
  {
    state: "APPROVED",
    commit_id: head,
    user: { login: "reviewer", type: "User" },
    author_association: "COLLABORATOR",
  },
];

const passed = { total_count: 1, check_runs: [{ status: "completed", conclusion: "success" }] };

describe("publisher isolation", () => {
  it("drops home, SSH, GitHub, Git configuration and provider credentials", () => {
    for (const key of [
      "HOME",
      "USERPROFILE",
      "APPDATA",
      "LOCALAPPDATA",
      "SSH_AUTH_SOCK",
      "GH_TOKEN",
      "GITHUB_TOKEN",
      "GIT_CONFIG_COUNT",
      "GIT_CONFIG_PARAMETERS",
      "AWS_SECRET_ACCESS_KEY",
      "OP_CONNECT_TOKEN",
    ])
      vi.stubEnv(key, randomBytes(24).toString("hex"));
    const env = childEnvironment();

    for (const key of [
      "HOME",
      "USERPROFILE",
      "APPDATA",
      "LOCALAPPDATA",
      "SSH_AUTH_SOCK",
      "GH_TOKEN",
      "GITHUB_TOKEN",
      "GIT_CONFIG_COUNT",
      "GIT_CONFIG_PARAMETERS",
      "AWS_SECRET_ACCESS_KEY",
      "OP_CONNECT_TOKEN",
    ])
      expect(env[key]).toBeUndefined();
    expect(env.GIT_CONFIG_NOSYSTEM).toBe("1");
  });
  it("appends Homebrew and local bin directories to macOS PATH without shadowing system paths or duplicating", () => {
    vi.stubEnv("PATH", "/usr/bin:/bin:/opt/homebrew/bin");
    expect(childEnvironment("darwin").PATH).toBe("/usr/bin:/bin:/opt/homebrew/bin:/usr/local/bin");

    vi.stubEnv("PATH", "/usr/bin:/bin");
    expect(childEnvironment("darwin").PATH).toBe("/usr/bin:/bin:/opt/homebrew/bin:/usr/local/bin");

    vi.stubEnv("PATH", "/usr/bin:/bin");
    expect(childEnvironment("linux").PATH).toBe("/usr/bin:/bin");
  });
  it("requires strictly positive checks", () => {
    expect(hasPositiveCheckRollup([])).toBe(false);
    expect(hasPositiveCheckRollup([{ status: "COMPLETED", conclusion: "NEUTRAL" }])).toBe(false);
    expect(
      hasPositiveCheckRollup([
        { status: "COMPLETED", conclusion: "SUCCESS" },
        { state: "PENDING" },
      ]),
    ).toBe(false);
    expect(hasPositiveCheckRollup([{ status: "COMPLETED", conclusion: "SUCCESS" }])).toBe(true);
  });
  it("publishes only from a fresh repository and removes credential-bearing scratch", async () => {
    const appProvider = provider();
    const directories: string[] = [];
    command.mockImplementation(async (_program, args, cwd) => {
      directories.push(cwd);

      if (args.includes("rev-parse")) return { exitCode: 0, output: publishedHead };

      if (args.includes("write-tree")) return { exitCode: 0, output: reviewedTree };

      if (args.includes("diff")) return { exitCode: 0, output: "src/fix.ts" };

      return { exitCode: 0, output: "" };
    });
    let reads = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, options) => {
        if (url.includes("/git/ref/heads/")) return Response.json({ object: { sha: base } });

        if (url.includes("/compare/"))
          return Response.json({ status: "identical", merge_base_commit: { sha: base } });

        if (options.method === "POST") return Response.json({});

        return Response.json(
          ++reads === 1
            ? []
            : [pull({ draft: true, head: { sha: publishedHead, ref: merge.branch } })],
        );
      }),
    );

    const published = await new GitHubAppAccess(appProvider, command).publish(
      {
        ...merge,
        baseSha: base,
        title: "Repair",
        body: runMarker(runId),
        draft: true,
        allowWorkflowEdits: false,
      },
      {
        patch: "patch fixture",
        subject: "fix: repair",
        timestamp: "2026-01-01T00:00:00Z",
        commitObject,
      },
    );

    expect(published.head).toBe(publishedHead);
    expect(published.head).not.toBe(head);
    expect(
      appProvider.issue.mock.calls.every(
        ([call]) => call.repository === "sample/repo" && call.runId === runId,
      ),
    ).toBe(true);
    const calls = command.mock.calls;

    for (const [, args, , , , env] of calls) {
      expect(args).toContain("core.fsmonitor=false");

      if (!env) throw new Error("Missing isolated environment");

      expect(env.HOME).toBeUndefined();
      expect(env.SSH_AUTH_SOCK).toBeUndefined();

      if (args.includes("commit")) {
        expect(env.GIT_AUTHOR_NAME).toBe("sample-bot[bot]");
        expect(env.GIT_AUTHOR_DATE).toBe("2026-01-01T00:00:00Z");
      }

      if (!args.includes("fetch") && !args.includes("push") && !args.includes("ls-remote"))
        expect(env.GIT_CONFIG_VALUE_0).toBeUndefined();
      expect(JSON.stringify(args)).not.toContain(testToken);
    }

    await expect(lstat(directories[0]!)).rejects.toMatchObject({ code: "ENOENT" });
  });
});

it("does not infer a personal fallback when the trusted provider is absent", async () => {
  const app = new GitHubAppAccess(
    githubAppProvider({
      experimental_appUrl: null,
      loopbackBaseUrl: "http://127.0.0.1:1",
      experimental_dataDir: "/test",
    }),
  );

  expect(await app.status()).toMatchObject({ connected: false, personalFallbackAllowed: false });
  await expect(app.read(["api", "repos/sample/repo"], runId)).rejects.toThrow("not authorized");
});

it("only retries optional GraphQL fields and never trusts repository text as diagnostics", () => {
  const restricted = { type: "FORBIDDEN", path: ["repository", "openPrs", "nodes", 0, "commits"] };
  const required = { type: "FORBIDDEN", path: ["repository", "openIssues"] };

  const denied = (errors: { type: string; path?: (string | number)[] }[]) =>
    appReadFailure(
      "gh: Resource not accessible by integration",
      JSON.stringify({
        data: { title: "HTTP 429 private title" },
        errors,
      }),
    );

  expect(denied([restricted])).toMatchObject({ kind: "permission", fieldDenied: true });
  expect(denied([restricted, required])).toMatchObject({ kind: "permission", fieldDenied: false });
  expect(denied([restricted, { type: "RATE_LIMITED" }])).toMatchObject({
    kind: "throttled",
    fieldDenied: false,
  });
  expect(denied([required]).message).not.toContain("private title");
});

it("uses direct GitHub fetch with the narrow read operation only for fixed retention queries", async () => {
  const credentials = provider();
  const app = new GitHubAppAccess(credentials, command);
  command.mockResolvedValue({ exitCode: 0, output: "{}" });

  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    expect(url.origin).toBe("https://api.github.com");
    expect(init?.redirect).toBe("error");
    expect(new Headers(init?.headers).get("Authorization")).toBe(`Bearer ${testToken}`);

    if (url.pathname === "/graphql") {
      const body = z
        .object({ query: z.string(), variables: z.object({ owner: z.string(), name: z.string() }) })
        .parse(JSON.parse(String(init?.body)));

      expect(body.variables).toEqual({ owner: "sample", name: "repo" });
      expect(body.query).toContain("query GitRetentionEvidence");

      return Response.json({ data: {} });
    }

    if (url.pathname === "/repos/sample/repo/branches") {
      const page = url.searchParams.get("page");

      if (page === "2") {
        return Response.json([{ name: "main", commit: { sha: base }, protected: true }]);
      }

      return new Response(
        JSON.stringify([{ name: "feature", commit: { sha: head }, protected: false }]),
        {
          status: 200,
          headers: {
            "content-type": "application/json",
            link: '<https://api.github.com/repos/sample/repo/branches?per_page=100&page=2>; rel="next"',
          },
        },
      );
    }

    throw new Error(`Unexpected fetch URL: ${url.href}`);
  });

  vi.stubGlobal("fetch", fetchMock);
  const args = gitRetentionArgs("sample/repo");
  expect(JSON.parse(await app.readGh(args, runId))).toEqual({ data: {} });
  const refs = branchListArgs("sample/repo");
  expect(JSON.parse(await app.readGh(refs, runId))).toEqual([
    [{ name: "feature", commit: { sha: head }, protected: false }],
    [{ name: "main", commit: { sha: base }, protected: true }],
  ]);
  await expect(app.readGh(branchListArgs("sample/.."), runId)).rejects.toThrow();
  await expect(app.readGh([...refs, "-f", "extra=yes"], runId)).rejects.toThrow();
  await app.readGh(
    args.map((a) => (a.startsWith("query=") ? a + " " : a)),
    runId,
  );
  expect(credentials.issue.mock.calls.map(([r]) => r)).toEqual([
    { repository: "sample/repo", operation: "git-retention-read", runId },
    { repository: "sample/repo", operation: "git-retention-read", runId },
    { repository: "sample/repo", operation: "discovery", runId },
  ]);
  await expect(app.readGh(gitRetentionArgs("sample/other"), runId)).rejects.toThrow(
    "not authorized",
  );
  expect(fetchMock).toHaveBeenCalledTimes(3);
  expect(command).toHaveBeenCalledTimes(1);

  fetchMock.mockResolvedValueOnce(
    new Response(JSON.stringify([]), {
      status: 200,
      headers: {
        "content-type": "application/json",
        link: '<https://example.invalid/repos/sample/repo/branches?page=2>; rel="next"',
      },
    }),
  );
  await expect(app.readGh(refs, runId)).rejects.toThrow("Incomplete GitHub branch list.");

  fetchMock.mockResolvedValueOnce(
    new Response("rate limited", {
      status: 403,
      headers: { "x-ratelimit-remaining": "0" },
    }),
  );
  await expect(app.readGh(args, runId)).rejects.toThrow("GitHub rate limit reached.");
});

describe("App merge gates", () => {
  it.each([
    { reviews: [] },
    { reviews: [{ ...approved[0]!, author_association: "NONE" }] },
    {
      reviews: [
        ...approved,
        { state: "DISMISSED", commit_id: head, user: { login: "reviewer", type: "User" } },
      ],
    },
    {
      reviews: [{ state: "APPROVED", commit_id: base, user: { login: "reviewer", type: "User" } }],
    },
    {
      reviews: [
        ...approved,
        { state: "CHANGES_REQUESTED", commit_id: head, user: { login: "other", type: "User" } },
      ],
    },
  ])("blocks missing, stale or conflicting human approval", async ({ reviews }) => {
    const requests = replies(passed, reviews);
    const result = await new GitHubAppAccess(provider()).merge(merge);
    expect(result.status).toBe("blocked");
    expect(requests.some((request) => request.method === "PUT")).toBe(false);
  });
  it("never merges an old PR with no checks", async () => {
    const requests = replies({ total_count: 0, check_runs: [] }, approved);
    expect((await new GitHubAppAccess(provider()).merge(merge)).status).toBe("pending");
    expect(requests.some((request) => request.method === "PUT")).toBe(false);
  });
  it.each([
    { total_count: 2, check_runs: [{ status: "completed", conclusion: "success" }] },
    { total_count: 1, check_runs: [{ status: "completed", conclusion: "neutral" }] },
    { total_count: 1, check_runs: [{ status: "in_progress", conclusion: null }] },
  ])("blocks incomplete or nonpositive check rollups", async (checks) => {
    const requests = replies(checks, approved);
    expect((await new GitHubAppAccess(provider()).merge(merge)).status).toBe("pending");
    expect(requests.some((request) => request.method === "PUT")).toBe(false);
  });
  it("stops a failing check without attempting a merge", async () => {
    const requests = replies(
      { total_count: 1, check_runs: [{ status: "completed", conclusion: "failure" }] },
      approved,
    );

    expect((await new GitHubAppAccess(provider()).merge(merge)).status).toBe("checks-failed");
    expect(requests.some((request) => request.method === "PUT")).toBe(false);
  });
  it("merges the exact approved SHA atomically and verifies completion", async () => {
    const requests = replies(passed, approved);
    expect((await new GitHubAppAccess(provider()).merge(merge)).status).toBe("merged");
    expect(requests.find((request) => request.method === "PUT")?.body).toEqual({
      sha: head,
      merge_method: "squash",
    });
  });
  it("rejects out-of-scope repositories and personal endpoints before issuing credentials", async () => {
    const p = provider();
    const app = new GitHubAppAccess(p);
    await expect(app.read(["api", "notifications?all=true"], runId)).rejects.toThrow(
      "repository-scoped",
    );
    await expect(app.read(["api", "repos/another/repo"], runId)).rejects.toThrow("not authorized");
    await expect(
      app.request("sample/repo", "pr-read", runId, "repos/sample/repository/pulls"),
    ).rejects.toThrow("outside");
    await expect(
      app.request("sample/repo", "pr-read", runId, "repos/sample/repo/%2e%2e/private"),
    ).rejects.toThrow("outside");
    await expect(
      app.request("sample/repo", "pr-read", runId, "repos/sample/repo/../private"),
    ).rejects.toThrow("outside");
    expect(p.issue).not.toHaveBeenCalled();
  });
});
