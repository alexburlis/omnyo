import assert from "node:assert/strict";
import { ChildProcess, execFileSync, spawn } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { readBuildQueueStatus } from "./build-queue.mjs";
import { fileURLToPath } from "node:url";
import {
  BuildQueuePrClosedError,
  createPrGuard,
  parsePrNumber,
  preflightWindowsInstall,
  scheduleTickets,
  withBuildQueue,
} from "./build-queue.mjs";

const scriptDir = dirname(fileURLToPath(import.meta.url));

const queueScript = join(scriptDir, "build-queue.mjs");

function cleanQueueEnv(queueDir, extra = {}) {
  const home = dirname(queueDir);

  const env = {
    ...process.env,
    HOME: home,
    USERPROFILE: home,
    OMNYO_DATA_DIR: join(home, ".omnyo"),
    OMNYO_BUILD_QUEUE_DIR: queueDir,
    ...extra,
  };

  delete env.OMNYO_BUILD_QUEUE_HELD;
  delete env.OMNYO_BUILD_QUEUE_BYPASS;

  return env;
}

function runQueued(queueDir, queueArgs, commandArgs, extraEnv = {}, cwd) {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(
      process.execPath,
      [queueScript, ...queueArgs, "--", ...commandArgs],
      {
        cwd,
        env: cleanQueueEnv(queueDir, extraEnv),
        stdio: ["ignore", "pipe", "pipe"],
      },
    );

    let stdout = "";
    let stderr = "";

    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });

    child.once("error", rejectPromise);
    child.once("close", (code, signal) => {
      resolvePromise({ code, signal, stdout, stderr });
    });
  });
}

async function runStatusJson(queueDir, extraEnv = {}, cwd) {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(process.execPath, [queueScript, "--status", "--json"], {
      cwd,
      env: cleanQueueEnv(queueDir, extraEnv),
      stdio: ["ignore", "pipe", "pipe"],
    });

    let stdout = "";
    let stderr = "";

    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });

    child.once("error", rejectPromise);
    child.once("close", (code) => {
      assert.equal(code, 0, stderr);
      resolvePromise(JSON.parse(stdout));
    });
  });
}

async function waitForFile(path, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    try {
      return await readFile(path, "utf8");
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      await new Promise((done) => setTimeout(done, 25));
    }
  }

  throw new Error(`Timed out waiting for file: ${path}`);
}

async function waitForWaitingLabels(
  queueDir,
  expectedLabels,
  timeoutMs = 5000,
) {
  const deadline = Date.now() + timeoutMs;
  let lastLabels = [];

  while (Date.now() < deadline) {
    const status = await runStatusJson(queueDir);
    lastLabels = status.waiting.map((entry) => entry.label);

    if (
      lastLabels.length === expectedLabels.length &&
      expectedLabels.every((label, index) => lastLabels[index] === label)
    ) {
      return status;
    }

    await new Promise((done) => setTimeout(done, 25));
  }

  throw new Error(
    `Timed out waiting for queue waiters ${JSON.stringify(expectedLabels)} (saw ${JSON.stringify(lastLabels)})`,
  );
}

test("managed copies serialize one project across independent Git roots", async (t) => {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "omnyo-copy-queue-")),
  );

  t.after(() => rm(root, { recursive: true, force: true }));
  const override = join(root, "override");
  const data = join(root, "daemon");

  async function copy(thread) {
    const cwd = join(
      data,
      "plugins",
      "environment-temporary-copy",
      "host-data",
      "copies",
      thread + "-1",
    );

    const env = {
      OMNYO_BUILD_QUEUE_DIR: "",
      OMNYO_DATA_DIR: data,
      OMNYO_THREAD_STORAGE: join(data, "thread-storage", thread),
      OMNYO_PROJECT_ID: "project_one",
      OMNYO_THREAD_ID: thread,
    };

    await mkdir(join(cwd, ".git"), { recursive: true });
    await writeFile(join(cwd, ".git", "shallow"), "a".repeat(40) + "\n");
    await writeFile(
      join(cwd, "package.json"),
      '{"name":"omnyo","private":true}',
    );

    return { env, cwd };
  }

  const a = await copy("thr_one");
  const b = await copy("thr_two");

  const status = (extra = {}) =>
    runStatusJson(override, { ...b.env, ...extra }, b.cwd);

  const { queueDir } = await runStatusJson(override, a.env, a.cwd);
  assert.equal((await status({ OMNYO_DATA_DIR: "" })).queueDir, queueDir);
  assert.equal((await status()).queueScope, "temporary-copy-project");
  assert.ok(!queueDir.includes("project_one"));
  assert.notEqual(
    (await status({ OMNYO_PROJECT_ID: "project_two" })).queueDir,
    queueDir,
  );
  assert.equal(
    (await status({ OMNYO_BUILD_QUEUE_DIR: override })).queueDir,
    override,
  );
  const local = join(b.cwd, ".git", "omnyo-cache", "build-queue");
  assert.equal((await status({ OMNYO_PROJECT_ID: "" })).queueDir, local);
  assert.equal(
    (await status({ OMNYO_THREAD_ID: "thr_other" })).queueDir,
    local,
  );
  assert.equal(
    (await status({ OMNYO_DATA_DIR: root, OMNYO_THREAD_STORAGE: "" })).queueDir,
    local,
  );

  const other = await copy("thr_other");
  await writeFile(
    join(other.cwd, "package.json"),
    '{"name":"different","private":true}',
  );
  assert.equal(
    (await runStatusJson(override, other.env, other.cwd)).queueScope,
    "git-common",
  );

  const linked = join(root, "regular");
  const common = join(root, "repo", ".git");
  const gitDir = join(common, "worktrees", "regular");
  await mkdir(gitDir, { recursive: true });
  await mkdir(linked);
  await writeFile(join(linked, ".git"), `gitdir: ${gitDir}\n`);
  await writeFile(join(gitDir, "commondir"), "../..\n");
  assert.equal(
    (await runStatusJson(override, a.env, linked)).queueDir,
    join(common, "omnyo-cache", "build-queue"),
  );

  const ready = join(root, "ready");
  const release = join(root, "release");

  const flags = [
    "--supersede",
    "auto",
    "--label",
    "install",
    "--poll-ms",
    "30",
    "--execution-timeout-ms",
    "15000",
  ];

  const owner = runQueued(
    override,
    flags,
    [
      process.execPath,
      "-e",
      `
      const fs = require("node:fs");
      fs.writeFileSync(process.argv[1], "ready");
      const timer = setInterval(() => {
        if (fs.existsSync(process.argv[2])) clearInterval(timer);
      }, 20);
    `,
      ready,
      release,
    ],
    a.env,
    a.cwd,
  );

  const jobs = [owner];
  let results;

  try {
    await waitForFile(ready);
    const active = (await status()).owner;
    assert.equal(active?.label, "install");
    assert.equal(active.command, null);
    jobs.push(
      runQueued(
        override,
        flags,
        [
          process.execPath,
          "-e",
          'if (!require("node:fs").existsSync(process.argv[1])) process.exit(2)',
          release,
        ],
        b.env,
        b.cwd,
      ),
    );
    await waitForWaitingLabels(queueDir, ["install"]);
  } finally {
    await writeFile(release, "go");
    results = await Promise.all(jobs);
  }

  for (const result of results) assert.equal(result.code, 0, result.stderr);
  assert.equal((await status()).owner, null);
});

