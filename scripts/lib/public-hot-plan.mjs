import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { computeWebCompatibilityHash } from "../web-build-manifest.mjs";
import { classifyHotInputs } from "./public-hot-inputs.mjs";

const execute = promisify(execFile);

const consumer = "apps/server/src/services/system/public-hot-update.ts";

const sha = /^[a-f0-9]{40}$/u;

async function liveManifest(base) {
  const [{ fetchHotManifest }, { hostArtifactVerificationKeys }] =
    await Promise.all([
      import("../../packages/host-daemon-contract/src/public-hot-update.ts"),
      import("../../packages/host-daemon-contract/src/host-artifact-signature.ts"),
    ]);

  return fetchHotManifest(base, hostArtifactVerificationKeys());
}

export async function planPublicHot(
  { repoRoot, baseCommit, commit, offline },
  readManifest = liveManifest,
) {
  const git = async (...args) =>
    (await execute("git", args, { cwd: repoRoot })).stdout.trim();

  const candidate = { baseCommit, commit };

  try {
    if (!sha.test(baseCommit) || !sha.test(commit))
      throw new Error("Unresolved public hot baseline");
    await git("merge-base", "--is-ancestor", baseCommit, commit);

    const [base, installed] = await Promise.all([
      classifyHotInputs({ repoRoot, baseCommit, commit }),
      git("ls-tree", "--name-only", baseCommit, "--", consumer),
    ]);

    if (base.compiled) return { ...candidate, ...base, kind: "compiled" };

    if (installed !== consumer) {
      const needed = base.web || base.plugins.length > 0;

      return {
        ...candidate,
        ...base,
        kind: needed ? "compiled" : "current",
        reason: needed
          ? "The installed runtime needs a compiled release to enable signed hot updates."
          : "No desktop changes.",
      };
    }

    if (offline)
      return {
        ...candidate,
        kind: "unknown",
        reason: "The signed public generation must be checked online.",
      };

    const [previous, compatibilityHash] = await Promise.all([
      readManifest(baseCommit),
      computeWebCompatibilityHash({ repoRoot, commit: baseCommit }),
    ]);

    const sourceCommit = previous?.sourceCommit ?? baseCommit;

    if (previous) {
      if (
        previous.compatibilityHash !== compatibilityHash ||
        previous.baseCommit !== baseCommit ||
        !sha.test(sourceCommit)
      )
        throw new Error("Incompatible generation");
      await Promise.all([
        git("merge-base", "--is-ancestor", baseCommit, sourceCommit),
        git("merge-base", "--is-ancestor", sourceCommit, commit),
      ]);

      if (
        previous.sequence !==
        Number(
          await git("rev-list", "--count", baseCommit + ".." + sourceCommit),
        )
      )
        throw new Error("Unexpected publication sequence");
    }

    const delta = previous
      ? await classifyHotInputs({ repoRoot, baseCommit: sourceCommit, commit })
      : base;

    if (delta.compiled) return { ...candidate, ...delta, kind: "compiled" };
    const needed = delta.web || delta.plugins.length > 0;

    return {
      ...candidate,
      ...delta,
      sourceCommit,
      compatibilityHash,
      previous,
      sequence: Number(
        await git("rev-list", "--count", baseCommit + ".." + commit),
      ),
      kind: needed ? "hot" : "current",
      reason: needed
        ? "Publish only the changed UI and bundled plugins against the installed desktop runtime."
        : "No pending UI, bundled plugin or desktop inputs.",
    };
  } catch (error) {
    return {
      ...candidate,
      kind: "unknown",
      reason:
        "Cannot verify the public hot baseline. " +
        (error instanceof Error && !("cmd" in error)
          ? error.message
          : "Check source ancestry and live feed access."),
    };
  }
}
