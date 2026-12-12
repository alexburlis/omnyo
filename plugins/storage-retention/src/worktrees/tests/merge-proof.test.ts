import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { devNull, tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished } from "vitest";
import { proveLanding } from "../merge-proof.js";

async function repository() {
  const repo = await mkdtemp(join(tmpdir(), "worktree-squash-"));
  onTestFinished(() => rm(repo, { recursive: true, force: true }));

  function git(...args: string[]) {
    return execFileSync("git", ["-C", repo, ...args], {
      encoding: "utf8",
      env: {
        ...process.env,
        GIT_CONFIG_GLOBAL: devNull,
        GIT_CONFIG_NOSYSTEM: "1",
      },
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  }

  function commit(message: string) {
    git("commit", "-m", message);

    return git("rev-parse", "HEAD");
  }

  async function add(name: string, value: string | Buffer) {
    await writeFile(join(repo, name), value);
    git("add", "--", name);
  }

  git("init", "-b", "main");
  git("config", "user.name", "Fixture");
  git("config", "user.email", "fixture@example.invalid");
  git("config", "commit.gpgsign", "false");
  await add("tracked", "before\n");
  await add("retire me", "obsolete\n");
  const base = commit("base");

  return { repo, git, add, commit, base };
}

it("proves an exact squash with unrelated changes before and after the merge", async () => {
  const { repo, git, add, commit } = await repository();
  git("switch", "-c", "topic");
  await add("tracked", "first draft\n");
  commit("draft");
  await add("tracked", "final\n");
  await add("new file.bin", Buffer.from([255, 0, 1]));
  git("rm", "retire me");
  const head = commit("finish");
  git("switch", "main");
  await add("parallel", "unrelated\n");
  const parent = commit("parallel");
  git("merge", "--squash", "topic");
  const merge = commit("squash (#42)");

  expect(await proveLanding(repo, head, merge, merge)).toBe("squash");

  await add("parallel", "newer\n");
  const retainedHead = commit("parallel again");
  const refs = git("show-ref");

  expect(await proveLanding(repo, head, retainedHead, merge)).toBe("squash");
  expect(git("show-ref")).toBe(refs);
  expect(git("status", "--porcelain")).toBe("");
  expect(await proveLanding(repo, head, parent, merge)).toBeNull();
  expect(await proveLanding(repo, "topic", retainedHead, merge)).toBeNull();

  await add("tracked", "replaced\n");
  const changed = commit("later edit");
  expect(await proveLanding(repo, head, changed, merge)).toBeNull();
});

it("rejects partial commits even when the final tree and messages match", async () => {
  const { repo, git, add, commit } = await repository();
  git("switch", "-c", "topic");
  await add("tracked", "final\n");
  const first = commit("step 1");
  await add("second", "also needed\n");
  const head = commit("step 2");
  git("switch", "main");
  git("cherry-pick", "--no-commit", first);
  const partial = commit("squash (#42)");
  git("cherry-pick", "--no-commit", head);
  const remainder = commit("squash (#42)");

  expect(git("rev-parse", "HEAD^{tree}")).toBe(
    git("rev-parse", "topic^{tree}"),
  );
  expect(await proveLanding(repo, head, remainder, partial)).toBeNull();
  expect(await proveLanding(repo, head, remainder, remainder)).toBeNull();
});

it("requires the exact aggregate including modes, whitespace and every path", async () => {
  const { repo, git, add, commit, base } = await repository();
  git("switch", "-c", "topic");
  await add("tracked", "keep two  spaces\n");
  const head = commit("topic");

  git("switch", "-c", "whitespace", base);
  await add("tracked", "keep two spaces\n");
  const wrongText = commit("squash (#42)");
  expect(await proveLanding(repo, head, wrongText, wrongText)).toBeNull();

  git("switch", "-c", "extra-path", base);
  await add("tracked", "keep two  spaces\n");
  await add("extra", "not in PR\n");
  const extra = commit("squash (#42)");
  git("replace", extra, head);
  expect(await proveLanding(repo, head, extra, extra)).toBeNull();

  git("replace", "-d", extra);
  git("switch", "main");
  await add("tracked", "keep two  spaces\n");
  git("update-index", "--chmod=+x", "tracked");
  const wrongMode = commit("squash (#42)");
  expect(await proveLanding(repo, head, wrongMode, wrongMode)).toBeNull();
});

it("rejects an empty squash and ambiguous merge bases", async () => {
  const { repo, git, add, commit, base } = await repository();
  const tree = git("rev-parse", "HEAD^{tree}");

  const make = (subject: string, content: string, ...parents: string[]) =>
    git(
      "commit-tree",
      content,
      ...parents.flatMap((id) => ["-p", id]),
      "-m",
      subject,
    );

  const left = make("left", tree, base);
  const right = make("right", tree, base);
  expect(await proveLanding(repo, left, right, right)).toBeNull();

  await add("tracked", "after\n");
  commit("topic");
  const changed = git("rev-parse", "HEAD^{tree}");

  const head = make("topic merge", changed, left, right);
  const parent = make("target merge", tree, right, left);
  const merge = make("squash", changed, parent);
  expect(git("merge-base", "--all", head, parent).split("\n")).toHaveLength(2);
  expect(await proveLanding(repo, head, merge, merge)).toBeNull();
});

it("requires the reported merge to be reachable even for fast-forwarded heads", async () => {
  const { repo, git, add, commit, base } = await repository();
  git("switch", "-c", "topic");
  await add("new", "topic\n");
  const head = commit("topic");
  expect(await proveLanding(repo, head, base, head)).toBeNull();
  expect(await proveLanding(repo, head, head, head)).toBe("ancestor");

  git("switch", "main");
  await add("other", "parallel\n");
  const parent = commit("other");
  git("merge", "--no-ff", "-m", "regular merge", "topic");
  const merge = git("rev-parse", "HEAD");
  expect(await proveLanding(repo, head, merge, merge)).toBe("ancestor");
  expect(await proveLanding(repo, head, merge, head)).toBe("ancestor");
  expect(await proveLanding(repo, head, parent, merge)).toBeNull();
  expect(await proveLanding(repo, head, merge, parent)).toBeNull();
});
