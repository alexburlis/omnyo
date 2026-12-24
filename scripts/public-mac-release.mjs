import { execFile, spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { constants, createReadStream } from "node:fs";
import {
  copyFile,
  lstat,
  mkdir,
  open,
  readdir,
  readFile,
  rename,
  realpath,
  stat,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import {
  delimiter,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
} from "node:path";
import { promisify, isDeepStrictEqual } from "node:util";
import { withBuildQueue } from "./build-queue.mjs";
import { writeAtomicRecord } from "./lib/release-record.mjs";
import { verifyPublicDownload } from "./public-mac-download.mjs";
import { fileURLToPath } from "node:url";
import {
  ALIAS_ASSET_NAME,
  FEED_NAME,
  PUBLIC_MAC_TEAM_ID,
  RELEASE_TAG,
  RELEASES_REPOSITORY,
} from "../packages/config/src/public-mac-release.mjs";
import {
  compareReleaseNumbers,
  parseReleaseVersion,
} from "../packages/config/src/release-version.mjs";
import {
  preparePublicRuntime,
  refreshPublicRuntimeIdentity,
  verifyBundledHostArtifactSignature,
  verifyRelaySnapshot,
} from "./public-runtime-checkpoint.mjs";

const PUBLIC_SOURCE_ORIGIN = `https://github.com/${RELEASES_REPOSITORY}.git`;

export const SIGNING_TEAM = PUBLIC_MAC_TEAM_ID;

const RELEASE_RECEIPT = "prepared-release.json";

const NOTARY_RESULT = "notary-result.json";

export const REDACTED_NAMES = [
  "ASC_PRIVATE_KEY_BASE64",
  "ASC_KEY_ID",
  "ASC_ISSUER_ID",
  "OMNYO_HOST_ARTIFACT_SIGNING_KEY",
  "PUBLIC_ASSET_UPLOAD_TOKEN",
];

const USAGE = `Usage: pnpm public:mac-release (--plan | --resume | --ready) [--credential-overlay PATH] [--host-signing-overlay PATH] [--output-dir PATH]

  New releases use pnpm release:prepare, release:ready and release:publish.
  --resume     continue from an existing notarization submission
  --ready      check main, public feed and prepared bytes without publishing
  --plan       print the steps without running any of them
  --credential-overlay PATH
               notary credential references outside the checkout
  --host-signing-overlay PATH
               host-artifact signing key references outside the checkout
               (defaults to --credential-overlay)
  --output-dir PATH
               directory for logs, results and the feed
               (default: $OMNYO_RELEASE_OUTPUT_DIR/<version> or <tmpdir>/omnyo-public-mac-release/<version>)`;

const MINUTE = 60 * 1000;

export function parseArguments(argv) {
  const options = {
    mode: "publish",
    outputDirectory: null,
    credentialOverlay: null,
    hostSigningOverlay: null,
  };

  let modeFlag = null;

  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];

    if (
      ["--plan", "--prepare", "--resume", "--ready", "--promote"].includes(
        argument,
      )
    ) {
      if (modeFlag !== null && modeFlag !== argument)
        throw new Error(`${modeFlag} and ${argument} cannot be combined`);
      modeFlag = argument;
      options.mode = argument.slice(2);
    } else if (
      argument === "--output-dir" ||
      argument === "--credential-overlay" ||
      argument === "--host-signing-overlay"
    ) {
      const value = argv[index + 1];

      if (value === undefined || value.startsWith("--"))
        throw new Error(argument + " needs a path");

      if (argument === "--output-dir") options.outputDirectory = value;
      else if (argument === "--credential-overlay")
        options.credentialOverlay = value;
      else options.hostSigningOverlay = value;
      index += 1;
    } else if (argument === "--help" || argument === "-h") {
      options.mode = "help";
    } else {
      throw new Error(`Unknown argument ${argument}\n${USAGE}`);
    }
  }

  return options;
}

export function usage() {
  return USAGE;
}

export function releaseCommitSubject(version) {
  return `Release Omnyo ${version}`;
}

export function isReleaseCommitSubject(subject, version) {
  return subject === releaseCommitSubject(version);
}

export async function readReleaseIdentity({ root, effects }) {
  const versions = await Promise.all(
    ["apps/desktop/package.json", "packages/omnyo-app/package.json"].map(
      async (path) => ({
        path,
        version: JSON.parse(await effects.readText(join(root, path))).version,
      }),
    ),
  );

  const [first, second] = versions;

  if (first.version !== second.version)
    throw new Error(
      `Version files disagree: ${first.path}=${first.version} ${second.path}=${second.version}`,
    );

  const parsed = parseReleaseVersion(first.version);

  if (parsed === null)
    throw new Error(
      `Version ${first.version} is not a release version (X.Y.Z or X.Y.Z+private.N)`,
    );

  const protocolSource = await effects.readText(
    join(root, "packages/host-daemon-contract/src/protocol.ts"),
  );

  const protocol = /HOST_DAEMON_PROTOCOL_VERSION = (\d+)/u.exec(protocolSource);

  if (protocol === null)
    throw new Error("Host daemon protocol version was not found");

  return {
    version: first.version,
    numericVersion: parsed.numeric,
    protocolVersion: Number(protocol[1]),
  };
}

