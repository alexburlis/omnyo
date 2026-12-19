import { requireDailyProof } from "./daily-native.mjs";
import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { parseArgs, promisify } from "node:util";
import { RELEASES_REPOSITORY } from "../packages/config/src/public-mac-release.mjs";
import { checkGithub, github } from "./lib/release-codeql.mjs";
import {
  hashAsset,
  sha256,
  verifyCompanions,
} from "./lib/release-candidate-inputs.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));

const execute = promisify(execFile);

const repo = "repos/" + RELEASES_REPOSITORY;

const publicBase =
  "https://github.com/" + RELEASES_REPOSITORY + "/releases/download/";

export function parseCompanions(args) {
  const string = { type: "string" };
  const flag = { type: "boolean" };

  const { values } = parseArgs({
    args,
    options: {
      commit: string,
      version: string,
      "companions-dir": string,
      "windows-receipt": string,
      "linux-receipt": string,
      "android-receipt": string,
      "dry-run": flag,
      "verify-only": flag,
      publish: flag,
      expect: string,
    },
  });

  if (
    [values.publish, values["dry-run"], values["verify-only"]].filter(Boolean)
      .length > 1
  )
    throw new Error("Choose one companion operation");

  if (values.publish && !/^[a-f0-9]{64}$/u.test(values.expect ?? ""))
    throw new Error(
      "Publishing requires --expect DIGEST from the approved dry run",
    );

  return {
    commit: values.commit,
    version: values.version,
    companionsDir: values["companions-dir"],
    windowsReceipt: values["windows-receipt"],
    linuxReceipt: values["linux-receipt"],
    androidReceipt: values["android-receipt"],
    mode: values.publish
      ? "publish"
      : values["verify-only"]
        ? "verify-only"
        : "dry-run",
    expect: values.expect,
  };
}

async function assets(tag) {
  const release = await github(root, ["api", repo + "/releases/tags/" + tag]);

  if (
    release.tag_name !== tag ||
    release.draft !== false ||
    !Number.isSafeInteger(release.id)
  )
    throw new Error("Unexpected release for " + tag);

  const pages = await github(root, [
    "api",
    "--paginate",
    "--slurp",
    repo + "/releases/" + release.id + "/assets?per_page=100",
  ]);

  if (!Array.isArray(pages) || !pages.length || !pages.every(Array.isArray))
    throw new Error("Cannot verify release inventory for " + tag);

  return pages.flat();
}

async function checkMain({ commit, version }) {
  const [main, ...versions] = await Promise.all([
    github(root, ["api", repo + "/git/ref/heads/main"]),
    ...["apps/desktop", "packages/omnyo-app"].map((dir) =>
      github(root, [
        "api",
        "-H",
        "Accept: application/vnd.github.raw+json",
        repo + "/contents/" + dir + "/package.json?ref=" + commit,
      ]),
    ),
  ]);

  if (
    main.ref !== "refs/heads/main" ||
    main.object?.sha !== commit ||
    !versions.every((value) => value.version === version)
  )
    throw new Error(
      "Companion publication requires exact public main SHA and version",
    );
}

const production = {
  async verifyCompanions(input) {
    const groups = await verifyCompanions(input);

    if (input.mode !== "verify-only") await requireDailyProof(input, groups);

    return groups;
  },
  assets,
  checkMain,
  checkGithub: (commit) => checkGithub(root, commit),
  clone: (source, destination) =>
    execute("/bin/cp", ["-c", source, destination], { timeout: 30_000 }),
  upload: (args) => execute("gh", args, { cwd: root, timeout: 20 * 60_000 }),
  fetch,
  now: Date.now,
  sleep: delay,
};

