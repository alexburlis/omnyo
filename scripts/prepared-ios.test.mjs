import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import iosIdentity from "../apps/mobile/plugins/ios-identity-handoff/identity-binding-v1.js";
import { createPreparedIosEffects, prepareIos } from "./prepared-ios.mjs";

const { privateIosIdentityV1: apple } = iosIdentity;

const identity = {
  sourceCommit: "a".repeat(40),
  version: "1.0.100",
  numericVersion: "1.0.100",
  protocolVersion: 271,
};

const iosBuild = 17;

const ipa = "signed IPA test content";

const symbols = "dSYMs test content";

const fingerprint = (raw) => ({
  sha256: createHash("sha256").update(raw).digest("hex"),
  bytes: Buffer.byteLength(raw),
});

const json = (value) => JSON.stringify(value) + "\n";

const writeRecord = (path, value) =>
  writeFile(path, json(value), { mode: 0o600 });

async function fixture(t, { buildExists = true } = {}) {
  const temp = await mkdtemp(join(tmpdir(), "omnyo-prepared-ios-"));
  t.after(() => rm(temp, { force: true, recursive: true }));
  const home = await realpath(temp);

  const store = join(
    home,
    "Library",
    "Application Support",
    "omnyo-private-releases",
  );

  const directory = join(
    store,
    "private-ship",
    identity.version,
    `ios-${iosBuild}`,
  );

  const iosDirectory = join(directory, "ios");
  const jobPath = join(directory, "job.json");
  const receipt = join(directory, "results", "ios-build.json");
  const smoke = join(iosDirectory, "launch-smoke.json");
  const ipaPath = join(iosDirectory, "Omnyo.ipa");
  const symbolsPath = join(iosDirectory, "Omnyo.dSYMs.zip");
  const script = join(store, "publisher", "scripts", "private-ship-ios.mjs");
  const repository = join(home, "worktrees", "release-source");

  const job = {
    ...identity,
    schema: 1,
    id: `${identity.version}-ios-${iosBuild}`,
    iosBuild,
    publisherTools: "protected-v1",
    channel: "latest",
    desktopPlatforms: [],
    releaseDirectory: directory,
    repository,
    sourceRepository: repository,
    config: {
      repository: "alexburlis/omnyo",
      branch: "main",
      outputDirectory: store,
      ios: { ...apple, ownerTesterEmail: "owner@example.invalid" },
    },
  };

  const smokeRecord = {
    sourceCommit: identity.sourceCommit,
    numericVersion: identity.numericVersion,
    iosBuild,
    status: "passed",
    bundleId: apple.bundleId,
    smokeStages: ["first-install", "reinstall-empty", "reinstall-saved-server"],
    runtimeVersion: "27.0",
  };

  const buildRecord = {
    ...identity,
    schema: 1,
    iosBuild,
    surface: "ios",
    phase: "build",
    status: "complete",
    buildAudienceType: "APP_STORE_ELIGIBLE",
    binding: {
      appId: apple.appId,
      bundleId: apple.bundleId,
      teamId: apple.teamId,
      groupId: apple.betaGroupId,
      profileId: apple.profileId,
      audience: "owner-only-internal",
      operatorCommit: identity.sourceCommit,
    },
    artifacts: [
      { kind: "ipa", platform: "ios", path: ipaPath, ...fingerprint(ipa) },
      {
        kind: "symbols",
        platform: "ios",
        path: symbolsPath,
        ...fingerprint(symbols),
      },
    ],
    launchSmoke: { path: smoke, sha256: fingerprint(json(smokeRecord)).sha256 },
  };

  await Promise.all([
    mkdir(iosDirectory, { recursive: true, mode: 0o700 }),
    mkdir(dirname(receipt), { recursive: true, mode: 0o700 }),
    mkdir(dirname(script), { recursive: true, mode: 0o700 }),
  ]);
  await Promise.all([
    writeRecord(jobPath, job),
    writeRecord(smoke, smokeRecord),
    writeFile(ipaPath, ipa),
    writeFile(symbolsPath, symbols),
    writeFile(script, 'throw new Error("fixture publisher must not execute");'),
  ]);

  if (buildExists) await writeRecord(receipt, buildRecord);

  const calls = [];

  const effects = {
    ...createPreparedIosEffects(home),
    assertSource: async (...args) => {
      calls.push(["source", ...args]);
    },
    runPublisher: async (...args) => {
      calls.push(["publisher", ...args]);
      await writeRecord(receipt, buildRecord);
    },
  };

  return {
    calls,
    directory,
    job,
    jobPath,
    receipt,
    buildRecord,
    ipaPath,
    repository,
    smoke,
    smokeRecord,
    script,
    home,
    prepare: (options = {}) =>
      prepareIos({ jobPath, identity, ...options }, effects),
  };
}

test("reuses the exact protected internal build and returns fingerprints without private paths", async (t) => {
  const f = await fixture(t);
  const prepared = await f.prepare({ verifyOnly: true });

  assert.deepEqual(prepared, {
    ...identity,
    iosBuild,
    receipt: fingerprint(json(f.buildRecord)),
    ipa: fingerprint(ipa),
    symbols: fingerprint(symbols),
    launchSmoke: fingerprint(json(f.smokeRecord)),
  });
  assert.equal(JSON.stringify(prepared).includes(f.home), false);
  assert.deepEqual(f.calls, []);
});

