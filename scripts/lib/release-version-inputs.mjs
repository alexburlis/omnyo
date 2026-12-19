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
  "daily-native",
  "deploy-hosted-release",
  "sign-hosted",
  "publish-companions",
  "prepared-release",
  "release-batch",
  "release-candidate",
  "release-channel-plan",
  "lib/hosted-bundle",
  "lib/hosted-publisher",
  "lib/hosted-targets",
  "lib/overlay-inputs",
  "lib/public-hot-inputs",
  "lib/release-candidate-channels",
  "lib/release-candidate-inputs",
  "lib/release-review",
  "lib/release-codeql",
  "lib/release-version-inputs",
  "lib/release-version-parity",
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
]);

export function isUnpackagedCheck(path) {
  return unpackagedChecks.has(path);
}