export function feedRuntimeVersion(feed) {
  const lines = feed.split(/\r?\n/u);
  const start = lines.indexOf("omnyoPrivate:");

  if (start === -1) return null;

  for (const line of lines.slice(start + 1)) {
    if (!/^[ \t]/u.test(line)) break;

    const match =
      /^[ \t]+runtimeVersion:[ \t]*(['"]?)([^'"\s]+)\1[ \t]*$/u.exec(line);

    if (match !== null) return match[2];
  }

  return null;
}

export async function requireBridgePublicFeed({
  effects,
  repository,
  version,
}) {
  if (parseReleaseVersion(version)?.revision !== null) return;

  const url = `https://github.com/${repository}/releases/download/${RELEASE_TAG}/${FEED_NAME}`;

  const feed = await effects.downloadText(url + "?preflight=" + randomUUID());

  if (
    feed === null &&
    repository === RELEASES_REPOSITORY &&
    compareReleaseNumbers(version, "1.0.0") >= 0
  ) {
    const assets = await effects.releaseAssets(repository);

    if (assets?.some((asset) => asset.name === FEED_NAME))
      throw new Error(
        "Public feed is listed on GitHub but unavailable for verification",
      );

    return;
  }

  const published = feed === null ? null : feedRuntimeVersion(feed);

  if (
    parseReleaseVersion(published) === null ||
    compareReleaseNumbers(published, "1.0.0") < 0
  )
    throw new Error(
      `Untagged public release ${version} refused before any effect: the published ${FEED_NAME} carries runtime ${published ?? "an unreadable version"}, and installed public apps older than 1.0.0 reject untagged updates. Publish a tagged 1.x bridge build to the public channel first and let users update to it (public_feed_not_bridge_capable).`,
    );

  if (compareReleaseNumbers(published, version) > 0)
    throw new Error(`Public feed already serves newer version ${published}`);
}

export async function requirePublicMain(effects, sourceCommit) {
  const ref = "refs/heads/main";

  const remote = (
    await effects.git(["ls-remote", "--exit-code", "origin", ref])
  ).trim();

  if (remote !== sourceCommit + "\t" + ref)
    throw new Error(
      "Publish requires the exact commit currently on public main",
    );
}

async function resolveOnPath(binary, env, exists) {
  const pathValue = env?.PATH ?? "";

  for (const directory of pathValue.split(delimiter)) {
    if (!directory) continue;
    const candidate = join(directory, binary);

    if (await exists(candidate)) return candidate;
  }

  return null;
}

export async function resolveReleaseTools({ env = process.env, exists }) {
  const configuredOp = env?.OMNYO_OP_BIN?.trim() || null;

  const op = configuredOp ?? (await resolveOnPath("op", env, exists));

  const configuredRedact = env?.OMNYO_REDACT_STREAM_BIN?.trim() || null;

  const redact =
    configuredRedact ?? (await resolveOnPath("redact-stream", env, exists));

  return { op, redact };
}

export function redactSensitiveText(text, env = process.env) {
  let redacted = text.replace(
    /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/gu,
    "[REDACTED PRIVATE KEY]",
  );

  for (const name of REDACTED_NAMES) {
    const value = env?.[name];

    if (typeof value === "string" && value.length > 0) {
      redacted = redacted.replaceAll(value, `[REDACTED:${name}]`);
    }
  }

  return redacted;
}

export async function preflight({ root, effects, options, env = process.env }) {
  const dirty = (await effects.git(["status", "--porcelain"])).trim();

  if (dirty !== "")
    throw new Error(
      "Refusing to release from a checkout with uncommitted or untracked changes",
    );

  const origin = (await effects.git(["remote", "get-url", "origin"])).trim();

  if (origin !== PUBLIC_SOURCE_ORIGIN)
    throw new Error("A public Omnyo source checkout is required");

  const identity = await readReleaseIdentity({ root, effects });

  const sourceCommit = (await effects.git(["rev-parse", "HEAD"])).trim();
  const subject = (await effects.git(["log", "-1", "--format=%s"])).trim();

  if (!isReleaseCommitSubject(subject, identity.version))
    throw new Error(
      `HEAD is not the release commit for ${identity.version}; expected "${releaseCommitSubject(identity.version)}" but found "${subject}"`,
    );

  if (options.mode === "publish")
    await requirePublicMain(effects, sourceCommit);

  if (options.mode === "promote" || options.mode === "ready")
    return {
      ...identity,
      sourceCommit,
      overlay: "",
      hostSigningOverlay: "",
      tools: { op: "op", redact: null },
    };

  if (options.credentialOverlay === null)
    throw new Error("--credential-overlay is required");

  const [overlay, checkout] = await Promise.all([
    effects.realpath(resolve(options.credentialOverlay)),
    effects.realpath(root),
  ]);

  const assertOutsideCheckout = (candidate, label) => {
    const rel = relative(checkout, candidate);

    if (!isAbsolute(rel) && rel !== ".." && !rel.startsWith("../"))
      throw new Error(`The ${label} must be outside the checkout`);
  };

  assertOutsideCheckout(overlay, "notary credential overlay");

  const hostSigningOverlay =
    options.hostSigningOverlay === null
      ? overlay
      : await effects.realpath(resolve(options.hostSigningOverlay));

  if (options.hostSigningOverlay !== null) {
    assertOutsideCheckout(
      hostSigningOverlay,
      "host signing credential overlay",
    );
  }

  const tools = await resolveReleaseTools({ env, exists: effects.exists });

  if (tools.op === null)
    throw new Error(
      "Required release tool is missing: op (install 1Password CLI on PATH or set OMNYO_OP_BIN)",
    );

  const requiredPaths = [tools.op, overlay];

  if (hostSigningOverlay !== overlay) requiredPaths.push(hostSigningOverlay);

  if (tools.redact !== null) requiredPaths.push(tools.redact);

  for (const path of requiredPaths)
    if (!(await effects.exists(path)))
      throw new Error(`Required release input is missing: ${path}`);

  return { ...identity, sourceCommit, overlay, hostSigningOverlay, tools };
}

function exec(argv, { cwd, env = {}, timeoutMs = 5 * MINUTE, redact = false }) {
  return { kind: "exec", argv, cwd, env, timeoutMs, redact };
}

function check(describe, run) {
  return { kind: "check", describe, run };
}

const archiveName = (identity) => `omnyo-${identity.numericVersion}-arm64.zip`;

function preparedIdentity(identity, repository) {
  return {
    schema: 1,
    sourceCommit: identity.sourceCommit,
    version: identity.version,
    protocolVersion: identity.protocolVersion,
    repository,
    tag: RELEASE_TAG,
    channel: "public-beta",
    teamId: SIGNING_TEAM,
  };
}

async function artifactBytes(effects, path) {
  const [sha256, bytes] = await Promise.all([
    effects.sha256(path),
    effects.fileSize(path),
  ]);

  if (
    !/^[a-f0-9]{64}$/u.test(sha256) ||
    !Number.isSafeInteger(bytes) ||
    bytes < 1
  )
    throw new Error(`Invalid release artifact at ${path}`);

  return { sha256, bytes };
}

function sameBytes(recorded, actual) {
  return recorded?.sha256 === actual.sha256 && recorded?.bytes === actual.bytes;
}

async function readNotaryResult(effects, path, identity) {
  const outcome = JSON.parse(await effects.readText(path));

  if (
    outcome.status !== "complete" ||
    !outcome.notarization?.id ||
    outcome.stapled !== true ||
    outcome.notarization?.status !== "Accepted" ||
    outcome.sourceCommit !== identity.sourceCommit ||
    outcome.version !== identity.version ||
    outcome.protocolVersion !== identity.protocolVersion ||
    outcome.teamId !== SIGNING_TEAM
  )
    throw new Error("Notarization result is not complete and accepted");

  return outcome;
}

async function verifyPrepared(effects, outputDirectory, identity, repository) {
  const directory = await effects.realpath(outputDirectory);

  const paths = [
    RELEASE_RECEIPT,
    archiveName(identity),
    FEED_NAME,
    NOTARY_RESULT,
  ].map((name) => join(directory, name));

  const [receipt, zip, feed, notarization] = paths;

  const resolved = await Promise.all(
    paths.map((path) => effects.realpath(path)),
  );

  if (resolved.some((path, index) => path !== paths[index]))
    throw new Error(
      "Prepared release files must be direct files in the output directory",
    );

  const prepared = JSON.parse(await effects.readText(receipt));
  const binding = preparedIdentity(identity, repository);

  if (Object.entries(binding).some(([key, value]) => prepared[key] !== value))
    throw new Error(
      "Prepared release identity does not match this publication",
    );

  const [archive, manifest, notarized] = await Promise.all([
    artifactBytes(effects, zip),
    artifactBytes(effects, feed),
    readNotaryResult(effects, notarization, identity),
  ]);

  if (
    !sameBytes(prepared.archive, archive) ||
    !sameBytes(notarized.archive, archive) ||
    !sameBytes(prepared.feed, manifest)
  )
    throw new Error(
      "Prepared release artifact differs from its recorded bytes",
    );

  if (!isDeepStrictEqual(prepared.appleWait, notarized.notarization.wait))
    throw new Error("Recorded Apple wait differs from the accepted result");

  return prepared;
}

export function buildSteps({
  root,
  outputDirectory,
  identity,
  repository,
  env = process.env,
  relay = Boolean(env.PUBLIC_ASSET_UPLOAD_TOKEN?.trim()),
  pipeline = false,
}) {
  const desktop = join(root, "apps/desktop");
  const app = join(desktop, "release/mac-arm64/Omnyo.app");
  const zipName = archiveName(identity);
  const zip = join(desktop, "release", zipName);
  const preparedZip = join(outputDirectory, zipName);
  const alias = join(outputDirectory, ALIAS_ASSET_NAME);

  const runtimeManifest = join(
    outputDirectory,
    "runtime/dist/runtime-identity.json",
  );

  const feed = join(outputDirectory, FEED_NAME);
  const submittedZip = join(outputDirectory, "submitted.zip");
  const extracted = join(outputDirectory, "extracted-" + randomUUID());
  const extractedApp = join(extracted, "Omnyo.app");
  const generatedFeed = join(extracted, FEED_NAME);
  const job = join(outputDirectory, "notary-job.json");
  const result = join(outputDirectory, NOTARY_RESULT);
  const releaseArguments = ["-R", repository];

  const downloadUrl = (name) =>
    `https://github.com/${repository}/releases/download/${RELEASE_TAG}/${name}`;

  const notaryArgs = (phase) => [
    "node",
    "scripts/public-mac-notary.mjs",
    "--phase",
    phase,
    "--job",
    job,
    "--app",
    app,
    "--zip",
    submittedZip,
    "--result",
    result,
  ];

  const protectedNotary = (phase) =>
    exec(
      [
        identity.tools.op,
        "run",
        "--env-file",
        identity.overlay,
        "--",
        ...notaryArgs(phase),
      ],
      { cwd: root, timeoutMs: 35 * MINUTE, redact: true },
    );

  const checksPath = join(outputDirectory, "checks.json");

  const notaryJob = async (effects) => ({
    ...(pipeline ? { pipeline: { relay } } : {}),
    runtimeManifestSha256: await effects.sha256(runtimeManifest),
    sourceCommit: identity.sourceCommit,
    version: identity.version,
    protocolVersion: identity.protocolVersion,
    nativeRelease: { tools: {} },
  });

  const upload = (name, file, key, clobber) => ({
    ...exec(
      [
        "gh",
        "release",
        "upload",
        RELEASE_TAG,
        file,
        ...(clobber ? ["--clobber"] : []),
        ...releaseArguments,
      ],
      { cwd: root, timeoutMs: 20 * MINUTE },
    ),
    asset: { name, file, key },
  });

  const verifyDownload = (name, key) =>
    check("verify public bytes at " + downloadUrl(name), (effects, state) =>
      verifyPublicDownload({
        effects,
        url: downloadUrl(name),
        name,
        sha256: state.prepared[key].sha256,
      }),
    );

  const recheckSourceAndFeed = (label) =>
    check(label, async (effects) => {
      await Promise.all([
        requirePublicMain(effects, identity.sourceCommit),
        requireBridgePublicFeed({
          effects,
          repository,
          version: identity.version,
        }),
      ]);
    });

  return [
    {
      id: "build-runtime",
      title: "Build and sign the bundled runtime",
      phase: "prepare",
      actions: [
        exec(["pnpm", "exec", "turbo", "run", "build", "--filter=omnyo-app"], {
          cwd: root,
          env: {
            OMNYO_RUNTIME_MAC_SIGNING_TEAM: SIGNING_TEAM,
            OMNYO_DESKTOP_RELEASE_CHANNEL: "public-beta",
          },
          timeoutMs: 30 * MINUTE,
        }),
        exec(
          [
            identity.tools.op,
            "run",
            "--env-file",
            identity.hostSigningOverlay,
            "--",
            "node",
            "scripts/sign-host-artifact.mjs",
            "--descriptor",
            "packages/omnyo-app/dist/host-artifact.json",
            "--tarball",
            "packages/omnyo-app/dist/host-artifact.tgz",
            "--out",
            "packages/omnyo-app/dist/host-artifact-signature.json",
          ],
          { cwd: root, timeoutMs: 2 * MINUTE, redact: true },
        ),
        check(
          "refresh runtime identity after signing host artifact",
          (effects) => effects.refreshRuntimeIdentity({ root, identity }),
        ),
        check(
          "snapshot the verified runtime for coordinator staging",
          (effects) =>
            effects.prepareRuntime({ root, outputDirectory, identity }),
        ),
      ],
    },
    {
      id: "build-desktop",
      title: "Build and sign the public macOS app",
      phase: "prepare",
      actions: [
        check("record the build start time", (effects, state) => {
          state.buildStartedAt = effects.now();
        }),
        exec(["pnpm", "run", "desktop:build"], {
          cwd: desktop,
          env: { OMNYO_DESKTOP_RELEASE_CHANNEL: "public-beta" },
          timeoutMs: 45 * MINUTE,
        }),
        check(
          `require ${app} and ${zip} to be produced by this build`,
          async (effects, state) => {
            for (const path of [app, zip]) {
              const modified = await effects.modifiedAt(path);

              if (modified === null || modified < state.buildStartedAt)
                throw new Error(`${path} was not produced by this build`);
            }
          },
        ),
      ],
    },
    {
      id: "submit",
      title: "Snapshot the signed archive and submit it to Apple",
      phase: "prepare",
      actions: [
        check("verify signed Mac bundle permissions", (effects) =>
          effects.verifyBundlePermissions(app),
        ),
        check("freeze signed input and job", async (effects) => {
          await effects.writeText(
            job,
            JSON.stringify(await notaryJob(effects)) + "\n",
          );
          await effects.copyFile(zip, submittedZip);
        }),
        protectedNotary("submit"),
      ],
    },
    {
      id: "wait",
      title: "Wait for Apple without holding the build queue",
      phase: "prepare",
      actions: [
        check("require the original submission inputs", async (effects) => {
          const directory = await effects.realpath(outputDirectory);

          for (const name of [
            "notary-job.json",
            "submitted.zip",
            "notary-submission.json",
          ]) {
            const path = join(directory, name);

            if ((await effects.realpath(path)) !== path)
              throw new Error("Indirect notarization input");
          }

          if (
            !isDeepStrictEqual(
              JSON.parse(await effects.readText(job)),
              await notaryJob(effects),
            )
          )
            throw new Error("Notary job differs from the release");
        }),
        protectedNotary("wait"),
      ],
    },
    {
      id: "finish",
      title: "Staple the accepted app and repack the signed archive",
      phase: "prepare",
      actions: [
        check("recheck the frozen job after the wait", async (effects) => {
          if (
            !isDeepStrictEqual(
              JSON.parse(await effects.readText(job)),
              await notaryJob(effects),
            )
          )
            throw new Error("Notary job differs from the release");
        }),
        exec([...notaryArgs("finish"), "--output-zip", preparedZip], {
          cwd: root,
          timeoutMs: 40 * MINUTE,
        }),
        check("require accepted and stapled output", (effects) =>
          readNotaryResult(effects, result, identity),
        ),
      ],
    },
    {
      id: "verify",
      title: "Extract the stapled archive",
      phase: "prepare",
      actions: [
        exec(["ditto", "-x", "-k", preparedZip, extracted], {
          cwd: root,
          timeoutMs: 15 * MINUTE,
        }),
      ],
    },
    {
      id: "verify-final",
      title:
        "Verify Gatekeeper, ticket, host signature and generate the feed from the final ZIP",
      phase: "prepare",
      parallel: true,
      actions: [
        exec(
          [
            "spctl",
            "--assess",
            "--type",
            "execute",
            "--verbose=2",
            extractedApp,
          ],
          { cwd: root },
        ),
        exec(["xcrun", "stapler", "validate", extractedApp], { cwd: root }),
        check("verify extracted Mac bundle permissions", (effects) =>
          effects.verifyBundlePermissions(extractedApp),
        ),
        check(
          "verify bundled host artifact release signature inside extracted app",
          (effects) =>
            effects.verifyBundledHostArtifactSignature({
              appPath: extractedApp,
              identity,
            }),
        ),
        exec(
          [
            "corepack",
            "pnpm",
            "--dir",
            "apps/desktop",
            "desktop:public-update-feed",
            "--app",
            extractedApp,
            "--zip",
            preparedZip,
            "--output",
            generatedFeed,
            "--channel",
            "public-beta",
          ],
          { cwd: root, timeoutMs: 10 * MINUTE },
        ),
      ],
    },
    {
      id: "feed",
      title: "Seal the verified feed and release receipt",
      phase: "prepare",
      actions: [
        check("install newly generated feed", (effects) =>
          effects.rename(generatedFeed, feed),
        ),
        check(
          "save the prepared archive and record its feed and notarization",
          async (effects) => {
            const [archive, manifest, notarized, runtimeManifestSha256] =
              await Promise.all([
                artifactBytes(effects, preparedZip),
                artifactBytes(effects, feed),
                readNotaryResult(effects, result, identity),
                effects
                  .readText(job)
                  .then((raw) => JSON.parse(raw).runtimeManifestSha256),
              ]);

            if (!sameBytes(notarized.archive, archive))
              throw new Error(
                "Prepared archive differs from the notarized bytes",
              );

            await effects.writeText(
              join(outputDirectory, RELEASE_RECEIPT),
              JSON.stringify({
                ...preparedIdentity(identity, repository),
                archive,
                appleWait: notarized.notarization.wait,
                feed: manifest,
                runtimeManifestSha256,
                ...(pipeline
                  ? {
                      pipeline: {
                        relay,
                        checksSha256: await effects.sha256(checksPath),
                      },
                    }
                  : {}),
              }) + "\n",
            );
          },
        ),
      ],
    },
    {
      id: "ready",
      title: "Check publication readiness",
      phase: "ready",
      actions: [
        check(
          "verify the approved source and prepared artifacts before publication",
          async (effects, state) => {
            const [prepared] = await Promise.all([
              verifyPrepared(effects, outputDirectory, identity, repository),
              requirePublicMain(effects, identity.sourceCommit),
              requireBridgePublicFeed({
                effects,
                repository,
                version: identity.version,
              }),
            ]);

            if (Boolean(prepared.pipeline) !== pipeline)
              throw new Error(
                "Prepared receipt does not match this workflow. Use release:publish for pipeline receipts",
              );

            if (
              pipeline &&
              (prepared.pipeline.relay !== relay ||
                prepared.pipeline.checksSha256 !==
                  (await effects.sha256(checksPath)))
            )
              throw new Error("Prepared release checks or relay scope changed");

            if (relay)
              await effects.verifyRelaySnapshot({
                outputDirectory,
                identity,
                manifestSha256: prepared.runtimeManifestSha256,
              });
            state.prepared = prepared;
          },
        ),
        check(
          "reconcile the current GitHub release before any upload",
          async (effects, state) => {
            const assets = await effects.releaseAssets(repository);
            state.assets = new Map();

            state.missingRelease = assets === null;

            if (state.missingRelease) return;

            for (const asset of assets) {
              const name = asset.name;

              if (![zipName, ALIAS_ASSET_NAME, FEED_NAME].includes(name))
                continue;

              if (asset.state !== "uploaded" || state.assets.has(name))
                throw new Error("Ambiguous release asset " + name);

              const hash = /^sha256:[a-f0-9]{64}$/u.test(asset.digest ?? "")
                ? asset.digest.slice(7)
                : await effects.downloadSha256(downloadUrl(name));

              state.assets.set(name, hash);
            }
          },
        ),
        check("reject a conflicting immutable archive", (_effects, state) => {
          if (
            state.assets.has(zipName) &&
            state.assets.get(zipName) !== state.prepared.archive.sha256
          )
            throw new Error(
              "Published " + zipName + " differs from the local file",
            );
        }),
      ],
    },
    {
      id: "publish",
      title: `Publish to ${repository} release ${RELEASE_TAG}: versioned zip, then ${ALIAS_ASSET_NAME}, then feed`,
      phase: "publish",
      actions: [
        check("create a missing release", async (effects, state) => {
          if (state.missingRelease) {
            await effects.exec(
              exec(
                [
                  "gh",
                  "release",
                  "create",
                  RELEASE_TAG,
                  ...releaseArguments,
                  "--target",
                  identity.sourceCommit,
                  "--title",
                  "Omnyo for macOS",
                  "--notes",
                  "Current public Omnyo build for macOS.",
                ],
                { cwd: root },
              ),
            );
          }
        }),
        upload(zipName, preparedZip, "archive", false),
        verifyDownload(zipName, "archive"),
        recheckSourceAndFeed(
          "recheck the release source and feed before updating the stable download",
        ),
        check(
          "copy the verified archive for the stable download",
          async (effects, state) => {
            if (
              state.assets.get(ALIAS_ASSET_NAME) !==
              state.prepared.archive.sha256
            )
              await effects.copyFile(preparedZip, alias);
          },
        ),
        upload(ALIAS_ASSET_NAME, alias, "archive", true),
        verifyDownload(ALIAS_ASSET_NAME, "archive"),
        ...(relay
          ? [
              recheckSourceAndFeed(
                "confirm public main and feed before updating relay assets",
              ),
              check(
                "verify the relay inventory before upload",
                (effects, state) =>
                  effects.verifyRelaySnapshot({
                    outputDirectory,
                    identity,
                    manifestSha256: state.prepared.runtimeManifestSha256,
                  }),
              ),
              exec(
                [
                  process.execPath,
                  join(root, "scripts/upload-relay-public-assets.mjs"),
                  "--dist",
                  join(outputDirectory, "runtime/app/dist"),
                  "--relay-url",
                  (
                    env.OMNYO_RELAY_ASSET_UPLOAD_URL || "https://omnyo.link"
                  ).trim(),
                ],
                { cwd: root, redact: true, timeoutMs: 5 * MINUTE },
              ),
            ]
          : []),
        recheckSourceAndFeed(
          "recheck the release source and feed before updating the feed",
        ),
        upload(FEED_NAME, feed, "feed", true),
        verifyDownload(FEED_NAME, "feed"),
      ],
    },
  ];
}

export function selectSteps(steps, mode) {
  if (mode === "prepare")
    return steps.filter((step) => step.phase === "prepare");

  if (mode === "resume")
    return steps
      .slice(steps.findIndex((step) => step.id === "wait"))
      .filter((step) => step.phase === "prepare");

  if (mode === "ready") {
    return steps.filter((step) => step.phase === "ready");
  }

  if (mode === "promote")
    return steps.filter(
      (step) => step.phase === "ready" || step.phase === "publish",
    );

  return steps;
}

function quote(value) {
  return /^[\w@%+=:,./-]+$/u.test(value)
    ? value
    : `'${value.replaceAll("'", "'\\''")}'`;
}

export function describeAction(action) {
  if (action.kind === "check") return action.describe;

  const environment = Object.entries(action.env).map(
    ([name, value]) => `${name}=${quote(value)} `,
  );

  return `${environment.join("")}${action.argv.map(quote).join(" ")}  (cwd ${action.cwd})`;
}

export function renderPlan({ steps, outputDirectory, identity, mode }) {
  const lines = [
    `Public macOS release ${identity.version} (${identity.sourceCommit})`,
    `Mode: ${mode}`,
    `Output directory: ${outputDirectory}`,
  ];

  steps.forEach((step, index) => {
    lines.push("", `${index + 1}. ${step.title}`);

    for (const action of step.actions)
      lines.push(`   - ${describeAction(action)}`);
  });

  return lines.join("\n");
}

export function defaultOutputDirectory(
  version,
  { env = process.env, tempDir = tmpdir() } = {},
) {
  const baseDirectory = env?.OMNYO_RELEASE_OUTPUT_DIR?.trim();

  if (baseDirectory) return join(baseDirectory, version);

  return join(tempDir, "omnyo-public-mac-release", version);
}

export function withReleaseQueue(
  root,
  label,
  work,
  { build = false, releasePromotion = false } = {},
) {
  return withBuildQueue(
    {
      cwd: root,
      label,
      build,
      releasePromotion,
      priority: "release",
      preemptible: false,
      supersedeScope: null,
    },
    work,
  );
}

export async function runRelease({
  root,
  argv,
  effects,
  repository,
  env = process.env,
  expectedCommit,
  relay,
  duringWait,
  beforePromotion,
}) {
  const started = effects.now();
  const options = parseArguments(argv);

  if (options.mode === "help") {
    effects.log(USAGE);

    return { steps: [] };
  }

  const identity = await preflight({ root, effects, options, env });

  if (expectedCommit && identity.sourceCommit !== expectedCommit)
    throw new Error("Checkout differs from selected release commit");
  const destination = repository ?? RELEASES_REPOSITORY;

  if (options.mode === "publish")
    await requireBridgePublicFeed({
      effects,
      repository: destination,
      version: identity.version,
    });

  const outputDirectory = resolve(
    options.outputDirectory ??
      defaultOutputDirectory(identity.version, { env }),
  );

  const steps = selectSteps(
    buildSteps({
      root,
      outputDirectory,
      identity,
      repository: destination,
      env,
      relay,
      pipeline: Boolean(expectedCommit),
    }),
    options.mode,
  );

  if (options.mode === "plan") {
    effects.log(
      renderPlan({ steps, outputDirectory, identity, mode: options.mode }),
    );

    return { steps };
  }

  const { mode } = options;
  const state = {};

  const logPrefix = ["resume", "promote"].includes(mode)
    ? mode + "-" + randomUUID() + "-"
    : "";

  const timings = {};

  const executeStep = async (step, actions = step.actions) => {
    const start = effects.now();
    const number = steps.indexOf(step) + 1;
    effects.log("[" + number + "/" + steps.length + "] " + step.title);
    let count = 0;

    const executeAction = async (action) => {
      if (action.kind === "check") return action.run(effects, state);

      if (action.asset) {
        const { name, key, file } = action.asset;
        const expected = state.prepared[key];

        if (state.assets.get(name) === expected.sha256) return;

        if (!sameBytes(expected, await artifactBytes(effects, file)))
          throw new Error("Local asset changed before upload: " + name);
      }

      await effects.exec(action, {
        logFile: join(
          outputDirectory,
          logPrefix +
            String(number).padStart(2, "0") +
            "-" +
            step.id +
            "-" +
            ++count +
            ".log",
        ),
      });
    };

    if (step.parallel) {
      const results = await Promise.allSettled(actions.map(executeAction));

      for (const result of results)
        if (result.status === "rejected") throw result.reason;
    } else {
      for (const action of actions) await executeAction(action);
    }

    timings[step.id] = effects.now() - start;
    effects.log(step.id + " completed in " + timings[step.id] + " ms");
  };

  const queued = (batch) => {
    const build = batch[0].id === "build-runtime";

    return effects.withQueue(
      async () => {
        const [head, status] = await Promise.all([
          effects.git(["rev-parse", "HEAD"]),
          effects.git(["status", "--porcelain"]),
        ]);

        if (head.trim() !== identity.sourceCommit || status.trim())
          throw new Error("Release checkout changed during preparation");

        if (build) {
          if (expectedCommit) await requirePublicMain(effects, expectedCommit);

          if ((await effects.listDirectory(outputDirectory)).length > 0)
            throw new Error(
              "Output directory " +
                outputDirectory +
                " is not empty; choose another with --output-dir",
            );
          await effects.makeDirectory(outputDirectory);
        }

        for (const step of batch) {
          if (step.phase === "ready")
            await Promise.all([beforePromotion?.(identity), executeStep(step)]);
          else await executeStep(step);
        }
      },
      { build, releasePromotion: mode === "promote" },
    );
  };

  const waitIndex = steps.findIndex((step) => step.id === "wait");

  if (mode === "ready") {
    await Promise.all([beforePromotion?.(identity), executeStep(steps[0])]);
  } else if (waitIndex < 0) {
    await queued(steps);
  } else {
    if (waitIndex > 0) await queued(steps.slice(0, waitIndex));

    const wait = steps[waitIndex];
    const [verifyInput, waitForApple] = wait.actions;
    await verifyInput.run(effects, state);

    const results = await Promise.allSettled([
      executeStep(wait, [waitForApple]),
      duringWait?.(identity),
    ]);

    for (const result of results)
      if (result.status === "rejected") throw result.reason;
    await queued(steps.slice(waitIndex + 1));
  }

  const elapsedMs = effects.now() - started;
  effects.log(
    JSON.stringify({ mode, version: identity.version, elapsedMs, timings }),
  );

  if (mode === "ready")
    effects.log("Verified prepared release " + identity.version);
  else if (mode === "prepare" || mode === "resume")
    effects.log(
      "Prepared " +
        identity.version +
        "; nothing was uploaded to GitHub. Results are in " +
        outputDirectory,
    );
  else effects.log("Published " + identity.version + " to " + destination);

  return { steps, elapsedMs, timings, prepared: state.prepared };
}

function runProcess(
  argv,
  { cwd, env, timeoutMs, stdio, allowFailure = false, failure },
) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(argv[0], argv.slice(1), {
      cwd,
      env: { ...process.env, ...env },
      stdio,
      timeout: timeoutMs,
    });

    child.once("error", () => reject(new Error(failure)));
    child.once("close", (code) => {
      if (code !== 0 && !allowFailure) reject(new Error(failure));
      else resolvePromise({ code });
    });
  });
}

