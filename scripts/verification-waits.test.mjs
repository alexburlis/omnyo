import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { resolveGitCommonCacheDir } from "./lib/build-cache.mjs";

const queue = fileURLToPath(new URL("build-queue.mjs", import.meta.url));

const minute = 60_000;

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), "waits-replay-"));
  const dir = join(root, "queue");

  const env = {
    ...process.env,
    HOME: root,
    USERPROFILE: root,
    OMNYO_DATA_DIR: join(root, ".omnyo"),
    OMNYO_BUILD_QUEUE_DIR: dir,
  };

  delete env.OMNYO_BUILD_QUEUE_HELD;
  delete env.OMNYO_BUILD_QUEUE_BYPASS;
  const jobs = [];
  t.after(async () => {
    for (const job of jobs) if (!job.done) job.child.kill();
    await Promise.all(jobs.map((job) => job.result));
    await rm(root, { recursive: true, force: true });
  });

  function launch(args, extra = {}) {
    const child = spawn(process.execPath, args, {
      env: { ...env, ...extra },
      stdio: ["ignore", "pipe", "pipe"],
    });

    const job = { child, log: "", done: false };

    for (const stream of [child.stdout, child.stderr])
      stream.on("data", (chunk) => {
        job.log += chunk;
      });
    job.result = new Promise((resolve, reject) => {
      child.once("error", reject);
      child.once("close", (code, signal) => {
        job.done = true;
        resolve({ code, signal, log: job.log });
      });
    });
    jobs.push(job);

    return job;
  }

  async function until(job, check) {
    for (let i = 0; i < 500; i++) {
      if (check()) return;

      if (job.done) break;
      await sleep(20);
    }

    assert.fail("Did not reach barrier: " + job.log);
  }

  return { root, dir, launch, until };
}

test("a memory-blocked front ticket lets followers sleep until a queue change", async (t) => {
  const { dir, root, launch, until } = await fixture(t);
  const tickets = join(dir, "tickets");
  const front = join(tickets, "000-first.json");
  await mkdir(tickets, { recursive: true });
  await writeFile(
    front,
    JSON.stringify({
      pid: process.pid,
      label: "first",
      ticketId: "000-first",
      memoryPressure: "warning",
    }),
  );
  const probe = join(root, "observe.mjs");
  await writeFile(
    probe,
    `
    const original = globalThis.setTimeout;
    globalThis.setTimeout = (fn, delay, ...args) => {
      if (delay === 12000 || delay === 150) console.log("sleep=" + delay);
      return original(fn, delay, ...args);
    };
  `,
  );

  const follower = launch([
    "--import",
    probe,
    queue,
    "--poll-ms",
    "12000",
    "--label",
    "follower",
    "--",
    process.execPath,
    "-e",
    "console.log('started')",
  ]);

  await until(follower, () => follower.log.includes("sleep="));
  assert.match(follower.log, /sleep=12000/u);
  assert.doesNotMatch(follower.log, /started/u);
  await rm(front);
  await until(follower, () => follower.log.includes("started"));
  const result = await follower.result;
  assert.equal(result.code, 0, result.log);
  assert.equal(result.log.match(/started/gu)?.length, 1);
});

const holder = `
  const fs = require("node:fs");
  console.log("holding");
  const timer = setInterval(() => {
    if (fs.existsSync(process.argv[1])) clearInterval(timer);
  }, 20);
`;

const waiter = `
  import {existsSync, appendFileSync, mkdirSync, rmdirSync} from "node:fs";
  import {setTimeout as sleep} from "node:timers/promises";
  import {pathToFileURL} from "node:url";
  const [script,root,label,options,advance] = process.argv.slice(2);
  const {withBuildQueue} = await import(pathToFileURL(script));
  const real = Date.now;
  let ticks = 0;
  Date.now = () => {
    const next = ticks === 0 ? "advance" : "advance-" + (ticks + 1);
    if (existsSync(root + "/" + next)) {
      ticks++;
      console.log("advanced");
    }
    return real() + ticks * Number(advance);
  };
  try {
    await withBuildQueue({
      label,pollMs:25,...JSON.parse(options),
      onTicketCreated: ({ticketId}) => console.log("ticket",ticketId),
    }, async ({ticketId,waitedMs}) => {
      mkdirSync(root+"/exclusive");
      try {
        const start = real();
        appendFileSync(root+"/events",label+" start\\n");
        await sleep(60);
        appendFileSync(root+"/events",label+" end\\n");
        console.log("ran",ticketId,waitedMs,real()-start);
      } finally { rmdirSync(root+"/exclusive"); }
    });
  } catch (error) {
    if (!/timed out.*waiting/i.test(error.message)) throw error;
    console.log("expired",error.message);
    process.exitCode = 2;
  }
`;

