import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import {
  link,
  lstat,
  mkdtemp,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { isDeepStrictEqual, promisify } from "node:util";

import { PUBLIC_MAC_TEAM_ID as teamId } from "../packages/config/src/public-mac-release.mjs";
import { syncPath, writeAtomicRecord } from "./lib/release-record.mjs";

const execute = promisify(execFile);

const args = process.argv.slice(2);

const env = Object.fromEntries(
  ["HOME", "PATH", "USER", "LOGNAME", "TMPDIR"].flatMap((name) =>
    process.env[name] === undefined ? [] : [[name, process.env[name]]],
  ),
);

const minute = 60 * 1000;

let stage = "validate-arguments";

const argument = (name) => {
  const index = args.indexOf(name);

  if (index < 0 || !args[index + 1]) throw new Error("notary-argument-missing");

  return args[index + 1];
};

const json = (value) => JSON.stringify(value, null, 2) + "\n";

async function archiveIdentity(path) {
  const hash = createHash("sha256");
  let bytes = 0;

  for await (const chunk of createReadStream(path)) {
    hash.update(chunk);
    bytes += chunk.length;
  }

  return { sha256: hash.digest("hex"), bytes };
}

async function readJson(path) {
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return undefined;
    throw error;
  }
}

const writeAtomicJson = (path, data, options) =>
  writeAtomicRecord(path, json(data), options);

async function verifySignature(codesign, app) {
  stage = "verify-signature-and-team";

  const [, identity] = await Promise.all([
    execute(codesign, ["--verify", "--deep", "--strict", app], {
      env,
      timeout: minute,
    }),
    execute(codesign, ["-dv", "--verbose=4", app], {
      env,
      timeout: 30000,
    }),
  ]);

  if (!identity.stderr.split(/\r?\n/u).includes(`TeamIdentifier=${teamId}`))
    throw new Error("notary-signing-team-differs");
}

