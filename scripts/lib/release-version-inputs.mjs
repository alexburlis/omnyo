export const LINT_AND_FORMAT_TOOLS = new Set([
  "oxlint",
  "@oxlint/plugins",
  "oxfmt",
]);

const RELEASE_VERSION_MANIFESTS = new Set([
  "apps/desktop/package.json",
  "packages/omnyo-app/package.json",
]);

export function isReleaseVersionManifest(file) {
  return RELEASE_VERSION_MANIFESTS.has(file);
}

export function isReleaseNeutralManifestChange(
  file,
  readFileAtCommit,
  base,
  head,
) {
  const versioned = RELEASE_VERSION_MANIFESTS.has(file);

  if (!versioned && file !== "package.json") return false;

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

      if (
        !value ||
        typeof value !== "object" ||
        Array.isArray(value) ||
        (versioned && typeof value.version !== "string")
      ) {
        return null;
      }

      if (versioned) {
        delete value.version;
      } else if (Object.hasOwn(value, "devDependencies")) {
        const dev = value.devDependencies;

        if (!dev || typeof dev !== "object" || Array.isArray(dev)) return null;

        for (const name of LINT_AND_FORMAT_TOOLS) {
          if (Object.hasOwn(dev, name) && typeof dev[name] !== "string")
            return null;
          delete dev[name];
        }

        if (!Object.keys(dev).length) delete value.devDependencies;
      }

      return JSON.stringify(value);
    };

    const beforeNormalized = normalize(beforeRaw);
    const afterNormalized = normalize(afterRaw);

    return beforeNormalized !== null && beforeNormalized === afterNormalized;
  } catch {
    return false;
  }
}

const deliveryScripts = new Set([
  "auto-release",
  "bump-plugin-sdk",
  "bump-version",
  "daily-native",
  "deploy-hosted-release",
  "lib/auto-release-ci",
  "lib/auto-release-machine",
  "lib/hosted-bundle",
  "lib/hosted-publisher",
  "lib/hosted-targets",
  "lib/mobile-inputs",
  "lib/overlay-inputs",
  "lib/package-version",
  "lib/pnpm-lock-scope",
  "lib/public-hot-inputs",
  "lib/public-hot-plan",
  "lib/release-candidate-channels",
  "lib/release-candidate-inputs",
  "lib/release-checks",
  "lib/release-codeql",
  "lib/release-coordinator-policy",
  "lib/release-coordinator-store",
  "lib/release-record",
  "lib/release-retention",
  "lib/release-review",
  "lib/release-version-inputs",
  "lib/release-version-parity",
  "lib/release-workers",
  "lib/semver",
  "prepared-ios",
  "prepared-release",
  "preprepare-release",
  "private-web",
  "public-hot",
  "public-mac-download",
  "public-mac-notary",
  "publish-companions",
  "release-batch",
  "release-candidate",
  "release-channel-plan",
  "release-check-worker",
  "release-coordinator",
  "release-lane",
  "release-workers",
  "sign-hosted",
  "sign-public-hot",
  "upload-relay-public-assets",
  "upload-web-sourcemaps",
  "write-public-asset-manifest",
]);

export function isDeliveryScript(path) {
  const match = /^scripts\/(.+?)(?:\.test)?\.mjs$/u.exec(path);

  return Boolean(match && deliveryScripts.has(match[1]));
}

