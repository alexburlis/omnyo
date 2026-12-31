import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rename,
  rm,
  statfs,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import {
  checkCapacity,
  checkMemoryPressure,
  checkWorkloadStorage,
  finishReservation,
  reserveStorage,
} from "../packages/environment-provider-host/src/storage-pressure.mjs";

import {
  volumeSpace,
  storageGuard,
} from "../packages/environment-provider-host/src/storage-guard.mjs";

const moduleUrl = new URL(
  "../packages/environment-provider-host/src/storage-pressure.mjs",
  import.meta.url,
);

const queue = fileURLToPath(new URL("build-queue.mjs", import.meta.url));

const run = promisify(execFile);

async function fixture(t) {
  const home = await realpath(await mkdtemp(join(tmpdir(), "pressure-")));
  t.after(() => rm(home, { recursive: true, force: true }));
  const { bavail, bsize } = await statfs(home);
  const bytes = Math.floor(bavail * bsize * 0.65);
  await mkdir(join(home, ".omnyo"));
  const file = join(home, ".omnyo", "storage-pressure.json");
  await writeFile(
    file,
    JSON.stringify({
      minimumFreeBytes: 1,
      buildExpectedBytes: bytes,
      vmInstallationBytes: bytes,
      swapHeadroomBytes: 0,
    }),
  );

  return { home, bytes, file };
}

test("independent processes cannot both claim the same free space", async (t) => {
  const { home, bytes } = await fixture(t);

  const reserve = async (id) => {
    const { stdout } = await run(process.execPath, [
      "--input-type=module",
      "-e",
      `
      import {reserveStorage} from ${JSON.stringify(moduleUrl.href)};
      const [home,job,budget]=process.argv.slice(1);
      try {
        await reserveStorage(home,job,home,{role:"build",budgetBytes:Number(budget),minimumFreeBytes:0});
        console.log("admitted");
      } catch(error) {
        if(error.code!=="STORAGE_PRESSURE")throw error;
        console.log("held");
      }
    `,
      home,
      id,
      String(bytes),
    ]);

    return stdout.trim();
  };

  const jobs = ["job-a", "job-b"];
  const results = await Promise.all(jobs.map(reserve));
  assert.deepEqual([...results].sort(), ["admitted", "held"]);
  await finishReservation(home, jobs[results.indexOf("admitted")]);
  assert.equal(await reserve("job-c"), "admitted");
  await finishReservation(home, "job-c");
});

test("percentage guard uses current space on each affected device, not projected reservations", () => {
  const prior = [
    { directory: "work", bytes: 13_296_870_912, floor: 32_000_000_000 },
  ];

  const job = [{ directory: "work", bytes: 0, floor: 0 }];

  const meter = (available) => () => ({
    device: 1,
    total: 1_000_000_000_000n,
    available,
  });

  checkCapacity(prior, job, meter(49_110_761_472n), 3);
  checkCapacity(prior, job, meter(30_000_000_001n), 3);
  checkCapacity(prior, job, meter(30_000_000_000n), 3);

  for (const available of [0n, 29_999_999_999n]) {
    assert.throws(() => checkCapacity([], job, meter(available), 3), {
      code: "STORAGE_PRESSURE",
      message: /3%/,
    });
  }

  assert.throws(() => checkCapacity([], job, meter(49_110_761_472n), 5), /5%/);
  const external = { ...job[0], directory: "temp" };
  assert.throws(
    () =>
      checkCapacity(
        [],
        [...job, external],
        (dir) => ({
          device: dir,
          total: 100n,
          available: dir === "temp" ? 2n : 90n,
        }),
        3,
      ),
    /3%/,
  );
  assert.throws(
    () =>
      checkCapacity(
        [],
        job,
        () => ({ device: 1, total: 0n, available: 2n }),
        3,
      ),
    /capacity/,
  );
});

test("defaults to 3% and ignores obsolete admission settings when a percentage is set", async (t) => {
  const { home, file } = await fixture(t);
  const dir = join(home, ".omnyo");
  await rm(file);
  assert.deepEqual(await storageGuard([dir]), { percent: 3, reserveBytes: 0 });
  await writeFile(join(dir, "storage-admission.json"), "invalid old settings");
  assert.equal((await storageGuard([dir])).percent, null);
  await writeFile(join(dir, "storage-guard.json"), "{}");
  assert.equal((await storageGuard([dir])).percent, 3);
});