test("Windows frozen install checks native build risk without blocking a prebuild", async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), "omnyo-native-check-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  await writeFile(
    join(cwd, "package.json"),
    JSON.stringify({
      name: "omnyo",
      packageManager: "pnpm@10.34.5+sha512.fixture",
    }),
  );
  const env = { "ProgramFiles(x86)": cwd };
  const args = ["pnpm", "install", "--frozen-lockfile"];
  const native = { ...env, npm_config_build_from_source: "true" };
  const vs2026 = async () => ({ stdout: "18.1.0\r\n" });

  const check = (environment, probe = vs2026, argv = args) =>
    preflightWindowsInstall(argv, cwd, environment, probe);

  assert.match(
    await check(env),
    /better-sqlite3.*node-gyp.*npm_config_node_gyp/u,
  );
  await assert.rejects(check(native), /node-gyp 11\.5\.0/u);
  await assert.rejects(
    check({ ...native, npm_config_node_gyp: join(cwd, "missing.js") }),
    /absolute/u,
  );
  assert.match(
    await check(env, vs2026, ["node", "pnpm.cjs", ...args.slice(1)]),
    /better-sqlite3/u,
  );
  assert.equal(
    await check(native, async () => ({ stdout: "17.8.2\r\n18.1.0\r\n" })),
    null,
  );
  assert.equal(
    await check(native, vs2026, [...args, "--ignore-scripts"]),
    null,
  );
  assert.equal(
    await check(native, vs2026, ["pnpm", "--filter", "app", ...args.slice(1)]),
    null,
  );
  assert.equal(await check(native, vs2026, ["npm", "install"]), null);
  const configured = join(cwd, "node-gyp.js");
  await writeFile(configured, "");
  assert.equal(
    await check({ ...native, npm_config_node_gyp: configured }),
    null,
  );

  const warning = await check(env, async () => {
    throw new Error("private diagnostic");
  });

  assert.match(warning, /vswhere/u);
  assert.doesNotMatch(warning, /private diagnostic/u);
});

