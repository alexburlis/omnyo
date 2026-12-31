import {
  isReleaseVersionManifest,
  isReleaseNeutralManifestChange,
} from "./release-version-inputs.mjs";
import { readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);

export const OVERLAY_INPUTS =
  /^(?:DESIGN\.md$|apps\/(?:app|desktop|mobile|web)\/|packages\/(?:plugin-registry|shared-ui)\/|(?:scripts|apps)\/.*overlay)|\/(?:components|ui)\/|\/app\.[cm]?[jt]s$|\.(?:[cm]?[jt]sx|s?css|html?|astro|vue|svelte)$/u;

// INVARIANT: Query and SDK edits can break the Tasks refresh fixture without adding an overlay.
const STABILITY_INPUTS =
  /^(?:plugins\/tasks\/|packages\/plugin-sdk\/src\/testing\/).*\.[cm]?[jt]sx?$/u;

const MERGE_INFRA_INPUTS =
  /^(?:package\.json|pnpm-lock\.yaml|turbo\.json|patches\/)|\/package\.json$/u;

const SCRIPT_SOURCE_INPUTS =
  /^(?:apps|packages|plugins|standalone-plugins|examples)\/.*\.[cm]?[jt]s$/u;

function hasOverlaySiteOrLayer(source, file) {
  const { sourceSites } = require("./overlay-coverage.mjs");
  const result = sourceSites(source, file);

  return Boolean(result.layers || result.sites.length);
}

/** Decide whether uncommitted/branch workspace changes need overlay verification in `typecheck:dev`. */
export function needsOverlayChecks(
  { files, comparison, untracked },
  root,
  run,
) {
  if (
    files.some(
      (file) => OVERLAY_INPUTS.test(file) || STABILITY_INPUTS.test(file),
    )
  )
    return true;

  const scripts = files.filter((file) => SCRIPT_SOURCE_INPUTS.test(file));

  if (scripts.length > 24) return true;

  return scripts.some((file) => {
    try {
      if (realpathSync(join(root, file)) !== join(root, file)) return true;

      if (hasOverlaySiteOrLayer(readFileSync(join(root, file), "utf8"), file)) {
        return true;
      }

      return (
        !untracked.has(file) &&
        hasOverlaySiteOrLayer(
          run("git", ["show", comparison + ":" + file], { capture: true }),
          file,
        )
      );
    } catch {
      return true;
    }
  });
}

export async function readMergeChanges(git, base, head) {
  const raw = await git([
    "diff",
    "--no-ext-diff",
    "--no-renames",
    "--name-status",
    "-z",
    base,
    head,
    "--",
  ]);

  if (!raw) return [];
  const records = raw.split("\0");

  if (records.pop() !== "" || records.length % 2 !== 0) return null;
  const changes = [];

  for (let i = 0; i < records.length; i += 2) {
    const status = records[i];
    const file = records[i + 1];

    if (!file || !/^[AMDT]$/u.test(status)) return null;
    changes.push({ status, file });
  }

  return changes;
}

/** Inspect committed content only if paths alone leave native coverage undecided. */
export async function needsNativeOverlayForMerge(git, base, head, changes) {
  const files =
    changes === undefined ? await readMergeChanges(git, base, head) : changes;

  if (files === null) return true;
  const candidates = [];
  let scripts = 0;

  for (const { status, file } of files) {
    const manifest = isReleaseVersionManifest(file);

    if (!manifest) {
      if (
        OVERLAY_INPUTS.test(file) ||
        STABILITY_INPUTS.test(file) ||
        MERGE_INFRA_INPUTS.test(file)
      )
        return true;

      if (!SCRIPT_SOURCE_INPUTS.test(file)) continue;

      if (++scripts > 24) return true;
    }

    candidates.push({ file, status, manifest });
  }

  for (const { file, status, manifest } of candidates) {
    try {
      const [before, after] = await Promise.all([
        status === "A" ? null : git(["show", base + ":" + file]),
        status === "D" ? null : git(["show", head + ":" + file]),
      ]);

      if (manifest) {
        if (
          !isReleaseNeutralManifestChange(
            file,
            (revision) => (revision === base ? before : after),
            base,
            head,
          )
        )
          return true;
      } else if (
        (before !== null && hasOverlaySiteOrLayer(before, file)) ||
        (after !== null && hasOverlaySiteOrLayer(after, file))
      )
        return true;
    } catch {
      return true;
    }
  }

  return false;
}
