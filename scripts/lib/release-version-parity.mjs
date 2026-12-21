import { ANDROID_PACKAGE_NAME } from "../../packages/config/src/public-mac-release.mjs";
import {
  deriveAndroidVersionCode,
  parseReleaseVersion,
} from "../../packages/config/src/release-version.mjs";

export const RELEASE_VERSION_POLICY = "independent-platforms";

export const DESKTOP_LOCKSTEP_CHANNEL_IDS = Object.freeze([
  "public-mac",
  "public-windows",
  "public-linux",
]);

export const MOBILE_LOCKSTEP_CHANNEL_IDS = Object.freeze([
  "internal-testflight-ios",
  "public-android",
]);

export const REQUIRED_DESKTOP_ARCHES = Object.freeze(["x64", "arm64"]);

const platforms = new Map([
  ["mac", "public-mac"],
  ["windows", "public-windows"],
  ["linux", "public-linux"],
  ["ios", "internal-testflight-ios"],
  ["android", "public-android"],
]);

export function selectedPlatforms(value = "mac,ios") {
  const keys =
    value === "all"
      ? [...platforms.keys()]
      : value === "none"
        ? []
        : value.split(",");

  if (new Set(keys).size !== keys.length || keys.some((k) => !platforms.has(k)))
    throw new Error(
      "Use --platforms mac,ios,windows,linux,android (any subset), all or none",
    );

  return new Set(keys.map((k) => platforms.get(k)));
}

export function applyReleaseVersionParity({
  channels,
  candidateVersion,
  nativePlatforms,
}) {
  const selected = selectedPlatforms(nativePlatforms);

  const rows = channels.map((channel) => {
    if (![...platforms.values()].includes(channel.id)) return channel;

    if (!selected.has(channel.id))
      return {
        ...channel,
        defaultScope: "optional",
        optInOnly: true,
        status: "deferred",
        command: null,
        reason: "Outside this native selection. " + channel.reason,
      };

    return {
      ...channel,
      targetVersion:
        channel.status === "required" ? candidateVersion : channel.liveVersion,
    };
  });

  function summary(ids) {
    const active = rows.filter((c) => ids.includes(c.id) && selected.has(c.id));

    const required = active
      .filter((c) => c.status === "required")
      .map((c) => c.id);

    const unknown = active.some((c) => c.status === "baseline-unknown");

    const status = unknown
      ? "baseline-unknown"
      : required.length
        ? "release-required"
        : active.length
          ? "current"
          : "deferred";

    return {
      channels: active.map((c) => c.id),
      status,
      required: required.length > 0,
      targetVersion: required.length ? candidateVersion : null,
      liveVersions: Object.fromEntries(
        active.map((c) => [c.id, c.liveVersion]),
      ),
      reason: unknown
        ? "Resolve the selected platform baselines."
        : required.length
          ? "Changed inputs for " + required.join(", ")
          : active.length
            ? "No selected inputs changed."
            : "No platforms selected.",
    };
  }

  return {
    channels: rows,
    parity: {
      policy: RELEASE_VERSION_POLICY,
      desktop: summary(DESKTOP_LOCKSTEP_CHANNEL_IDS),
      mobile: {
        ...summary(MOBILE_LOCKSTEP_CHANNEL_IDS),
        androidVersionCode:
          selected.has("public-android") &&
          parseReleaseVersion(candidateVersion) !== null
            ? deriveAndroidVersionCode(candidateVersion)
            : null,
      },
    },
  };
}

function assertSingleReceipt(name, receipt, expectedVersion, expectedCommit) {
  if (!receipt || typeof receipt !== "object") {
    throw new Error(
      `Release version parity violation: missing ${name} receipt`,
    );
  }

  if (receipt.version !== expectedVersion) {
    throw new Error(
      `Release version parity violation: ${name} has version ${String(receipt.version)}, expected ${expectedVersion}`,
    );
  }

  if (receipt.sourceCommit !== expectedCommit) {
    throw new Error(
      `Release commit parity violation: ${name} built ${String(receipt.sourceCommit)}, expected ${expectedCommit}`,
    );
  }
}