async function replay(t, name, requests, minutes, expected, retry = false) {
  const { root, dir, launch, until } = await fixture(t);
  const release = join(root, "release");

  const first = launch([
    queue,
    "--label",
    "holder",
    "--poll-ms",
    "25",
    "--",
    process.execPath,
    "-e",
    holder,
    release,
  ]);

  await until(first, () => first.log.includes("holding"));
  const jobs = [];

  async function enqueue(label, options) {
    const job = launch([
      "--input-type=module",
      "-e",
      waiter,
      "waiter",
      queue,
      root,
      label,
      JSON.stringify(options),
      String(minutes * minute),
    ]);

    await until(job, () => job.log.includes("queued"));
    jobs.push({ job, label });
  }

  for (const [label, options] of requests) await enqueue(label, options);

  const cancelled = launch([
    queue,
    "--label",
    "cancelled",
    "--",
    process.execPath,
    "-e",
    'console.log("unexpected start")',
  ]);

  await until(cancelled, () => cancelled.log.includes("queued"));
  cancelled.child.kill();
  assert.equal((await cancelled.result).code, 143);
  assert.doesNotMatch(cancelled.log, /unexpected start/);
  await writeFile(join(root, "advance"), "");
  await Promise.all(
    jobs.map(({ job }) => until(job, () => job.log.includes("advanced"))),
  );
  await sleep(150);

  if (retry && jobs[0].job.log.includes("expired")) await enqueue("retry", {});
  assert.equal(first.done, false);
  assert.equal(existsSync(join(root, "events")), false);
  await writeFile(release, "");
  assert.equal((await first.result).code, 0);

  const rows = await Promise.all(
    jobs.map(async ({ job, label }) => {
      const { code, log } = await job.result;
      assert.ok(code === 0 || code === 2, log);
      const runs = [...log.matchAll(/ran (\S+) (\d+) (\d+)/g)];
      assert.equal(runs.length, code === 0 ? 1 : 0, log);

      if (!runs.length) return { label, outcome: "expired", workers: 0 };
      const [, id, waitMs, workMs] = runs[0];
      assert.equal(id, /ticket (\S+)/.exec(log)[1]);
      assert.ok(Number(workMs) >= 55, log);

      return {
        label,
        outcome: "completed",
        workers: 1,
        waitMs: +waitMs,
        workMs: +workMs,
      };
    }),
  );

  const events = existsSync(join(root, "events"))
    ? (await readFile(join(root, "events"), "utf8")).trim().split("\n")
    : [];

  console.log(JSON.stringify({ name, minutes, rows, cancelled: 1, events }));
  assert.equal(existsSync(join(dir, "lock")), false);
  assert.equal(existsSync(join(dir, "owner.json")), false);
  assert.deepEqual(
    events,
    expected.flatMap((label) => [label + " start", label + " end"]),
  );
}

const dev = { waitPolicy: "development" };

const limit = (timeout) => ({ ...dev, timeoutMs: timeout * minute });

const watchdog = { timeout: 60_000 };

test(
  "WAIT-01 original development waiter keeps its turn past 40 minutes",
  watchdog,
  (t) =>
    replay(
      t,
      "pair",
      [
        ["original", dev],
        ["second", limit(120)],
        ["short", limit(1)],
      ],
      40,
      ["original", "second"],
      true,
    ),
);

for (const mode of ["generic", "development", "all-default", "explicit"]) {
  test("synthetic 41-minute backlog: " + mode, watchdog, (t) => {
    const labels = ["a", "b", "c", "d", "e"];

    const requests = labels.map((label, i) => [
      label,
      mode === "explicit"
        ? limit(i % 2 ? 30 : 40)
        : i === 4 && mode !== "all-default"
          ? limit(40)
          : mode === "development"
            ? dev
            : {},
    ]);

    return replay(
      t,
      mode,
      requests,
      41,
      mode === "development" ? labels.slice(0, 4) : [],
    );
  });
}

