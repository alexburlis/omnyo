export type StorageAdmissionRequest = {
  directory: string;
  expectedBytes: number;
  minimumFreeBytes: number;
};

export type StorageAdmission = StorageAdmissionRequest & {
  filesystemDirectory: string;
  availableBytes: number;
  requiredBytes: number;
};

export function assertStorageAdmission(
  request: StorageAdmissionRequest,
): Promise<StorageAdmission>;

export function assertScratchStorageAdmission(
  request: StorageAdmissionRequest,
): Promise<StorageAdmission>;

export function assertBuildStorageAdmission(directory: string): Promise<void>;
