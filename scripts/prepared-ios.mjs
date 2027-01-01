import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { isDeepStrictEqual, promisify } from "node:util";
import iosIdentity from "../apps/mobile/plugins/ios-identity-handoff/identity-binding-v1.js";
import { parseReleaseVersion } from "../packages/config/src/release-version.mjs";
import { pruneReleaseStagingDir } from "./lib/release-retention.mjs";

const { privateIosIdentityV1, validatePrivateIosBindingV1 } = iosIdentity;

const execute = promisify(execFile);

const digest = (data) => createHash("sha256").update(data).digest("hex");

const stages = ["first-install", "reinstall-empty", "reinstall-saved-server"];

const sourceKeys = [
  "sourceCommit",
  "version",
  "numericVersion",
  "protocolVersion",
];

function matches(record, expected) {
  return Object.entries(expected).every(
    ([key, value]) => record?.[key] === value,
  );
}

function requireCondition(condition, message) {
  if (!condition) throw new Error(message);
}

async function openedFile(
  path,
  { optional = false, privateFile = false } = {},
  read,
) {
  const file = await open(
    path,
    constants.O_RDONLY | constants.O_NOFOLLOW,
  ).catch((error) => {
    if (optional && error.code === "ENOENT") return null;
    throw new Error("Cannot open a protected iOS preparation file");
  });

  if (file === null) return null;

  try {
    const info = await file.stat();
    requireCondition(
      info.isFile() &&
        info.uid === process.getuid() &&
        (info.mode & (privateFile ? 0o077 : 0o022)) === 0,
      "Protected iOS preparation file ownership or permissions differ",
    );

    return await read(file, info);
  } finally {
    await file.close();
  }
}

async function readRecord(path, { optional = false } = {}) {
  return openedFile(
    path,
    { optional, privateFile: true },
    async (file, info) => {
      requireCondition(
        info.size <= 1024 ** 2,
        "Protected iOS receipt is oversized",
      );
      const bytes = await file.readFile();

      try {
        return {
          value: JSON.parse(bytes.toString("utf8")),
          sha256: digest(bytes),
          bytes: bytes.length,
        };
      } catch {
        throw new Error("Protected iOS receipt JSON is invalid");
      }
    },
  );
}

async function fingerprint(path) {
  return openedFile(path, {}, async (file) => {
    const hash = createHash("sha256");
    let bytes = 0;

    for await (const chunk of file.createReadStream({ autoClose: false })) {
      hash.update(chunk);
      bytes += chunk.length;
    }

    return { sha256: hash.digest("hex"), bytes };
  });
}

async function privateDirectory(path) {
  const info = await lstat(path).catch(() => undefined);
  requireCondition(
    info?.isDirectory() &&
      info.uid === process.getuid() &&
      (info.mode & 0o077) === 0 &&
      (await realpath(path)) === path,
    "Protected iOS preparation directory ownership or permissions differ",
  );
}

async function exists(path) {
  try {
    await lstat(path);

    return true;
  } catch (error) {
    if (error.code === "ENOENT") return false;
    throw new Error("Cannot inspect protected iOS preparation ownership");
  }
}

async function assertSource(checkout, sourceCommit, home) {
  try {
    const git = async (...argv) =>
      (
        await execute("/usr/bin/git", argv, { cwd: checkout, timeout: 30000 })
      ).stdout.trim();

    const [head, common, dirty] = await Promise.all([
      git("rev-parse", "HEAD"),
      git("rev-parse", "--path-format=absolute", "--git-common-dir"),
      git("status", "--porcelain"),
    ]);

    const publicGit = await realpath(join(home, "projects", "omnyo", ".git"));

    if (
      head === sourceCommit &&
      !dirty &&
      (await realpath(common)) === publicGit
    )
      return;
  } catch {}

  throw new Error(
    "The pre-issued iOS job needs its exact clean public source checkout",
  );
}