const unpackagedInputs = new Set([
  ".gitignore",
  ".nvmrc",
  ".oxfmtrc.json",
  ".oxlintrc-advisory.json",
  ".oxlintrc.json",
  ".tldrignore",
  "NOTICE",
  "apps/desktop/scripts/child-process-helpers.mjs",
  "apps/desktop/scripts/measure-packaged-startup.mjs",
  "apps/desktop/scripts/packaged-app-launch.d.mts",
  "apps/desktop/scripts/packaged-app-launch.mjs",
  "apps/desktop/scripts/packaged-app-paths.mjs",
  "apps/desktop/scripts/run-electron-dev.mjs",
  "apps/desktop/scripts/run-packaged-app.mjs",
  "apps/desktop/scripts/smoke-browser-broker.mjs",
  "apps/desktop/scripts/smoke-browser-cdp.mjs",
  "apps/desktop/scripts/smoke-linux-appimage-lifecycle.mjs",
  "apps/desktop/scripts/smoke-output.mjs",
  "apps/desktop/scripts/smoke-packaged-app.mjs",
  "apps/desktop/scripts/smoke-packaged-npm.mjs",
  "apps/desktop/scripts/smoke-private-updater.mjs",
  "apps/desktop/workflow-installer/PublicReleaseTests.swift",
  "apps/relay/scripts/bench-upload.ts",
  "apps/relay/scripts/load-smoke.mjs",
  "apps/server/scripts/dev-supervisor.mjs",
  "apps/server/scripts/key-store-selftest.mjs",
  "apps/server/scripts/desktop-browser-broker-smoke.mjs",
  "apps/server/scripts/watch-interest-benchmark.mjs",
  "packages/omnyo-app/scripts/smoke-boot.mjs",
  "packages/omnyo-app/scripts/smoke-tarball.mjs",
  "scripts/archive-replay.mjs",
  "scripts/bb-overlap.mjs",
  "scripts/bench-cow-worktrees.mjs",
  "scripts/build-queue.mjs",
  "scripts/check-merge.mjs",
  "scripts/check-plugin-forks.mjs",
  "scripts/cow-worktree.mjs",
  "scripts/design-colors.mjs",
  "scripts/design-system-inventory.mjs",
  "scripts/ensure-native-modules.mjs",
  "scripts/lan-chat-rehearsal-peer.mjs",
  "scripts/lib/build-cache.d.mts",
  "scripts/lib/ci-plugin-forks.mjs",
  "scripts/lib/measure-agent-context-core.ts",
  "scripts/lib/node-test-reporter.mjs",
  "scripts/lib/overlay-coverage.mjs",
  "scripts/lib/overlay-layers.mjs",
  "scripts/lib/plugin-fork-cache.mjs",
  "scripts/lib/plugin-fork.mjs",
  "scripts/lib/queue-command.mjs",
  "scripts/lib/queue-gate.sh",
  "scripts/lib/queue-estimate.mjs",
  "scripts/lib/queue-metrics.mjs",
  "scripts/lib/semantic-comment.mjs",
  "scripts/lib/typecheck-metrics.mjs",
  "scripts/lib/verification-inputs.mjs",
  "scripts/lib/verification-sweep.mjs",
  "scripts/lib/verification-workers.mjs",
  "scripts/lib/verify-templates.mjs",
  "scripts/measure-agent-context.mjs",
  "scripts/measure-round-trips.mjs",
  "scripts/migrate-macos-coordinator-tcc.mjs",
  "scripts/overlay-legacy.txt",
  "scripts/oxlint-plugin.mjs",
  "scripts/performance.mjs",
  "scripts/prepare-web-sourcemaps.d.mts",
  "scripts/private-electron-trust-probe.cjs",
  "scripts/provider-corpus/classify-row-diff.ts",
  "scripts/provider-corpus/snapshot-rows.sh",
  "scripts/prune-turbo-cache.mjs",
  "scripts/public-beta-collection.d.mts",
  "scripts/queue-overlap.mjs",
  "scripts/queue-yield.mjs",
  "scripts/remove-typescript-comments.mjs",
  "scripts/review-bb.mjs",
  "scripts/run-parallel.mjs",
  "scripts/start-omnyo-launcher.mjs",
  "scripts/start-omnyo.mjs",
  "scripts/supervisor.mjs",
  "scripts/sync-design-system.mjs",
  "scripts/sync-turbo-plugin-tasks.mjs",
  "scripts/test-modes.mjs",
  "scripts/typecheck-dev.mjs",
  "scripts/typecheck-savings.mjs",
  "scripts/verify-change.mjs",
  "scripts/verify-lan-chat-stream.mjs",
]);

export function isUnpackagedInput(path) {
  return (
    unpackagedInputs.has(path) ||
    /^(?:apps|packages|plugins|standalone-plugins)(?:\/[^/]+)?\/\.(?:gitignore|tldrignore)$/u.test(
      path,
    ) ||
    path.startsWith("tools/oxlint/") ||
    path.startsWith("scripts/fleet-eval/") ||
    path.startsWith("scripts/performance-actions/") ||
    path.startsWith("scripts/supervisor/")
  );
}