test("changing the percentage applies to queue and scratch despite legacy byte settings", async (t) => {
  const { home, file } = await fixture(t);
  const { queued, env } = isolatedQueue(home, 10000);
  const guard = join(env.OMNYO_DATA_DIR, "storage-guard.json");

  const legacy = {
    minimumFreeBytes: Number.MAX_SAFE_INTEGER - 1024,
    buildExpectedBytes: 512,
  };

  await writeFile(
    join(env.OMNYO_DATA_DIR, "storage-admission.json"),
    JSON.stringify(legacy),
  );
  await writeFile(
    file,
    JSON.stringify({
      ...legacy,
      vmInstallationBytes: 1024,
      swapHeadroomBytes: 0,
    }),
  );
  await writeFile(guard, JSON.stringify({ minimumFreePercent: 1 }));
  assert.equal((await queued(["--build"])).stdout.trim(), "started");
  await writeFile(
    join(env.OMNYO_DATA_DIR, "storage-admission.json"),
    "obsolete",
  );
  assert.equal((await queued(["--build"])).stdout.trim(), "started");

  const request = {
    role: "verification",
    budgetBytes: 512,
    minimumFreeBytes: 512,
  };

  const release = await reserveStorage(home, "job", home, request);
  await release?.();
  await assert.rejects(
    reserveStorage(home, "huge", home, {
      ...request,
      budgetBytes: Number.MAX_SAFE_INTEGER - 1024,
    }),
    /fit|allocation|available/,
  );

  for (const bad of [0, -1, 100, "3", null]) {
    await writeFile(guard, JSON.stringify({ minimumFreePercent: bad }));
    await assert.rejects(queued([]), {
      stdout: "",
      stderr: /storage-guard.json/,
    });
    await assert.rejects(
      reserveStorage(home, "job", home, request),
      /storage-guard.json/,
    );
  }
});

test("a standalone guard defaults to 3%, validates both files and preserves explicit scratch requirements", async (t) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "guard-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const home = join(root, ".omnyo");
  await mkdir(home);
  const guard = join(home, "storage-guard.json");

  const explicit = {
    directory: root,
    expectedBytes: 1024,
    minimumFreeBytes: 512,
  };

  const legacy = () => assert.fail("legacy byte floor ran");
  await writeFile(guard, "{}");
  const { total, available } = await volumeSpace(root);

  if (available * 100n >= total * 3n) {
    await checkWorkloadStorage(explicit, legacy, root);
    await assert.rejects(
      checkWorkloadStorage(
        { ...explicit, minimumFreeBytes: Number.MAX_SAFE_INTEGER - 1024 },
        legacy,
        root,
      ),
      /allocation/,
    );
  } else {
    await assert.rejects(checkWorkloadStorage(explicit, legacy, root), /3%/);
  }

  assert.ok(total > 0n);
  const { env, queued } = isolatedQueue(root);
  env.OMNYO_DATA_DIR = join(root, "data");
  await mkdir(env.OMNYO_DATA_DIR);
  const other = join(env.OMNYO_DATA_DIR, "storage-guard.json");
  await writeFile(other, '{"minimumFreePercent":99}');

  if (available * 100n < total * 99n)
    await assert.rejects(queued([]), { stderr: /99%/ });
  await writeFile(other, '{"minimumFreePercent":"bad"}');
  await assert.rejects(queued([]), { stderr: /storage-guard.json/ });
});

test("writes to an extended reservation ledger and restores prior metadata on rollback", async (t) => {
  const { DatabaseSync } = await import("node:sqlite");
  const { home } = await fixture(t);
  const request = { role: "build", minimumFreeBytes: 0, budgetBytes: 512 };
  await reserveStorage(home, "prior", home, request);

  const db = new DatabaseSync(
    join(home, ".omnyo", "storage-reservations.sqlite"),
  );

  try {
    db.exec(`ALTER TABLE claims ADD COLUMN extra_metadata TEXT;
      UPDATE claims SET usage_directory = 'prior-dir', baseline_bytes = 12, extra_metadata = 'old';`);
    const rows = () => db.prepare("SELECT * FROM claims ORDER BY job").all();
    const before = rows();

    const rollback = await reserveStorage(home, "prior", home, {
      ...request,
      budgetBytes: 1024,
    });

    assert.equal(rows()[0].bytes, 1024);
    await rollback();
    assert.deepEqual(rows(), before);
    const release = await reserveStorage(home, "next", home, request);
    assert.equal(rows().length, 2);
    await release();
    assert.deepEqual(rows(), before);
  } finally {
    db.close();
  }
});

test("queued commands share claims with scratch, reserve VM staging and release after failure", async (t) => {
  const { home, bytes } = await fixture(t);

  const { queued } = isolatedQueue(home);

  const release = await reserveStorage(home, "scratch", home, {
    role: "verification",
    budgetBytes: bytes,
    minimumFreeBytes: 0,
  });

  await assert.rejects(queued(["--build"]), {
    stdout: "",
    stderr: /Storage pressure/,
  });
  await release();
  await assert.rejects(queued(["--vm-install"]), {
    stdout: "",
    stderr: /Storage pressure/,
  });
  await assert.rejects(queued(["--build"], "process.exitCode=7"), { code: 7 });
  assert.equal((await queued(["--build"])).stdout.trim(), "started");
});

