export const RELEASE_VERSION_PATTERN =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:\+private\.(\d+))?$/u;

const SEMVER_PATTERN =
  /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/u;

const SEMVER_CORE_PREFIX_PATTERN = /^(\d+)\.(\d+)\.(\d+)/u;

const NUMERIC_IDENTIFIER_PATTERN = /^\d+$/u;

export function parseReleaseVersion(value) {
  if (typeof value !== "string") {
    return null;
  }

  const match = RELEASE_VERSION_PATTERN.exec(value);

  if (match === null) {
    return null;
  }

  return {
    numeric: `${match[1]}.${match[2]}.${match[3]}`,
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    revision: match[4] === undefined ? null : Number(match[4]),
  };
}

function requireReleaseVersion(value) {
  const parsed = parseReleaseVersion(value);

  if (parsed === null) {
    throw new Error(`Invalid Omnyo release version: ${String(value)}`);
  }

  return parsed;
}

function compareNumbers(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}

export function parseSemver(value) {
  if (typeof value !== "string") {
    return null;
  }

  const match = SEMVER_PATTERN.exec(value.trim());

  if (match === null) {
    return null;
  }

  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] === undefined ? [] : match[4].split("."),
  };
}

function comparePrerelease(left, right) {
  if (left.length === 0 || right.length === 0) {
    return compareNumbers(right.length, left.length);
  }

  for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
    const a = left[index];
    const b = right[index];

    if (a === undefined) return -1;

    if (b === undefined) return 1;

    const aNumeric = NUMERIC_IDENTIFIER_PATTERN.test(a);
    const bNumeric = NUMERIC_IDENTIFIER_PATTERN.test(b);

    if (aNumeric && bNumeric) {
      const delta = compareNumbers(Number(a), Number(b));

      if (delta !== 0) return delta;
      continue;
    }

    if (aNumeric !== bNumeric) return aNumeric ? -1 : 1;

    if (a !== b) return a < b ? -1 : 1;
  }

  return 0;
}

export function compareSemver(left, right) {
  const a = parseSemver(left);
  const b = parseSemver(right);

  if (a === null || b === null) {
    return null;
  }

  return (
    compareNumbers(a.major, b.major) ||
    compareNumbers(a.minor, b.minor) ||
    compareNumbers(a.patch, b.patch) ||
    comparePrerelease(a.prerelease, b.prerelease)
  );
}

export function isNewerSemver(candidate, current) {
  const comparison = compareSemver(candidate, current);

  return comparison !== null && comparison > 0;
}

export function compareSemverCore(left, right) {
  if (typeof left !== "string" || typeof right !== "string") {
    return null;
  }

  const a = SEMVER_CORE_PREFIX_PATTERN.exec(left);
  const b = SEMVER_CORE_PREFIX_PATTERN.exec(right);

  if (a === null || b === null) {
    return null;
  }

  return (
    compareNumbers(Number(a[1]), Number(b[1])) ||
    compareNumbers(Number(a[2]), Number(b[2])) ||
    compareNumbers(Number(a[3]), Number(b[3]))
  );
}

export function compareReleaseNumbers(left, right) {
  const a = requireReleaseVersion(left);
  const b = requireReleaseVersion(right);

  return (
    compareNumbers(a.major, b.major) ||
    compareNumbers(a.minor, b.minor) ||
    compareNumbers(a.patch, b.patch)
  );
}

export function compareReleaseVersions(left, right) {
  const numeric = compareReleaseNumbers(left, right);

  if (numeric !== 0) {
    return numeric;
  }

  const a = requireReleaseVersion(left).revision;
  const b = requireReleaseVersion(right).revision;

  if (a === b) {
    return 0;
  }

  if (a === null) {
    return -1;
  }

  if (b === null) {
    return 1;
  }

  return compareNumbers(a, b);
}

export function macBundleVersion(version) {
  const parsed = requireReleaseVersion(version);

  return parsed.revision === null ? parsed.numeric : String(parsed.revision);
}

export function deriveAndroidVersionCode(version) {
  const parsed = requireReleaseVersion(version);

  if (parsed.minor >= 100 || parsed.patch >= 1000) {
    throw new Error(
      `Release version ${version} exceeds Android versionCode packing range (minor < 100, patch < 1000)`,
    );
  }

  return parsed.major * 100_000 + parsed.minor * 1_000 + parsed.patch;
}
