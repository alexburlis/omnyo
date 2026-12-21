import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import {
  mkdtemp,
  mkdir,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { checks, workerChecks } from "./lib/release-checks.mjs";
import {
  macPrepareTimeoutMs,
  runReleaseChecks,
  workerCommand,
} from "./lib/release-workers.mjs";
import { isDeliveryScript } from "./lib/release-version-inputs.mjs";

const sourceCommit = "e".repeat(40);

const projectId = "proj_build";

const releaseHostId = "host_owner";

const workerHostIds = ["host_one", "host_two"];

const config = { projectId, releaseHostId, workerHostIds };

async function directoryFor(t) {
  const directory = await realpath(
    await mkdtemp(join(tmpdir(), "release-checks-")),
  );

  t.after(() => rm(directory, { recursive: true, force: true }));

  return directory;
}

async function fixture(t) {
  const directory = await directoryFor(t);
  const configPath = join(directory, "release-workers.json");
  await writeFile(configPath, JSON.stringify(config), { mode: 0o600 });

  const machines = [releaseHostId, ...workerHostIds].map((id) => ({
    id,
    type: "persistent",
    status: "connected",
    availability: "available",
    executionEnabled: true,
  }));

  const sources = machines.map(({ id: hostId }) => ({
    hostId,
    projectId,
    path: "/Users/dev/projects/omnyo",
  }));

  const environments = sources.map((s) => ({
    ...s,
    isGitRepo: true,
    isWorktree: false,
    status: "ready",
  }));

  const local = [];
  const verified = [];
  const events = [];
  const terminals = new Map();

  const worker = {
    machines,
    environments,
    sources,
    local,
    verified,
    terminals,
    events,
    exitCode: 0,
    result: (job) => ({
      ...job,
      status: "passed",
      timings: workerChecks(job.group).map((index) => ({ index, ms: 17 })),
    }),
    start: async (session) => session,
  };

  const ctx = {
    directory,
    configPath,
    sourceCommit,
    log: (line) => events.push(line),
    recordWorker: ({ index }, hostId) => verified.push({ index, hostId }),
    runOne: async (index) => local.push(index),
    call: async (args) => {
      const [action, sub, id] = args;

      if (action === "status")
        return {
          project: { id: projectId },
          thread: { environment: { hostId: releaseHostId } },
        };

      if (action === "machine") return machines;

      if (action === "project") return { sources, id: projectId };

      if (action === "environment") {
        const offset = args.includes("--offset")
          ? Number(args[args.indexOf("--offset") + 1])
          : 0;

        return environments.slice(offset, offset + 200);
      }

      assert.equal(action, "terminal");

      if (sub === "create") {
        const [path, origin, commit, group, nonce] = args.slice(-5);
        assert.equal(commit, sourceCommit);
        assert.equal(origin, "https://github.com/alexburlis/omnyo.git");
        const hostId = args[args.indexOf("--machine") + 1];
        const tid = "term_" + hostId;
        assert.ok(!terminals.has(tid));
        terminals.set(tid, { nonce, group, sourceCommit });

        return worker.start({ id: tid, hostId, initialCwd: path });
      }

      const job = terminals.get(id);
      assert.ok(job);

      if (sub === "wait")
        return { terminalId: id, matched: "exit", exitCode: worker.exitCode };
      assert.equal(sub, "output");

      const lines =
        "OMNYO_CHECK_RESULT=" + JSON.stringify(worker.result(job)) + "\r\n";

      const chunks = [lines.slice(0, 12), lines.slice(12)].map((data) => ({
        dataBase64: Buffer.from(data).toString("base64"),
      }));

      return {
        chunks,
        status: "exited",
        exitCode: 0,
        truncated: false,
        ...worker.output,
      };
    },
  };

  return { ...worker, worker, ctx, run: () => runReleaseChecks(ctx) };
}

function complete({ local, verified }) {
  assert.deepEqual(
    [...local, ...verified.map((v) => v.index)].sort((a, b) => a - b),
    checks.map((_, i) => i),
  );
  assert.ok(local.includes(4));
}

test("all checks execute once and native smoke stays on the release Mac", async (t) => {
  const f = await fixture(t);
  await f.run();
  complete(f);
  assert.deepEqual(f.local, [4]);
  assert.deepEqual(
    f.verified.filter((v) => v.hostId === "host_one").map((v) => v.index),
    [3, 2, 1],
  );
  assert.deepEqual(
    f.verified.filter((v) => v.hostId === "host_two").map((v) => v.index),
    [0, 5, 6, 7],
  );

  for (const name of [
    "release-check-worker",
    "lib/release-workers",
    "lib/release-checks",
  ])
    assert.equal(isDeliveryScript("scripts/" + name + ".mjs"), true);
});

test("only configured Mac preparation reserves time for remote checkout and checks", async (t) => {
  const { ctx } = await fixture(t);

  for (const local of [30, 40]) {
    assert.equal(
      macPrepareTimeoutMs(local, ctx.configPath + ".absent"),
      local * 60_000,
    );
    assert.equal(
      macPrepareTimeoutMs(local, ctx.configPath),
      (local + 45) * 60_000,
    );
  }
});

test("all pages of ready environments count when matching a worker", async (t) => {
  const f = await fixture(t);
  const duplicate = { ...f.environments[1], id: "other" };

  f.environments.splice(
    2,
    0,
    ...Array.from({ length: 198 }, (_, i) => ({
      ...duplicate,
      id: "wt_" + i,
      isWorktree: true,
    })),
  );
  f.environments.push(duplicate);
  await f.run();
  complete(f);
  assert.deepEqual([...f.terminals.keys()], ["term_host_two"]);
});

test("only a unique ready project checkout on a pinned available host is used", async (t) => {
  for (const mutate of [
    (f) => {
      f.machines[1].status = "disconnected";
    },
    (f) => {
      f.machines[1].executionEnabled = false;
    },
    (f) => {
      f.machines[1].availability = "away";
    },
    (f) => {
      f.environments[1].path += "/other";
    },
    (f) => {
      f.environments[1].status = "creating";
    },
    (f) => {
      f.environments.push(f.environments[1]);
    },
    (f) => {
      f.sources[1].projectId = "proj_other";
    },
  ]) {
    const f = await fixture(t);
    mutate(f);
    await f.run();
    complete(f);
    assert.deepEqual([...f.terminals.keys()], ["term_host_two"]);
  }
});

test("no settings, missing local context and offline workers keep all checks local", async (t) => {
  for (const mode of ["missing", "offline", "context"]) {
    const f = await fixture(t);

    if (mode === "missing") {
      f.ctx.configPath += ".absent";
      f.ctx.call = () => assert.fail("Unexpected CLI call");
    } else if (mode === "context") f.machines[0].status = "disconnected";
    else f.environments.length = 0;
    await f.run();
    complete(f);
    assert.equal(f.terminals.size, 0);
  }
});

test("busy and explicitly refused workers return their checks to the local queue", async (t) => {
  for (const reason of ["busy", "forbidden"]) {
    const f = await fixture(t);

    if (reason === "busy")
      f.worker.result = (job) => ({ ...job, status: "busy", reason: "queue" });
    else f.worker.start = async () => ({ status: "forbidden" });
    await f.run();
    complete(f);
    assert.equal(f.local.length, checks.length);
    assert.ok(f.events.some((line) => line.includes("locally")));
  }
});

test("failed, partial, substituted or unconfirmed checks cannot pass or trigger a local rerun", async (t) => {
  for (const mutate of [
    (w) => {
      w.exitCode = 1;
    },
    (w) => {
      w.exitCode = null;
    },
    (w) => {
      w.output = { truncated: true };
    },
    (w) => {
      w.output = { exitCode: 1 };
    },
    (w) => {
      w.output = { chunks: [] };
    },
    (w) => {
      w.start = async (s) => ({ ...s, hostId: "host_elsewhere" });
    },
    ...[
      { nonce: "other" },
      { sourceCommit: "0".repeat(40) },
      { group: "tests" },
      { timings: [] },
      { status: "failed" },
    ].map((patch) => (w) => {
      const result = w.result;
      w.result = (job) => ({ ...result(job), ...patch });
    }),
  ]) {
    const f = await fixture(t);
    f.machines.pop();
    mutate(f.worker);
    await assert.rejects(f.run());
    assert.deepEqual(f.local, [4]);
    assert.deepEqual(f.verified, []);
  }
});

test("one failed lane waits for the others before releasing the queue", async (t) => {
  const f = await fixture(t);
  f.ctx.runOne = async () => {
    throw new Error("local gate failed");
  };

  await assert.rejects(f.run(), /local gate failed/u);
  assert.equal(f.verified.length, checks.length - 1);
  f.ctx.runOne = async (index) => f.local.push(index);
  f.verified.length = 0;
  f.ctx.call = () => assert.fail("must reuse completed receipts");
  await f.run();
  complete(f);
});

test("a lost acknowledgement never launches a duplicate or silently skips work", async (t) => {
  const f = await fixture(t);
  f.machines.pop();
  f.worker.start = async () => {
    throw new Error("lost acknowledgement");
  };

  await assert.rejects(f.run(), /lost acknowledgement/u);
  await assert.rejects(f.run(), /Unresolved worker dispatch/u);
  assert.equal(f.terminals.size, 1);
});

test("a disconnected wait reattaches to the same worker terminal", async (t) => {
  const f = await fixture(t);
  f.machines.pop();
  const before = f.ctx.call;
  f.ctx.call = async (args) => {
    if (args[1] === "wait") throw new Error("disconnected");

    return before(args);
  };

  await assert.rejects(f.run(), /disconnected/u);
  f.ctx.call = before;
  f.local.length = 0;
  await f.run();
  complete(f);
  assert.equal(f.terminals.size, 1);
});

test(
  "Mac bootstrap pins Git, strips unrelated environment and removes its detached checkout on success and failure",
  { skip: process.platform !== "darwin" },
  async (t) => {
    const home = await directoryFor(t);
    const path = join(home, "project with spaces");
    const exec = promisify(execFile);
    await mkdir(join(path, "scripts"), { recursive: true });

    const git = async (...args) =>
      (await exec("git", args, { cwd: path })).stdout.trim();

    await git("init", "-b", "main");
    await writeFile(
      join(path, "scripts/release-check-worker.mjs"),
      `
    import {execFileSync} from "node:child_process";
    const [sha,group]=process.argv.slice(2);
    if (process.env.UNRELATED || execFileSync("git",["rev-parse","HEAD"],{encoding:"utf8"}).trim()!==sha) process.exit(2);
    if(group==="tests")process.exit(3);
    console.log("fixture passed");
  `,
    );
    await git("add", "scripts/release-check-worker.mjs");
    await git(
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=fixture@example.invalid",
      "-c",
      "commit.gpgsign=false",
      "commit",
      "-m",
      "fixture",
    );
    const sha = await git("rev-parse", "HEAD");
    const start = await git("worktree", "list", "--porcelain");

    for (const [group, commit] of [
      ["all", sha],
      ["tests", sha],
      ["all", "f".repeat(40)],
    ]) {
      const argv = workerCommand({
        path,
        sourceCommit: commit,
        group,
        nonce: "d".repeat(32),
      });

      argv[argv.length - 4] = path;

      const run = exec(argv[0], argv.slice(1), {
        env: { ...process.env, HOME: home, UNRELATED: "never forward" },
        cwd: path,
        timeout: 20_000,
      });

      if (group === "all" && commit === sha)
        assert.equal((await run).stdout.trim(), "fixture passed");
      else await assert.rejects(run);
      assert.equal(await git("worktree", "list", "--porcelain"), start);
    }

    assert.equal(
      (
        await readFile(join(path, "scripts/release-check-worker.mjs"), "utf8")
      ).includes("fixture passed"),
      true,
    );
  },
);