test("VM staging and swap use their own volumes and share the highest floor", () => {
  const guest = { directory: "external", bytes: 80, floor: 20 };
  const stage = { directory: "temp", bytes: 60, floor: 10 };
  const swap = { directory: "home", bytes: 20, floor: 20 };

  const meter = (directory) => ({
    device: directory === "external" ? 1 : 2,
    available: 100n,
  });

  checkCapacity([], [guest, stage, swap], meter);
  assert.throws(
    () => checkCapacity([swap], [guest, { ...stage, bytes: 61 }], meter),
    { code: "STORAGE_PRESSURE" },
  );
  assert.throws(
    () =>
      checkCapacity([], [guest, stage, swap], () => ({
        device: 1,
        available: 100n,
      })),
    { code: "STORAGE_PRESSURE" },
  );
});

test("invalid settings never enable an unguarded start", async (t) => {
  const { file, home } = await fixture(t);
  await writeFile(file, '{"minimumFreeBytes":-1}');
  await assert.rejects(
    reserveStorage(home, "job", home, { role: "build", minimumFreeBytes: 0 }),
    /Invalid storage-pressure/,
  );
});

test("macOS admission distinguishes memory warnings, critical pressure and unreadable levels", () => {
  checkMemoryPressure("1\n");

  for (const [level, severity] of [
    ["2\n", "warning"],
    ["4", "critical"],
  ])
    assert.throws(() => checkMemoryPressure(level), {
      code: "MEMORY_PRESSURE",
      severity,
    });

  for (const level of ["", "unknown", "0", "3"])
    assert.throws(() => checkMemoryPressure(level), {
      code: "MEMORY_PRESSURE_UNKNOWN",
    });
});

async function memoryQueue(t, initial, waitMs = 12000) {
  const { home, file } = await fixture(t);
  const { env } = isolatedQueue(home);
  const level = join(home, "pressure");

  async function set(value) {
    await writeFile(level + ".next", value);
    await rename(level + ".next", level);
  }

  await set(initial);
  await writeFile(join(home, "available"), "16");
  await writeFile(
    file,
    JSON.stringify({
      minimumFreeBytes: 1,
      buildExpectedBytes: 1,
      vmInstallationBytes: 1,
      swapHeadroomBytes: 1,
    }),
  );

  const probe = `
    import child from "node:child_process";
    import {promisify} from "node:util";
    import {syncBuiltinESMExports} from "node:module";
    import {readFileSync} from "node:fs";
    const original = promisify(child.execFile);
    child.execFile = child.execFile.bind(child);
    child.execFile[promisify.custom] = async (file, args, ...rest) => {
      if (file === "/usr/bin/osascript") {
        const {statfsSync} = await import("node:fs");
        const {blocks, bsize} = statfsSync(args.at(-1), {bigint: true});
        const percent = readFileSync("available", "utf8");
        if (percent === "unknown") return {stdout: ""};
        return {stdout: String((blocks * bsize * BigInt(percent) + 99n) / 100n)};
      }
      if (file !== "/usr/sbin/sysctl" || args[1] !== "kern.memorystatus_vm_pressure_level")
        return original(file, args, ...rest);
      const stdout = readFileSync("pressure", "utf8");
      if (stdout === "unavailable") throw new Error("sysctl failed");
      return {stdout};
    };
    syncBuiltinESMExports();
    Object.defineProperty(process, "platform", {value:"darwin"});
  `;

  const runProbe = (args, code) =>
    run(
      process.execPath,
      [
        "--import",
        "data:text/javascript," + encodeURIComponent(probe),
        queue,
        "--poll-ms",
        "40",
        "--timeout-ms",
        String(waitMs),
        ...args,
        "--",
        process.execPath,
        "-e",
        code,
      ],
      { cwd: home, env, timeout: waitMs + 5000 },
    );

  async function status() {
    const { stdout } = await run(
      process.execPath,
      [queue, "--status", "--json"],
      { cwd: home, env },
    );

    return JSON.parse(stdout);
  }

  const launch = (...args) => runProbe(args, "console.log('started')");

  return { launch, runProbe, set, status, home, probe };
}

function waitForPressure(job, severity) {
  return new Promise((resolve, reject) => {
    let output = "";
    job.child.stderr.on("data", (chunk) => {
      output += chunk;

      if (output.includes("memory pressure (" + severity + ")")) resolve();
    });
    job.then(
      () => reject(new Error("job started before pressure cleared")),
      reject,
    );
  });
}

