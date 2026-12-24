export function volumeSpace(
  directory: string,
  signal?: AbortSignal,
): Promise<{
  total: bigint;
  available: bigint;
  free: bigint;
}>;
export function storagePolicyDirectories(home?: string): string[];
export function storageGuard(directories?: string[]): Promise<{
  percent: number | null;
  reserveBytes: number;
}>;
export function readPolicyFile(file: string): Promise<unknown>;