test("concurrent contenders in distinct scopes run strictly sequentially in FIFO order without overlap", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "omnyo-queue-fifo-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const queueDir = join(root, "queue");
  const eventsPath = join(root, "events.jsonl");

  const firstScript = `
    const fs = require("node:fs");
    const [eventsPath, readyFlag, releaseFlag] = process.argv.slice(1);
    fs.appendFileSync(eventsPath, JSON.stringify({ id: "job-1", kind: "start", t: Date.now() }) + "\\n");
    fs.writeFileSync(readyFlag, "started");
    const timer = setInterval(() => {
      if (fs.existsSync(releaseFlag)) {
        clearInterval(timer);
        fs.appendFileSync(eventsPath, JSON.stringify({ id: "job-1", kind: "end", t: Date.now() }) + "\\n");
        process.exit(0);
      }
    }, 20);
  `;

  const workerScript = `
    const fs = require("node:fs");
    const [eventsPath, id] = process.argv.slice(1);
    const { createdAtMs, acquiredAt, waitedMs } = JSON.parse(fs.readFileSync(require("node:path").join(process.env.OMNYO_BUILD_QUEUE_DIR, "owner.json"), "utf8"));
    fs.appendFileSync(eventsPath, JSON.stringify({ id, kind: "start", t: Date.now(), createdAtMs, acquiredAt, waitedMs }) + "\\n");
    setTimeout(() => {
      fs.appendFileSync(eventsPath, JSON.stringify({ id, kind: "end", t: Date.now() }) + "\\n");
      process.exit(0);
    }, 50);
  `;

  const firstStarted = join(root, "first.started");
  const firstRelease = join(root, "first.release");

  const first = runQueued(
    queueDir,
    ["--label", "job-1", "--supersede", "worktree-a:build", "--poll-ms", "20"],
    [
      process.execPath,
      "-e",
      firstScript,
      eventsPath,
      firstStarted,
      firstRelease,
    ],
  );

  await waitForFile(firstStarted);

  const second = runQueued(
    queueDir,

    [
      "--label",
      "job-2",
      "--supersede",
      "worktree-b:build",
      "--poll-ms",
      "30000",
      "--timeout-ms",
      "15000",
    ],
    [process.execPath, "-e", workerScript, eventsPath, "job-2"],
  );

  await waitForWaitingLabels(queueDir, ["job-2"]);

  const third = runQueued(
    queueDir,
    ["--label", "job-3", "--supersede", "worktree-c:build", "--poll-ms", "20"],
    [process.execPath, "-e", workerScript, eventsPath, "job-3"],
  );

  await waitForWaitingLabels(queueDir, ["job-2", "job-3"]);

  const releasedAt = Date.now();
  await writeFile(firstRelease, "go");

  const results = await Promise.all([first, second, third]);

  for (const res of results) {
    assert.equal(res.code, 0, res.stderr);
  }

  const events = (await readFile(eventsPath, "utf8"))
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));

  assert.deepEqual(
    events.map((event) => `${event.id}:${event.kind}`),
    [
      "job-1:start",
      "job-1:end",
      "job-2:start",
      "job-2:end",
      "job-3:start",
      "job-3:end",
    ],
  );
  assert.ok(events[2].createdAtMs < releasedAt);
  const acquiredAt = Date.parse(events[2].acquiredAt);
  assert.ok(acquiredAt >= releasedAt);
  assert.ok(
    acquiredAt - releasedAt < 5000,
    "job-2 did not acquire the queue within five seconds of release",
  );
  assert.ok(events[2].waitedMs > 0);
  assert.match(results[1].stderr, /queued "job-2"/u);
  assert.match(results[1].stderr, /acquired "job-2"/u);
});

test("same-scope supersede aborts active older job and collapses older queued waiters", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "omnyo-queue-supersede-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const queueDir = join(root, "queue");
  const eventsPath = join(root, "events.jsonl");
  const otherStarted = join(root, "other.started");
  const otherRelease = join(root, "other.release");

  const holderScript = `
    const fs = require("node:fs");
    const [eventsPath, readyPath, releasePath] = process.argv.slice(1);
    fs.appendFileSync(eventsPath, "other-start\\n");
    fs.writeFileSync(readyPath, "ready");
    const timer = setInterval(() => {
      if (fs.existsSync(releasePath)) {
        clearInterval(timer);
        fs.appendFileSync(eventsPath, "other-end\\n");
        process.exit(0);
      }
    }, 20);
  `;

  const otherWorktree = runQueued(
    queueDir,
    [
      "--label",
      "other-worktree",
      "--supersede",
      "worktree-other:build",
      "--poll-ms",
      "20",
    ],
    [
      process.execPath,
      "-e",
      holderScript,
      eventsPath,
      otherStarted,
      otherRelease,
    ],
  );

  await waitForFile(otherStarted);

  const staleQueued = runQueued(
    queueDir,
    [
      "--label",
      "same-wt-queued-1",
      "--supersede",
      "worktree-a:build",
      "--poll-ms",
      "20",
    ],
    [
      process.execPath,
      "-e",
      `require("node:fs").appendFileSync(${JSON.stringify(eventsPath)}, "stale-queued\\n")`,
    ],
  );

  await waitForWaitingLabels(queueDir, ["same-wt-queued-1"]);

  const latestQueued = runQueued(
    queueDir,
    [
      "--label",
      "same-wt-queued-2",
      "--supersede",
      "worktree-a:build",
      "--poll-ms",
      "20",
    ],
    [
      process.execPath,
      "-e",
      `require("node:fs").appendFileSync(${JSON.stringify(eventsPath)}, "latest-queued\\n")`,
    ],
  );

  const staleQueuedRes = await staleQueued;
  assert.equal(staleQueuedRes.code, 143);
  assert.match(
    staleQueuedRes.stderr,
    /cancelled queued "same-wt-queued-1": superseded by "same-wt-queued-2"/u,
  );

  await writeFile(otherRelease, "go");

  const [otherRes, latestRes] = await Promise.all([
    otherWorktree,
    latestQueued,
  ]);

  assert.equal(otherRes.code, 0, otherRes.stderr);
  assert.equal(latestRes.code, 0, latestRes.stderr);

  const activeStarted = join(root, "active.started");

  const activeJob = runQueued(
    queueDir,
    [
      "--label",
      "same-wt-active-1",
      "--supersede",
      "worktree-a:build",
      "--poll-ms",
      "20",
    ],
    [
      process.execPath,
      "-e",
      `
        const fs = require("node:fs");
        const [activeStarted, eventsPath] = process.argv.slice(1);
        fs.writeFileSync(activeStarted, "up");
        setTimeout(() => fs.appendFileSync(eventsPath, "active-completed\\n"), 5000);
      `,
      activeStarted,
      eventsPath,
    ],
  );

  await waitForFile(activeStarted);

  const replacingActive = runQueued(
    queueDir,
    [
      "--label",
      "same-wt-active-2",
      "--supersede",
      "worktree-a:build",
      "--poll-ms",
      "20",
    ],
    [
      process.execPath,
      "-e",
      `require("node:fs").appendFileSync(${JSON.stringify(eventsPath)}, "replacement-completed\\n")`,
    ],
  );

  const [abortedRes, replacementRes] = await Promise.all([
    activeJob,
    replacingActive,
  ]);

  assert.equal(abortedRes.code, 143);
  assert.match(
    abortedRes.stderr,
    /aborted "same-wt-active-1": superseded by "same-wt-active-2"/u,
  );
  assert.equal(replacementRes.code, 0, replacementRes.stderr);

  const events = (await readFile(eventsPath, "utf8")).trim().split("\n");
  assert.deepEqual(events, [
    "other-start",
    "other-end",
    "latest-queued",
    "replacement-completed",
  ]);
});