test(
  "a memory hold keeps one ticket without locking or reserving and resumes once",
  { skip: process.platform === "win32" },
  async (t) => {
    const f = await memoryQueue(t, "2", 30000);
    const job = f.launch("--build", "--label", "compile");
    await waitForPressure(job, "warning");
    const held = await f.status();
    assert.equal(held.owner, null);
    assert.equal(held.waiting.length, 1);
    assert.equal(held.waiting[0].memoryPressure, "warning");
    await assert.rejects(
      readFile(join(f.home, ".omnyo", "storage-reservations.sqlite")),
      { code: "ENOENT" },
    );
    const { env } = isolatedQueue(f.home);

    const status = await run(process.execPath, [queue, "--status"], {
      cwd: f.home,
      env,
    });

    assert.match(
      status.stdout,
      /compile .*waiting for normal macOS memory pressure \(warning\)/,
    );
    const critical = waitForPressure(job, "critical");
    await f.set("4");
    await critical;
    const updated = await f.status();
    assert.equal(updated.waiting[0].ticketId, held.waiting[0].ticketId);
    assert.equal(updated.waiting[0].memoryPressure, "critical");
    await f.set("1");
    const result = await job;
    assert.equal(result.stdout.trim(), "started");
    assert.doesNotMatch(result.stderr, /Storage pressure/);
    assert.deepEqual((await f.status()).waiting, []);
    const { DatabaseSync } = await import("node:sqlite");

    const db = new DatabaseSync(
      join(f.home, ".omnyo", "storage-reservations.sqlite"),
      { readOnly: true },
    );

    try {
      for (const table of ["claims", "runners"])
        assert.equal(
          db.prepare("SELECT count(*) AS n FROM " + table).get().n,
          0,
        );
    } finally {
      db.close();
    }
  },
);

test(
  "the 3% disk rule preserves the memory gate and rechecks capacity on recovery",
  { skip: process.platform === "win32" },
  async (t) => {
    const f = await memoryQueue(t, "2");
    const guard = join(f.home, ".omnyo", "storage-guard.json");
    await writeFile(guard, JSON.stringify({ minimumFreePercent: 3 }));
    const job = f.launch();
    await waitForPressure(job, "warning");
    await f.set("1");
    assert.equal((await job).stdout.trim(), "started");
    assert.deepEqual((await f.status()).waiting, []);
  },
);

test(
  "admits queued builds at the macOS minimum and holds low or unreadable capacity",
  { skip: process.platform === "win32" },
  async (t) => {
    const { home, launch } = await memoryQueue(t, "1");
    await writeFile(join(home, ".omnyo", "storage-guard.json"), "{}");
    const available = join(home, "available");
    await writeFile(available, "3");
    assert.equal((await launch("--build")).stdout.trim(), "started");
    await writeFile(available, "2");
    await assert.rejects(launch("--build"), {
      stdout: "",
      stderr: /below the 3% limit/,
    });
    await writeFile(available, "unknown");
    await assert.rejects(launch("--build"), {
      stdout: "",
      stderr: /macOS did not report/,
    });
  },
);

test("a pressure error thrown by the running task never replays the task", async (t) => {
  const { home } = await fixture(t);
  const { env } = isolatedQueue(home);
  const url = new URL("build-queue.mjs", import.meta.url);

  const { stdout } = await run(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `
    import { withBuildQueue } from ${JSON.stringify(url.href)};
    import assert from "node:assert/strict";
    let runs = 0;
    await assert.rejects(withBuildQueue({pollMs:10, timeoutMs:1500}, () => {
      if (++runs > 1) throw new Error("replayed");
      throw Object.assign(new Error("task failed"), {code:"MEMORY_PRESSURE", severity:"warning"});
    }), {message:"task failed"});
    console.log(runs);
  `,
    ],
    { cwd: home, env, timeout: 5000 },
  );

  assert.equal(stdout.trim(), "1");
});

test(
  "unknown memory state fails closed without waiting or starting a child",
  { skip: process.platform === "win32" },
  async (t) => {
    const f = await memoryQueue(t, "unavailable");
    await assert.rejects(f.launch(), {
      stdout: "",
      stderr: /Cannot read macOS memory pressure/,
    });
    await f.set("unknown");
    await assert.rejects(f.launch(), {
      stdout: "",
      stderr: /Cannot read macOS memory pressure/,
    });
    assert.deepEqual((await f.status()).waiting, []);
  },
);

