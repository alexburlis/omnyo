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