async function runPublisher(script, argv, cwd) {
  const env = Object.fromEntries(
    ["HOME", "PATH", "USER", "LOGNAME", "TMPDIR", "OMNYO_BUILD_QUEUE_HELD"]
      .filter((name) => process.env[name] !== undefined)
      .map((name) => [name, process.env[name]]),
  );

  requireCondition(
    env.OMNYO_BUILD_QUEUE_HELD,
    "Protected iOS build requires the Omnyo build queue",
  );

  await new Promise((resolveChild, reject) => {
    const child = spawn(process.execPath, [script, ...argv], {
      env,
      cwd,
      stdio: "ignore",
    });

    child.once("error", () =>
      reject(new Error("Cannot start the protected iOS build phase")),
    );
    child.once("close", (code) => {
      if (code === 0) resolveChild();
      else reject(new Error("Protected iOS build phase failed"));
    });
  });
}

export function createPreparedIosEffects(home = homedir()) {
  return {
    home,
    readRecord,
    fingerprint,
    privateDirectory,
    exists,
    assertSource,
    runPublisher,
    pruneStaging: (parentDir, protectDir) =>
      pruneReleaseStagingDir(parentDir, { protectPaths: [protectDir] }).catch(
        () => null,
      ),
  };
}

export async function prepareIos(
  { jobPath, identity, verifyOnly = false },
  effects = createPreparedIosEffects(),
) {
  const source = Object.fromEntries(
    sourceKeys.map((key) => [key, identity[key]]),
  );

  requireCondition(
    /^[a-f0-9]{40}$/u.test(source.sourceCommit ?? "") &&
      Number.isSafeInteger(source.protocolVersion) &&
      source.protocolVersion > 0 &&
      source.numericVersion === parseReleaseVersion(source.version)?.numeric &&
      source.numericVersion !== undefined,
    "A valid release identity is required for iOS preparation",
  );

  const store = join(
    effects.home,
    "Library",
    "Application Support",
    "omnyo-private-releases",
  );

  const jobs = join(store, "private-ship", source.version);
  requireCondition(
    isAbsolute(jobPath) &&
      resolve(jobPath) === jobPath &&
      dirname(dirname(jobPath)) === jobs &&
      /^ios-[1-9]\d*$/u.test(dirname(jobPath).slice(jobs.length + 1)) &&
      jobPath === join(dirname(jobPath), "job.json"),
    "iOS preparation requires a pre-issued absolute job from the protected release store",
  );

  const directory = dirname(jobPath);
  await effects.privateDirectory(directory);
  const { value: job } = await effects.readRecord(jobPath);
  const iosBuild = job?.iosBuild;
  const bound = { ...source, iosBuild };
  requireCondition(
    Number.isSafeInteger(iosBuild) &&
      iosBuild > 0 &&
      directory === join(jobs, `ios-${iosBuild}`) &&
      matches(job, {
        ...bound,
        schema: 1,
        id: `${source.version}-ios-${iosBuild}`,
        channel: "latest",
        publisherTools: "protected-v1",
        releaseDirectory: directory,
      }) &&
      job.dryRun !== true &&
      Array.isArray(job.desktopPlatforms) &&
      job.desktopPlatforms.length === 0 &&
      job.config?.repository === "alexburlis/omnyo" &&
      job.config?.branch === "main" &&
      job.config?.outputDirectory === store,
    "Protected iOS job does not match the release identity",
  );

  try {
    validatePrivateIosBindingV1(job.config.ios);
  } catch {
    throw new Error("Protected iOS job Apple binding differs");
  }

  const results = join(directory, "results");
  const resultPath = join(results, "ios-build.json");
  const ios = join(directory, "ios");

  if (await effects.exists(results)) await effects.privateDirectory(results);
  let result = await effects.readRecord(resultPath, { optional: true });

  if (result === null) {
    requireCondition(!verifyOnly, "Protected iOS build receipt is missing");
    requireCondition(
      !(await effects.exists(join(directory, "runner.lock"))) &&
        !(await effects.exists(join(ios, "delivery.json"))),
      "An existing protected iOS producer or delivery owns this job",
    );

    const publisher = join(store, "publisher");
    const script = join(publisher, "scripts", "private-ship-ios.mjs");
    await effects.privateDirectory(publisher);
    requireCondition(
      (await realpath(script).catch(() => undefined)) === script,
      "Approved protected iOS build script is unavailable",
    );

    const repositories = new Set([
      job.repository,
      job.sourceRepository ?? job.repository,
    ]);

    await Promise.all(
      [...repositories].map((checkout) =>
        effects.assertSource(checkout, source.sourceCommit, effects.home),
      ),
    );
    await effects.runPublisher(
      script,
      ["--job", jobPath, "--phase", "build", "--result", resultPath],
      job.repository,
    );
    await effects.privateDirectory(results);
    result = await effects.readRecord(resultPath);
  }

  const value = result.value;

  if (value?.status === "deferred" && value.reason === "ios-simulator-busy")
    throw new Error(
      "Protected iOS build is deferred because the approved simulator is busy",
    );

  requireCondition(
    matches(value, {
      ...bound,
      schema: 1,
      surface: "ios",
      phase: "build",
      status: "complete",
      buildAudienceType: "APP_STORE_ELIGIBLE",
    }) &&
      matches(value.binding, {
        appId: privateIosIdentityV1.appId,
        bundleId: privateIosIdentityV1.bundleId,
        teamId: privateIosIdentityV1.teamId,
        groupId: privateIosIdentityV1.betaGroupId,
        profileId: privateIosIdentityV1.profileId,
        audience: "owner-only-internal",
        operatorCommit: source.sourceCommit,
      }) &&
      Array.isArray(value.artifacts) &&
      value.artifacts.length === 2,
    "Protected iOS build receipt identity or internal audience differs",
  );

  await effects.privateDirectory(ios);

  const artifact = async (kind, filename) => {
    const path = join(ios, filename);
    const entries = value.artifacts.filter((item) => item?.kind === kind);
    const entry = entries[0];
    requireCondition(
      entries.length === 1 && entry.path === path && entry.platform === "ios",
      "Protected iOS receipt artifact path or kind differs",
    );
    const actual = await effects.fingerprint(path);
    requireCondition(
      actual.bytes > 0 && matches(entry, actual),
      "Protected iOS receipt artifact bytes differ",
    );

    return actual;
  };

  const smokePath = join(ios, "launch-smoke.json");
  requireCondition(
    value.launchSmoke?.path === smokePath,
    "Protected iOS launch-smoke path differs",
  );

  const [ipa, symbols, smoke] = await Promise.all([
    artifact("ipa", `${privateIosIdentityV1.projectName}.ipa`),
    artifact("symbols", `${privateIosIdentityV1.projectName}.dSYMs.zip`),
    effects.readRecord(smokePath),
  ]);

  requireCondition(
    value.launchSmoke.sha256 === smoke.sha256 &&
      matches(smoke.value, {
        sourceCommit: source.sourceCommit,
        numericVersion: source.numericVersion,
        iosBuild,
        status: "passed",
        bundleId: privateIosIdentityV1.bundleId,
      }) &&
      isDeepStrictEqual(smoke.value.smokeStages, stages) &&
      Number.parseInt(smoke.value.runtimeVersion, 10) >= 27,
    "Protected iOS launch-smoke receipt differs",
  );

  if (!verifyOnly) {
    await effects.pruneStaging?.(join(store, "private-ship"), jobs);
  }

  return {
    ...bound,
    receipt: { sha256: result.sha256, bytes: result.bytes },
    ipa,
    symbols,
    launchSmoke: { sha256: smoke.sha256, bytes: smoke.bytes },
  };
}