test(
  "self-promotion is rejected during pressure and normal waits stay bounded",
  { skip: process.platform === "win32" },
  async (t) => {
    const f = await memoryQueue(t, "1");

    const owner = f.runProbe(
      [],
      "console.log('ready');setTimeout(()=>console.log('done'),1800)",
    );

    await new Promise((ok, fail) => {
      owner.child.stdout.once("data", ok);
      owner.catch(fail);
    });
    await f.set("4");
    await assert.rejects(
      f.launch("--priority", "release", "--timeout-ms", "300"),
      {
        stdout: "",
        stderr: /reserved for official release scripts/,
      },
    );
    assert.equal((await owner).stdout.trim(), "ready\ndone");
    const waiting = f.launch("--timeout-ms", "5000");
    await Promise.all([
      waitForPressure(waiting, "critical"),
      assert.rejects(waiting, {
        stdout: "",
        stderr: /Timed out after 5000ms .*memory pressure.*critical/,
      }),
    ]);
    assert.deepEqual((await f.status()).waiting, []);
  },
);

test(
  "a cancelled memory wait drops its ticket without running the child",
  { skip: process.platform === "win32" },
  async (t) => {
    const f = await memoryQueue(t, "2");
    const job = f.launch("--poll-ms", "5000");
    await waitForPressure(job, "warning");
    job.child.kill("SIGTERM");
    await assert.rejects(job, { stdout: "" });
    const result = await f.status();
    assert.equal(result.owner, null);
    assert.deepEqual(result.waiting, []);
  },
);

function isolatedQueue(home, waitMs = 2000) {
  const env = {
    ...process.env,
    HOME: home,
    USERPROFILE: home,
    TMPDIR: home,
    TEMP: home,
    TMP: home,
    OMNYO_DATA_DIR: join(home, ".omnyo"),
    OMNYO_BUILD_QUEUE_DIR: join(home, "queue"),
  };

  delete env.OMNYO_BUILD_QUEUE_BYPASS;
  delete env.OMNYO_BUILD_QUEUE_HELD;

  const queued = (args, code = "console.log('started')") =>
    run(
      process.execPath,
      [
        queue,
        "--timeout-ms",
        String(waitMs),
        ...args,
        "--",
        process.execPath,
        "-e",
        code,
      ],
      { cwd: home, env },
    );

  return { env, queued };
}

test("legacy floor and estimate cover simultaneous reservations and VM staging", async (t) => {
  const { home, file } = await fixture(t);
  const { queued, env } = isolatedQueue(home);
  const { bavail, bsize } = await statfs(home);
  const pct = (n) => Math.floor((bavail * bsize * n) / 100);
  const legacy = join(env.OMNYO_DATA_DIR, "storage-admission.json");
  await writeFile(
    legacy,
    JSON.stringify({ minimumFreeBytes: pct(60), buildExpectedBytes: 1 }),
  );
  await writeFile(
    file,
    JSON.stringify({
      minimumFreeBytes: 1,
      buildExpectedBytes: pct(10),
      vmInstallationBytes: pct(85),
      swapHeadroomBytes: 0,
    }),
  );

  const release = await reserveStorage(home, "active", home, {
    role: "verification",
    budgetBytes: pct(35),
    minimumFreeBytes: 0,
  });

  await assert.rejects(queued(["--build"]), {
    stdout: "",
    stderr: /Storage pressure/,
  });
  await release();
  await assert.rejects(queued(["--vm-install"]), {
    stdout: "",
    stderr: /Storage pressure/,
  });
  assert.equal((await queued(["--build"])).stdout.trim(), "started");
  await writeFile(
    legacy,
    JSON.stringify({ minimumFreeBytes: pct(60), buildExpectedBytes: pct(45) }),
  );
  await assert.rejects(queued(["--build"]), {
    stdout: "",
    stderr: /Storage (?:pressure|admission)/,
  });
});

test("exited queue runners recover without expiring durable claims", async (t) => {
  const { home } = await fixture(t);
  const { env, queued } = isolatedQueue(home);

  const { stdout } = await run(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `
 import {withBuildReservation} from ${JSON.stringify(moduleUrl.href)};
 void withBuildReservation(process.cwd(),false,()=>{console.log("admitted");return new Promise(()=>{});});
 `,
    ],
    { env, cwd: home },
  );

  assert.equal(stdout.trim(), "admitted");
  assert.equal((await queued([])).stdout.trim(), "started");
});

test("rejected release cannot preempt an active queue owner", async (t) => {
  const { home } = await fixture(t);
  const { queued } = isolatedQueue(home);

  const owner = queued(
    [],
    "console.log('ready');setTimeout(()=>console.log('done'),1200)",
  );

  await new Promise((ok, fail) => {
    owner.child.stdout.once("data", ok);
    owner.then(() => fail(new Error("owner already finished")), fail);
  });

  try {
    await assert.rejects(queued(["--priority", "release", "--vm-install"]), {
      stdout: "",
      stderr: /reserved for official release scripts/,
    });
  } finally {
    assert.match((await owner).stdout, /done/);
  }
});

