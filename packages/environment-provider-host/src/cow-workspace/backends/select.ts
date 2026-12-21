import type { BackendProbeResult, CowBackendKind } from "../types.js";
import { createConventionalBackend } from "./conventional.js";
import { createLinuxBtrfsBackend } from "./linux-btrfs.js";
import { createMacosApfsBackend } from "./macos-apfs.js";
import type { CommandRunner, CowStorageBackend } from "./types.js";
import { createWindowsVhdxBackend } from "./windows-vhdx.js";

export interface BackendSelectionOptions {
  preferredKind?: CowBackendKind;
  runCommand?: CommandRunner;
  platform?: NodeJS.Platform;
  darwinRelease?: string;
}

export interface BackendSelectionResult {
  selected: CowStorageBackend;
  selectedProbe: BackendProbeResult;
  probes: BackendProbeResult[];
  backendsByKind: Map<CowBackendKind, CowStorageBackend>;
}

/**
 * Instantiates all platform storage backends in preference order.
 */
export function createAllBackends(
  options: BackendSelectionOptions = {},
): CowStorageBackend[] {
  return [
    createMacosApfsBackend({
      variant: "macos-asif",
      runCommand: options.runCommand,
      platform: options.platform,
      darwinRelease: options.darwinRelease,
    }),
    createMacosApfsBackend({
      variant: "macos-sparseimage",
      runCommand: options.runCommand,
      platform: options.platform,
      darwinRelease: options.darwinRelease,
    }),
    createLinuxBtrfsBackend({
      runCommand: options.runCommand,
      platform: options.platform,
    }),
    createWindowsVhdxBackend({
      runCommand: options.runCommand,
      platform: options.platform,
    }),
    createConventionalBackend(),
  ];
}

/**
 * Probes platform storage backends and selects the best supported copy-on-write backend.
 */
export async function selectCowBackend(
  backingDir: string,
  options: BackendSelectionOptions = {},
  signal?: AbortSignal,
): Promise<BackendSelectionResult> {
  const all = createAllBackends(options);
  const backendsByKind = new Map<CowBackendKind, CowStorageBackend>();
  const probes: BackendProbeResult[] = [];

  for (const backend of all) {
    backendsByKind.set(backend.kind, backend);
    probes.push(await backend.probe(backingDir, signal));
  }

  if (options.preferredKind) {
    const preferredProbe = probes.find(
      (item) => item.kind === options.preferredKind,
    );

    const preferredBackend = backendsByKind.get(options.preferredKind);

    if (preferredProbe && preferredBackend && preferredProbe.supported) {
      return {
        selected: preferredBackend,
        selectedProbe: preferredProbe,
        probes,
        backendsByKind,
      };
    }
  }

  const chosenProbe =
    probes.find((item) => item.kind !== "conventional" && item.supported) ??
    probes.find((item) => item.kind === "conventional")!;

  return {
    selected: backendsByKind.get(chosenProbe.kind)!,
    selectedProbe: chosenProbe,
    probes,
    backendsByKind,
  };
}
