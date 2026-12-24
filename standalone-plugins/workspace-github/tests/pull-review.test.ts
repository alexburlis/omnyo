import plugin from "../server.js";
import { createFakePluginHost } from "../testing/plugin-host.js";
import { it, expect, vi } from "vitest";
import { annotate, discussions } from "../review-files.js";
import {
  applyReview,
  changedPaths,
  decision,
  focusPrompt,
  reviewContext,
  type Decision,
} from "../pull-review.js";
import { parseSubPath, routeToSubPath } from "../app-logic.js";
import { discoveryContract } from "../host-contract.js";

const head = "a".repeat(40);

const base = "b".repeat(40);

const previous = "c".repeat(40);

const target = { repo: "acme/widgets", number: 3, head, base, login: "pat" };

const file = {
  path: "lib/index.ts",
  status: "modified",
  additions: 2,
  deletions: 1,
  patch: "@@ -10,3 +10,4 @@ fn\n before\n-old\n+new\n+more\n after\n",
};

const thread = {
  path: file.path,
  id: 42,
  side: "RIGHT" as const,
  line: 11,
  diffHunk: "",
  comments: [],
};

it("anchors each side, preserves line offsets and keeps historical comments off changed lines", () => {
  const threads = discussions(
    [
      thread,
      { ...thread, id: 43, side: "LEFT" },
      { ...thread, id: 44, line: null, originalLine: 10 },
      { ...thread, id: 45 },
    ],
    {
      login: "pat",
      personal: true,
      previous: null,
      partial: false,
      commits: [],
      threads: [
        { id: 42, resolved: false, outdated: false },
        { id: 43, resolved: false, outdated: false },
        { id: 45, resolved: false, outdated: true },
      ],
    },
  );

  const { sections, unplaced } = annotate(file, threads);
  expect(sections.map((s) => s.threads.map((t) => t.id))).toEqual([[43], [42], []]);
  expect(sections.at(-1)?.patch).toContain("@@ -12,1 +12,2 @@");
  expect(sections.flatMap((s) => s.anchors.map((a) => [a.side, a.line]))).toEqual([
    ["RIGHT", 10],
    ["LEFT", 11],
    ["RIGHT", 11],
    ["RIGHT", 12],
    ["RIGHT", 13],
  ]);
  expect(unplaced.map((t) => t.id)).toEqual([44, 45]);
  expect(annotate({ ...file, patch: null }, threads).unplaced).toEqual(threads);
});

it("round trips work-linked full review paths", () => {
  const path = "pulls/acme/widgets/3/work/key-3/files";
  expect(routeToSubPath(parseSubPath(path))).toBe(path);
  expect(parseSubPath("issues/acme/widgets/3/files")).toEqual({ view: "list" });
});

const viewer = { login: "pat" };

const pr = {
  headRefOid: head,
  baseRefOid: base,
  state: "OPEN",
  isDraft: false,
  author: { login: "alex" },
};

const pageInfo = { hasPreviousPage: false };

it("distinguishes personal review revisions, partial history and company access", async () => {
  const pullRequest = {
    ...pr,
    commits: { pageInfo, nodes: [] },
    reviews: {
      pageInfo,
      nodes: [
        { author: viewer, state: "APPROVED", submittedAt: "2026-01-02", commit: { oid: previous } },
        { author: pr.author, state: "COMMENTED", submittedAt: "2026-01-03", commit: { oid: head } },
      ],
    },
    reviewThreads: {
      pageInfo: { hasPreviousPage: true },
      nodes: [
        {
          isResolved: true,
          isOutdated: false,
          comments: { nodes: [{ fullDatabaseId: "4294967297" }] },
        },
      ],
    },
  };

  const read = async () => JSON.stringify({ data: { viewer, repository: { pullRequest } } });
  expect(await reviewContext(target, true, read)).toMatchObject({
    partial: true,
    previous,
    threads: [{ id: 4294967297, resolved: true, outdated: false }],
  });
  expect((await reviewContext(target, false, read)).previous).toBeNull();
  await expect(reviewContext({ ...target, head: previous }, true, read)).rejects.toThrow("changed");

  const compare = async (status: string, count: number) =>
    changedPaths(target.repo, previous, head, async (args) => {
      discoveryContract.gh.input.parse({ args, timeoutMs: 1000 });

      return JSON.stringify({ status, files: Array(count).fill({ filename: file.path }) });
    });

  expect(await compare("ahead", 1)).toEqual([file.path]);
  await expect(compare("diverged", 1)).rejects.toThrow("incomplete");
  await expect(compare("ahead", 300)).rejects.toThrow("incomplete");
});

function request(current = pr, username = "pat", commit = head) {
  return vi.fn(async (args: string[]) => {
    discoveryContract.gh.input.parse({ args, timeoutMs: 30000 });

    if (args[1] === "view") return JSON.stringify(current);

    if (args[1] === "user") return JSON.stringify({ login: username });

    if (args[3]?.endsWith("/replies")) return JSON.stringify({ in_reply_to_id: 42, id: 46 });

    return JSON.stringify({
      commit_id: commit,
      user: viewer,
      state: args.includes("event=APPROVE")
        ? "APPROVED"
        : args.includes("event=REQUEST_CHANGES")
          ? "CHANGES_REQUESTED"
          : "COMMENTED",
    });
  });
}