test("exited queue owner does not free a live or uncertain child reservation", async (t) => {
  const { home } = await fixture(t);
  const { env, queued } = isolatedQueue(home);

  for (const child of [process.pid, 0]) {
    const job = "runner-" + child;

    const { stdout } = await run(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `
 import {withBuildReservation} from ${JSON.stringify(moduleUrl.href)};
 void withBuildReservation(process.cwd(),false,async track=>{
 await track(${child});
 console.log("admitted");
 return new Promise(()=>{});
 },${JSON.stringify(job)});
 `,
      ],
      { env, cwd: home },
    );

    assert.equal(stdout.trim(), "admitted");
    await assert.rejects(queued(["--build"]), {
      stdout: "",
      stderr: /Storage pressure/,
    });
    await finishReservation(home, job);
  }
});

test("enforces swapHeadroomBytes once per home volume across concurrent jobs and prunes legacy duplicate swap rows", async (t) => {
  const { DatabaseSync } = await import("node:sqlite");
  const root = await realpath(await mkdtemp(join(tmpdir(), "swap-once-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const { bavail, bsize } = await statfs(root);
  const avail = Number(bavail * bsize);
  const swap = Math.floor(avail * 0.25);
  const floor = Math.floor(avail * 0.15);
  const jobBudget = Math.floor(avail * 0.22);
  await mkdir(join(root, ".omnyo"));
  await writeFile(
    join(root, ".omnyo", "storage-pressure.json"),
    JSON.stringify({
      minimumFreeBytes: floor,
      buildExpectedBytes: jobBudget,
      vmInstallationBytes: jobBudget,
      swapHeadroomBytes: swap,
    }),
  );

  const scratchA = join(root, "scratch-a");
  const scratchB = join(root, "scratch-b");
  await mkdir(scratchA);
  await mkdir(scratchB);

  const db = new DatabaseSync(
    join(root, ".omnyo", "storage-reservations.sqlite"),
  );

  db.exec(`CREATE TABLE IF NOT EXISTS claims(
    job TEXT NOT NULL, token TEXT NOT NULL, directory TEXT NOT NULL,
    bytes INTEGER NOT NULL CHECK(bytes>0), floor INTEGER NOT NULL CHECK(floor>=0)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS runners(job TEXT PRIMARY KEY,pid INTEGER NOT NULL, child INTEGER) STRICT;`);
  const insert = db.prepare("INSERT INTO claims VALUES(?,?,?,?,?)");
  insert.run("legacy-1", "tok-1", scratchA, jobBudget, floor);
  insert.run("legacy-1", "tok-1", root, swap, floor);
  db.close();

  const releaseB = await reserveStorage(root, "job-b", scratchB, {
    role: "build",
    budgetBytes: jobBudget,
    minimumFreeBytes: 0,
  });

  const dbAfter = new DatabaseSync(
    join(root, ".omnyo", "storage-reservations.sqlite"),
  );

  const rows = dbAfter
    .prepare("SELECT job, directory, bytes FROM claims")
    .all();

  dbAfter.close();

  assert.equal(
    rows.some((r) => r.job === "legacy-1" && r.directory === root),
    false,
  );
  assert.equal(
    rows.some((r) => r.job === "job-b" && r.directory === root),
    false,
  );
  assert.equal(rows.length, 2);

  await releaseB();
  await finishReservation(root, "legacy-1");
});

function mockAvailableSpace(t, root, readAvailable) {
  const { statfsSync } = fs;

  const space = t.mock.method(fs, "statfsSync", (dir, options) => {
    if (dir !== root || !options?.bigint) return statfsSync(dir, options);

    return { bavail: BigInt(readAvailable()), bsize: 1n, blocks: 100_000_000n };
  });

  syncBuiltinESMExports();
  t.after(() => {
    space.mock.restore();
    syncBuiltinESMExports();
  });
}

test("subtracts allocated bytes inside explicit usageDirectory without double-counting", async (t) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "usage-dir-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const budget = 20_000_000;
  const written = 12_000_000;
  const floor = 1_000_000;

  let available = floor + 26_000_000;
  mockAvailableSpace(t, root, () => available);
  await mkdir(join(root, ".omnyo"));
  await writeFile(
    join(root, ".omnyo", "storage-pressure.json"),
    JSON.stringify({
      minimumFreeBytes: floor,
      buildExpectedBytes: 1,
      vmInstallationBytes: 1,
      swapHeadroomBytes: 0,
    }),
  );

  const usageDir = join(root, "owned-usage");
  await mkdir(usageDir);

  const releaseA = await reserveStorage(root, "job-a", root, {
    role: "verification",
    budgetBytes: budget,
    minimumFreeBytes: 0,
    usageDirectory: usageDir,
  });

  await writeFile(join(usageDir, "artifact.bin"), new Uint8Array(written));
  available -= written;

  const releaseB = await reserveStorage(root, "job-b", root, {
    role: "build",
    budgetBytes: 4_000_000,
    minimumFreeBytes: 0,
  });

  await releaseB();

  await assert.rejects(
    reserveStorage(root, "job-c", root, {
      role: "build",
      budgetBytes: 10_000_000,
      minimumFreeBytes: 0,
    }),
    { code: "STORAGE_PRESSURE" },
  );

  await releaseA();
});

test("migrates legacy 5-column claims table and subtracts managed-cleanup container usage", async (t) => {
  const { DatabaseSync } = await import("node:sqlite");
  const root = await realpath(await mkdtemp(join(tmpdir(), "legacy-managed-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const scratchRoot = join(root, "managed-root");
  const container = join(scratchRoot, "thr_owner", "legacy-job-1");
  await mkdir(join(container, "payload"), { recursive: true });
  await writeFile(join(scratchRoot, ".managed-cleanup.json"), "{}");
  const written = 15_000_000;
  await writeFile(
    join(container, "payload", "blob.bin"),
    new Uint8Array(written),
  );

  const budget = 20_000_000;
  const floor = 1_000_000;
  mockAvailableSpace(t, root, () => floor + 14_000_000);
  await mkdir(join(root, ".omnyo"));
  await writeFile(
    join(root, ".omnyo", "storage-pressure.json"),
    JSON.stringify({
      minimumFreeBytes: floor,
      buildExpectedBytes: 1,
      vmInstallationBytes: 1,
      swapHeadroomBytes: 0,
    }),
  );

  const db = new DatabaseSync(
    join(root, ".omnyo", "storage-reservations.sqlite"),
  );

  db.exec(`CREATE TABLE IF NOT EXISTS claims(
    job TEXT NOT NULL, token TEXT NOT NULL, directory TEXT NOT NULL,
    bytes INTEGER NOT NULL CHECK(bytes>0), floor INTEGER NOT NULL CHECK(floor>=0)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS runners(job TEXT PRIMARY KEY,pid INTEGER NOT NULL, child INTEGER) STRICT;`);
  db.prepare("INSERT INTO claims VALUES(?,?,?,?,?)").run(
    "legacy-job-1",
    "tok-legacy",
    scratchRoot,
    budget,
    floor,
  );
  db.close();

  const release = await reserveStorage(root, "job-next", root, {
    role: "build",
    budgetBytes: 7_000_000,
    minimumFreeBytes: 0,
  });

  const dbAfter = new DatabaseSync(
    join(root, ".omnyo", "storage-reservations.sqlite"),
  );

  const cols = dbAfter
    .prepare("PRAGMA table_info(claims)")
    .all()
    .map((r) => r.name);

  dbAfter.close();

  assert.ok(cols.includes("usage_directory"));
  assert.ok(cols.includes("baseline_bytes"));
  await release();
  await finishReservation(root, "legacy-job-1");
});

test("baselineBytes prevents double-subtracting pre-existing bytes on reuse", async (t) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "baseline-bytes-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const usageDir = join(root, "reuse-dir");
  await mkdir(usageDir);
  const existing = 10_000_000;
  await writeFile(join(usageDir, "existing.bin"), new Uint8Array(existing));

  const remainingBudget = 10_000_000;
  const floor = 1_000_000;
  let available = floor + 16_000_000;
  mockAvailableSpace(t, root, () => available);
  await mkdir(join(root, ".omnyo"));
  await writeFile(
    join(root, ".omnyo", "storage-pressure.json"),
    JSON.stringify({
      minimumFreeBytes: floor,
      buildExpectedBytes: 1,
      vmInstallationBytes: 1,
      swapHeadroomBytes: 0,
    }),
  );

  const releaseA = await reserveStorage(root, "job-reuse", root, {
    role: "verification",
    budgetBytes: remainingBudget,
    minimumFreeBytes: 0,
    usageDirectory: usageDir,
    baselineBytes: existing,
  });

  await assert.rejects(
    reserveStorage(root, "job-over", root, {
      role: "build",
      budgetBytes: 8_000_000,
      minimumFreeBytes: 0,
    }),
    { code: "STORAGE_PRESSURE" },
  );

  const written = 6_000_000;
  await writeFile(join(usageDir, "extra.bin"), new Uint8Array(written));
  available -= written;

  const releaseB = await reserveStorage(root, "job-fits", root, {
    role: "build",
    budgetBytes: 4_000_000,
    minimumFreeBytes: 0,
  });

  await releaseB();

  await releaseA();
});

test("does not subtract unrelated files in plain directory claims without usageDirectory", async (t) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "plain-dir-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, "unrelated.bin"), new Uint8Array(20_000_000));
  const floor = 1_000_000;
  mockAvailableSpace(t, root, () => floor + 15_000_000);
  await mkdir(join(root, ".omnyo"));
  await writeFile(
    join(root, ".omnyo", "storage-pressure.json"),
    JSON.stringify({
      minimumFreeBytes: floor,
      buildExpectedBytes: 1,
      vmInstallationBytes: 1,
      swapHeadroomBytes: 0,
    }),
  );

  const releaseA = await reserveStorage(root, "plain-a", root, {
    role: "build",
    budgetBytes: 10_000_000,
    minimumFreeBytes: 0,
  });

  await assert.rejects(
    reserveStorage(root, "plain-b", root, {
      role: "build",
      budgetBytes: 7_000_000,
      minimumFreeBytes: 0,
    }),
    { code: "STORAGE_PRESSURE" },
  );

  await releaseA();
});

test("reserves a bounded check budget for non-build queue commands while keeping build reserves for builds", async (t) => {
  const { home, file } = await fixture(t);
  const { queued } = isolatedQueue(home);
  const { bavail, bsize } = await statfs(home);
  const avail = Number(bavail * bsize);
  const buildExpected = Math.floor(avail * 0.65);

  await writeFile(
    file,
    JSON.stringify({
      minimumFreeBytes: Math.floor(avail * 0.45),
      buildExpectedBytes: buildExpected,
      vmInstallationBytes: buildExpected,
      swapHeadroomBytes: 0,
    }),
  );

  const checkResult = await queued([], "console.log('check-ok')");
  assert.equal(checkResult.stdout.trim(), "check-ok");

  await assert.rejects(queued(["--build"]), {
    stdout: "",
    stderr: /Storage pressure/,
  });
});

test(
  "only release uploads can proceed on a memory warning, never critical or unknown pressure",
  { skip: process.platform === "win32" },
  async (t) => {
    const f = await memoryQueue(t, "2");
    const { env } = isolatedQueue(f.home);
    const url = new URL("build-queue.mjs", import.meta.url);

    await run(
      process.execPath,
      [
        "--import",
        "data:text/javascript," + encodeURIComponent(f.probe),
        "--input-type=module",
        "-e",
        `
          import assert from "node:assert/strict";
          import { writeFileSync } from "node:fs";
          import { withBuildQueue } from ${JSON.stringify(url.href)};
          // Run the isolated memory policy cases with the real release entry path.
          process.argv[1] = ${JSON.stringify(fileURLToPath(new URL("public-mac-release.mjs", import.meta.url)))};
          const promote = (options = {}) => withBuildQueue(
            { build: false, releasePromotion: true, label: "public:mac-release", priority: "release", preemptible: false, pollMs: 10, timeoutMs: 500, ...options },
            () => "promoted",
          );
          const warning = { code: "MEMORY_PRESSURE", severity: "warning" };
          await assert.rejects(promote({ releasePromotion: false }), warning);
          assert.equal(await promote(), "promoted");
          writeFileSync("pressure", "4");
          await assert.rejects(promote(), { code: "MEMORY_PRESSURE", severity: "critical" });
          writeFileSync("pressure", "unavailable");
          await assert.rejects(promote(), { code: "MEMORY_PRESSURE_UNKNOWN" });
          writeFileSync("pressure", "2");
          await assert.rejects(promote({ label: "release:checks" }), warning);
          await assert.rejects(promote({ build: true }), warning);
          await assert.rejects(promote({ vmInstall: true }), warning);
        `,
      ],
      { cwd: f.home, env, timeout: 10000 },
    );
  },
);

test("a configured reserve accounts for outstanding claims even with a percentage guard", async (t) => {
  const { home, bytes, file } = await fixture(t);
  const guard = join(home, ".omnyo", "storage-guard.json");

  const save = (reserveBytes) =>
    writeFile(guard, JSON.stringify({ minimumFreePercent: 1, reserveBytes }));

  const request = {
    role: "build",
    minimumFreeBytes: 0,
    budgetBytes: Math.floor(bytes / 2),
  };

  await save(Math.floor(bytes * 0.75));

  const release = await reserveStorage(home, "one", home, request);
  await assert.rejects(reserveStorage(home, "two", home, request), {
    code: "STORAGE_PRESSURE",
  });
  await release();

  const next = await reserveStorage(home, "two", home, request);
  await next();
  await save(Number.MAX_SAFE_INTEGER - 1024);
  await assert.rejects(reserveStorage(home, "three", home, request), {
    code: "STORAGE_PRESSURE",
  });
  await assert.rejects(
    checkWorkloadStorage(
      { directory: home, expectedBytes: 2048 },
      () => assert.fail(),
      home,
    ),
    { code: "STORAGE_PRESSURE" },
  );
  await save(-1);
  await assert.rejects(
    reserveStorage(home, "bad", home, request),
    /reserveBytes/,
  );
  await save(1);
  await rm(file);
  await assert.rejects(
    reserveStorage(home, "unconfigured", home, request),
    /storage-pressure.json/,
  );
});
