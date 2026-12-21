import { isDeepStrictEqual, parseArgs } from "node:util";
import { lstat, realpath } from "node:fs/promises";
import { join, isAbsolute, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { RELEASES_REPOSITORY } from "../packages/config/src/public-mac-release.mjs";
import {
  createRealEffects,
  readReleaseIdentity,
  requirePublicMain,
  runRelease,
  withReleaseQueue,
} from "./public-mac-release.mjs";
import { prepareIos } from "./prepared-ios.mjs";
import { assertPreparedVersionParity } from "./lib/release-version-parity.mjs";
import {
  github,
  ensureReleaseScan,
  checkGithub,
} from "./lib/release-codeql.mjs";
import { needsNativeOverlayForMerge } from "./lib/overlay-inputs.mjs";
import { mapLimit } from "./lib/build-cache.mjs";

const targetMs = 120_000;

const checks = [
  ["exec", "oxlint", "--config", ".oxlintrc.json", "."],
  [
    "exec",
    "turbo",
    "run",
    "lint",
    "--filter=@omnyo/relay",
    "--filter=./standalone-plugins/*",
    "--concurrency=4",
    "--output-logs=errors-only",
  ],
  [
    "exec",
    "turbo",
    "run",
    "typecheck",
    "--filter=./apps/*",
    "--filter=./packages/*",
    "--filter=./plugins/*",
    "--filter=./standalone-plugins/*",
    "--output-logs=errors-only",
  ],
  [
    "exec",
    "turbo",
    "run",
    "build",
    "--filter=@omnyo/cli",
    "--output-logs=errors-only",
  ],
  ["test:scripts"],
  ["--filter", "omnyo-app", "test", "test/app-update-npm-revision.test.ts"],
  [
    "--filter",
    "@omnyo/db",
    "exec",
    "vitest",
    "run",
    "test/query-plans.test.ts",
    "test/migration-journal.test.ts",
    "test/data/retained-event-outputs.test.ts",
  ],
  [
    "--filter",
    "@omnyo/server",
    "exec",
    "vitest",
    "run",
    "test/services/retained-output-sweeps.test.ts",
  ],
];

export function releaseTiming(requestedAt, finishedAt, wait) {
  if (requestedAt === null || finishedAt < requestedAt)
    return { appleWaitMs: null, nonAppleMs: null, met: null };

  const valid =
    wait &&
    Number.isSafeInteger(wait.startedAtMs) &&
    Number.isSafeInteger(wait.endedAtMs) &&
    wait.startedAtMs > 0 &&
    wait.endedAtMs <= finishedAt &&
    wait.endedAtMs >= wait.startedAtMs &&
    wait.endedAtMs - wait.startedAtMs <= 31 * 60_000;

  const appleWaitMs = valid
    ? Math.max(0, wait.endedAtMs - Math.max(wait.startedAtMs, requestedAt))
    : 0;

  const nonAppleMs = finishedAt - requestedAt - appleWaitMs;

  return { appleWaitMs, nonAppleMs, met: nonAppleMs < targetMs };
}

export function parsePipeline([mode, ...args]) {
  const string = { type: "string" };

  const { values } = parseArgs({
    args,
    options: {
      commit: string,
      version: string,
      "output-dir": string,
      "ios-job": string,
      "windows-receipt": string,
      "linux-receipt": string,
      "android-receipt": string,
      "wait-for-companions": { type: "boolean" },
      "require-desktop-lockstep": { type: "boolean" },
      "require-mobile-lockstep": { type: "boolean" },
      "after-pr": string,
      "requested-at-ms": string,
      "credential-overlay": string,
      "host-signing-overlay": string,
      "relay-assets": { type: "boolean" },
      "require-exact-codeql": { type: "boolean" },
    },
  });

  if (
    !["prepare", "ready", "publish"].includes(mode) ||
    !/^[0-9a-f]{40}$/u.test(values.commit ?? "") ||
    !values.version ||
    !isAbsolute(values["output-dir"] ?? "")
  )
    throw new Error(
      "Expected prepare, ready or publish with --commit FULL_SHA --version VERSION --output-dir ABSOLUTE_DIRECTORY",
    );

  if (
    values["after-pr"] !== undefined &&
    (mode !== "prepare" || !/^[1-9]\d*$/u.test(values["after-pr"]))
  )
    throw new Error("--after-pr requires a release PR number in prepare mode");

  if (
    mode !== "prepare" &&
    (values["credential-overlay"] !== undefined ||
      values["host-signing-overlay"] !== undefined)
  )
    throw new Error("Signing inputs are only used during preparation");

  if (
    values["require-desktop-lockstep"] &&
    (!values["windows-receipt"] || !values["linux-receipt"])
  )
    throw new Error(
      "Desktop lockstep requires --windows-receipt and --linux-receipt",
    );

  if (
    values["require-mobile-lockstep"] &&
    (!values["android-receipt"] || !values["ios-job"])
  )
    throw new Error("Mobile lockstep requires --android-receipt and --ios-job");

  if (values["wait-for-companions"]) {
    const desktop = values["windows-receipt"] || values["linux-receipt"];
    const mobile = values["android-receipt"] || values["ios-job"];

    if (
      mode !== "prepare" ||
      (!desktop && !mobile) ||
      (desktop && !values["require-desktop-lockstep"]) ||
      (mobile && !values["require-mobile-lockstep"])
    )
      throw new Error(
        "--wait-for-companions requires prepare and the lockstep flags for all selected companions",
      );
  }

  if (values["require-exact-codeql"] && mode === "prepare")
    throw new Error(
      "--require-exact-codeql is only used with ready or publish",
    );

  return { mode, ...values };
}

export async function afterMerge(effects, pr, head) {
  const git = async (...args) => (await effects.git(args)).trim();

  const assertSource = async () => {
    const [sha, dirty, gitDir, common, origin] = await Promise.all([
      git("rev-parse", "HEAD"),
      git("status", "--porcelain"),
      git("rev-parse", "--absolute-git-dir"),
      git("rev-parse", "--path-format=absolute", "--git-common-dir"),
      git("remote", "get-url", "origin"),
    ]);

    if (
      sha !== head ||
      dirty ||
      gitDir === common ||
      origin !== "https://github.com/" + RELEASES_REPOSITORY + ".git"
    )
      throw new Error(
        "Arm preparation from a clean linked checkout of the exact reviewed PR head",
      );
  };

  await assertSource();
  const deadline = effects.now() + 30 * 60_000;

  do {
    const info = await effects.pr(pr);

    if (
      info.baseRefName !== "main" ||
      info.headRefOid !== head ||
      info.isCrossRepository ||
      info.state === "CLOSED"
    )
      throw new Error("Release PR was closed or changed");

    if (info.state === "MERGED") {
      const sha = info.mergeCommit?.oid;

      if (!/^[0-9a-f]{40}$/u.test(sha ?? ""))
        throw new Error("Missing release merge commit");
      await git("fetch", "origin", "main");
      await requirePublicMain(effects, sha);

      if (
        (await git("rev-parse", sha + "^{tree}")) !==
        (await git("rev-parse", head + "^{tree}"))
      )
        throw new Error("Merged content differs from the reviewed tree");
      await assertSource();

      if (sha !== head) await git("switch", "--detach", sha);

      return sha;
    }

    if (info.state !== "OPEN") throw new Error("Unexpected release PR state");
    await effects.sleep(20_000);
  } while (effects.now() < deadline);

  throw new Error("Release PR did not merge within 30 minutes");
}

const CHECK_CONCURRENCY = 3;

export async function shouldSkipNativeOverlaySmoke(root, effects, headCommit) {
  try {
    const base = (
      await effects.git([
        "log",
        "-n",
        "1",
        "--grep=^Release Omnyo ",
        "--format=%H",
        `${headCommit}~1`,
      ])
    ).trim();

    if (!base) return false;

    const diffRaw = await effects.git([
      "diff",
      "--no-ext-diff",
      "--no-renames",
      "--name-status",
      "-z",
      base,
      headCommit,
      "--",
    ]);

    const records = diffRaw ? diffRaw.split("\0").filter(Boolean) : [];
    const changes = [];

    for (let index = 0; index + 1 < records.length; index += 2) {
      changes.push({ status: records[index][0], file: records[index + 1] });
    }

    const files = changes.map(({ file }) => file);
    const blobs = new Map();

    for (const { status, file } of changes) {
      if (
        !/^(?:apps\/desktop|packages\/omnyo-app)\/package\.json$/u.test(file) &&
        !/\.[cm]?[jt]s$/u.test(file)
      ) {
        continue;
      }

      if (status === "A") {
        blobs.set(`${base}:${file}`, null);
      } else {
        try {
          blobs.set(
            `${base}:${file}`,
            await effects.git(["show", `${base}:${file}`]),
          );
        } catch {
          blobs.set(`${base}:${file}`, null);
        }
      }

      if (status === "D") {
        blobs.set(`${headCommit}:${file}`, null);
      } else {
        try {
          blobs.set(
            `${headCommit}:${file}`,
            await effects.git(["show", `${headCommit}:${file}`]),
          );
        } catch {
          blobs.set(`${headCommit}:${file}`, null);
        }
      }
    }

    return !needsNativeOverlayForMerge({
      files,
      base,
      head: headCommit,
      readFileAtCommit: (revision, file) => blobs.get(`${revision}:${file}`),
    });
  } catch {
    return false;
  }
}

export async function runChecksInParallel({
  checkList = checks,
  concurrency = CHECK_CONCURRENCY,
  runCheck,
  now = () => Date.now(),
}) {
  const startedAt = now();
  const timings = new Array(checkList.length);

  await mapLimit(
    checkList.map((args, index) => ({ args, index })),
    concurrency,
    async ({ args, index }) => {
      const checkStart = now();
      await runCheck(args, index);
      timings[index] = { args: args.join(" "), ms: now() - checkStart };
    },
  );

  return { totalMs: now() - startedAt, timings };
}

function production(root) {
  const effects = createRealEffects({ root });

  return {
    ...effects,
    ios: prepareIos,
    sleep: delay,
    pr: (number) =>
      github(root, [
        "pr",
        "view",
        number,
        "-R",
        RELEASES_REPOSITORY,
        "--json",
        "state,baseRefName,headRefOid,isCrossRepository,mergeCommit",
      ]),
    ensureReleaseScan: (commit) => ensureReleaseScan(root, commit),
    checkGithub: (commit, options) =>
      checkGithub(root, commit, github, options),
    async protect(directory) {
      if (directory === root || directory.startsWith(root + "/"))
        throw new Error(
          "Choose a private release directory outside the checkout",
        );
      const info = await lstat(directory);

      if (
        !info.isDirectory() ||
        (await realpath(directory)) !== directory ||
        info.uid !== process.getuid() ||
        (info.mode & 0o077) !== 0
      )
        throw new Error("Expected a direct owner-only release directory");
    },
    async verifyLocally(directory, context = {}) {
      const prefix = "checks-" + Date.now() + "-";

      const skipNativeOverlay =
        context.sourceCommit &&
        (await shouldSkipNativeOverlaySmoke(
          root,
          effects,
          context.sourceCommit,
        ));

      const startedAt = Date.now();
      const timings = new Array(checks.length);

      const runOne = async (index) => {
        const args = checks[index];
        const checkStart = Date.now();
        const isScriptTests = args.length === 1 && args[0] === "test:scripts";
        const logFile = join(directory, prefix + index + ".log");

        if (isScriptTests && skipNativeOverlay) {
          effects.log(
            "Checking test:scripts (static overlay + script tests; skipping unchanged native overlay smoke)",
          );
          await effects.exec(
            {
              argv: [
                "sh",
                "-c",
                "pnpm run check:overlays && node --test scripts/*.test.mjs scripts/performance-actions/*.test.mjs",
              ],
              cwd: root,
              env: {},
              timeoutMs: 30 * 60_000,
            },
            { logFile },
          );
        } else {
          effects.log("Checking " + args.join(" "));
          await effects.exec(
            {
              argv: ["pnpm", ...args],
              cwd: root,
              env: {},
              timeoutMs: 30 * 60_000,
            },
            { logFile },
          );
        }

        timings[index] = { args: args.join(" "), ms: Date.now() - checkStart };
      };

      const runLane = async (indices) => {
        for (const index of indices) {
          await runOne(index);
        }
      };

      await Promise.all([
        runLane([3, 2, 1]),
        runLane([4]),
        runLane([0, 5, 6, 7]),
      ]);

      const totalMs = Date.now() - startedAt;

      effects.log(
        JSON.stringify({
          checksTotalMs: totalMs,
          skipNativeOverlay: Boolean(skipNativeOverlay),
          checkTimings: timings,
        }),
      );
    },
    queue: (work) => withReleaseQueue(root, "release:checks", work),
  };
}

export async function runPipeline({
  root,
  argv,
  effects = production(root),
  env = process.env,
}) {
  const start = effects.now();
  const options = parsePipeline(argv);
  const { mode, version } = options;
  const rawTime = options["requested-at-ms"];
  const requestedAt = rawTime === undefined ? null : Number(rawTime);

  if (
    requestedAt !== null &&
    (mode !== "publish" ||
      !/^[1-9]\d*$/u.test(rawTime) ||
      !Number.isSafeInteger(requestedAt) ||
      requestedAt > start)
  ) {
    throw new Error(
      "--requested-at-ms requires the original request time in Unix milliseconds at or before publication",
    );
  }

  const directory = resolve(options["output-dir"]);
  const jobPath = options["ios-job"];
  const windowsReceiptPath = options["windows-receipt"];
  const linuxReceiptPath = options["linux-receipt"];
  const androidReceiptPath = options["android-receipt"];
  const requireDesktopLockstep = Boolean(options["require-desktop-lockstep"]);
  const requireMobileLockstep = Boolean(options["require-mobile-lockstep"]);
  const relay = Boolean(options["relay-assets"]);
  const publish = mode === "publish";

  if (publish && relay !== Boolean(env.PUBLIC_ASSET_UPLOAD_TOKEN?.trim()))
    throw new Error(
      "Relay upload permission and configured credentials must agree",
    );

  if (
    relay &&
    env.OMNYO_RELAY_ASSET_UPLOAD_URL &&
    env.OMNYO_RELAY_ASSET_UPLOAD_URL !== "https://omnyo.link"
  )
    throw new Error(
      "Prepared relay uploads require the production destination",
    );

  const sourceCommit = options["after-pr"]
    ? await afterMerge(effects, options["after-pr"], options.commit)
    : options.commit;

  const identity = {
    ...(await readReleaseIdentity({ root, effects })),
    sourceCommit,
  };

  if (identity.version !== version)
    throw new Error("Release version differs from the selected version");
  const args = ["--output-dir", directory];
  const base = { root, effects, env, expectedCommit: sourceCommit, relay };
  const receiptPath = join(directory, "checks.json");
  const scope = { schema: 1, ...identity, checks, relay };

  const companions = [
    ["windows", windowsReceiptPath],
    ["linux", linuxReceiptPath],
    ["android", androidReceiptPath],
  ];

  const directReceipt = async ([label, path]) => {
    if (!path) return null;
    const resolved = resolve(path);

    if ((await effects.realpath(resolved)) !== resolved)
      throw new Error(`Expected a direct ${label} receipt path`);

    return resolved;
  };

  const waitForCompanions = async (signal) => {
    if (!options["wait-for-companions"]) return;
    const deadline = effects.now() + 30 * 60_000;

    while (!signal.aborted) {
      const missing = (
        await Promise.all(
          companions.map(async (entry) => {
            try {
              await directReceipt(entry);

              return null;
            } catch (error) {
              if (error.code !== "ENOENT") throw error;

              return entry[0];
            }
          }),
        )
      ).filter(Boolean);

      if (!missing.length) return;
      const remaining = deadline - effects.now();

      if (remaining <= 0)
        throw new Error(
          "Timed out waiting for companion receipts: " + missing.join(", "),
        );
      await effects.sleep(Math.min(2000, remaining));
    }
  };

  const verifyIos = (verifyOnly) =>
    jobPath ? effects.ios({ jobPath, identity, verifyOnly }) : null;

  const verifyInputs = async (iosProof) => {
    const [ios, windows, linux, android] = await Promise.all([
      iosProof,
      ...companions.map(async (entry) => {
        const path = await directReceipt(entry);

        if (!path) return null;
        const receipt = JSON.parse(await effects.readText(path));

        if (!receipt) throw new Error(`Invalid ${entry[0]} receipt`);

        return receipt;
      }),
    ]);

    const hasCompanions =
      windows !== null ||
      linux !== null ||
      android !== null ||
      requireDesktopLockstep ||
      requireMobileLockstep;

    if (!hasCompanions) {
      return { ...scope, ios };
    }

    const parity = assertPreparedVersionParity({
      expectedVersion: version,
      expectedCommit: sourceCommit,
      mac: identity,
      windows,
      linux,
      ios,
      android,
      requireDesktopLockstep,
      requireMobileLockstep,
    });

    return { ...scope, ios, windows, linux, android, parity };
  };

  let verifiedIos;
  let verifiedParity = null;

  const requireChecks = async () => {
    if ((await effects.realpath(receiptPath)) !== receiptPath)
      throw new Error("Expected a direct verification receipt");

    const [receipt, expected] = await Promise.all([
      effects.readText(receiptPath),
      verifyInputs(verifyIos(true)),
    ]);

    if (!isDeepStrictEqual(JSON.parse(receipt), expected))
      throw new Error(
        "Local verification differs from the selected source or channels",
      );
    verifiedIos = expected.ios;
    verifiedParity = expected.parity ?? null;
  };

  try {
    if (mode === "prepare") {
      if (directory === root || directory.startsWith(root + "/"))
        throw new Error("Choose a directory outside the checkout");
      await requirePublicMain(effects, sourceCommit);
      await effects.makeDirectory(directory);
      await effects.protect(directory);
      const scan = await effects.ensureReleaseScan(sourceCommit);
      effects.log("CodeQL " + scan.status + " " + scan.html_url);

      const closed = await effects.exists(
        join(directory, "prepared-release.json"),
      );

      const resume = await effects.exists(
        join(directory, "notary-submission.json"),
      );

      const localChecks = async () => {
        if (await effects.exists(receiptPath)) return requireChecks();
        const controller = new AbortController();

        const checkLocally = async () => {
          try {
            return await effects.queue(async () => {
              const ios = await verifyIos(false);
              await effects.verifyLocally(directory, { sourceCommit });

              return ios;
            });
          } catch (error) {
            controller.abort();
            throw error;
          }
        };

        const [local, receipts] = await Promise.allSettled([
          checkLocally(),
          waitForCompanions(controller.signal),
        ]);

        if (local.status === "rejected") throw local.reason;

        if (receipts.status === "rejected") throw receipts.reason;
        const proof = await verifyInputs(local.value);

        const [head, dirty] = await Promise.all([
          effects.git(["rev-parse", "HEAD"]),
          effects.git(["status", "--porcelain"]),
        ]);

        if (head.trim() !== sourceCommit || dirty.trim())
          throw new Error("Release checkout changed during verification");
        await effects.writeText(receiptPath, JSON.stringify(proof) + "\n");
      };

      if (!closed) {
        for (const flag of ["credential-overlay", "host-signing-overlay"])
          if (options[flag]) args.push("--" + flag, options[flag]);
        await runRelease({
          ...base,
          argv: [resume ? "--resume" : "--prepare", ...args],
          duringWait: localChecks,
        });
      } else {
        await runRelease({
          ...base,
          argv: ["--ready", ...args],
          beforePromotion: requireChecks,
        });
      }

      effects.log(
        "Prepared " +
          sourceCommit +
          ". Run release:ready for current GitHub checks.",
      );

      return;
    }

    await effects.protect(directory);

    const { prepared } = await runRelease({
      ...base,
      argv: [publish ? "--promote" : "--ready", ...args],
      beforePromotion: async () => {
        const [codeql] = await Promise.all([
          effects.checkGithub(sourceCommit, {
            requireExact: Boolean(options["require-exact-codeql"]),
          }),
          requireChecks(),
        ]);

        if (codeql?.mode === "daily-baseline")
          effects.log(
            "CodeQL verified via fresh main baseline " +
              codeql.baselineCommit.slice(0, 10) +
              " (" +
              (codeql.baselineCompletedAt ?? "unknown") +
              ") while exact scan completes" +
              (codeql.pendingExactRunUrl
                ? ": " + codeql.pendingExactRunUrl
                : ""),
          );
      },
    });

    const candidate = {
      version,
      sourceCommit,
      channel: prepared.channel,
      archive: prepared.archive,
      feed: prepared.feed,
      relay,
      iosBuild: verifiedIos?.iosBuild ?? null,
      ...(verifiedParity === null ? {} : { parity: verifiedParity }),
    };

    if (publish) {
      const finishedAt = effects.now();
      const elapsedMs = finishedAt - start;

      const requestElapsedMs =
        requestedAt === null ? null : finishedAt - requestedAt;

      const timing = releaseTiming(requestedAt, finishedAt, prepared.appleWait);
      const macMet = finishedAt < start ? null : timing.met;

      const needsOtherReadbacks =
        verifiedParity !== null || verifiedIos !== null;

      const result = {
        ...candidate,
        elapsedMs,
        targetMs,
        requestedAtMs: requestedAt,
        verifiedAtMs: finishedAt,
        requestElapsedMs,
        appleWaitMs: timing.appleWaitMs,
        nonAppleMs: timing.nonAppleMs,
        macMet,
        met: needsOtherReadbacks && macMet === true ? null : macMet,
      };

      effects.log(JSON.stringify(result));

      return result;
    }

    effects.log(JSON.stringify({ status: "ready", ...candidate }));

    return candidate;
  } catch (error) {
    effects.log(
      JSON.stringify({
        version,
        sourceCommit,
        mode,
        elapsedMs: effects.now() - start,
        status: "failed",
      }),
    );
    throw error;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    await runPipeline({
      root: resolve(import.meta.dirname, ".."),
      argv: process.argv.slice(2),
    });
  } catch (error) {
    process.stderr.write(error.message + "\n");
    process.exitCode = 1;
  }
}