test("a transfer check cannot claim release priority or kill the running job", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "omnyo-queue-preempt-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const queueDir = join(root, "queue");
  const devStarted = join(root, "dev.started");
  const orderPath = join(root, "order.jsonl");

  const devJob = runQueued(
    queueDir,
    [
      "--label",
      "dev-build",
      "--supersede",
      "worktree-a:build",
      "--poll-ms",
      "20",
    ],
    [
      process.execPath,
      "-e",
      `
        const fs = require("node:fs");
        const [orderPath, devStarted] = process.argv.slice(1);
        fs.appendFileSync(orderPath, "dev-start\\n");
        fs.writeFileSync(devStarted, "up");
        setTimeout(() => fs.appendFileSync(orderPath, "dev-finished\\n"), 700);
      `,
      orderPath,
      devStarted,
    ],
  );

  await waitForFile(devStarted);

  const releaseJob = runQueued(
    queueDir,
    [
      "--label",
      "public:mac-release",
      "--priority",
      "release",
      "--poll-ms",
      "20",
    ],
    [
      process.execPath,
      "-e",
      `require("node:fs").appendFileSync(${JSON.stringify(orderPath)}, "release-ran\\n")`,
    ],
  );

  const [devRes, relRes] = await Promise.all([devJob, releaseJob]);
  assert.equal(devRes.code, 0, devRes.stderr);
  assert.notEqual(relRes.code, 0);
  assert.match(relRes.stderr, /reserved for official release scripts/);
  const order = (await readFile(orderPath, "utf8")).trim().split("\n");
  assert.deepEqual(order, ["dev-start", "dev-finished"]);
  await assert.rejects(
    withBuildQueue(
      { queueDir, label: "public:mac-release", priority: "release" },
      assert.fail,
    ),
    /reserved for official release scripts/,
  );
});

test("an opted-out owner finishes before even a matching replacement", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "omnyo-queue-nopreempt-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const queueDir = join(root, "queue");
  const orderPath = join(root, "order.jsonl");
  const holderReady = join(root, "holder.ready");
  const holderRelease = join(root, "holder.release");

  const holderScript = `
    const fs = require("node:fs");
    const [orderPath, readyPath, releasePath] = process.argv.slice(1);
    fs.appendFileSync(orderPath, "publish-start\\n");
    fs.writeFileSync(readyPath, "ready");
    const timer = setInterval(() => {
      if (fs.existsSync(releasePath)) {
        clearInterval(timer);
        fs.appendFileSync(orderPath, "publish-end\\n");
        process.exit(0);
      }
    }, 20);
  `;

  const protectedPublish = runQueued(
    queueDir,
    [
      "--label",
      "publish-1.0.336",
      "--supersede",
      "same-scope",
      "--no-preempt",
      "--poll-ms",
      "20",
    ],
    [
      process.execPath,
      "-e",
      holderScript,
      orderPath,
      holderReady,
      holderRelease,
    ],
  );

  await waitForFile(holderReady);

  const normalWaiter = runQueued(
    queueDir,
    ["--label", "normal-waiter", "--poll-ms", "20"],
    [
      process.execPath,
      "-e",
      `require("node:fs").appendFileSync(${JSON.stringify(orderPath)}, "normal-waiter\\n")`,
    ],
  );

  await waitForWaitingLabels(queueDir, ["normal-waiter"]);

  const nextRelease = runQueued(
    queueDir,
    [
      "--label",
      "publish-1.0.337",
      "--supersede",
      "same-scope",
      "--no-preempt",
      "--poll-ms",
      "20",
    ],
    [
      process.execPath,
      "-e",
      `require("node:fs").appendFileSync(${JSON.stringify(orderPath)}, "publish-1.0.337\\n")`,
    ],
  );

  const status = await waitForWaitingLabels(queueDir, [
    "normal-waiter",
    "publish-1.0.337",
  ]);

  assert.equal(status.owner?.label, "publish-1.0.336");
  assert.equal(status.owner?.preemptible, false);
  assert.deepEqual(
    status.waiting.map((entry) => entry.label),
    ["normal-waiter", "publish-1.0.337"],
  );

  await writeFile(holderRelease, "done");

  const results = await Promise.all([
    protectedPublish,
    normalWaiter,
    nextRelease,
  ]);

  for (const res of results) {
    assert.equal(res.code, 0, res.stderr);
  }

  const order = (await readFile(orderPath, "utf8")).trim().split("\n");
  assert.deepEqual(order, [
    "publish-start",
    "publish-end",
    "normal-waiter",
    "publish-1.0.337",
  ]);
});