test("uses only the approved protected build phase for a missing receipt", async (t) => {
  const f = await fixture(t, { buildExists: false });

  await assert.rejects(f.prepare({ verifyOnly: true }), /receipt is missing/u);
  assert.deepEqual(f.calls, []);
  assert.equal((await f.prepare()).iosBuild, iosBuild);
  assert.deepEqual(f.calls, [
    ["source", f.repository, identity.sourceCommit, f.home],
    [
      "publisher",
      f.script,
      ["--job", f.jobPath, "--phase", "build", "--result", f.receipt],
      f.repository,
    ],
  ]);
  await f.prepare();
  assert.equal(f.calls.length, 2);
});

test("refuses a different release or iOS binding and refuses publication state", async (t) => {
  const f = await fixture(t, { buildExists: false });

  await assert.rejects(
    f.prepare({ identity: { ...identity, sourceCommit: "b".repeat(40) } }),
    /job does not match/u,
  );
  await writeRecord(f.jobPath, {
    ...f.job,
    config: { ...f.job.config, ios: { ...apple, betaGroupId: "unexpected" } },
  });
  await assert.rejects(f.prepare(), /job Apple binding differs/u);
  await writeRecord(f.jobPath, f.job);

  const lock = join(f.directory, "runner.lock");
  await writeRecord(lock, { owner: "fixture" });
  await assert.rejects(f.prepare(), /existing protected iOS producer/u);
  await rm(lock);
  await writeRecord(join(f.directory, "ios", "delivery.json"), {
    stage: "upload-intent",
  });
  await assert.rejects(f.prepare(), /existing protected iOS producer/u);
  assert.deepEqual(f.calls, []);
});

test("rejects a changed audience, IPA or smoke receipt without rebuilding", async (t) => {
  const f = await fixture(t);
  await writeRecord(f.receipt, {
    ...f.buildRecord,
    binding: { ...f.buildRecord.binding, audience: "external" },
  });
  await assert.rejects(f.prepare(), /internal audience differs/u);

  await writeRecord(f.receipt, f.buildRecord);
  await writeFile(f.ipaPath, "modified IPA");
  await assert.rejects(f.prepare(), /artifact bytes differ/u);
  await writeFile(f.ipaPath, ipa);
  await writeRecord(f.smoke, { ...f.smokeRecord, status: "failed" });
  await assert.rejects(f.prepare(), /launch-smoke receipt differs/u);
  assert.deepEqual(f.calls, []);
});

test("rejects loose job permissions and symlinked receipt or artifacts", async (t) => {
  const f = await fixture(t);
  await chmod(f.jobPath, 0o644);
  await assert.rejects(f.prepare(), /ownership or permissions differ/u);
  await chmod(f.jobPath, 0o600);

  const surrogate = join(f.directory, "surrogate.json");
  await writeRecord(surrogate, f.buildRecord);
  await rm(f.receipt);
  await symlink(surrogate, f.receipt);
  await assert.rejects(
    f.prepare(),
    /Cannot open a protected iOS preparation file/u,
  );

  await rm(f.receipt);
  await writeRecord(f.receipt, f.buildRecord);
  const surrogateIpa = join(f.directory, "surrogate.ipa");
  await writeFile(surrogateIpa, ipa);
  await rm(f.ipaPath);
  await symlink(surrogateIpa, f.ipaPath);
  await assert.rejects(
    f.prepare(),
    /Cannot open a protected iOS preparation file/u,
  );
  assert.deepEqual(f.calls, []);
});

test("preserves the previous verified iOS baseline while pruning older superseded versions", async (t) => {
  const f = await fixture(t, { buildExists: false });

  const privateShip = join(
    f.home,
    "Library",
    "Application Support",
    "omnyo-private-releases",
    "private-ship",
  );

  for (const [version, build] of [
    ["1.0.50", 10],
    ["1.0.60", 12],
  ]) {
    const resultsDir = join(privateShip, version, `ios-${build}`, "results");
    await mkdir(resultsDir, { recursive: true, mode: 0o700 });
    await writeRecord(join(resultsDir, "ios-verify.json"), {
      schema: 1,
      surface: "ios",
      phase: "verify",
      status: "complete",
      version,
      iosBuild: build,
      sourceCommit: "c".repeat(40),
      availability: { ok: true },
    });
  }

  await mkdir(join(privateShip, "1.0.99", "ios-16", "results"), {
    recursive: true,
    mode: 0o700,
  });
  await writeRecord(
    join(privateShip, "1.0.99", "ios-16", "results", "ios-build.json"),
    { status: "failed", surface: "ios", phase: "build" },
  );

  await f.prepare();

  assert.deepEqual((await readdir(privateShip)).sort(), [
    "1.0.100",
    "1.0.60",
    "1.0.99",
  ]);
});

test("does not prune private-ship during verifyOnly checks", async (t) => {
  const f = await fixture(t);

  const privateShip = join(
    f.home,
    "Library",
    "Application Support",
    "omnyo-private-releases",
    "private-ship",
  );

  await mkdir(join(privateShip, "1.0.10"), { recursive: true, mode: 0o700 });
  await mkdir(join(privateShip, "1.0.20"), { recursive: true, mode: 0o700 });

  let pruneCalls = 0;

  const prepared = await prepareIos(
    { jobPath: f.jobPath, identity, verifyOnly: true },
    {
      ...createPreparedIosEffects(f.home),
      pruneStaging: async () => {
        pruneCalls += 1;
      },
    },
  );

  assert.equal(prepared.iosBuild, iosBuild);
  assert.equal(pruneCalls, 0);
  assert.deepEqual((await readdir(privateShip)).sort(), [
    "1.0.10",
    "1.0.100",
    "1.0.20",
  ]);
});
