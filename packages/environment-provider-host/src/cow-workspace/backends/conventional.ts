import { WorkspaceError } from "../../git.js";
import type {
  BackendProbeResult,
  FileStorageInfo,
  MountInfo,
} from "../types.js";
import type { CowStorageBackend } from "./types.js";

/**
 * Explicit conventional worktree fallback descriptor when no CoW disk-image backend is supported.
 */
export function createConventionalBackend(): CowStorageBackend {
  function unsupported(): never {
    throw new WorkspaceError(
      "cow_backend_unsupported",
      "Conventional backend does not create or mount copy-on-write disk images.",
    );
  }

  return {
    kind: "conventional",
    imageExtension: "",
    usesDiskImageMount: false,
    async probe(): Promise<BackendProbeResult> {
      return {
        kind: "conventional",
        supported: true,
        reason: "Explicit conventional Git worktree mode.",
      };
    },
    createBlankImage: async () => unsupported(),
    cloneImage: async () => unsupported(),
    mountImage: async () => unsupported(),
    unmountImage: async () => unsupported(),
    async inspectMount(): Promise<MountInfo> {
      return {
        mounted: false,
        attached: false,
        mountPoint: null,
        devicePath: null,
        volumeDevicePath: null,
        volumeUuid: null,
        filesystemType: null,
      };
    },
    removeImage: async () => unsupported(),
    async measureImageStorage(): Promise<FileStorageInfo> {
      return {
        logicalBytes: 0,
        allocatedBytes: 0,
        privateBytes: 0,
        privateBytesSource: "allocated-blocks",
      };
    },
  };
}