for (const limitMinutes of [30, 40]) {
  test(
    "a free slot at the exact " + limitMinutes + " minute limit starts no work",
    watchdog,
    async (t) => {
      const { dir, launch } = await fixture(t);

      for (const boundary of ["ticket", "claim", "published"]) {
        const probe = `
        import {existsSync} from "node:fs";
        import {join} from "node:path";
        import {pathToFileURL} from "node:url";
        const {withBuildQueue}=await import(pathToFileURL(process.argv[2]));
        const root=process.env.OMNYO_BUILD_QUEUE_DIR;
        const ms=Number(process.argv[3]);
        const now=Date.now();
        let ready=false;
        Date.now=()=>now+(ready && (process.argv[4]==="ticket" || existsSync(join(root,process.argv[4]==="claim"?"lock":"owner.json"))) ? ms:0);
        await withBuildQueue({waitPolicy:"development",timeoutMs:ms,onTicketCreated:()=>{ready=true;}},()=>console.log("invalid admission"));
      `;

        const result = await launch([
          "--input-type=module",
          "-e",
          probe,
          "deadline",
          queue,
          String(limitMinutes * minute),
          boundary,
        ]).result;

        assert.equal(result.code, 1, result.log);
        assert.match(result.log, /Timed out.*waiting/);
        assert.doesNotMatch(result.log, /invalid admission/);
        assert.ok(!existsSync(join(dir, "lock")));
        assert.ok(!existsSync(join(dir, "owner.json")));
      }
    },
  );
}

test(
  "CLI separates development wait, overall deadline and execution",
  watchdog,
  async (t) => {
    const { root, dir, launch, until } = await fixture(t);
    const marker = join(root, "advance");
    const release = join(root, "release");
    const shim = join(root, "clock.mjs");
    await writeFile(
      shim,
      `import {existsSync} from "node:fs";
    const now=Date.now;
    Date.now=()=>now()+(existsSync(${JSON.stringify(marker)})?41*60000:0);`,
    );

    const first = launch([
      queue,
      "--",
      process.execPath,
      "-e",
      holder,
      release,
    ]);

    await until(first, () => first.log.includes("holding"));

    const worker = launch([
      "--import",
      shim,
      queue,
      "--label",
      "dev",
      "--dev-wait",
      "--execution-timeout-ms",
      "3000",
      "--poll-ms",
      "25",
      "--",
      process.execPath,
      "-e",
      'setTimeout(()=>console.log("completed worker"),100)',
    ]);

    await until(worker, () => worker.log.includes('queued "dev"'));
    const [id] = await readdir(join(dir, "tickets"));
    const ticket = JSON.parse(await readFile(join(dir, "tickets", id), "utf8"));
    assert.equal(ticket.timeoutMs, 120 * minute);
    await writeFile(marker, "");
    await sleep(100);
    await writeFile(release, "");
    assert.equal((await first.result).code, 0);
    assert.equal((await worker.result).code, 0, worker.log);
    assert.match(worker.log, /completed worker/);

    const terminal = worker.log
      .split("\n")
      .find((line) => line.includes('"phase":"terminal"'));

    assert.ok(
      JSON.parse(terminal.slice(terminal.indexOf("{"))).waitMs >= 41 * minute,
    );

    const denied = await launch([
      queue,
      "--dev-wait",
      "--execution-timeout-ms",
      "6000",
      "--deadline-ms",
      String(Date.now() + 3000),
      "--",
      process.execPath,
      "-e",
      'console.log("unexpected start")',
    ]).result;

    assert.equal(denied.code, 1, denied.log);
    assert.match(denied.log, /Overall deadline/);
    assert.doesNotMatch(denied.log, /unexpected start/);
  },
);

