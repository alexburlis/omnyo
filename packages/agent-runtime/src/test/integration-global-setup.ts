import { writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  buildPluginHost,
  resolvePluginBuildToolchain,
} from "@omnyo/plugin-build";
import { ensurePluginProcessDataDir } from "@omnyo/process-utils";
import type { NormalizedPluginProviderDeclaration } from "@omnyo/plugin-sdk/internal/host-policy";
import {
  captureFirstPartyProviderDeclarations,
  firstPartyPluginRootDir,
} from "./first-party-provider-declarations.js";
import {
  integrationProviderBridgeManifestPath,
  type IntegrationProviderBridgeManifest,
} from "./integration-provider-bridges.js";

const PROVIDER_BRIDGE_PLUGIN_IDS = [
  "provider-codex",
  "provider-claude-code",
  "provider-pi",
] as const;

function wireCapabilities(
  declaration: NormalizedPluginProviderDeclaration,
): IntegrationProviderBridgeManifest[string]["capabilities"] {
  const { capabilities } = declaration;

  return {
    providerInstallation: declaration.maintenance?.installation ?? false,
    supportsServiceTier: capabilities.supportsServiceTier,
    permissionModes: [...capabilities.permissionModes],
    supportsThreadArchive: capabilities.supportsThreadArchive,
    supportsThreadRename: capabilities.supportsThreadRename,
    fork: capabilities.fork,
  };
}

export async function setup(): Promise<void> {
  const bridgeDataRoot = join(
    tmpdir(),
    "omnyo-agent-runtime-integration-daemon",
  );

  const toolchain = await resolvePluginBuildToolchain(
    join(tmpdir(), "omnyo-plugin-build-toolchain"),
  );

  const entries = await Promise.all(
    PROVIDER_BRIDGE_PLUGIN_IDS.map(async (pluginId) => {
      const rootDir = firstPartyPluginRootDir(pluginId);

      const [declarations, build, dataDir] = await Promise.all([
        captureFirstPartyProviderDeclarations(pluginId),
        buildPluginHost(rootDir, "0.0.0-test", toolchain),
        ensurePluginProcessDataDir({
          daemonDataDir: bridgeDataRoot,
          pluginId,
          kind: "bridge-data",
        }),
      ]);

      return declarations.map((declaration) => [
        declaration.id,
        {
          pluginId,
          dataDir,
          source: {
            kind: "artifact" as const,
            digest: build.artifactDigest,
            artifactPath: build.jsPath,
          },
          providerOptions: declaration.experimental_bridgeOptions ?? {},
          envPassthrough: [...(declaration.env?.passthrough ?? [])],
          capabilities: wireCapabilities(declaration),
        },
      ]);
    }),
  );

  const manifest: IntegrationProviderBridgeManifest = Object.fromEntries(
    entries.flat(),
  );

  await writeFile(
    integrationProviderBridgeManifestPath(),
    JSON.stringify(manifest, null, 2),
  );
}