function assertDesktopArches(name, receipt) {
  const artifacts = receipt.artifacts;
  const arches = Array.isArray(receipt.arches) ? receipt.arches : null;

  for (const requiredArch of REQUIRED_DESKTOP_ARCHES) {
    if (
      (!arches && !artifacts) ||
      (arches && !arches.includes(requiredArch)) ||
      (artifacts !== undefined && !artifacts?.[requiredArch])
    ) {
      throw new Error(
        `Release architecture parity violation: ${name} is missing required arch ${requiredArch}`,
      );
    }
  }
}

export function assertPreparedVersionParity({
  expectedVersion,
  expectedCommit,
  mac = null,
  windows = null,
  linux = null,
  ios = null,
  android = null,
  requireDesktopLockstep = false,
  requireMobileLockstep = false,
}) {
  if (parseReleaseVersion(expectedVersion) === null) {
    throw new Error(
      `Release version parity violation: invalid expected version ${String(expectedVersion)}`,
    );
  }

  if (!/^[a-f0-9]{40}$/u.test(expectedCommit ?? "")) {
    throw new Error(
      `Release commit parity violation: invalid expected commit ${String(expectedCommit)}`,
    );
  }

  if (mac !== null) {
    assertSingleReceipt("public-mac", mac, expectedVersion, expectedCommit);
  }

  if (windows !== null) {
    assertSingleReceipt(
      "public-windows",
      windows,
      expectedVersion,
      expectedCommit,
    );
    assertDesktopArches("public-windows", windows);
  }

  if (linux !== null) {
    assertSingleReceipt("public-linux", linux, expectedVersion, expectedCommit);
    assertDesktopArches("public-linux", linux);
  }

  if (requireDesktopLockstep) {
    if (mac === null) {
      throw new Error(
        "Desktop lockstep violation: public-mac receipt is required",
      );
    }

    if (windows === null) {
      throw new Error(
        "Desktop lockstep violation: public-windows receipt is required alongside public-mac",
      );
    }

    if (linux === null) {
      throw new Error(
        "Desktop lockstep violation: public-linux receipt is required alongside public-mac",
      );
    }
  }

  if (ios !== null) {
    assertSingleReceipt(
      "internal-testflight-ios",
      ios,
      expectedVersion,
      expectedCommit,
    );
  }

  const expectedAndroidVersionCode =
    android === null ? null : deriveAndroidVersionCode(expectedVersion);

  if (android !== null) {
    assertSingleReceipt(
      "public-android",
      android,
      expectedVersion,
      expectedCommit,
    );

    if (android.packageName !== ANDROID_PACKAGE_NAME) {
      throw new Error(
        `Release package parity violation: public-android has packageName ${String(android.packageName)}, expected ${ANDROID_PACKAGE_NAME}`,
      );
    }

    if (android.versionCode !== expectedAndroidVersionCode) {
      throw new Error(
        `Release versionCode parity violation: public-android has versionCode ${String(android.versionCode)}, expected ${expectedAndroidVersionCode}`,
      );
    }
  }

  if (requireMobileLockstep) {
    if (ios === null) {
      throw new Error(
        "Mobile lockstep violation: internal-testflight-ios receipt is required alongside public-android",
      );
    }

    if (android === null) {
      throw new Error(
        "Mobile lockstep violation: public-android receipt is required alongside internal-testflight-ios",
      );
    }
  }

  return {
    policy: RELEASE_VERSION_POLICY,
    version: expectedVersion,
    sourceCommit: expectedCommit,
    androidVersionCode: expectedAndroidVersionCode,
    desktopVerified: mac !== null && windows !== null && linux !== null,
    mobileVerified: ios !== null && android !== null,
  };
}