test("chat backlog rotates in both status and real execution, preserving FIFO per chat", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "queue-turns-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const queueDir = join(root, "queue");
  const ready = join(root, "ready");
  const stop = join(root, "stop");
  const order = join(root, "order");

  const holder = runQueued(
    queueDir,
    ["--label", "a0"],
    [
      process.execPath,
      "-e",
      "const fs=require('node:fs');fs.writeFileSync(process.argv[1],'');const t=setInterval(()=>{if(fs.existsSync(process.argv[2]))clearInterval(t)},20);setTimeout(()=>process.exit(1),20000).unref()",
      ready,
      stop,
    ],
    { OMNYO_THREAD_ID: "a" },
  );

  await waitForFile(ready);
  const jobs = [holder];

  try {
    for (const [label, expected] of [
      ["a1", ["a1"]],
      ["a2", ["a1", "a2"]],
      ["b1", ["b1", "a1", "a2"]],
      ["b2", ["b1", "a1", "b2", "a2"]],
      ["c1", ["b1", "c1", "a1", "b2", "a2"]],
    ]) {
      jobs.push(
        runQueued(
          queueDir,
          ["--label", label],
          [
            process.execPath,
            "-e",
            "require('node:fs').appendFileSync(process.argv[1],process.argv[2])",
            order,
            label,
          ],
          { OMNYO_THREAD_ID: label[0] },
        ),
      );
      await waitForWaitingLabels(queueDir, expected);
    }
  } finally {
    await writeFile(stop, "");

    for (const job of await Promise.all(jobs))
      assert.equal(job.code, 0, job.stderr);
  }

  assert.equal(await readFile(order, "utf8"), "b1c1a1b2a2");
});

test("continuous releases get at most one turn before a waiting normal chat", () => {
  const item = (id, priority = "normal") => ({
    ticketId: id,
    threadId: id[0],
    priority,
    replaceable: false,
  });

  const jobs = [
    item("a1"),
    item("a2"),
    item("b1"),
    item("r1", "release"),
    item("r2", "release"),
    item("s1", "release"),
  ];

  const order = scheduleTickets(jobs).ordered.map((t) => t.ticketId);
  assert.deepEqual(order, ["r1", "a1", "s1", "b1", "r2", "a2"]);
  let cursor;

  for (const id of order) {
    const { ordered, next } = scheduleTickets(jobs, cursor);
    assert.equal(ordered[0].ticketId, id);
    jobs.splice(jobs.indexOf(ordered[0]), 1);
    cursor = next;
  }

  assert.deepEqual(
    scheduleTickets([{ ...item("a1"), diskWait: {} }, item("b1")]).ordered.map(
      (t) => t.ticketId,
    ),
    ["b1", "a1"],
  );
});

test("re-entrant nested invocation inside a held queue slot runs without deadlock", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "omnyo-queue-reentrant-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const queueDir = join(root, "queue");

  const outer = await runQueued(
    queueDir,
    ["--label", "outer-job", "--timeout-ms", "5000", "--poll-ms", "20"],
    [
      process.execPath,
      queueScript,
      "--label",
      "inner-job",
      "--timeout-ms",
      "1500",
      "--poll-ms",
      "20",
      "--",
      process.execPath,
      "-e",
      'process.stdout.write("inner-ok\\n")',
    ],
  );

  assert.equal(outer.code, 0, outer.stderr);
  assert.equal(outer.stdout.trim(), "inner-ok");
});

test(
  "queue scans batch live identities and recheck a reused PID before removal",
  {
    skip: process.platform === "win32",
  },
  async (t) => {
    const queueDir = await mkdtemp(join(tmpdir(), "omnyo-queue-starts-"));
    t.after(() => rm(queueDir, { recursive: true, force: true }));
    const dir = join(queueDir, "tickets");
    await mkdir(dir);

    const start = (pid) =>
      execFileSync("/bin/ps", ["-p", String(pid), "-o", "lstart="], {
        encoding: "utf8",
        env: { ...process.env, LC_ALL: "C" },
      }).trim();

    const tickets = [
      { ticketId: "a", pid: process.pid, processStart: start(process.pid) },
      { ticketId: "b", pid: process.ppid, processStart: start(process.ppid) },
      { ticketId: "c", pid: process.pid, processStart: "different start" },
      { ticketId: "d", pid: process.pid },
    ];

    for (const ticket of tickets) {
      await writeFile(
        join(dir, ticket.ticketId + ".json"),
        JSON.stringify(ticket),
      );
    }

    const spawnProcess = ChildProcess.prototype.spawn;
    let probes = 0;
    t.mock.method(ChildProcess.prototype, "spawn", function (options) {
      if (options.file === "/bin/ps") probes++;

      return spawnProcess.call(this, options);
    });
    const status = await readBuildQueueStatus({ queueDir });
    assert.deepEqual(
      status.waiting.map((row) => row.ticketId),
      ["a", "b", "d"],
    );
    assert.equal(probes, 2);
    await assert.rejects(readFile(join(dir, "c.json")), { code: "ENOENT" });
  },
);