for (const mode of ["timeout", "preempt", "protected"]) {
  test(
    "pnpm and nested queue retain ownership through " + mode,
    { ...watchdog, skip: process.platform === "win32" },
    async (t) => {
      const { root, dir, launch, until } = await fixture(t);
      await mkdir(join(root, ".omnyo"));
      await writeFile(
        join(root, ".omnyo", "storage-pressure.json"),
        JSON.stringify({
          minimumFreeBytes: 1,
          buildExpectedBytes: 1,
          vmInstallationBytes: 1,
          swapHeadroomBytes: 0,
        }),
      );
      const live = join(root, "live");
      const release = join(root, "release");
      const term = join(root, "term");
      const sentinel = launch(["-e", holder, release]);
      await until(sentinel, () => sentinel.log.includes("holding"));

      const leaf = `
      const fs=require('node:fs');
      process.on('SIGTERM',()=>fs.writeFileSync(process.argv[2],"signalled"));
      fs.writeFileSync(process.argv[1],String(process.pid));
      setInterval(()=>{if(fs.existsSync(process.argv[3]))process.exit(0)},20);
      setTimeout(()=>process.exit(9),30000).unref();
    `;

      const direct = `
      const {spawn}=require("node:child_process");
      spawn(process.execPath,["-e",...process.argv.slice(1)],{stdio:"ignore"});
      process.on("SIGTERM",()=>process.exit(0));
    `;

      const opts =
        mode === "timeout"
          ? ["--execution-timeout-ms", "6000"]
          : [
              "--supersede",
              "same-rebuild",
              ...(mode === "protected" ? ["--no-preempt"] : []),
            ];

      const owner = launch(
        [
          queue,
          "--build",
          "--label",
          "outer",
          ...opts,
          "--",
          "pnpm",
          "exec",
          "node",
          queue,
          "--label",
          "inner",
          "--",
          process.execPath,
          "-e",
          direct,
          leaf,
          live,
          term,
          release,
        ],
        {
          COREPACK_ENABLE_NETWORK: "0",
          COREPACK_HOME:
            process.env.COREPACK_HOME ??
            join(process.env.HOME, ".cache/node/corepack"),
        },
      );

      await until(owner, () => existsSync(live));
      const pid = Number(await readFile(live, "utf8"));
      assert.ok(pid > 1);

      const db = new DatabaseSync(
        join(root, ".omnyo", "storage-reservations.sqlite"),
        { readOnly: true },
      );

      t.after(() => db.close());

      const claimed = () =>
        db.prepare("SELECT child FROM runners WHERE pid=?").get(owner.child.pid)
          ?.child;

      assert.ok(claimed() > 1);

      const check = `
      try {process.kill(Number(process.argv[1]),0); process.exit(8);}
      catch(error){if(error.code!=="ESRCH")throw error;}
      console.log("next after drain");
    `;

      const next = launch([
        queue,
        "--label",
        "next",
        ...(mode === "timeout" ? [] : ["--supersede", "same-rebuild"]),
        "--poll-ms",
        "25",
        "--",
        process.execPath,
        "-e",
        check,
        String(pid),
      ]);

      await until(next, () => next.log.includes("queued"));

      if (mode === "protected") {
        await sleep(200);
        assert.equal(existsSync(term), false);
        await writeFile(release, "");
      } else {
        await until(owner, () => existsSync(term));
        await sleep(150);
        process.kill(pid, 0);
        assert.equal(owner.done, false);
        assert.ok(claimed() > 1);

        const record = JSON.parse(
          await readFile(join(dir, "owner.json"), "utf8"),
        );

        assert.equal(record.label, "outer");
        assert.equal(next.done, false);
        assert.equal(sentinel.done, false);
      }

      const result = await owner.result;
      assert.equal(
        result.code,
        mode === "timeout" ? 1 : mode === "protected" ? 0 : 143,
        result.log,
      );

      if (mode === "timeout") assert.match(result.log, /Execution timed out/);
      const after = await next.result;
      assert.equal(after.code, 0, after.log);
      assert.match(after.log, /next after drain/);
      assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
      assert.equal(claimed(), undefined);
      assert.equal(db.prepare("SELECT count(*) AS n FROM claims").get().n, 0);
      assert.equal(existsSync(join(dir, "lock")), false);

      if (mode !== "protected") {
        assert.equal(sentinel.done, false);
        await writeFile(release, "");
      }

      assert.equal((await sentinel.result).code, 0);
      console.log(
        JSON.stringify({
          mode,
          ownerExit: result.code,
          childGone: true,
          nextExit: after.code,
          claims: 0,
          sentinelExit: 0,
        }),
      );
    },
  );
}

