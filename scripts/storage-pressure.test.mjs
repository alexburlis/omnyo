import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  realpath,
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
  finishReservation,
  reserveStorage,
} from "../plugins/storage-retention/src/storage-pressure.mjs";

const moduleUrl = new URL(
  "../plugins/storage-retention/src/storage-pressure.mjs",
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

test("macOS admission requires normal memory pressure", () => {
  checkMemoryPressure("1\n");

  for (const level of ["2", "4", "", "unknown"])
    assert.throws(() => checkMemoryPressure(level), {
      code: "STORAGE_PRESSURE",
    });
});

function isolatedQueue(home) {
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
      [queue, ...args, "--", process.execPath, "-e", code],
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
      stderr: /Storage pressure/,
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

test("subtracts allocated bytes inside explicit usageDirectory without double-counting", async (t) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "usage-dir-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const { bavail, bsize } = await statfs(root);
  const avail = Number(bavail * bsize);
  const budget = 20_000_000;
  const written = 12_000_000;
  const headroom = 26_000_000;
  const floor = Math.max(1, avail - headroom);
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

  const { bavail, bsize } = await statfs(root);
  const avail = Number(bavail * bsize);
  const budget = 20_000_000;
  const floor = Math.max(1, avail - 14_000_000);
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

  const { bavail, bsize } = await statfs(root);
  const avail = Number(bavail * bsize);
  const remainingBudget = 10_000_000;
  const floor = Math.max(1, avail - 16_000_000);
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

  await writeFile(join(usageDir, "extra.bin"), new Uint8Array(6_000_000));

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
  const { bavail, bsize } = await statfs(root);
  const avail = Number(bavail * bsize);
  const floor = Math.max(1, avail - 15_000_000);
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