test("a live reaper keeps its claim until retirement even after the stale owner grace", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "omnyo-queue-stalled-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const queueDir = join(root, "queue");
  const claim = join(queueDir, "lock", "claim");
  await mkdir(claim, { recursive: true });
  const marker = join(claim, "current");
  const owner = join(queueDir, "owner.json");
  const dead = JSON.stringify({ ticketId: "dead", pid: 999999 });
  await writeFile(owner, dead);
  await writeFile(marker, JSON.stringify({ pid: process.pid }));
  const old = new Date(Date.now() - 60_000);
  await utimes(claim, old, old);
  await runStatusJson(queueDir);
  await runStatusJson(queueDir);
  assert.equal(await readFile(owner, "utf8"), dead);

  await writeFile(marker, dead);
  await runStatusJson(queueDir);
  await runStatusJson(queueDir);
  await assert.rejects(readFile(owner), { code: "ENOENT" });
});

test("a missing owner record cannot retire a live lock during publication or release", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "omnyo-queue-publication-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const queueDir = join(root, "queue");
  const ready = join(root, "ready");
  const release = join(root, "release");

  const owner = runQueued(
    queueDir,
    ["--label", "publication"],
    [
      process.execPath,
      "-e",
      `
    const fs = require("node:fs");
    const [ready,release] = process.argv.slice(1);
    fs.writeFileSync(ready,"ready");
    const timer = setInterval(() => { if (fs.existsSync(release)) clearInterval(timer); }, 20);
    setTimeout(() => process.exit(1),10000).unref();
  `,
      ready,
      release,
    ],
  );

  await waitForFile(ready);

  try {
    await rm(join(queueDir, "owner.json"));
    const old = new Date(Date.now() - 60_000);
    await utimes(join(queueDir, "lock"), old, old);

    const waiter = await runQueued(
      queueDir,
      ["--label", "contender", "--timeout-ms", "350"],
      [process.execPath, "-e", "process.exit(0)"],
    );

    assert.notEqual(waiter.code, 0);
    assert.match(waiter.stderr, /Timed out/);
  } finally {
    await writeFile(release, "ready");
    const result = await owner;
    assert.equal(result.code, 0, result.stderr);
  }

  await assert.rejects(readFile(join(queueDir, "lock")), { code: "ENOENT" });
});

test("cleanup leaves a replacement lock and ticket intact", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "omnyo-queue-replaced-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const queueDir = join(root, "queue");
  const ownerPath = join(queueDir, "owner.json");
  const lockDir = join(queueDir, "lock");
  const ready = join(root, "ready");
  const release = join(root, "release");

  const job = runQueued(
    queueDir,
    ["--label", "prior-generation"],
    [
      process.execPath,
      "-e",
      `
      const fs = require("node:fs");
      const [ready, release] = process.argv.slice(1);
      fs.writeFileSync(ready, "ok");
      const timer = setInterval(() => { if (fs.existsSync(release)) clearInterval(timer); }, 20);
      setTimeout(() => process.exit(1), 10000).unref();
    `,
      ready,
      release,
    ],
  );

  await waitForFile(ready);
  const next = JSON.stringify({ ticketId: "replacement", pid: process.pid });

  try {
    await rm(lockDir, { recursive: true });
    await mkdir(lockDir);
    await writeFile(join(lockDir, "new-generation"), next);
    await writeFile(ownerPath, next);
  } finally {
    await writeFile(release, "go");
    const result = await job;
    assert.equal(result.code, 0, result.stderr);
  }

  assert.equal(await readFile(ownerPath, "utf8"), next);
  assert.equal(await readFile(join(lockDir, "new-generation"), "utf8"), next);
});

test("a dead publication claim without an owner is reaped in one stale pass", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "omnyo-queue-crashed-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const queueDir = join(root, "queue");
  const lock = join(queueDir, "lock");
  const claim = join(lock, "claim");
  await mkdir(claim, { recursive: true });
  await writeFile(join(claim, "orphan"), JSON.stringify({ pid: 999999 }));
  const old = new Date(Date.now() - 60000);
  await utimes(lock, old, old);
  await runStatusJson(queueDir);
  await assert.rejects(readFile(lock), { code: "ENOENT" });
});

