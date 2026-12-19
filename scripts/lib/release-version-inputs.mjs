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
