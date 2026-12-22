import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  lstat,
  mkdir,
  readFile,
  readdir,
  realpath,
  rename,
  rmdir,
  unlink,
  writeFile,
} from "node:fs/promises";
import { dirname, isAbsolute, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { parseArgs, promisify } from "node:util";
import {
  digest,
  gitAt,
  origin,
  privateDirectory,
  readJson,
  repo,
  reviewedPlan,
  sha,
  writeJson,
} from "./lib/release-review.mjs";
import { checkGithub, github } from "./lib/release-codeql.mjs";
import { afterMerge } from "./prepared-release.mjs";
import {
  prepareChannels,
  verifyChannels,
} from "./lib/release-candidate-channels.mjs";

const hash = /^[a-f0-9]{64}$/u;

const execFileAsync = promisify(execFile);

async function readProcessStart(pid) {
  if (!Number.isSafeInteger(pid) || pid < 1) return null;

  try {
    const { stdout } = await execFileAsync(
      "/bin/ps",
      ["-p", String(pid), "-o", "lstart="],
      {
        env: { ...process.env, LC_ALL: "C" },
        encoding: "utf8",
        timeout: 5_000,
      },
    );

    const trimmed = stdout.trim();

    return trimmed.length > 0 ? trimmed : null;
  } catch {
    return null;
  }
}

const producerAlive = async (pid, expectedProcessStart = null) => {
  if (!Number.isSafeInteger(pid) || pid < 1)
    throw new Error("Missing candidate owner");

  try {
    process.kill(pid, 0);
  } catch (error) {
    if (error.code === "ESRCH") return false;
    throw error;
  }

  if (
    typeof expectedProcessStart === "string" &&
    expectedProcessStart.length > 0
  ) {
    const observed = await readProcessStart(pid);

    if (observed !== null && observed !== expectedProcessStart) {
      return false;
    }
  }

  return true;
};

async function transaction(out, fn) {
  const path = join(out, "writer.lock");
  const owner = process.pid + "-" + randomUUID();
  const temp = join(out, owner);
  await mkdir(temp, { mode: 0o700 });
  await writeFile(join(temp, owner), "", { mode: 0o600 });

  try {
    for (let n = 0; ; n++) {
      try {
        await rename(temp, path);
        break;
      } catch (error) {
        if (!["ENOTEMPTY", "EEXIST"].includes(error.code) || n > 100)
          throw error;

        try {
          const [name] = await readdir(path);

          if (
            name &&
            /^[1-9]\d*-[0-9a-f-]{36}$/u.test(name) &&
            !(await producerAlive(Number(name.split("-")[0])))
          ) {
            await unlink(join(path, name));
            await rmdir(path);
          }
        } catch (e) {
          if (!["ENOENT", "ENOTEMPTY"].includes(e.code)) throw e;
        }

        await delay(25);
      }
    }
  } catch (error) {
    await unlink(join(temp, owner));
    await rmdir(temp);
    throw error;
  }

  try {
    return await fn();
  } finally {
    await unlink(join(path, owner));

    await rmdir(path).catch((error) => {
      if (error.code !== "ENOTEMPTY") throw error;
    });
  }
}

async function current(out) {
  const path = join(out, "current.json");

  try {
    await lstat(path);
  } catch (e) {
    if (e.code === "ENOENT") return null;
    throw e;
  }

  const entry = await readJson(path);

  if (
    !hash.test(entry.key) ||
    !sha.test(entry.commit) ||
    !/^candidate-[a-f0-9-]{36}$/u.test(entry.id)
  )
    throw new Error("Invalid candidate pointer");
  const dir = join(out, entry.id);
  await privateDirectory(dir);
  const input = await readJson(join(dir, "inputs.json"));

  if (
    digest(input) !== entry.inputHash ||
    digest(input.identity) !== entry.key ||
    input.identity.commit !== entry.commit ||
    entry.version !== input.identity.plan.version ||
    digest(entry.destinations) !== digest(input.inputs.destinations) ||
    !["preparing", "awaiting-checks", "ready", "blocked", "stale"].includes(
      entry.phase,
    ) ||
    (entry.phase === "ready" &&
      (!entry.prepared || !hash.test(entry.generation)))
  )
    throw new Error("Candidate input record changed");

  return entry;
}

async function observe(commit, inputs, record) {
  const cwd = inputs.checkout;
  const git = gitAt(cwd);

  if (
    !isAbsolute(cwd) ||
    (await realpath(cwd)) !== cwd ||
    (await git("remote", "get-url", "origin")) !== origin ||
    (await git("rev-parse", "--absolute-git-dir")) ===
      (await git("rev-parse", "--path-format=absolute", "--git-common-dir"))
  )
    throw new Error("Use a direct public linked candidate checkout");

  if (record && (await git("rev-parse", "HEAD")) === record.head) {
    await afterMerge(
      {
        git: (args) => git(...args),
        now: Date.now,
        sleep: delay,
        pr: (number) =>
          github(cwd, [
            "pr",
            "view",
            String(number),
            "--repo",
            repo,
            "--json",
            "state,baseRefName,headRefOid,isCrossRepository,mergeCommit",
          ]),
      },
      record.number,
      record.head,
    );
  }

  const [head, tree, status, main] = await Promise.all([
    git("rev-parse", "HEAD"),
    git("rev-parse", "HEAD^{tree}"),
    git("status", "--porcelain"),
    git("ls-remote", "--exit-code", "origin", "refs/heads/main"),
  ]);

  if (head !== commit || status || main !== commit + "\trefs/heads/main")
    throw new Error("Stale checkout or main");

  const plan = await reviewedPlan(
    cwd,
    commit,
    inputs.platforms,
    inputs.independent ? inputs.destinations : undefined,
  );

  return { tree, plan };
}

const production = {
  observe,
  prepare: prepareChannels,
  verify: verifyChannels,
  checks: (commit, inputs) => checkGithub(inputs.checkout, commit),
  now: Date.now,
};

const inputPaths = [
  "checkout",
  "iosJob",
  "companionsDir",
  "windowsReceipt",
  "linuxReceipt",
  "androidReceipt",
  "credentialOverlay",
  "hostSigningOverlay",
  "relayManifest",
];

async function identityFor(e, commit, inputs, record) {
  if (
    !sha.test(commit) ||
    (inputs.independent !== undefined &&
      typeof inputs.independent !== "boolean") ||
    !Array.isArray(inputs.destinations) ||
    !inputs.destinations.length ||
    Object.keys(inputs).some(
      (k) =>
        !inputPaths.includes(k) &&
        ![
          "version",
          "destinations",
          "platforms",
          "independent",
          "receiptSha256",
          "companionJob",
          "waitForCompanions",
          "relayBaseline",
        ].includes(k),
    ) ||
    inputPaths.some((k) => inputs[k] !== undefined && !isAbsolute(inputs[k]))
  )
    throw new Error(
      "Expected exact commit, destinations and direct input paths only",
    );

  if (
    inputs.receiptSha256 !== undefined &&
    (!inputs.receiptSha256 ||
      Object.entries(inputs.receiptSha256).some(
        ([tag, value]) =>
          !["android", "linux", "windows"].includes(tag) || !hash.test(value),
      ))
  )
    throw new Error("Invalid receipt pins");
  const { tree, plan } = await e.observe(commit, inputs, record);

  const destinations = plan.channels
    .filter((c) => c.status === "required")
    .map((c) => c.id)
    .sort();

  if (
    !sha.test(tree) ||
    inputs.version !== plan.version ||
    digest([...inputs.destinations].sort()) !== digest(destinations) ||
    (record &&
      (record.tree !== tree ||
        record.commit !== commit ||
        digest(record.plan) !== digest(plan)))
  )
    throw new Error("Reviewed version, tree or release channels changed");

  const tags = ["windows", "linux", "android"].filter((tag) =>
    destinations.includes("public-" + tag),
  );

  if (
    inputs.waitForCompanions !== undefined &&
    typeof inputs.waitForCompanions !== "boolean"
  )
    throw new Error("Invalid companion wait option");

  if (inputs.waitForCompanions) {
    if (
      !tags.length ||
      !destinations.includes("public-mac") ||
      !inputs.companionsDir ||
      !/^[-a-zA-Z0-9._]{1,128}$/u.test(inputs.companionJob ?? "")
    )
      throw new Error("Expected approved desktop companion job");
    await privateDirectory(inputs.companionsDir);
  }

  for (const tag of tags)
    if (
      !inputs.companionsDir ||
      !inputs[tag + "Receipt"] ||
      dirname(inputs[tag + "Receipt"]) !== inputs.companionsDir ||
      (!inputs.waitForCompanions && !hash.test(inputs.receiptSha256?.[tag]))
    )
      throw new Error("Missing trusted " + tag + " receipt and digest");
  let job;

  if (destinations.includes("internal-testflight-ios")) {
    if (!inputs.iosJob) throw new Error("Missing protected iOS job");
    const { id, iosBuild, sourceCommit } = await readJson(inputs.iosJob);

    if (sourceCommit !== commit || !id || !Number.isSafeInteger(iosBuild))
      throw new Error("Stale iOS job");
    job = { id, iosBuild };
  }

  const assets = plan.channels.find(
    (c) => c.id === "omnyo-relay" && c.route === "upload-public-assets",
  );

  if (
    assets &&
    (!inputs.relayManifest || inputs.relayBaseline !== assets.baseline)
  )
    throw new Error("Missing matching live relay manifest and baseline");

  const relay = assets
    ? digest(await readJson(inputs.relayManifest))
    : undefined;

  const androidCert = tags.includes("android")
    ? process.env.OMNYO_ANDROID_CERT_SHA256
    : undefined;

  return {
    schema: 1,
    repo,
    commit,
    tree,
    plan,
    job,
    relay,
    androidCert,
    companionJob: inputs.waitForCompanions ? inputs.companionJob : undefined,
    receiptSha256: inputs.receiptSha256,
    credentialOverlay: inputs.credentialOverlay,
    hostSigningOverlay: inputs.hostSigningOverlay,
  };
}

function unavailable(phase, reason, commit) {
  return { phase, commit, reason, reusable: false };
}

async function verifyGeneration(dir, entry, proof) {
  const generation = digest({ key: entry.key, proof });

  if (entry.generation) {
    const sealed = await readJson(join(dir, "generation.json"));

    if (
      sealed.generation !== generation ||
      sealed.key !== entry.key ||
      entry.generation !== generation ||
      digest(sealed.proof) !== digest(proof)
    )
      throw new Error("Candidate generation differs from verified bytes");
  }

  return generation;
}

const VALID_NOTARY_STATES = new Set([
  "submitting",
  "submitted",
  "accepted",
  "rejected",
  "invalid",
]);

async function readNotarySnapshot(candidateDir) {
  const path = join(candidateDir, "mac", "notary-submission.json");

  try {
    const info = await lstat(path);

    if (!info.isFile() || (await realpath(path)) !== path) {
      return { notaryState: "unreadable", notaryId: null };
    }

    const data = JSON.parse(await readFile(path, "utf8"));

    if (
      !data ||
      typeof data !== "object" ||
      Array.isArray(data) ||
      typeof data.state !== "string" ||
      !VALID_NOTARY_STATES.has(data.state)
    ) {
      return { notaryState: "unreadable", notaryId: null };
    }

    const id = data.id ?? data.submissionId ?? null;

    if (id !== null && (typeof id !== "string" || !id.trim())) {
      return { notaryState: "unreadable", notaryId: null };
    }

    return { notaryState: data.state, notaryId: id };
  } catch (error) {
    if (error?.code === "ENOENT") {
      return null;
    }

    return { notaryState: "unreadable", notaryId: null };
  }
}

async function readGenerationMatches(candidateDir, previous) {
  if (
    previous.phase !== "ready" ||
    !/^[a-f0-9]{64}$/u.test(previous.generation ?? "") ||
    !/^[a-f0-9]{64}$/u.test(previous.key ?? "")
  ) {
    return { valid: false, hostedProofs: [] };
  }

  try {
    const path = join(candidateDir, "generation.json");
    const info = await lstat(path);

    if (!info.isFile() || (await realpath(path)) !== path) {
      return { valid: false, hostedProofs: [] };
    }

    const sealed = JSON.parse(await readFile(path, "utf8"));

    if (
      !sealed ||
      typeof sealed !== "object" ||
      Array.isArray(sealed) ||
      !sealed.proof ||
      typeof sealed.proof !== "object" ||
      Array.isArray(sealed.proof) ||
      sealed.generation !== previous.generation ||
      sealed.key !== previous.key ||
      digest({ key: sealed.key, proof: sealed.proof }) !== sealed.generation
    ) {
      return { valid: false, hostedProofs: [] };
    }

    if (
      Array.isArray(previous.destinations) &&
      previous.destinations.includes("public-mac")
    ) {
      const mac = sealed.proof.mac;

      if (
        !mac ||
        typeof mac !== "object" ||
        Array.isArray(mac) ||
        !mac.archive ||
        !mac.feed
      ) {
        return { valid: false, hostedProofs: [] };
      }
    }

    const hostedProofs = [];

    if (Array.isArray(sealed.proof.hosted)) {
      for (const entry of sealed.proof.hosted) {
        if (!entry || typeof entry !== "object" || !entry.id) continue;
        let stage = null;

        try {
          const rec = await readJson(join(candidateDir, `${entry.id}.json`));

          if (
            rec &&
            typeof rec.stage === "string" &&
            rec.commit === entry.commit &&
            rec.digest === entry.digest
          ) {
            stage = rec.stage;
          }
        } catch {}

        hostedProofs.push({ ...entry, ...(stage ? { stage } : {}) });
      }
    }

    return { valid: true, hostedProofs };
  } catch {
    return { valid: false, hostedProofs: [] };
  }
}

export async function candidate(mode, options, e = production, record) {
  const { out } = options;
  const refresh = mode === "refresh";
  const inspectOnly = Boolean(options["inspect-only"]);

  if (!refresh && mode !== "status")
    throw new Error("Only refresh and status are supported");

  if (inspectOnly && refresh)
    throw new Error("--inspect-only is only supported with status");

  if (
    refresh &&
    (!options["approve-prepare"] ||
      !options.inputs ||
      !sha.test(options.commit))
  )
    throw new Error(
      "Refresh requires --approve-prepare, --inputs and full --commit",
    );

  try {
    await privateDirectory(out, refresh);
  } catch (error) {
    if (!refresh && error.code === "ENOENT")
      return {
        ...unavailable("absent", "No candidate"),
        ...(inspectOnly ? { inspectOnly: true } : {}),
      };
    throw error;
  }

  const previous = await current(out);

  if (!refresh && !previous)
    return {
      ...unavailable("absent", "No candidate"),
      ...(inspectOnly ? { inspectOnly: true } : {}),
    };
  const commit = options.commit ?? previous.commit;

  if (inspectOnly) {
    const candidateDir = join(out, previous.id);

    const producerActive = Boolean(
      previous.owner &&
      (await producerAlive(previous.pid, previous.processStart ?? null)),
    );

    const notary = await readNotarySnapshot(candidateDir);
    const generationCheck = await readGenerationMatches(candidateDir, previous);

    if (commit !== previous.commit) {
      return {
        ...previous,
        phase: "stale",
        requestedCommit: commit,
        reason: "Different requested commit",
        reusable: false,
        inspectOnly: true,
        producerActive,
        hostedProofs: [],
        ...(notary ?? {}),
      };
    }

    return {
      ...previous,
      directory: candidateDir,
      reusable: previous.phase === "ready" && generationCheck.valid,
      inspectOnly: true,
      producerActive,
      hostedProofs: generationCheck.hostedProofs,
      ...(notary ?? {}),
    };
  }

  if (!refresh && commit !== previous.commit)
    return unavailable("stale", "Different requested commit", commit);

  const inputs = options.inputs
    ? await readJson(options.inputs)
    : (await readJson(join(out, previous.id, "inputs.json"))).inputs;

  let identity;

  try {
    identity = await identityFor(e, commit, inputs, record);
  } catch (error) {
    return unavailable(
      refresh ? "blocked" : "stale",
      safeMessage(error),
      commit,
    );
  }

  const key = digest(identity);
  const owner = randomUUID();

  const entry = await transaction(out, async () => {
    const live = await current(out);

    if (live?.key !== key && (!refresh || live?.id !== previous?.id))
      return unavailable(
        "stale",
        "Inputs or active generation changed",
        commit,
      );
    let next;

    if (live?.key === key) {
      if (
        live.owner &&
        (await producerAlive(live.pid, live.processStart ?? null))
      )
        return unavailable(
          live.phase,
          "Joined active producer " + live.pid,
          commit,
        );
      const stored = await readJson(join(out, live.id, "inputs.json"));

      if (digest(stored.inputs) !== digest(inputs))
        return unavailable(
          "blocked",
          "Resume with the original trusted paths",
          commit,
        );

      if (!refresh && !live.prepared)
        return unavailable(
          "blocked",
          "Preparation interrupted, resume with approved refresh",
          commit,
        );
      next = { ...live };
    } else {
      const id = "candidate-" + randomUUID();
      const dir = join(out, id);
      await mkdir(dir, { mode: 0o700 });
      const input = { identity, inputs };
      await writeJson(join(dir, "inputs.json"), input, true);
      next = {
        id,
        key,
        commit,
        inputHash: digest(input),
        version: inputs.version,
        destinations: inputs.destinations,
        startedAt: e.now(),
      };
    }

    const active = {
      ...next,
      owner,
      pid: process.pid,
      processStart: await readProcessStart(process.pid),
      phase: next.prepared ? "awaiting-checks" : "preparing",
      reason: undefined,
    };

    await writeJson(join(out, "current.json"), active);

    return active;
  });

  if (!entry.owner) return entry;
  const dir = join(out, entry.id);
  const context = { inputs, commit, plan: identity.plan, dir };

  const transition = async (phase, changes = {}) =>
    transaction(out, async () => {
      const live = await current(out);

      if (live?.owner !== owner || live.key !== key)
        return unavailable("stale", "Superseded by another generation", commit);
      const next = { ...live, ...changes, phase };

      if (phase !== "awaiting-checks" || changes.reason) {
        delete next.owner;
        delete next.pid;
        delete next.processStart;
      }

      await writeJson(join(out, "current.json"), next);

      return { ...next, directory: dir, reusable: phase === "ready" };
    });

  try {
    const readChecks = () =>
      e.checks(commit, inputs).then(
        () => null,
        (error) => error,
      );

    const early = readChecks();

    if (!entry.prepared) {
      await e.prepare(context);
      const pending = await transition("awaiting-checks", { prepared: true });

      if (pending.phase === "stale") return pending;
    }

    const prior = await early;

    if (prior) await e.checks(commit, inputs);
    const proof = await e.verify(context);
    const generation = await verifyGeneration(dir, entry, proof);

    const [fresh] = await Promise.all([
      identityFor(e, commit, inputs),
      e.checks(commit, inputs),
    ]);

    if (digest(fresh) !== key)
      return transition("stale", {
        reason: "Release inputs changed during verification",
      });
    await writeJson(
      join(dir, "generation.json"),
      { key, generation, proof },
      true,
    );

    return transition("ready", {
      verifiedAt: e.now(),
      generation,
      iosBuild: identity.job?.iosBuild,
      hotDigest: proof.hotDigest,
    });
  } catch (error) {
    const reason = safeMessage(error);

    const phase = /CodeQL scan missing or pending/u.test(reason)
      ? "awaiting-checks"
      : "blocked";

    return transition(phase, { reason });
  }
}

function safeMessage(error) {
  return error.cmd
    ? "Release command failed (" + error.cmd.split(" ")[0] + ")"
    : error.message;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const string = { type: "string" },
      flag = { type: "boolean" };

    const { values } = parseArgs({
      args: process.argv.slice(3),
      options: {
        out: string,
        commit: string,
        inputs: string,
        json: flag,
        "inspect-only": flag,
        "approve-prepare": flag,
      },
    });

    const result = await candidate(process.argv[2], values);
    console.log(JSON.stringify(result, null, 2));

    if (!result.reusable && !values["inspect-only"]) process.exitCode = 1;
  } catch (error) {
    console.error(safeMessage(error));
    process.exitCode = 1;
  }
}