test("dead owner lock and dead queued tickets are automatically reaped", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "omnyo-queue-stale-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const queueDir = join(root, "queue");
  const ticketsDir = join(queueDir, "tickets");
  const lockDir = join(queueDir, "lock");

  await mkdir(ticketsDir, { recursive: true });
  await mkdir(lockDir, { recursive: true });

  const deadPid = 999999;

  await writeFile(
    join(queueDir, "owner.json"),
    JSON.stringify({
      ticketId: "0-000000000000001-0999999-dead",
      pid: deadPid,
      processStart: "Mon Jan  1 00:00:00 2020",
      label: "crashed-owner",
      priority: "release",
      createdAt: "2020-01-01T00:00:00.000Z",
    }),
  );

  await writeFile(
    join(ticketsDir, "0-000000000000002-0999999-dead.json"),
    JSON.stringify({
      ticketId: "0-000000000000002-0999999-dead",
      pid: deadPid,
      processStart: "Mon Jan  1 00:00:00 2020",
      label: "crashed-waiter",
      priority: "release",
      createdAt: "2020-01-01T00:00:00.000Z",
    }),
  );

  const oldDate = new Date(Date.now() - 10_000);
  await utimes(lockDir, oldDate, oldDate);

  const observers = Array.from({ length: 3 }, () => runStatusJson(queueDir));

  const res = await runQueued(
    queueDir,
    ["--label", "live-recovery", "--timeout-ms", "5000", "--poll-ms", "20"],
    [process.execPath, "-e", 'process.stdout.write("recovered\\n")'],
  );

  assert.equal(res.code, 0, res.stderr);
  await Promise.all(observers);
  assert.equal(res.stdout.trim(), "recovered");

  const finalStatus = await runStatusJson(queueDir);
  assert.equal(finalStatus.owner, null);
  assert.deepEqual(finalStatus.waiting, []);
});

test("a fixture's home storage policy still blocks jobs with a separate data directory", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "omnyo-queue-policy-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, ".omnyo"));
  await writeFile(
    join(root, ".omnyo", "storage-pressure.json"),
    JSON.stringify({
      minimumFreeBytes: Number.MAX_SAFE_INTEGER - 1024,
      buildExpectedBytes: 1024,
      vmInstallationBytes: 1024,
      swapHeadroomBytes: 0,
    }),
  );

  const result = await runQueued(
    join(root, "queue"),
    ["--timeout-ms", "500"],
    [process.execPath, "-e", "console.log('ran')"],
    { OMNYO_DATA_DIR: join(root, "data") },
  );

  assert.equal(result.code, 1);
  assert.match(result.stderr, /Storage pressure:.*floor exceed/u);
  assert.equal(result.stdout, "");
});

test("a local reserve blocks builds before launch and leaves checks available", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "omnyo-queue-reserve-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const queueDir = join(root, "queue");
  const env = { OMNYO_DATA_DIR: root };
  await writeFile(
    join(root, "storage-admission.json"),
    JSON.stringify({
      minimumFreeBytes: Number.MAX_SAFE_INTEGER - 1024,
      buildExpectedBytes: 1024,
    }),
  );
  const marker = [process.execPath, "-e", "console.log('ran')"];

  for (const [options, command] of [
    [["--build"], marker],
    [[], [join(root, "turbo"), "run", "build"]],
    [[], [join(root, "pnpm"), "install"]],
    [
      [],
      [
        process.execPath,
        join(root, "pnpm.cjs"),
        "install",
        "--frozen-lockfile",
      ],
    ],
    [[], ["timeout", "600", join(root, "pnpm"), "install"]],
    [
      [],
      [
        join(root, "gtimeout"),
        "-k",
        "5s",
        "1m",
        "env",
        "CI=1",
        join(root, "pnpm"),
        "i",
      ],
    ],
    [
      [],
      [
        "env",
        "-u",
        "CI",
        "--",
        "timeout",
        "--signal=TERM",
        "30",
        join(root, "pnpm"),
        "--filter",
        "desktop",
        "install",
      ],
    ],
    [[], ["env", "FOO=a b", join(root, "pnpm"), "--offline", "install"]],
    [["--build"], ["/bin/sh", "-c", "echo ran"]],
    [
      [],
      [join(root, "pnpm"), "--filter", "desktop", "run", "desktop:build:win"],
    ],
  ]) {
    const result = await runQueued(
      queueDir,
      ["--timeout-ms", "500", ...options],
      command,
      env,
    );

    assert.equal(result.code, 1);
    assert.match(result.stderr, /Storage admission needs 9007199254740991/u);
    assert.equal(result.stdout, "");
  }

  if (process.platform !== "win32") {
    const light = await runQueued(
      queueDir,
      [],
      ["env", "CI=1", ...marker],
      env,
    );

    assert.equal(light.code, 0, light.stderr);
    assert.equal(light.stdout.trim(), "ran");
  }

  const check = await runQueued(queueDir, ["--label", "build"], marker, env);
  assert.equal(check.code, 0, check.stderr);
  assert.equal(check.stdout.trim(), "ran");
});

test("an opaque shell or ambiguous wrapper needs explicit build admission", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "queue-wrapper-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const queueDir = join(root, "queue");

  for (const args of [
    ["/bin/sh", "-c", "echo ran"],
    ["timeout", "3s", "bash", "-lc", "echo ran"],
    ["env", "-S", "echo ran"],
    ["timeout", "--unknown", "1", join(root, "pnpm"), "install"],
  ]) {
    const result = await runQueued(queueDir, [], args);
    assert.equal(result.code, 1, result.stderr);
    assert.match(result.stderr, /--build/);
    assert.equal(result.stdout, "");
  }
});

