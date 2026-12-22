import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import {
  acquireReleaseLaneLease,
  leasePathForLane,
  prepareReleaseLane,
  readReleaseLaneLease,
  releaseReleaseLaneLease,
  sha256Hex,
} from "./release-lane.mjs";
import { runManaged } from "./lib/release-review.mjs";
import { DEFAULT_MAC_PREPARE_LOCAL_MINUTES } from "./lib/release-candidate-channels.mjs";
import { macPrepareTimeoutMs } from "./lib/release-workers.mjs";

function git(cwd, ...args) {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

async function setupRepo(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "release-lane-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const sourceRepo = join(root, "repo");
  const laneDir = join(root, "lane");
  await mkdir(sourceRepo, { recursive: true });
  git(sourceRepo, "init", "-b", "main");
  git(sourceRepo, "config", "commit.gpgsign", "false");
  git(sourceRepo, "config", "user.email", "test@example.com");
  git(sourceRepo, "config", "user.name", "Test User");
  await writeFile(
    join(sourceRepo, "pnpm-lock.yaml"),
    "lockfileVersion: '9.0'\n",
  );
  await writeFile(join(sourceRepo, ".gitignore"), "node_modules\n");
  git(sourceRepo, "add", ".");
  git(sourceRepo, "commit", "-m", "Commit A");
  const commitA = git(sourceRepo, "rev-parse", "HEAD");
  await writeFile(join(sourceRepo, "note.txt"), "second\n");
  git(sourceRepo, "add", ".");
  git(sourceRepo, "commit", "-m", "Commit B");
  const commitB = git(sourceRepo, "rev-parse", "HEAD");
  git(sourceRepo, "worktree", "add", "--detach", laneDir, commitA);

  await mkdir(join(laneDir, "node_modules", ".bin"), { recursive: true });
  const lockHash = sha256Hex(await readFile(join(laneDir, "pnpm-lock.yaml")));
  await writeFile(
    join(laneDir, "node_modules", ".omnyo-lockfile.sha256"),
    lockHash + "\n",
  );

  return { root, sourceRepo, laneDir, commitA, commitB };
}

test("active checkout lease blocks switching to another commit while keeping worktree clean", async (t) => {
  const { sourceRepo, laneDir, commitA, commitB } = await setupRepo(t);

  const lease = await acquireReleaseLaneLease({
    laneDir,
    sourceRepo,
    owner: "public-mac-release",
    generationId: "gen-1",
    commit: commitA,
  });

  assert.equal(lease.active, true);
  assert.equal(git(laneDir, "status", "--porcelain"), "");
  assert.ok(
    (await leasePathForLane(laneDir, sourceRepo)).includes(
      "release-lane-leases",
    ),
  );

  const aliasRoot = join(sourceRepo, "..", "alias-root");
  await symlink(join(sourceRepo, ".."), aliasRoot);
  const missingReal = join(sourceRepo, "..", "missing-parent", "absent-lane");
  const missingAlias = join(aliasRoot, "missing-parent", "absent-lane");
  const beforeReal = await leasePathForLane(missingReal, sourceRepo);
  const beforeAlias = await leasePathForLane(missingAlias, sourceRepo);
  assert.equal(beforeReal, beforeAlias);
  await mkdir(missingReal, { recursive: true });
  assert.equal(await leasePathForLane(missingReal, sourceRepo), beforeReal);
  assert.equal(await leasePathForLane(missingAlias, sourceRepo), beforeReal);
  assert.ok(
    beforeReal.startsWith(
      join(sourceRepo, ".git", "omnyo-cache", "release-lane-leases"),
    ),
  );

  await assert.rejects(
    prepareReleaseLane({
      sourceRepo,
      laneDir,
      commit: commitB,
      skipFetch: true,
    }),
    /leased by "public-mac-release"/u,
  );
  assert.equal(git(laneDir, "rev-parse", "HEAD"), commitA);

  await assert.rejects(
    prepareReleaseLane({
      sourceRepo,
      laneDir,
      commit: commitB,
      skipFetch: true,
      leaseOwner: "public-mac-release",
      generationId: "gen-1",
    }),
    new RegExp(`leased by "public-mac-release".*commit=${commitA}`, "u"),
  );

  const same = await prepareReleaseLane({
    sourceRepo,
    laneDir,
    commit: commitA,
    skipFetch: true,
    leaseOwner: "public-mac-release",
    generationId: "gen-1",
  });

  assert.equal(same.commit, commitA);

  await assert.rejects(
    releaseReleaseLaneLease({
      laneDir,
      sourceRepo,
      owner: "other-owner",
      generationId: "gen-1",
      leaseId: lease.leaseId,
    }),
    /Cannot release/u,
  );

  const released = await releaseReleaseLaneLease({
    laneDir,
    sourceRepo,
    owner: "public-mac-release",
    generationId: "gen-1",
    leaseId: lease.leaseId,
  });

  assert.equal(released.released, true);

  const switched = await prepareReleaseLane({
    sourceRepo,
    laneDir,
    commit: commitB,
    skipFetch: true,
  });

  assert.equal(switched.commit, commitB);
  assert.equal(git(laneDir, "rev-parse", "HEAD"), commitB);
});

test("dead PID lease is automatically reaped on read and re-acquire", async (t) => {
  const { sourceRepo, laneDir, commitA, commitB } = await setupRepo(t);

  const sleeper = spawn(process.execPath, ["-e", "process.exit(0)"], {
    stdio: "ignore",
  });

  await new Promise((resolve) => sleeper.once("exit", resolve));

  const leasePath = await leasePathForLane(laneDir, sourceRepo);
  await mkdir(join(leasePath, ".."), { recursive: true, mode: 0o700 });
  await writeFile(
    leasePath,
    JSON.stringify({
      leaseId: "stale-lease",
      owner: "crashed-worker",
      generationId: "gen-old",
      commit: commitA,
      pid: sleeper.pid,
      processStart: "Mon Jan  1 00:00:00 2024",
      acquiredAt: new Date(0).toISOString(),
    }),
  );

  const read = await readReleaseLaneLease(laneDir, sourceRepo);
  assert.equal(read.active, false);

  const acquired = await acquireReleaseLaneLease({
    laneDir,
    sourceRepo,
    owner: "new-worker",
    generationId: "gen-new",
    commit: commitB,
  });

  assert.equal(acquired.active, true);
  assert.equal(acquired.owner, "new-worker");

  await assert.rejects(
    acquireReleaseLaneLease({
      laneDir,
      sourceRepo,
      owner: "dead-worker",
      generationId: "gen-dead",
      commit: commitB,
      pid: sleeper.pid,
    }),
    /not alive/u,
  );

  const otherLive = spawn(
    process.execPath,
    ["-e", "setInterval(() => {}, 1000)"],
    {
      stdio: "ignore",
    },
  );

  t.after(() => otherLive.kill("SIGKILL"));
  await assert.rejects(
    acquireReleaseLaneLease({
      laneDir,
      sourceRepo,
      owner: "new-worker",
      generationId: "gen-new",
      commit: commitB,
      pid: otherLive.pid,
    }),
    /leased by "new-worker"/u,
  );
});

test("concurrent acquireReleaseLaneLease grants exactly one winner", async (t) => {
  const { sourceRepo, laneDir, commitA, commitB } = await setupRepo(t);

  const results = await Promise.allSettled([
    acquireReleaseLaneLease({
      laneDir,
      sourceRepo,
      owner: "worker-a",
      generationId: "gen-a",
      commit: commitA,
    }),
    acquireReleaseLaneLease({
      laneDir,
      sourceRepo,
      owner: "worker-b",
      generationId: "gen-b",
      commit: commitB,
    }),
  ]);

  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(results.filter((r) => r.status === "rejected").length, 1);
});

test("Mac prepare timeout exceeds 31m Apple wait and runManaged kills timed-out grandchild group", async (t) => {
  const absentConfig = join(
    await realpath(await mkdtemp(join(tmpdir(), "mac-timeout-"))),
    "missing.json",
  );

  t.after(() => rm(join(absentConfig, ".."), { recursive: true, force: true }));
  assert.ok(DEFAULT_MAC_PREPARE_LOCAL_MINUTES >= 188);
  assert.ok(
    macPrepareTimeoutMs(DEFAULT_MAC_PREPARE_LOCAL_MINUTES, absentConfig) >=
      188 * 60_000,
  );

  const dir = await realpath(await mkdtemp(join(tmpdir(), "run-managed-")));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const survivingScript = `
    const { spawn } = require("node:child_process");
    spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
    process.exit(19);
  `;

  await assert.rejects(
    runManaged(dir, process.execPath, ["-e", survivingScript], 5_000),
    (error) => error.code === 19 && error.signal === null,
  );

  const pidFile = join(dir, "grandchild.pid");

  const script = `
    const { spawn } = require("node:child_process");
    const fs = require("node:fs");
    const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
    fs.writeFileSync(${JSON.stringify(pidFile)}, String(child.pid));
    setInterval(() => {}, 1000);
  `;

  await assert.rejects(
    runManaged(dir, process.execPath, ["-e", script], 500),
    (error) => error.timedOut === true && typeof error.cmd === "string",
  );

  await delay(100);
  const grandchildPid = Number((await readFile(pidFile, "utf8")).trim());
  assert.ok(grandchildPid > 0);

  let alive = true;

  try {
    process.kill(grandchildPid, 0);
  } catch (error) {
    if (error.code === "ESRCH") {
      alive = false;
    } else {
      throw error;
    }
  }

  assert.equal(alive, false, "timed-out grandchild process must be terminated");
});

test("CLI --acquire-lease requires --pid and --lease-status reads external sourceRepo lease", async (t) => {
  const { sourceRepo, laneDir, commitA } = await setupRepo(t);
  const cli = join(import.meta.dirname, "release-lane.mjs");

  assert.throws(
    () =>
      execFileSync(
        process.execPath,
        [
          cli,
          "--dir",
          laneDir,
          "--source-repo",
          sourceRepo,
          "--commit",
          commitA,
          "--skip-fetch",
          "--acquire-lease",
          "--lease-owner",
          "cli-test",
          "--generation-id",
          "gen-cli",
        ],
        { encoding: "utf8", stdio: "pipe" },
      ),
    /CLI --acquire-lease requires --pid/u,
  );

  const lease = await acquireReleaseLaneLease({
    laneDir,
    sourceRepo,
    owner: "cli-test",
    generationId: "gen-cli",
    commit: commitA,
  });

  t.after(() =>
    releaseReleaseLaneLease({
      laneDir,
      sourceRepo,
      owner: "cli-test",
      generationId: "gen-cli",
      leaseId: lease.leaseId,
    }).catch(() => undefined),
  );

  const output = JSON.parse(
    execFileSync(
      process.execPath,
      [cli, "--lease-status", "--dir", laneDir, "--source-repo", sourceRepo],
      { encoding: "utf8" },
    ),
  );

  assert.equal(output.lease?.leaseId, lease.leaseId);
  assert.equal(output.lease?.active, true);
});