export async function verifyDownload(tag, asset, effects) {
  const deadline = effects.now() + 180_000;
  const url = publicBase + tag + "/" + asset.name;
  let reason;

  do {
    const controller = new AbortController();

    try {
      const response = await effects.fetch(url + "?verify=" + randomUUID(), {
        signal: AbortSignal.any([
          controller.signal,
          AbortSignal.timeout(
            Math.max(1, Math.min(90_000, deadline - effects.now())),
          ),
        ]),
      });

      if (!response.ok || !response.body) throw new Error("Unavailable");
      let size = 0;
      const hash = createHash("sha256");

      for await (const chunk of response.body) {
        size += chunk.length;

        if (size > asset.size) throw new Error("Oversized asset");
        hash.update(chunk);
      }

      if (size === asset.size && hash.digest("hex") === asset.sha256) return;
      reason = "different bytes";
    } catch {
      reason = "unavailable or invalid response";
    } finally {
      controller.abort();
    }

    await effects.sleep(Math.min(5000, Math.max(0, deadline - effects.now())));
  } while (effects.now() < deadline);

  throw new Error(
    "CDN verification failed for " + asset.name + " (" + reason + ")",
  );
}

async function changes({ tag, artifacts }, effects) {
  const remote = await effects.assets(tag);

  return artifacts.filter((asset) => {
    const matches = remote.filter((entry) => entry.name === asset.name);

    if (!matches.length) return true;
    const [existing] = matches;

    if (
      matches.length !== 1 ||
      existing.state !== "uploaded" ||
      !/^sha256:[a-f0-9]{64}$/u.test(existing.digest ?? "")
    )
      throw new Error("Ambiguous published asset " + asset.name);

    if (
      existing.digest === "sha256:" + asset.sha256 &&
      existing.size === asset.size
    )
      return false;

    if (asset.kind === "immutable")
      throw new Error("Conflicting immutable asset " + asset.name);

    return true;
  });
}

async function together(tasks) {
  const results = await Promise.allSettled(tasks);

  const errors = results
    .filter((result) => result.status === "rejected")
    .map((result) => result.reason);

  if (errors.length)
    throw new AggregateError(
      errors,
      errors.map((error) => error.message).join(", "),
    );
}

async function publish(input, groups, effects) {
  const pending = await Promise.all(
    groups.map((group) => changes(group, effects)),
  );

  const staging = await mkdtemp(join(input.companionsDir, ".publish-"));

  try {
    await together(
      pending.flat().map(async (asset) => {
        const dest = join(staging, asset.name);
        await effects.clone(
          join(input.companionsDir, asset.source ?? asset.name),
          dest,
        );
        const bytes = await hashAsset(dest);

        if (bytes.sha256 !== asset.sha256 || bytes.size !== asset.size)
          throw new Error("Staged bytes changed for " + asset.name);
      }),
    );
    await Promise.all([
      effects.checkMain(input),
      effects.checkGithub(input.commit),
    ]);
    await together(
      groups.map(async ({ tag }, index) => {
        for (const kind of ["immutable", "alias", "feed"]) {
          const batch = pending[index].filter((asset) => asset.kind === kind);

          if (batch.length === 0) continue;

          if (kind !== "immutable") await effects.checkMain(input);

          try {
            await effects.upload([
              "release",
              "upload",
              tag,
              ...batch.map((asset) => join(staging, asset.name)),
              ...(kind === "immutable" ? [] : ["--clobber"]),
              "--repo",
              RELEASES_REPOSITORY,
            ]);
          } catch {
            throw new Error(
              "Reconcile " + tag + " " + kind + " upload before retry",
            );
          }
        }
      }),
    );
  } finally {
    await rm(staging, { recursive: true });
  }
}

export async function runCompanions(input, effects = production) {
  const { commit, version, mode, expect } = input;
  const groups = await effects.verifyCompanions(input);
  const digest = sha256(JSON.stringify({ commit, version, groups }));

  if ((mode === "publish" || expect !== undefined) && expect !== digest)
    throw new Error("Companion digest differs from approved selection");

  if (mode === "publish") await publish(input, groups, effects);

  if (mode === "verify-only" || mode === "publish")
    await together(
      groups.flatMap(({ tag, artifacts }) =>
        artifacts.map((asset) => verifyDownload(tag, asset, effects)),
      ),
    );

  return { mode, commit, version, digest, groups };
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  try {
    console.log(
      JSON.stringify(
        await runCompanions(parseCompanions(process.argv.slice(2))),
        null,
        2,
      ),
    );
  } catch (error) {
    console.error(
      error.cmd
        ? "Companion command failed. Check prerequisites and reconcile release state."
        : error.message,
    );
    process.exitCode = 1;
  }
}