test(
  "conditional starts in JSON and text track the live order, active residual and budget",
  watchdog,
  async (t) => {
    const { root, dir, launch } = await fixture(t);
    const now = Date.now();
    const clock = join(root, "fixed.mjs");
    const history = join(dir, "occupancy.json");
    const tickets = join(dir, "tickets");
    const owner = join(dir, "owner.json");
    await mkdir(join(dir, "lock"), { recursive: true });
    await mkdir(tickets);
    await writeFile(clock, "Date.now=()=>" + now + ";");

    const row = (id, taskClass) => ({
      pid: process.pid,
      label: id,
      ticketId: id,
      taskClass,
      priority: "normal",
      createdAtMs: now - minute,
      timeoutMs: 9 * minute,
    });

    const active = {
      ...row("active", "build"),
      acquiredAt: new Date(now - 4 * minute).toISOString(),
    };

    await writeFile(owner, JSON.stringify(active));
    const file = (label) => join(tickets, label + ".json");
    await writeFile(file("1-first"), JSON.stringify(row("1-first", "test")));
    await writeFile(
      file("1-next"),
      JSON.stringify(row("1-next", "verification")),
    );

    const samples = Array.from({ length: 5 }, () => [
      {
        taskClass: "build",
        elapsedMs: 10 * minute,
        completedAtMs: now - 2 * minute,
      },
      { taskClass: "test", elapsedMs: 2 * minute, completedAtMs: now - minute },
    ]).flat();

    const save = () => writeFile(history, JSON.stringify(samples));

    async function status(...flags) {
      const { code, log } = await launch([
        "--import",
        clock,
        queue,
        "--status",
        ...flags,
      ]).result;

      assert.equal(code, 0, log);

      return log;
    }

    async function check(expected, position = 2) {
      const text = await status();
      const json = JSON.parse(await status("--json"));
      const next = json.waiting.find((entry) => entry.label === "1-next");
      assert.equal(next.position, position);
      const line = text.split("\n").find((x) => x.includes("1-next"));

      if (typeof expected === "string") {
        assert.equal(next.estimate.reason, expected);
        assert.ok(line.includes("start unavailable (" + expected + ")"), line);
      } else {
        assert.equal(next.estimate.lowMs, expected * minute);
        assert.equal(next.estimate.highMs, expected * minute);
        assert.equal(next.estimate.sampleCount, 5);
        assert.ok(line.includes("rough start in " + expected + "m 0s"), line);
      }

      return next;
    }

    await check("too few recent samples");
    await writeFile(history, "{");
    await check("invalid history");
    await save();
    const next = await check(8);
    assert.equal(next.ahead, 2);
    assert.equal(next.elapsedWaitMs, minute);
    assert.equal(next.remainingWaitMs, 8 * minute);
    assert.equal(next.deadlineWarning, true);
    assert.match(await status(), /deadline at risk/);
    console.log(
      JSON.stringify({
        kind: "estimate",
        position: next.position,
        estimate: next.estimate,
      }),
    );
    await writeFile(
      file("0-release"),
      JSON.stringify({ ...row("0-release", "test"), priority: "release" }),
    );
    await check(10, 3);
    await rm(file("0-release"));
    await rm(file("1-first"));
    assert.equal((await check(6, 1)).deadlineWarning, false);
    await writeFile(owner, JSON.stringify({ ...active, taskClass: null }));
    await check("unknown task class", 1);
    await writeFile(
      owner,
      JSON.stringify({
        ...active,
        acquiredAt: new Date(now - 10 * minute).toISOString(),
      }),
    );
    await check("too few samples outlasting active job", 1);
    await writeFile(owner, JSON.stringify(active));
    await writeFile(
      history,
      JSON.stringify(
        samples.map((s) => ({ ...s, completedAtMs: now - 8 * 86400000 })),
      ),
    );
    await check("too few recent samples", 1);
    await rm(owner);
    await utimes(join(dir, "lock"), new Date(now), new Date(now));
    await check("unknown owner", 1);
  },
);

