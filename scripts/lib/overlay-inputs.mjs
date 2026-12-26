import { isPureReleaseVersionBump } from "./release-version-inputs.mjs";
import { readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);

export const OVERLAY_INPUTS =
  /^(?:DESIGN\.md$|apps\/(?:app|desktop|mobile|web)\/|packages\/(?:plugin-registry|shared-ui)\/|(?:scripts|apps)\/.*overlay)|\/(?:components|ui)\/|\/app\.[cm]?[jt]s$|\.(?:[cm]?[jt]sx|s?css|html?|astro|vue|svelte)$/u;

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
  if (files.some((file) => OVERLAY_INPUTS.test(file))) return true;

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

/** Decide whether PR changes between `base` and `head` need the live Electron `check:overlays:native` smoke check. */
export function needsNativeOverlayForMerge({
  files,
  base,
  head,
  readFileAtCommit,
}) {
  if (!Array.isArray(files)) return true;

  const meaningfulFiles = files.filter(
    (file) => !isPureReleaseVersionBump(file, readFileAtCommit, base, head),
  );

  if (meaningfulFiles.length === 0) return false;

  if (
    meaningfulFiles.some(
      (file) => OVERLAY_INPUTS.test(file) || MERGE_INFRA_INPUTS.test(file),
    )
  ) {
    return true;
  }

  const scripts = meaningfulFiles.filter((file) =>
    SCRIPT_SOURCE_INPUTS.test(file),
  );

  if (scripts.length > 24) return true;

  return scripts.some((file) => {
    try {
      const afterSource = readFileAtCommit(head, file);

      if (
        typeof afterSource === "string" &&
        hasOverlaySiteOrLayer(afterSource, file)
      ) {
        return true;
      }

      const beforeSource = readFileAtCommit(base, file);

      return (
        typeof beforeSource === "string" &&
        hasOverlaySiteOrLayer(beforeSource, file)
      );
    } catch {
      return true;
    }
  });
}
