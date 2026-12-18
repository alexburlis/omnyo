import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { batch, integrate, synchronize } from "./release-batch.mjs";
import { gitAt } from "./lib/release-review.mjs";

async function fixture(t) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "release-batch-")));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const cwd = join(dir, "repo");
  await mkdir(cwd);
  const git = gitAt(cwd);
  await git("init", "-b", "main");
  await git("config", "user.email", "release@example.invalid");
  await git("config", "user.name", "test");
  await git("config", "commit.gpgsign", "false");

  async function commit(name, data = name) {
    await writeFile(join(cwd, name), data);
    await git("add", name);
    await git("commit", "-m", name);

    return git("rev-parse", "HEAD");
  }

  for (const path of ["apps/desktop", "packages/omnyo-app"]) {
    await mkdir(join(cwd, path), { recursive: true });
    await commit(path + "/package.json", '{"version":"1.0.0"}');
  }

  const base = await commit("base");
  const shared = await commit("shared");
  const sources = [];

  for (let n = 1; n <= 6; n++) {
    await git("switch", "--detach", n <= 2 ? shared : base);
    const head = await commit("source-" + n);
    sources.push({
      number: n,
      head,
      ref: "source-" + n,
      author: "author",
      target: "main",
      blocked: null,
    });
  }

  await git("branch", "-f", "main", base);
  await git("switch", "main");
  let remote = base;
  const calls = [];
  let pull;

  const effects = {
    git,
    policy: async () => ({ base: remote, policy: "rules" }),
    fetch: async () => {},
    checks: async () => {},
    list: async () => sources,
    view: async () => pull,
    worktree: async (head, fn) => {
      const lane = join(dir, "lane");
      await git("worktree", "add", "--detach", lane, head);
      const result = await fn(lane);
      await git("worktree", "remove", lane);

      return result;
    },
    plan: async (path) => ({
      version: JSON.parse(
        await gitAt(path)("show", "HEAD:apps/desktop/package.json"),
      ).version,
      channels: [{ id: "public-mac", status: "required" }],
    }),
    lookup: async () => (pull ? [pull] : []),
    push: async (branch, head) => {
      calls.push("push");
      pull = {
        number: 7,
        state: "OPEN",
        headRefName: branch,
        headRefOid: head,
        baseRefName: "main",
        isCrossRepository: false,
        isDraft: false,
      };
    },
    create: async () => calls.push("create"),
    checkMerge: async () => calls.push("check"),
    merge: async (number, head, subject) => {
      calls.push("merge");
      remote = await git(
        "commit-tree",
        await git("rev-parse", head + "^{tree}"),
        "-p",
        remote,
        "-m",
        subject,
      );
      pull = { ...pull, state: "MERGED", mergeCommit: { oid: remote } };
    },
    synchronize: async () => "synchronized",
  };

  const opts = { out: join(dir, "out"), prs: "all", tests: "local suite" };

  return {
    git,
    effects,
    calls,
    opts,
    base,
    commit,
    sources,
    move: (sha) => {
      remote = sha;
    },
  };
}

const open = (m) => ({
  manifest: m.manifest,
  expect: m.expect,
  "approve-open": true,
});

const merge = (m) => ({
  ...open(m),
  "approve-merge": true,
  "accept-base-race": true,
});

test("six reviewed Git heads, shared commits, one PR, one merge check and durable squash coverage", async (t) => {
  const { git, effects, calls, opts, sources, move } = await fixture(t);

  const preview = await batch(
    "preview",
    { ...opts, dependencies: '{"1":[2]}' },
    effects,
  );

  assert.deepEqual(
    preview.steps.map((s) => s.number),
    [2, 1, 3, 4, 5, 6],
  );
  assert.equal(preview.subject, "Release Omnyo 1.0.1");
  assert.equal(
    (await git("ls-tree", "--name-only", preview.head))
      .split("\n")
      .filter((x) => x.startsWith("source-")).length,
    6,
  );
  assert.equal(await git("status", "--porcelain"), "");
  await assert.rejects(
    batch("open", { ...open(preview), expect: "stale" }, effects),
    /digest/u,
  );
  assert.deepEqual(calls, []);
  const published = await batch("open", open(preview), effects);
  assert.equal(
    (await batch("open", open(preview), effects)).expect,
    published.expect,
  );
  await assert.rejects(
    batch("merge", { ...merge(published), "accept-base-race": false }, effects),
    /atomically/u,
  );
  const result = await batch("merge", merge(published), effects);
  await batch("merge", merge(published), effects);
  assert.deepEqual(calls, ["push", "create", "check", "merge"]);
  move(
    await git(
      "commit-tree",
      await git("rev-parse", preview.base + "^{tree}"),
      "-p",
      result.commit,
      "-m",
      "revert",
    ),
  );
  sources[0].head = await git(
    "commit-tree",
    preview.tree,
    "-p",
    sources[0].head,
    "-m",
    "advanced",
  );
  const blocked = await batch("preview", opts, effects);
  assert.equal(blocked.phase, "blocked");
  assert.match(blocked.report[0].reason, /advanced covered/u);
  assert.equal(blocked.report.filter((p) => p.state === "covered").length, 5);
});

test("real conflict, cycle, unselected dependency, dirty shared checkout and intake exclusions", async (t) => {
  const { git, base, sources, commit, effects, opts } = await fixture(t);
  await git("switch", "--detach", base);
  const a = await commit("same", "one");
  await git("switch", "--detach", base);
  const b = await commit("same", "two");
  await assert.rejects(
    integrate(git, base, [
      { ...sources[0], head: a },
      { ...sources[1], head: b },
    ]),
    /Conflict/u,
  );
  await assert.rejects(
    integrate(git, base, sources.slice(0, 2), { 1: [2], 2: [1] }),
    /cycle/u,
  );
  await assert.rejects(
    integrate(git, base, sources.slice(0, 2), { 1: [5] }),
    /Unreviewed/u,
  );
  await git("switch", "--detach", base);
  const c = await commit("base", "change");
  await commit("base", "base");
  const d = await commit("unrelated");
  await assert.rejects(
    integrate(git, base, [
      { ...sources[0], head: c },
      { ...sources[1], head: d },
    ]),
    /cancelled earlier content/u,
  );
  await git("switch", "main");
  await git("mv", "base", "dirty");
  assert.match(await synchronize(base, git), /dirty/u);
  sources[0].blocked = "draft";
  assert.equal((await batch("preview", opts, effects)).phase, "blocked");
});

test("observed drift or red checks prevent mutation even after overlay check", async (t) => {
  const { effects, calls, opts, sources, base, move } = await fixture(t);
  const preview = await batch("preview", opts, effects);
  move(preview.head);
  await assert.rejects(batch("open", open(preview), effects), /changed/u);
  move(base);
  const published = await batch("open", open(preview), effects);
  await assert.rejects(
    batch("merge", merge(published), {
      ...effects,
      checks: async () => {
        throw new Error("failed check");
      },
    }),
    /failed check/u,
  );
  effects.checkMerge = async () => {
    sources[0].head = base;
  };

  await assert.rejects(batch("merge", merge(published), effects), /changed/u);
  assert.deepEqual(calls, ["push", "create"]);
});