test(
  "successful occupancy is bounded, class-only and optional",
  watchdog,
  async (t) => {
    const { dir, launch } = await fixture(t);
    await mkdir(dir);
    const history = join(dir, "occupancy.json");

    const sample = {
      taskClass: "build",
      elapsedMs: 1000,
      completedAtMs: Date.now(),
    };

    await writeFile(history, JSON.stringify(Array(100).fill(sample)));

    const run = (code) =>
      launch([
        queue,
        "--label",
        "sensitive",
        "--task-class",
        "test",
        "--",
        process.execPath,
        "-e",
        "process.exit(" + code + ")",
      ]).result;

    assert.equal((await run(1)).code, 1);
    assert.deepEqual(
      JSON.parse(await readFile(history, "utf8")),
      Array(100).fill(sample),
    );
    const success = await run(0);
    assert.equal(success.code, 0, success.log);
    const saved = JSON.parse(await readFile(history, "utf8"));
    assert.equal(saved.length, 100);
    assert.equal(saved.at(-1).taskClass, "test");
    assert.deepEqual(Object.keys(saved.at(-1)).sort(), [
      "completedAtMs",
      "elapsedMs",
      "taskClass",
    ]);
    await writeFile(history, "{");
    const passed = await run(0);
    assert.equal(passed.code, 0, passed.log);
    assert.match(passed.log, /estimate unavailable/);
    assert.equal(existsSync(join(dir, "lock")), false);
  },
);

test(
  "queued commands receive the shared Electron cache or their explicit override",
  watchdog,
  async (t) => {
    const { root, launch } = await fixture(t);
    const shared = resolveGitCommonCacheDir(process.cwd(), "electron");
    const custom = join(root, "custom-cache");

    assert.ok(shared);

    for (const [configured, expected] of [
      ["", shared],
      [custom, custom],
    ]) {
      const { code, log } = await launch(
        [
          queue,
          "--",
          process.execPath,
          "-e",
          "console.log(process.env.ELECTRON_CACHE)",
        ],
        { ELECTRON_CACHE: configured },
      ).result;

      assert.equal(code, 0, log);
      assert.ok(log.split(/\r?\n/u).includes(expected), log);
    }
  },
);

async function diskQueue(t, policy) {
  const f = await fixture(t);
  const settings = join(f.root, ".omnyo");
  await mkdir(settings);
  const file = join(settings, policy + ".json");

  async function setBlocked(blocked) {
    const limits = {
      minimumFreeBytes: 1,
      buildExpectedBytes: blocked ? Number.MAX_SAFE_INTEGER - 1 : 1,
    };

    if (policy === "storage-pressure") {
      limits.vmInstallationBytes = 1;
      limits.swapHeadroomBytes = 0;
    }

    await writeFile(file, JSON.stringify(limits));
  }

  await setBlocked(true);

  return { ...f, setBlocked };
}

for (const policy of ["storage-admission", "storage-pressure"]) {
  test(
    "disk retry yields to a check and resumes the same ticket once: " + policy,
    watchdog,
    async (t) => {
      const { root, dir, launch, until, setBlocked } = await diskQueue(
        t,
        policy,
      );

      const job = launch([
        "--input-type=module",
        "-e",
        waiter,
        "waiter",
        queue,
        root,
        "build",
        JSON.stringify({ build: true }),
        String(minute),
      ]);

      await until(job, () => job.log.includes("disk retry"));
      const id = /ticket (\S+)/.exec(job.log)[1];
      const status = await launch([queue, "--status", "--json"]).result;
      const { owner, waiting } = JSON.parse(status.log);
      assert.equal(owner, null);
      assert.equal(waiting.length, 1);
      assert.equal(waiting[0].ticketId, id);
      assert.ok(waiting[0].diskWait.retryAt > Date.now());
      assert.equal(waiting[0].estimate.reason, "disk space");
      assert.equal(existsSync(join(dir, "lock")), false);

      const check = await launch([
        queue,
        "--timeout-ms",
        "5000",
        "--",
        process.execPath,
        "-e",
        "console.log('check')",
      ]).result;

      assert.equal(check.code, 0, check.log);
      assert.match(check.log, /check/);
      assert.equal(job.done, false);
      assert.equal(job.log.match(/disk retry/g)?.length, 1);
      await writeFile(join(root, "advance"), "");
      await writeFile(join(dir, "tickets", "wake"), "");
      await until(job, () => job.log.includes("disk retry 2"));
      assert.equal(existsSync(join(dir, "lock")), false);
      assert.equal(existsSync(join(root, "events")), false);
      await setBlocked(false);
      await writeFile(join(root, "advance-2"), "");
      await rm(join(dir, "tickets", "wake"));
      const result = await job.result;
      assert.equal(result.code, 0, result.log);
      assert.equal(/ran (\S+)/.exec(result.log)[1], id);
      assert.match(result.log, /"diskRetries":2/);
      assert.equal(
        await readFile(join(root, "events"), "utf8"),
        "build start\nbuild end\n",
      );
      assert.deepEqual(await readdir(join(dir, "tickets")), []);
      assert.equal(existsSync(join(dir, "lock")), false);
    },
  );
}

