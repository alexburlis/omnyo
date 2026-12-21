export { createConventionalBackend } from "./conventional.js";

export {
  createLinuxBtrfsBackend,
  type LinuxBtrfsBackendOptions,
} from "./linux-btrfs.js";

export {
  createMacosApfsBackend,
  type MacosApfsBackendOptions,
} from "./macos-apfs.js";

export {
  createAllBackends,
  selectCowBackend,
  type BackendSelectionOptions,
  type BackendSelectionResult,
} from "./select.js";

export {
  defaultCommandRunner,
  type CloneImageArgs,
  type CommandResult,
  type CommandRunner,
  type CowStorageBackend,
  type CreateBlankImageArgs,
  type InspectMountArgs,
  type MountImageArgs,
  type UnmountImageArgs,
} from "./types.js";

export {
  createWindowsVhdxBackend,
  type WindowsVhdxBackendOptions,
} from "./windows-vhdx.js";
