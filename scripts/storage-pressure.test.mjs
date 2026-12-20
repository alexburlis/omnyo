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
  checkWorkloadStorage,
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

  for (const available of [30_000_000_000n, 29_999_999_999n]) {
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

test("changing the percentage applies to queue and scratch despite legacy byte settings", async (t) => {
  const { home, file } = await fixture(t);
  const { queued, env } = isolatedQueue(home);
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
  const { blocks, bsize, bavail } = await statfs(root, { bigint: true });

  if (bavail * 100n > blocks * 3n) {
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

  assert.ok(bsize > 0n);
  const { env, queued } = isolatedQueue(root);
  env.OMNYO_DATA_DIR = join(root, "data");
  await mkdir(env.OMNYO_DATA_DIR);
  const other = join(env.OMNYO_DATA_DIR, "storage-guard.json");
  await writeFile(other, '{"minimumFreePercent":99}');

  if (bavail * 100n <= blocks * 99n)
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
    db.exec(`ALTER TABLE claims ADD COLUMN usage_directory TEXT;
      ALTER TABLE claims ADD COLUMN baseline_bytes INTEGER NOT NULL DEFAULT 0;
      UPDATE claims SET usage_directory = 'prior-dir', baseline_bytes = 12;`);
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