test(
  "disk retry honors cancellation, supersession, timeouts and release priority",
  watchdog,
  async (t) => {
    const { dir, launch, until, setBlocked } = await diskQueue(
      t,
      "storage-pressure",
    );

    const submit = (...args) =>
      launch([
        queue,
        "--build",
        "--label",
        "disk",
        ...args,
        "--",
        process.execPath,
        "-e",
        "console.log('child-start')",
      ]);

    const timed = await submit("--timeout-ms", "500").result;
    assert.equal(timed.code, 1, timed.log);
    assert.match(timed.log, /Timed out after 500ms .*disk space/);
    assert.doesNotMatch(timed.log, /next check at|child-start/);
    assert.match(timed.log, /"diskRetries":0/);

    const release = await submit("--priority", "release").result;
    assert.equal(release.code, 1, release.log);
    assert.match(release.log, /reserved for official release scripts/);
    assert.doesNotMatch(release.log, /disk retry|child-start/);

    const cancelled = submit();
    await until(cancelled, () => cancelled.log.includes("disk retry"));
    cancelled.child.kill();
    assert.equal((await cancelled.result).code, 143);
    assert.doesNotMatch(cancelled.log, /child-start/);

    const stale = submit("--supersede", "auto");
    await until(stale, () => stale.log.includes("disk retry"));
    await setBlocked(false);
    const recent = await submit("--supersede", "auto").result;
    assert.equal(recent.code, 0, recent.log);
    assert.match(recent.log, /child-start/);
    assert.equal((await stale.result).code, 143);
    assert.match(stale.log, /superseded/);
    assert.doesNotMatch(stale.log, /child-start/);
    assert.deepEqual(await readdir(join(dir, "tickets")), []);
    assert.equal(existsSync(join(dir, "lock")), false);
  },
);

test(
  "memory refusal keeps the original ticket without holding a lock or replaying a child",
  { ...watchdog, skip: process.platform !== "darwin" },
  async (t) => {
    const { root, dir, launch, until } = await fixture(t);
    await mkdir(join(root, ".omnyo"));
    await writeFile(
      join(root, ".omnyo", "storage-pressure.json"),
      JSON.stringify({
        minimumFreeBytes: 1,
        buildExpectedBytes: 1,
        vmInstallationBytes: 1,
        swapHeadroomBytes: 1,
      }),
    );
    const shim = join(root, "probe.mjs");
    await writeFile(
      shim,
      `
        import cp from "node:child_process";
        import { syncBuiltinESMExports } from "node:module";
        const original = cp.execFile;
        let n = 0;
        cp.execFile = (file, ...args) => {
          if (file !== "/usr/sbin/sysctl") return original(file, ...args);
          const level = process.env.LEVELS[n++] ?? "4";
          console.error("probe=" + level);
          args.at(-1)(null, { stdout: level, stderr: "" });
        };
        syncBuiltinESMExports();
      `,
    );

    const submit = (levels, ...flags) =>
      launch(
        [
          "--import",
          shim,
          queue,
          "--label",
          "pressure-test",
          ...flags,
          "--",
          process.execPath,
          "-e",
          "console.log('child-start')",
        ],
        { LEVELS: levels },
      );

    const job = submit("21");
    await until(job, () => job.log.includes("memory retry"));
    assert.equal(existsSync(join(dir, "lock")), false);
    assert.equal((await readdir(join(dir, "tickets"))).length, 1);
    const result = await job.result;
    assert.equal(result.code, 0, result.log);
    assert.equal(result.log.match(/child-start/g)?.length, 1);
    assert.equal(result.log.match(/probe=/g)?.length, 2);

    for (const params of [["x1"], ["41", "--timeout-ms", "600"]]) {
      const failed = await submit(...params).result;
      assert.notEqual(failed.code, 0, failed.log);
      assert.doesNotMatch(failed.log, /child-start/);
      assert.equal(failed.log.match(/probe=/g)?.length, 1, failed.log);
    }

    assert.equal(existsSync(join(dir, "lock")), false);
    const cancelled = submit("21");
    await until(cancelled, () => cancelled.log.includes("memory retry"));
    cancelled.child.kill("SIGTERM");
    const stopped = await cancelled.result;
    assert.notEqual(stopped.code, 0, stopped.log);
    assert.doesNotMatch(stopped.log, /child-start/);

    const afterStart = await launch([
      "--input-type=module",
      "-e",
      `
      import {withBuildQueue} from ${JSON.stringify(new URL("build-queue.mjs", import.meta.url).href)};
      await withBuildQueue(async () => {
        console.log("started-once");
        throw Object.assign(new Error("task failed"), {code:"STORAGE_PRESSURE", memoryPressure:"elevated"});
      });
    `,
    ]).result;

    assert.notEqual(afterStart.code, 0);
    assert.equal(
      afterStart.log.match(/^started-once$/gm)?.length,
      1,
      afterStart.log,
    );
    assert.doesNotMatch(afterStart.log, /memory retry|disk retry/);
    assert.deepEqual(await readdir(join(dir, "tickets")), []);
  },
);

