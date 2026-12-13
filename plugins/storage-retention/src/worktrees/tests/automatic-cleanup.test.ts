import { execFileSync } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  rm,
  writeFile,
  access,
  realpath,
} from "node:fs/promises";
import { tmpdir, devNull } from "node:os";
import { join } from "node:path";
import { it, expect, onTestFinished } from "vitest";
import { experimental_createHostEntryHarness } from "@omnyo/plugin-sdk/testing/host";
import host from "../../host.js";
import { cleanIntegrated } from "../automatic-cleanup.js";
import { githubOrigin, inspectRepo } from "../git.js";
import type { Candidate } from "../retention-policy.js";

async function setup(squash = true) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "retention-local-")),
  );

  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const repo = join(root, "repo");
  const folder = join(root, "linked");

  function run(cwd: string, ...args: string[]) {
    return execFileSync("git", ["-C", cwd, ...args], {
      env: {
        ...process.env,
        GIT_CONFIG_GLOBAL: devNull,
        GIT_CONFIG_NOSYSTEM: "1",
      },
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  }

  const git = (...args: string[]) => run(repo, ...args);
  const topic = (...args: string[]) => run(folder, ...args);
  run(root, "init", "-b", "main", repo);
  git("config", "user.email", "test@example.invalid");
  git("config", "user.name", "Git Retention Test");
  git("remote", "add", "origin", "git@github.com:Owner/Repo.git");
  await writeFile(join(repo, ".gitignore"), "coverage\n");
  git("add", ".");
  git("commit", "-m", "base");
  git("worktree", "add", "-b", "feat/topic", folder);
  await writeFile(join(folder, "feature"), "feature");
  topic("add", ".");
  topic("commit", "-m", "topic");
  const head = topic("rev-parse", "HEAD");

  if (squash) {
    git("merge", "--squash", "feat/topic");
    git("commit", "-m", "integrated");
  } else git("merge", "--no-ff", "-m", "integrated", "feat/topic");
  const merge = git("rev-parse", "HEAD");

  const candidate: Candidate = {
    projectId: "test",
    projectName: "Test",
    repo,
    folder,
    githubRepo: "owner/repo",
    retainedHead: merge,
    removeBranch: true,
    pull: {
      branch: "feat/topic",
      base: "main",
      head,
      merge,
      number: 8,
      mergedAt: new Date().toISOString(),
      live: false,
    },
  };

  return { root, repo, folder, git, topic, head, merge, candidate, run };
}

const idle = async () => ({ kind: "idle" }) as const;

for (const squash of [true, false]) {
  it(`removes a clean linked checkout then its exact ${squash ? "squashed" : "merged"} branch without touching main`, async () => {
    const { candidate, git, head, merge, folder } = await setup(squash);
    const result = await cleanIntegrated(candidate, [], new Set(), idle);
    expect(result.skipped).toEqual([]);
    expect(result.removed.map((a) => a.kind)).toEqual(["folder", "branch"]);
    expect(git("branch", "--format=%(refname:short)")).toEqual("main");
    expect(git("rev-parse", "main")).toEqual(merge);
    expect(git("worktree", "list", "--porcelain")).not.toContain(folder);
    await expect(access(folder)).rejects.toMatchObject({ code: "ENOENT" });

    if (squash)
      expect(git("rev-parse", "refs/omnyo/merged/" + head)).toEqual(head);
  });
}

it("rechecks the primary checkout if it became a submodule after verification", async () => {
  const { root, repo, folder, candidate, run, git, head, merge } =
    await setup();

  expect((await inspectRepo(repo, [])).submodule).toBeFalsy();
  run(root, "init", "-b", "main");
  run(
    root,
    "update-index",
    "--add",
    "--cacheinfo",
    "160000," + merge + ",repo",
  );
  expect((await inspectRepo(folder, [])).submodule).toBe(true);
  const result = await cleanIntegrated(candidate, [], new Set(), idle);
  expect(result.removed).toEqual([]);
  expect(result.skipped).toHaveLength(2);
  expect(git("rev-parse", "feat/topic")).toBe(head);
  await access(folder);
});

it("rechecks ownership on the host even when inventory selected only one of two projects", async () => {
  const { candidate, repo, folder, git, head } = await setup();
  git("worktree", "remove", "--", folder);
  const hostId = "fixture";

  const project = {
    name: candidate.projectName,
    id: candidate.projectId,
    sources: [{ hostId, path: repo }],
    repositories: [repo],
  };

  const harness = experimental_createHostEntryHarness(host);
  onTestFinished(() => harness.experimental_dispose());

  const inventory = (projects: (typeof project)[]) =>
    harness.experimental_call("inventory", {
      request: null,
      metadata: { hostId, projects, chatTargets: [], environments: [] },
    });

  const clean = (projects: (typeof project)[]) =>
    harness.experimental_call("cleanIntegrated", {
      request: { ...candidate, folder: null },
      metadata: { hostId, projects, chatTargets: [], environments: [] },
    });

  const overlap = [project, { ...project, id: "other" }];
  await expect(inventory(overlap)).resolves.toMatchObject({
    entries: [{ path: repo, projectId: project.id, shared: true }],
  });
  await expect(clean(overlap)).rejects.toThrow(/multiple projects/);
  expect(git("rev-parse", "feat/topic")).toEqual(head);
  git("worktree", "add", "--detach", folder, "main");

  const linked = [
    project,
    { ...project, id: "sibling", sources: [{ hostId, path: folder }] },
  ];

  await expect(inventory(linked)).resolves.toMatchObject({
    entries: expect.arrayContaining([
      expect.objectContaining({ path: repo, shared: true }),
    ]),
  });
  await expect(clean(linked)).rejects.toThrow(/multiple projects/);
  expect(git("rev-parse", "feat/topic")).toEqual(head);
  await expect(clean([project])).resolves.toMatchObject({
    removed: [{ kind: "branch", target: "feat/topic" }],
    skipped: [],
  });
  expect(git("rev-parse", "refs/omnyo/merged/" + head)).toEqual(head);
});

it("keeps a clean checkout recreated after the merge even at the same tip", async () => {
  const { candidate, folder, git, head } = await setup();
  git("worktree", "remove", "--", folder);
  git("worktree", "add", folder, "feat/topic");
  const result = await cleanIntegrated(candidate, [], new Set(), idle);
  expect(result.removed).toEqual([]);
  expect(git("rev-parse", "feat/topic")).toEqual(head);
  await access(folder);
});

it("keeps files created while checking the worktree for processes", async () => {
  const { candidate, folder } = await setup();
  let probes = 0;

  const result = await cleanIntegrated(candidate, [], new Set(), async () => {
    if (++probes === 2) await writeFile(join(folder, "coverage"), "preserve");

    return idle();
  });

  expect(result.removed).toEqual([]);
  await access(join(folder, "coverage"));
});

it("rechecks live consumers, file state, active chats, and branch tips at cleanup", async () => {
  const { folder, candidate, git, topic, head } = await setup();

  for (const kind of ["busy", "unknown"] as const) {
    const result = await cleanIntegrated(
      candidate,
      [],
      new Set(),
      async () => ({ kind, message: "held" }),
    );

    expect(result.removed).toEqual([]);
  }

  expect(
    (await cleanIntegrated(candidate, [folder], new Set(), idle)).removed,
  ).toEqual([]);
  expect(
    (await cleanIntegrated(candidate, [], new Set(["feat/topic"]), idle))
      .removed,
  ).toEqual([]);

  for (const [file, reason] of [
    ["coverage", "Ignored files"],
    ["untracked", "Uncommitted files"],
  ] as const) {
    await writeFile(join(folder, file), "do not touch");
    const result = await cleanIntegrated(candidate, [], new Set(), idle);
    expect(result.removed).toEqual([]);
    expect(result.skipped[0]?.reason).toContain(reason);
    await rm(join(folder, file));
  }

  expect(git("rev-parse", "feat/topic")).toEqual(head);
  topic("commit", "--allow-empty", "-m", "late update");
  expect(
    (await cleanIntegrated(candidate, [], new Set(), idle)).removed,
  ).toEqual([]);
  expect(git("rev-parse", "feat/topic")).not.toEqual(head);
  await access(folder);
});

it("keeps a unique reflog commit even with a matching squash diff", async () => {
  const { candidate, topic, head, folder } = await setup();
  topic("commit", "--allow-empty", "-m", "unique");
  topic("reset", "--soft", head);
  const result = await cleanIntegrated(candidate, [], new Set(), idle);
  expect(result.removed).toEqual([]);
  expect(result.skipped[0]?.reason).toMatch(/history|recovery/i);
  await access(folder);
});

it("keeps a branch with local activity after merge, even at the same tip", async () => {
  const { candidate, git, head } = await setup();
  candidate.pull.mergedAt = new Date(Date.now() - 60_000).toISOString();
  expect(
    (await cleanIntegrated(candidate, [], new Set(), idle)).removed,
  ).toEqual([]);
  expect(git("rev-parse", "feat/topic")).toEqual(head);
});

it("keeps a branch being rebased in a detached worktree", async () => {
  const { candidate, git, head, topic } = await setup();
  topic("switch", "--detach");

  const operation = join(
    topic("rev-parse", "--absolute-git-dir"),
    "rebase-merge",
  );

  await mkdir(operation);
  await writeFile(join(operation, "head-name"), "refs/heads/feat/topic\n");

  const result = await cleanIntegrated(
    { ...candidate, folder: null },
    [],
    new Set(),
    idle,
  );

  expect(result.removed).toEqual([]);
  expect(git("rev-parse", "feat/topic")).toEqual(head);
});

it("holds an unmatched origin and a changed default tip, and honors folder-only cleanup", async () => {
  const { candidate, git, repo, head } = await setup();
  git("remote", "set-url", "origin", "https://github.com/else/repo.git");
  expect(
    (await cleanIntegrated(candidate, [], new Set(), idle)).removed,
  ).toEqual([]);
  git("remote", "set-url", "origin", "https://github.com/owner/repo.git");
  expect(await githubOrigin(repo)).toEqual("owner/repo");

  const result = await cleanIntegrated(
    { ...candidate, removeBranch: false },
    [],
    new Set(),
    idle,
  );

  expect(result.removed.map((item) => item.kind)).toEqual(["folder"]);
  git("commit", "--allow-empty", "-m", "main moved");
  expect(
    (await cleanIntegrated({ ...candidate, folder: null }, [], new Set(), idle))
      .removed,
  ).toEqual([]);
  expect(git("rev-parse", "feat/topic")).toEqual(head);
});
