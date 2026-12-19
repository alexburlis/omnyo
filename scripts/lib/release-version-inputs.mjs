const RELEASE_VERSION_MANIFESTS = new Set([
  "apps/desktop/package.json",
  "packages/omnyo-app/package.json",
]);

export function isPureReleaseVersionBump(file, readFileAtCommit, base, head) {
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

      if (
        !value ||
        typeof value !== "object" ||
        Array.isArray(value) ||
        typeof value.version !== "string"
      ) {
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

const deliveryScripts = new Set([
  "bump-plugin-sdk",
  "bump-version",
  "daily-native",
  "deploy-hosted-release",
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
  "lib/release-codeql",
  "lib/release-record",
  "lib/release-review",
  "lib/release-version-inputs",
  "lib/release-version-parity",
  "lib/semver",
  "prepared-ios",
  "prepared-release",
  "public-hot",
  "public-mac-download",
  "publish-companions",
  "release-batch",
  "release-candidate",
  "release-channel-plan",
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

const unpackagedChecks = new Set([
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
  "scripts/check-merge.mjs",
  "scripts/check-plugin-forks.mjs",
  "scripts/lib/ci-plugin-forks.mjs",
  "scripts/lib/overlay-coverage.mjs",
  "scripts/lib/overlay-layers.mjs",
  "scripts/lib/plugin-fork-cache.mjs",
  "scripts/lib/plugin-fork.mjs",
  "scripts/overlay-legacy.txt",
  "scripts/performance.mjs",
  "scripts/test-modes.mjs",
  "scripts/typecheck-dev.mjs",
]);

export function isUnpackagedCheck(path) {
  return (
    unpackagedChecks.has(path) ||
    path.startsWith("scripts/performance-actions/")
  );
}
