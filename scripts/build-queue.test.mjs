import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const scriptDir = dirname(fileURLToPath(import.meta.url));

const queueScript = join(scriptDir, "build-queue.mjs");

function cleanQueueEnv(queueDir, extra = {}) {
  const env = { ...process.env, OMNYO_BUILD_QUEUE_DIR: queueDir, ...extra };
  delete env.OMNYO_BUILD_QUEUE_HELD;
  delete env.OMNYO_BUILD_QUEUE_BYPASS;

  return env;
}

function runQueued(queueDir, queueArgs, commandArgs, extraEnv = {}) {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(
      process.execPath,
      [queueScript, ...queueArgs, "--", ...commandArgs],
      {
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

async function runStatusJson(queueDir) {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(process.execPath, [queueScript, "--status", "--json"], {
      env: cleanQueueEnv(queueDir),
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
    } catch {
      await new Promise((done) => setTimeout(done, 25));
    }
  }

  throw new Error(`Timed out waiting for file: ${path}`);
}

test("concurrent contenders run strictly sequentially in FIFO order without overlap", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "omnyo-queue-fifo-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const queueDir = join(root, "queue");
  const eventsPath = join(root, "events.jsonl");

  const workerScript = `
    const fs = require("node:fs");
    const [eventsPath, id, startedFlag] = process.argv.slice(1);
    if (startedFlag) fs.writeFileSync(startedFlag, "started");
    fs.appendFileSync(eventsPath, JSON.stringify({ id, kind: "start", t: Date.now() }) + "\\n");
    setTimeout(() => {
      fs.appendFileSync(eventsPath, JSON.stringify({ id, kind: "end", t: Date.now() }) + "\\n");
      process.exit(0);
    }, 150);
  `;

  const firstStarted = join(root, "first.started");

  const first = runQueued(
    queueDir,
    ["--label", "job-1", "--poll-ms", "20"],
    [process.execPath, "-e", workerScript, eventsPath, "job-1", firstStarted],
  );

  await waitForFile(firstStarted);

  const second = runQueued(
    queueDir,
    ["--label", "job-2", "--poll-ms", "20"],
    [process.execPath, "-e", workerScript, eventsPath, "job-2", ""],
  );

  await new Promise((done) => setTimeout(done, 30));

  const third = runQueued(
    queueDir,
    ["--label", "job-3", "--poll-ms", "20"],
    [process.execPath, "-e", workerScript, eventsPath, "job-3", ""],
  );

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
  assert.match(results[1].stderr, /queued "job-2"/u);
  assert.match(results[1].stderr, /acquired "job-2"/u);
});

test("release priority runs ahead of queued normal waiters without preempting active holder", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "omnyo-queue-priority-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const queueDir = join(root, "queue");
  const orderPath = join(root, "order.jsonl");
  const holderReady = join(root, "holder.ready");
  const holderRelease = join(root, "holder.release");

  const holderScript = `
    const fs = require("node:fs");
    const [orderPath, readyPath, releasePath] = process.argv.slice(1);
    fs.appendFileSync(orderPath, "holder-start\\n");
    fs.writeFileSync(readyPath, "ready");
    const timer = setInterval(() => {
      if (fs.existsSync(releasePath)) {
        clearInterval(timer);
        fs.appendFileSync(orderPath, "holder-end\\n");
        process.exit(0);
      }
    }, 20);
  `;

  const holder = runQueued(
    queueDir,
    ["--label", "holder-dev", "--poll-ms", "20"],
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

  await new Promise((done) => setTimeout(done, 50));

  const releaseWaiter = runQueued(
    queueDir,
    ["--label", "release-waiter", "--priority", "release", "--poll-ms", "20"],
    [
      process.execPath,
      "-e",
      `require("node:fs").appendFileSync(${JSON.stringify(orderPath)}, "release-waiter\\n")`,
    ],
  );

  await new Promise((done) => setTimeout(done, 50));

  const status = await runStatusJson(queueDir);
  assert.equal(status.owner?.label, "holder-dev");
  assert.deepEqual(
    status.waiting.map((entry) => entry.label),
    ["release-waiter", "normal-waiter"],
  );

  await writeFile(holderRelease, "go");

  const results = await Promise.all([holder, normalWaiter, releaseWaiter]);

  for (const res of results) {
    assert.equal(res.code, 0, res.stderr);
  }

  const order = (await readFile(orderPath, "utf8")).trim().split("\n");
  assert.deepEqual(order, [
    "holder-start",
    "holder-end",
    "release-waiter",
    "normal-waiter",
  ]);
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

  const res = await runQueued(
    queueDir,
    ["--label", "live-recovery", "--timeout-ms", "3000", "--poll-ms", "20"],
    [process.execPath, "-e", 'process.stdout.write("recovered\\n")'],
  );

  assert.equal(res.code, 0, res.stderr);
  assert.equal(res.stdout.trim(), "recovered");

  const finalStatus = await runStatusJson(queueDir);
  assert.equal(finalStatus.owner, null);
  assert.deepEqual(finalStatus.waiting, []);
});