test(
  "an unchanged blocked queue does not spawn a process for each timer tick",
  { skip: process.platform === "win32" },
  async (t) => {
    const { root, dir, launch, until } = await fixture(t);
    const shim = join(root, "poll.mjs");
    const front = join(dir, "tickets", "000-first.json");
    await mkdir(join(dir, "tickets"), { recursive: true });
    await writeFile(
      front,
      JSON.stringify({
        ticketId: "000-first",
        label: "held",
        pid: process.pid,
        processStart: "known",
        memoryPressure: "warning",
      }),
    );
    await writeFile(
      shim,
      `
    import cp from "node:child_process";
    import {syncBuiltinESMExports} from "node:module";
    import {promisify} from "node:util";
    const original = cp.execFile;
    const run = promisify(original);
    cp.execFile = (...args) => original(...args);
    cp.execFile[promisify.custom] = async (file,args,...rest) => {
      if (file !== "/bin/ps" || args[1] !== "${process.pid}") return run(file,args,...rest);
      console.log("queried");
      return {stdout:"known",stderr:""};
    };
    syncBuiltinESMExports();
    const timeout=globalThis.setTimeout;
    globalThis.setTimeout=(fn,ms,...args)=>{
      if(ms!==150) return timeout(fn,ms,...args);
      console.log("tick");
      return timeout(fn,12,...args);
    };
  `,
    );

    const job = launch([
      "--import",
      shim,
      queue,
      "--poll-ms",
      "150",
      "--label",
      "after-hold",
      "--",
      process.execPath,
      "-e",
      "console.log('ran')",
    ]);

    await until(job, () => (job.log.match(/tick/g) ?? []).length >= 32);
    assert.doesNotMatch(job.log, /^ran$/mu);
    const probes = job.log.match(/queried/g)?.length ?? 0;
    assert.ok(probes >= 1 && probes <= 3, job.log);
    await rm(front);
    const result = await job.result;
    assert.equal(result.code, 0, result.log);
    assert.equal(result.log.match(/^ran$/gm)?.length, 1);
  },
);

test("queue status tolerates a closed pipe and surfaces other output failures", async (t) => {
  const { root, launch } = await fixture(t);
  const shim = join(root, "pipe.mjs");
  await writeFile(
    shim,
    `
    process.stdout.write = () => {
      process.stdout.emit("error", Object.assign(new Error("output failed"), { code: process.env.PIPE_ERROR }));
      return false;
    };
  `,
  );

  const status = (code) =>
    launch(["--import", shim, queue, "--status"], { PIPE_ERROR: code }).result;

  const closed = await status("EPIPE");
  assert.equal(closed.code, 0, closed.log);
  const failed = await status("EIO");
  assert.notEqual(failed.code, 0);
  assert.match(failed.log, /output failed/u);
});