function runGit(root, args) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn("git", args, {
      cwd: root,
      stdio: ["ignore", "pipe", "inherit"],
    });

    const chunks = [];

    child.stdout.on("data", (chunk) => chunks.push(chunk));
    child.once("error", reject);
    child.once("close", (code) =>
      code === 0
        ? resolvePromise(Buffer.concat(chunks).toString("utf8"))
        : reject(new Error(`git ${args.join(" ")} failed`)),
    );
  });
}

async function verifyBundlePermissions(path) {
  const info = await lstat(path);

  if (info.isSymbolicLink()) return;
  const directory = info.isDirectory();

  if (!directory && !info.isFile())
    throw new Error(`Unexpected Mac bundle entry ${path}`);

  const required = directory || (info.mode & 0o100) !== 0 ? 0o555 : 0o444;

  if ((info.mode & required) !== required)
    throw new Error(
      `Restricted Mac bundle permissions on ${path}. Rebuild with umask 022.`,
    );

  if (directory) {
    for (const name of await readdir(path))
      await verifyBundlePermissions(join(path, name));
  }
}

async function hashFile(path) {
  const hash = createHash("sha256");

  for await (const bytes of createReadStream(path)) hash.update(bytes);

  return hash.digest("hex");
}

async function readReleaseAssets(root, repository) {
  const endpoint = "repos/" + repository + "/releases/tags/" + RELEASE_TAG;
  let response;

  try {
    response = await promisify(execFile)("gh", ["api", endpoint], {
      cwd: root,
      timeout: 30_000,
    });
  } catch (error) {
    if (/\(HTTP 404\)/u.test(error.stderr ?? "")) return null;
    throw new Error("Unable to read the GitHub release");
  }

  const release = JSON.parse(response.stdout);

  if (
    release.tag_name !== RELEASE_TAG ||
    !Array.isArray(release.assets) ||
    release.draft
  )
    throw new Error("Unexpected GitHub release metadata");

  return release.assets;
}

