export function withPublicationLock<T>(
  root: string,
  operation: () => Promise<T>,
  timeoutMs?: number,
): Promise<T>;
export function withPublicationReceiptLock<T>(
  root: string,
  operation: () => Promise<T>,
): Promise<T>;
export function publicationReceiptPath(
  root: string,
  receipt: { id: string; sourceCommit: string; version: string },
): string;
export function readPublicationReceipt(
  root: string,
  marker: {
    jobId: string;
    sourceCommit: string;
    version: string;
    receiptPath: string;
    receiptKind?: string;
  },
  sourceCommit: string,
): Promise<{ value: unknown; sha256: string }>;
export function acquirePublicationReader(
  root: string,
  sourceCommit: string,
): Promise<() => Promise<void>>;
export function verifyDesktopPublication(
  root: string,
  manifest: unknown,
): Promise<void>;
export function runtimePublicationTreeDigest(root: string): Promise<string>;
export function assertPublicationStorageBudget(
  root: string,
  expectedBytes: number,
  limitBytes: number,
): Promise<{
  retainedBytes: number;
  expectedBytes: number;
  limitBytes: number;
}>;
