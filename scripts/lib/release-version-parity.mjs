import { ANDROID_PACKAGE_NAME } from "../../packages/config/src/public-mac-release.mjs";
import {
  deriveAndroidVersionCode,
  parseReleaseVersion,
} from "../../packages/config/src/release-version.mjs";

export const RELEASE_VERSION_POLICY = "lockstep-desktop-sync-mobile";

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

function formatVersionMap(liveVersions) {
  return Object.entries(liveVersions)
    .map(([id, version]) => `${id}=${version ?? "unknown"}`)
    .join(", ");
}

function evaluateGroup({
  groupName,
  channelIds,
  byId,
  candidateVersion,
  defaultCommands,
  extraMeta = {},
}) {
  const members = channelIds
    .map((id) => byId.get(id))
    .filter((channel) => channel !== undefined);

  const liveVersions = Object.fromEntries(
    members.map((channel) => [channel.id, channel.liveVersion ?? null]),
  );

  const knownVersions = [
    ...new Set(
      Object.values(liveVersions).filter(
        (version) => typeof version === "string" && version.length > 0,
      ),
    ),
  ];

  const allKnown = members.every(
    (channel) =>
      typeof channel.liveVersion === "string" && channel.liveVersion.length > 0,
  );

  const hasDrift = knownVersions.length > 1;

  const requiredMembers = members.filter(
    (channel) => channel.status === "required",
  );

  const anyRequired = requiredMembers.length > 0;
  const needsSync = anyRequired || hasDrift;

  const targetVersion = needsSync
    ? (candidateVersion ?? null)
    : (knownVersions[0] ?? null);

  let status;
  let reason;

  if (needsSync) {
    status = hasDrift ? "drift-sync-required" : "lockstep-release-required";

    if (hasDrift) {
      reason = `${groupName} live versions drifted (${formatVersionMap(liveVersions)}); ship all ${groupName.toLowerCase()} channels together at ${candidateVersion ?? "<X.Y.Z>"}.`;
    } else {
      const triggers = requiredMembers.map((channel) => channel.id).join(", ");
      reason = `${groupName} lockstep triggered by ${triggers}; ship all ${groupName.toLowerCase()} channels together at ${candidateVersion ?? "<X.Y.Z>"}.`;
    }

    for (const channel of members) {
      channel.lockstepGroup = groupName.toLowerCase();
      channel.targetVersion = targetVersion;

      if (channel.status !== "required") {
        channel.status = "required";
        channel.lockstepPromoted = true;
        channel.command =
          channel.command ?? defaultCommands[channel.id] ?? null;
        channel.reason = reason;
      }
    }
  } else if (
    allKnown &&
    members.every((channel) => channel.status !== "baseline-unknown")
  ) {
    status = "aligned";
    reason = `All ${groupName.toLowerCase()} channels aligned at ${knownVersions[0]} with no input changes.`;

    for (const channel of members) {
      channel.lockstepGroup = groupName.toLowerCase();
      channel.targetVersion = targetVersion;
    }
  } else {
    status = "baseline-unknown";
    reason = `Some ${groupName.toLowerCase()} release comparisons are unavailable (${formatVersionMap(liveVersions)}).`;

    for (const channel of members) {
      channel.lockstepGroup = groupName.toLowerCase();
      channel.targetVersion = targetVersion;
    }
  }

  return {
    channels: [...channelIds],
    status,
    aligned: status === "aligned",
    required: needsSync,
    liveVersions,
    targetVersion,
    reason,
    ...extraMeta,
  };
}

export function applyReleaseVersionParity({
  channels,
  candidateVersion,
  defaultCommands = {},
}) {
  const cloned = channels.map((channel) => ({ ...channel }));
  const byId = new Map(cloned.map((channel) => [channel.id, channel]));

  const desktop = evaluateGroup({
    groupName: "Desktop",
    channelIds: DESKTOP_LOCKSTEP_CHANNEL_IDS,
    byId,
    candidateVersion,
    defaultCommands,
  });

  const androidVersionCode =
    candidateVersion && parseReleaseVersion(candidateVersion) !== null
      ? deriveAndroidVersionCode(candidateVersion)
      : null;

  const mobile = evaluateGroup({
    groupName: "Mobile",
    channelIds: MOBILE_LOCKSTEP_CHANNEL_IDS,
    byId,
    candidateVersion,
    defaultCommands,
    extraMeta: {
      androidVersionCode,
    },
  });

  return {
    channels: cloned,
    parity: {
      policy: RELEASE_VERSION_POLICY,
      desktop,
      mobile,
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

  if (
    receipt.sourceCommit !== undefined &&
    receipt.sourceCommit !== expectedCommit
  ) {
    throw new Error(
      `Release commit parity violation: ${name} built ${String(receipt.sourceCommit)}, expected ${expectedCommit}`,
    );
  }
}

function assertDesktopArches(name, receipt) {
  const arches = Array.isArray(receipt.arches)
    ? receipt.arches
    : receipt.artifacts && typeof receipt.artifacts === "object"
      ? Object.keys(receipt.artifacts)
      : null;

  if (arches === null) {
    return;
  }

  for (const requiredArch of REQUIRED_DESKTOP_ARCHES) {
    if (!arches.includes(requiredArch)) {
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

  const expectedAndroidVersionCode = deriveAndroidVersionCode(expectedVersion);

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
