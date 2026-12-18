import type { PrivateReleaseInfo } from "../../src/private-update-config.js";
import type { PrivateUpdateArtifact } from "../../src/private-update-install.js";

export async function inspectFixtureArtifact({
  release,
}: {
  release: PrivateReleaseInfo;
}): Promise<PrivateUpdateArtifact> {
  const { appId, teamId, runtimeVersion, protocolVersion } =
    release.omnyoPrivate;

  return {
    version: release.version,
    appId,
    teamId,
    runtimeVersion,
    protocolVersion,
    sha512: release.files[0]!.sha512,
    runtimeSha256: "a".repeat(64),
  };
}