test("parsePrNumber validates positive safe integers and CLI rejects invalid --pr values", async (t) => {
  assert.equal(parsePrNumber("513"), 513);
  assert.equal(parsePrNumber(593), 593);
  assert.equal(parsePrNumber(" 42 "), 42);

  for (const bad of [
    "",
    "0",
    "-1",
    "abc",
    "12.5",
    "05",
    "99999999999999999999",
  ]) {
    assert.throws(() => parsePrNumber(bad), /Invalid --pr value/u);
  }

  const root = await mkdtemp(join(tmpdir(), "queue-pr-invalid-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const queueDir = join(root, "queue");

  for (const flag of [["--pr", "0"], ["--pr=-5"], ["--pr=abc"], ["--pr"]]) {
    const result = await runQueued(queueDir, flag, [
      process.execPath,
      "-e",
      "console.log('ran')",
    ]);

    assert.equal(result.code, 1);
    assert.match(result.stderr, /Invalid --pr value/u);
    assert.equal(result.stdout, "");
  }
});

test("createPrGuard caches OPEN/unavailable results within TTL and transitions to closed", async () => {
  let clock = 1000;
  let calls = 0;
  let nextResult = { ok: true, state: "OPEN" };

  const guard = createPrGuard({
    pr: 513,
    cwd: "/tmp",
    ttlMs: 60_000,
    now: () => clock,
    probe: async (pr) => {
      assert.equal(pr, 513);
      calls++;

      return nextResult;
    },
  });

  await guard.check();
  await guard.check();
  assert.equal(calls, 1);
  assert.equal(guard.nextDelayMs(), 60_000);

  clock += 59_999;
  await guard.check();
  assert.equal(calls, 1);

  clock += 1;
  nextResult = { ok: false, reason: "gh_unavailable" };
  await guard.check();
  assert.equal(calls, 2);

  clock += 30_000;
  await guard.check();
  assert.equal(calls, 2);

  clock += 30_000;
  nextResult = { ok: true, state: "MERGED" };
  await assert.rejects(
    guard.check(),
    (error) =>
      error instanceof BuildQueuePrClosedError &&
      error.code === "pr_already_closed" &&
      error.pr === 513 &&
      error.state === "MERGED",
  );
  assert.equal(calls, 3);

  await assert.rejects(guard.check(), BuildQueuePrClosedError);
  assert.equal(calls, 3);
});

test("withBuildQueue fails fast on CLOSED/MERGED PRs before writing tickets or acquiring", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "queue-pr-closed-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const queueDir = join(root, "queue");

  for (const state of ["CLOSED", "MERGED"]) {
    let ran = false;

    await assert.rejects(
      withBuildQueue(
        {
          queueDir,
          label: `check-pr-${state}`,
          pr: 513,
          prProbe: async () => ({ ok: true, state }),
        },
        async () => {
          ran = true;
        },
      ),
      (error) =>
        error instanceof BuildQueuePrClosedError &&
        error.code === "pr_already_closed" &&
        error.message.includes(`PR #513 is ${state}`),
    );

    assert.equal(ran, false);
    const status = await readBuildQueueStatus({ queueDir });
    assert.equal(status.owner, null);
    assert.deepEqual(status.waiting, []);
  }
});

test("withBuildQueue aborts a waiting ticket when its PR closes mid-wait and degrades gracefully when gh is unavailable", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "queue-pr-midwait-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const queueDir = join(root, "queue");
  const holderReady = join(root, "holder.ready");
  const holderRelease = join(root, "holder.release");

  const holder = runQueued(
    queueDir,
    ["--label", "holder", "--poll-ms", "20"],
    [
      process.execPath,
      "-e",
      `
        const fs = require("node:fs");
        const [ready, release] = process.argv.slice(1);
        fs.writeFileSync(ready, "ok");
        const timer = setInterval(() => {
          if (fs.existsSync(release)) {
            clearInterval(timer);
            process.exit(0);
          }
        }, 20);
      `,
      holderReady,
      holderRelease,
    ],
  );

  await waitForFile(holderReady);

  let prState = "OPEN";
  let probeCalls = 0;
  let waiterRan = false;
  let recordedTicket = null;

  const waiter = withBuildQueue(
    {
      queueDir,
      label: "pr-593-check",
      pr: 593,
      pollMs: 20,
      prProbeTtlMs: 30,
      prProbe: async () => {
        probeCalls++;

        return { ok: true, state: prState };
      },
      onTicketCreated: ({ record }) => {
        recordedTicket = record;
      },
    },
    async () => {
      waiterRan = true;
    },
  );

  await waitForWaitingLabels(queueDir, ["pr-593-check"]);
  assert.equal(recordedTicket?.pr, 593);
  const statusWhileWaiting = await runStatusJson(queueDir);
  assert.equal(statusWhileWaiting.waiting[0]?.pr, 593);

  prState = "CLOSED";

  await assert.rejects(
    waiter,
    (error) =>
      error instanceof BuildQueuePrClosedError &&
      error.code === "pr_already_closed" &&
      error.pr === 593 &&
      error.state === "CLOSED",
  );

  assert.equal(waiterRan, false);
  assert.ok(probeCalls >= 2);
  await waitForWaitingLabels(queueDir, []);

  await writeFile(holderRelease, "go");
  const holderRes = await holder;
  assert.equal(holderRes.code, 0, holderRes.stderr);

  let degradedRan = false;

  await withBuildQueue(
    {
      queueDir,
      label: "pr-offline",
      pr: 700,
      prProbe: async () => {
        throw new Error("gh not authenticated");
      },
    },
    async () => {
      degradedRan = true;
    },
  );

  assert.equal(degradedRan, true);
});