it("checks account, head, base, draft and self-review before writing", async () => {
  for (const read of [
    request({ ...pr, headRefOid: previous }),
    request({ ...pr, baseRefOid: previous }),
    request(pr, "someone"),
    request({ ...pr, isDraft: true }),
    request({ ...pr, author: viewer }),
    request({ ...pr, state: "CLOSED" }),
  ]) {
    await expect(applyReview({ ...target, action: { kind: "APPROVE" } }, read)).rejects.toThrow();
    expect(read).toHaveBeenCalledTimes(2);
  }

  await expect(
    applyReview({ ...target, action: { kind: "APPROVE" } }, request(pr, "pat", previous)),
  ).rejects.toThrow();
  expect(decision.safeParse({ kind: "REQUEST_CHANGES", body: " " }).success).toBe(false);
});

it("sends one scoped action and rejects arbitrary POSTs or injected fields", async () => {
  const actions: Decision[] = [
    { kind: "APPROVE" },
    { kind: "REQUEST_CHANGES", body: "Add test" },
    { kind: "COMMENT", body: "ok" },
    { kind: "COMMENT", anchor: { path: file.path, line: 11, side: "RIGHT" }, body: "@test" },
    { kind: "reply", body: "thanks", commentId: 42 },
    { kind: "reviewer", login: "alice", remove: false },
    { kind: "reviewer", login: "alice", remove: true },
    { kind: "draft", draft: true },
  ];

  for (const action of actions) {
    const read = request();
    await applyReview({ ...target, action }, read);
    expect(read).toHaveBeenCalledTimes(3);
    const args = read.mock.calls[2]![0];

    if (args[3]?.endsWith("/reviews")) expect(args).toContain("commit_id=" + head);

    if (action.kind === "COMMENT" && action.anchor) expect(args).toContain("comments[][line]=11");

    for (const bad of [
      [...args, "--input", "payload"],
      ["api", "--method", "POST", "repos/acme/widgets/issues", "-f", "body=x"],
    ]) {
      expect(discoveryContract.gh.input.safeParse({ args: bad, timeoutMs: 30000 }).success).toBe(
        false,
      );
    }
  }
});

it("pins private agent tasks to the requested PR and context", () => {
  for (const target of [
    { kind: "fix" as const, check: "ci" },
    { kind: "explain" as const, path: file.path, hunk: "@@ -10 +10 @@" },
    { kind: "address" as const, commentId: 42 },
  ]) {
    const prompt = focusPrompt("acme/widgets", 3, { head, target });
    expect(prompt).toContain(head);
    expect(prompt).toContain(JSON.stringify(target));
    expect(prompt).toContain("Do not post");
  }
});

it("reuses patches only for matching base and head and never treats an original line as current", async () => {
  let files = 0;

  const { api, harness } = createFakePluginHost({
    sdk: {
      hosts: { list: async () => [] },
      system: { config: async () => ({ primaryHostId: "host_server" }) },
      projects: { list: async () => [] },
      plugins: { getSettings: async () => ({ ok: true, schema: {}, values: {} }) },
    },
    experimental_callHostRpc: async (call) => {
      if (call.method === "authStatus") return { state: "ready", error: null };

      if (call.method !== "gh") return { repos: [], problems: [] };
      const { args } = discoveryContract.gh.input.parse(call.input);

      if (args[1] === "view")
        return {
          stdout: JSON.stringify({
            ...pr,
            number: 3,
            title: "Update",
            body: "",
            url: "https://github.com/acme/widgets/pull/3",
            createdAt: "2026-01-01",
            headRefName: "task",
            baseRefName: "main",
            additions: 2,
            deletions: 1,
            changedFiles: 1,
            reviewDecision: "",
            mergeStateStatus: "CLEAN",
          }),
        };

      if (args[1]?.includes("/files?")) {
        files++;

        return { stdout: JSON.stringify([[{ ...file, filename: file.path }]]) };
      }

      if (args[1]?.includes("/comments?"))
        return {
          stdout: JSON.stringify([
            [
              {
                id: 42,
                path: file.path,
                line: null,
                original_line: 11,
                side: "RIGHT",
                diff_hunk: "",
                body: "note",
                created_at: "2026-01-01",
              },
            ],
          ]),
        };
      throw new Error("Unexpected request");
    },
  });

  try {
    await plugin(api);
    const input = { repo: target.repo, number: target.number };
    expect(await harness.behavior.callRpc("getPull", input)).toMatchObject({
      pull: {
        files: [{ patch: file.patch }],
        reviewThreads: [{ line: null, originalLine: 11, id: 42 }],
      },
    });
    expect(
      await harness.behavior.callRpc("getPull", { ...input, cached: { head, base } }),
    ).toMatchObject({ filesUnchanged: true, pull: { files: [] } });
    expect(files).toBe(1);

    for (const cached of [
      { head, base: previous },
      { base, head: previous },
    ])
      expect(await harness.behavior.callRpc("getPull", { ...input, cached })).toMatchObject({
        filesUnchanged: false,
        pull: { files: [{ patch: file.patch }] },
      });
    expect(files).toBe(3);
  } finally {
    await harness.lifecycle.dispose();
  }
});