export function createRealEffects({ root, env = process.env }) {
  const exists = (path) =>
    stat(path).then(
      () => true,
      () => false,
    );

  return {
    log: (line) => process.stdout.write(`${line}\n`),
    git: (args) => runGit(root, args),
    realpath,
    rename,
    withQueue: (work, options) =>
      withReleaseQueue(root, "public:mac-release", work, options),
    releaseAssets: (repo) => readReleaseAssets(root, repo),
    readText: (path) => readFile(path, "utf8"),
    writeText: (path, text) =>
      writeAtomicRecord(path, text, { exclusive: true }),
    exists,
    modifiedAt: (path) =>
      stat(path).then(
        (info) => info.mtimeMs,
        () => null,
      ),
    now: () => Date.now(),
    listDirectory: (path) =>
      readdir(path).catch((error) => {
        if (error.code === "ENOENT") return [];
        throw error;
      }),
    makeDirectory: (path) => mkdir(path, { recursive: true, mode: 0o700 }),
    copyFile: async (from, to) => {
      const temporary = to + "." + randomUUID();
      await copyFile(
        from,
        temporary,
        constants.COPYFILE_FICLONE | constants.COPYFILE_EXCL,
      );
      await rename(temporary, to);
    },
    prepareRuntime: preparePublicRuntime,
    refreshRuntimeIdentity: refreshPublicRuntimeIdentity,
    verifyBundlePermissions,
    verifyBundledHostArtifactSignature,
    verifyRelaySnapshot,
    fileSize: async (path) => (await stat(path)).size,
    sha256: hashFile,
    downloadText: async (url) => {
      const response = await fetch(url, {
        redirect: "follow",
        signal: AbortSignal.timeout(30_000),
      });

      if (response.status === 404) return null;

      if (!response.ok)
        throw Object.assign(
          new Error("Download failed with " + response.status),
          { status: response.status },
        );

      return response.text();
    },
    downloadSha256: async (
      url,
      { allowMissing = false, signal = AbortSignal.timeout(90_000) } = {},
    ) => {
      const response = await fetch(url, { redirect: "follow", signal });

      if (allowMissing && response.status === 404) return null;

      if (!response.ok || response.body === null)
        throw Object.assign(
          new Error("Download failed with " + response.status),
          { status: response.status },
        );

      const hash = createHash("sha256");

      for await (const bytes of response.body) hash.update(bytes);

      return hash.digest("hex");
    },
    exec: async (action, { logFile, allowFailure = false } = {}) => {
      const failure = `${action.argv[0]} ${action.argv[1] ?? ""} failed${logFile === undefined ? "" : `; see ${logFile}`}`;

      const sink =
        logFile === undefined ? "ignore" : await open(logFile, "wx", 0o600);

      try {
        if (!action.redact)
          return await runProcess(action.argv, {
            cwd: action.cwd,
            env: action.env,
            timeoutMs: action.timeoutMs,
            stdio: [
              "ignore",
              sink === "ignore" ? sink : sink.fd,
              sink === "ignore" ? sink : sink.fd,
            ],
            allowFailure,
            failure,
          });

        const { redact: redactor } = await resolveReleaseTools({ env, exists });

        if (redactor === null) {
          const chunks = [];

          const child = spawn(action.argv[0], action.argv.slice(1), {
            cwd: action.cwd,
            env: { ...process.env, ...action.env },
            stdio: ["ignore", "pipe", "pipe"],
            timeout: action.timeoutMs,
          });

          child.stdout.on("data", (chunk) => chunks.push(chunk));
          child.stderr.on("data", (chunk) => chunks.push(chunk));

          const outcome = await new Promise((resolvePromise, reject) => {
            child.once("error", () => reject(new Error(failure)));
            child.once("close", (code) => {
              resolvePromise({ code });
            });
          });

          const redacted = redactSensitiveText(
            Buffer.concat(chunks).toString("utf8"),
            { ...process.env, ...env, ...action.env },
          );

          if (sink !== "ignore") await sink.writeFile(redacted, "utf8");

          if (outcome.code !== 0 && !allowFailure) throw new Error(failure);

          return outcome;
        }

        const filter = spawn(redactor, REDACTED_NAMES, {
          stdio: ["pipe", sink.fd, sink.fd],
        });

        const filtered = new Promise((resolvePromise) => {
          filter.once("error", () => resolvePromise(null));
          filter.once("close", resolvePromise);
        });

        let outcome;
        let runError = null;

        try {
          outcome = await runProcess(action.argv, {
            cwd: action.cwd,
            env: action.env,
            timeoutMs: action.timeoutMs,
            stdio: ["ignore", filter.stdin, filter.stdin],
            allowFailure,
            failure,
          });
        } catch (error) {
          runError = error;
        } finally {
          filter.stdin.end();
        }

        const filterCode = await filtered;

        if (filterCode !== 0)
          throw new Error(
            `Credential-output redactor failed; see ${logFile}`,
            runError ? { cause: runError } : undefined,
          );

        if (runError !== null) throw runError;

        return outcome;
      } finally {
        if (sink !== "ignore") await sink.close();
      }
    },
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

  try {
    const argv = process.argv.slice(2);

    if (["publish", "prepare", "promote"].includes(parseArguments(argv).mode)) {
      throw new Error(
        "Use pnpm release:prepare, release:ready and release:publish with the planned channels. See apps/desktop/README.md#preparing-a-public-mac-release.",
      );
    }

    await runRelease({
      root,
      argv,
      effects: createRealEffects({ root }),
    });
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  }
}
