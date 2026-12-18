import { readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { sourceSites } from "./overlay-coverage.mjs";

export const OVERLAY_INPUTS =
  /^(?:DESIGN\.md$|apps\/(?:app|desktop|mobile|web)\/|packages\/(?:plugin-registry|shared-ui)\/|(?:scripts|apps)\/.*overlay)|\/(?:components|ui)\/|\/app\.[cm]?[jt]s$|\.(?:[cm]?[jt]sx|s?css|html?|astro|vue|svelte)$/u;

const RELEASE_VERSION_MANIFESTS = new Set([
  "apps/desktop/package.json",
  "packages/omnyo-app/package.json",
]);

const MERGE_INFRA_INPUTS =
  /^(?:package\.json|pnpm-lock\.yaml|turbo\.json|patches\/)|\/package\.json$/u;

const SCRIPT_SOURCE_INPUTS =
  /^(?:apps|packages|plugins|standalone-plugins|examples)\/.*\.[cm]?[jt]s$/u;

function hasOverlaySiteOrLayer(source, file) {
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

function isPureReleaseVersionBump(file, readFileAtCommit, base, head) {
  if (!RELEASE_VERSION_MANIFESTS.has(file)) return false;

  try {
    const [beforeRaw, afterRaw] = [
      readFileAtCommit(base, file),
      readFileAtCommit(head, file),
    ];

    if (typeof beforeRaw !== "string" || typeof afterRaw !== "string") {
      return false;
    }

    const normalize = (raw) => {
      const value = JSON.parse(raw);

      if (!value || typeof value !== "object" || Array.isArray(value)) {
        return null;
      }

      const copy = { ...value };
      delete copy.version;

      return JSON.stringify(copy);
    };

    const beforeNormalized = normalize(beforeRaw);
    const afterNormalized = normalize(afterRaw);

    return beforeNormalized !== null && beforeNormalized === afterNormalized;
  } catch {
    return false;
  }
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