async function withNotaryKey(action) {
  stage = "validate-credentials";

  const { ASC_KEY_ID, ASC_ISSUER_ID, ASC_PRIVATE_KEY_BASE64 } = process.env;

  if (!ASC_KEY_ID || !ASC_ISSUER_ID || !ASC_PRIVATE_KEY_BASE64)
    throw new Error("notary-credentials-unavailable");

  stage = "prepare-notary-key";
  const scratch = await mkdtemp(join(tmpdir(), "omnyo-public-notary-"));
  const key = join(scratch, "key.p8");

  try {
    await writeFile(key, Buffer.from(ASC_PRIVATE_KEY_BASE64, "base64"), {
      flag: "wx",
      mode: 0o600,
    });

    return await action([
      "--key",
      key,
      "--key-id",
      ASC_KEY_ID,
      "--issuer",
      ASC_ISSUER_ID,
      "--output-format",
      "json",
    ]);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

async function notaryCommand(xcrun, command, credentialArgs, timeout) {
  const result = await execute(
    xcrun,
    ["notarytool", ...command, ...credentialArgs],
    { env, timeout, maxBuffer: 1024 ** 2 },
  );

  return JSON.parse(result.stdout);
}

async function stapleAndRepack({ xcrun, spctl, ditto }, app, output, mode) {
  stage = "staple-ticket";
  await execute(xcrun, ["stapler", "staple", app], {
    env,
    timeout: 2 * minute,
  });

  if (mode !== "phased") {
    stage = "validate-ticket";
    await execute(xcrun, ["stapler", "validate", app], {
      env,
      timeout: minute,
    });
    stage = "assess-gatekeeper";
    await execute(
      spctl,
      ["--assess", "--type", "execute", "--verbose=2", app],
      {
        env,
        timeout: minute,
      },
    );
  }

  stage = "repack-archive";
  await execute(
    ditto,
    [
      "-c",
      "-k",
      "--sequesterRsrc",
      "--keepParent",
      ...(mode === "phased" ? ["--zlibCompressionLevel", "1"] : []),
      app,
      output,
    ],
    { env, timeout: 15 * minute },
  );
}

function receipt(identity, notarization, archive, stapled = true) {
  return {
    schema: 1,
    status: "complete",
    ...identity,
    notarization,
    stapled,
    archive,
  };
}

function submissionId(id) {
  return (
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- Apple returns external JSON, and a submission ID must be a UUID string.
    typeof id === "string" &&
    /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/iu.test(id)
  );
}

async function finishNotarization({
  tools,
  app,
  archive,
  output,
  resultPath,
  identity,
  sealPath,
  submission,
}) {
  const notarization = {
    id: submission.id,
    status: "Accepted",
    ...(submission.wait ? { wait: submission.wait } : {}),
  };

  stage = "validate-notarization-output";
  const result = await readJson(resultPath);

  const outputInfo = await lstat(output).catch((error) => {
    if (error.code === "ENOENT") return undefined;
    throw error;
  });

  if (outputInfo) {
    if (!outputInfo.isFile()) throw new Error("notary-output-is-not-a-file");
    const actual = await archiveIdentity(output);
    const expectedResult = receipt(identity, notarization, actual);

    if (
      !isDeepStrictEqual(await readJson(sealPath), expectedResult) ||
      (result !== undefined && !isDeepStrictEqual(result, expectedResult))
    )
      throw new Error("notary-output-mismatch");

    if (result === undefined) {
      stage = "write-result";
      await writeAtomicJson(resultPath, expectedResult, { exclusive: true });
    }

    return;
  }

  if (result !== undefined) throw new Error("notary-output-missing");

  stage = "extract-submitted-app";
  const scratch = await mkdtemp(join(dirname(output), ".omnyo-notary-"));

  try {
    const extracted = join(scratch, "extracted");
    const extractedApp = join(extracted, basename(app));
    const replacement = join(scratch, "stapled.zip");

    await execute(tools.ditto, ["-x", "-k", archive, extracted], {
      env,
      timeout: 15 * minute,
    });

    if (!(await lstat(extractedApp)).isDirectory())
      throw new Error("notary-archive-app-is-not-a-directory");

    await verifySignature(tools.codesign, extractedApp);
    await stapleAndRepack(tools, extractedApp, replacement, "phased");

    stage = "seal-notarization-output";
    await syncPath(replacement);

    const sealed = receipt(
      identity,
      notarization,
      await archiveIdentity(replacement),
    );

    await writeAtomicJson(sealPath, sealed);

    await link(replacement, output);
    await syncPath(dirname(output));

    stage = "write-result";
    await writeAtomicJson(resultPath, sealed, {
      exclusive: true,
    });
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

async function runPhase({
  phase,
  tools,
  app,
  archive,
  resultPath,
  identity,
  output,
}) {
  const checkpointPath = join(dirname(resultPath), "notary-submission.json");
  const sealPath = join(dirname(resultPath), "notary-output.json");

  const paths = [
    checkpointPath,
    sealPath,
    archive,
    resultPath,
    ...(output ? [output] : []),
  ];

  if (new Set(paths).size !== paths.length)
    throw new Error("notary-path-conflict");

  stage = "validate-notarization-checkpoint";
  const original = await archiveIdentity(archive);
  const binding = { schema: 1, ...identity, archive: original };
  const existing = await readJson(checkpointPath);

  if (existing !== undefined) {
    if (
      !Object.entries(binding).every(([key, value]) =>
        isDeepStrictEqual(existing?.[key], value),
      )
    )
      throw new Error("notary-checkpoint-inputs-differ");

    if (existing.state === "submitting") {
      stage = "notarization-submission-uncertain";
      throw new Error("notary-submission-may-already-exist");
    }

    if (
      !["submitted", "accepted"].includes(existing.state) ||
      !submissionId(existing.id)
    )
      throw new Error("notary-checkpoint-state-invalid");

    if (
      phase === "submit" ||
      (phase === "wait" && existing.state === "accepted")
    )
      return;
  }

  if (phase === "submit") {
    await verifySignature(tools.codesign, app);
    await withNotaryKey(async (credentialArgs) => {
      stage = "record-notarization-intent";

      await writeAtomicJson(
        checkpointPath,
        { ...binding, state: "submitting" },
        {
          exclusive: true,
        },
      );

      stage = "notarization-submission-uncertain";

      const submitted = await notaryCommand(
        tools.xcrun,
        ["submit", archive, "--no-wait"],
        credentialArgs,
        15 * minute,
      );

      if (!submissionId(submitted.id))
        throw new Error("notary-submission-id-invalid");

      await writeAtomicJson(checkpointPath, {
        ...binding,
        state: "submitted",
        id: submitted.id,
      });
    });

    return;
  }

  if (!existing) throw new Error("notary-submission-checkpoint-missing");

  if (phase === "wait") {
    await withNotaryKey(async (credentialArgs) => {
      stage = "wait-for-notarization";

      const startedAtMs = Date.now();

      const accepted = await notaryCommand(
        tools.xcrun,
        ["wait", existing.id, "--timeout", "30m"],
        credentialArgs,
        31 * minute,
      );

      const endedAtMs = Date.now();
      stage = "validate-notarization-result";

      if (accepted.id !== existing.id || accepted.status !== "Accepted")
        throw new Error("notary-not-accepted");

      await writeAtomicJson(checkpointPath, {
        ...existing,
        state: "accepted",
        wait: { startedAtMs, endedAtMs },
      });
    });

    return;
  }

  if (existing.state !== "accepted")
    throw new Error("notary-submission-not-yet-accepted");

  await finishNotarization({
    tools,
    app,
    archive,
    output,
    resultPath,
    identity,
    sealPath,
    submission: existing,
  });
}

async function main() {
  const check = args.includes("--check");
  const signatureOnly = args.includes("--signature-only");
  const phase = args.includes("--phase") ? argument("--phase") : undefined;
  const hasOutput = args.includes("--output-zip");

  if (
    (check && signatureOnly) ||
    (phase &&
      (check ||
        signatureOnly ||
        !["submit", "wait", "finish"].includes(phase))) ||
    hasOutput !== (phase === "finish")
  )
    throw new Error("notary-mode-conflict");

  const app = check ? null : resolve(argument("--app"));
  const archive = check ? null : resolve(argument("--zip"));
  const output = hasOutput ? resolve(argument("--output-zip")) : undefined;
  const resultPath = resolve(argument("--result"));
  const job = JSON.parse(await readFile(argument("--job"), "utf8"));

  const {
    codesign = "/usr/bin/codesign",
    xcrun = "/usr/bin/xcrun",
    ditto = "/usr/bin/ditto",
    spctl = "/usr/sbin/spctl",
  } = job.nativeRelease?.tools ?? {};

  const tools = { codesign, xcrun, ditto, spctl };

  const identity = {
    sourceCommit: job.sourceCommit,
    version: job.version,
    protocolVersion: job.protocolVersion,
    teamId,
  };

  if (phase) {
    if (
      !identity.sourceCommit ||
      !identity.version ||
      !Number.isSafeInteger(identity.protocolVersion) ||
      !basename(app).endsWith(".app")
    )
      throw new Error("notary-job-identity-invalid");

    await runPhase({
      phase,
      tools,
      app,
      archive,
      resultPath,
      identity,
      output,
    });

    return;
  }

  if (!check) await verifySignature(codesign, app);

  if (signatureOnly) {
    stage = "write-result";
    const original = await archiveIdentity(archive);

    const result = receipt(
      identity,
      {
        status: "NotRequired",
        reason: "private-feed-installs-are-not-quarantined",
      },
      original,
      false,
    );

    await writeFile(resultPath, json(result), { flag: "wx", mode: 0o600 });

    return;
  }

  await withNotaryKey(async (credentialArgs) => {
    if (check) {
      stage = "verify-signing-and-notary";

      const [identities] = await Promise.all([
        execute(
          "/usr/bin/security",
          ["find-identity", "-v", "-p", "codesigning"],
          { env, timeout: 30000 },
        ),
        notaryCommand(xcrun, ["history"], credentialArgs, minute),
      ]);

      if (!identities.stdout.includes(teamId))
        throw new Error("notary-signing-team-unavailable");

      await writeFile(
        resultPath,
        JSON.stringify({
          schema: 1,
          status: "ready",
          teamId,
          notaryAvailable: true,
        }) + "\n",
        { mode: 0o600 },
      );

      return;
    }

    stage = "submit-notarization";

    const submitted = await notaryCommand(
      xcrun,
      ["submit", archive, "--wait", "--timeout", "30m"],
      credentialArgs,
      31 * minute,
    );

    stage = "validate-notarization-result";

    if (
      submitted.status !== "Accepted" ||
      // oxlint-disable-next-line anti-slop/no-runtime-typeof -- Preserve the legacy receipt's submission ID validation.
      typeof submitted.id !== "string"
    )
      throw new Error("notary-not-accepted");

    const scratch = await mkdtemp(join(tmpdir(), "omnyo-public-notary-"));
    const replacement = join(scratch, "stapled.zip");
    let staged = null;

    try {
      await stapleAndRepack(tools, app, replacement, "standalone");
      staged = archive + ".stapled";
      stage = "stage-archive";
      await execute("/bin/cp", ["-pc", replacement, staged], {
        env,
        timeout: 2 * minute,
      });
      stage = "promote-archive";
      await rename(staged, archive);
      staged = null;
      stage = "write-result";

      const result = receipt(
        identity,
        { id: submitted.id, status: submitted.status },
        await archiveIdentity(archive),
      );

      await writeFile(resultPath, json(result), { flag: "wx", mode: 0o600 });
    } finally {
      if (staged !== null) await rm(staged, { force: true });
      await rm(scratch, { recursive: true, force: true });
    }
  });
}

try {
  await main();
} catch {
  process.stderr.write(
    `Mac notarization failed. No feed was published.\nNotarization stage: ${stage}\n`,
  );
  process.exitCode = 1;
}
