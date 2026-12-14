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

  const env = {
    ...process.env,
    HOME: home,
    USERPROFILE: home,
    TMPDIR: home,
    TEMP: home,
    TMP: home,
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

  const release = await reserveStorage(home, "scratch", home, {
    role: "verification",
    budgetBytes: bytes,
    minimumFreeBytes: 0,
  });

  await assert.rejects(queued([]), { stdout: "", stderr: /Storage pressure/ });
  await release();
  await assert.rejects(queued(["--vm-install"]), {
    stdout: "",
    stderr: /Storage pressure/,
  });
  await assert.rejects(queued([], "process.exitCode=7"), { code: 7 });
  assert.equal((await queued([])).stdout.trim(), "started");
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
