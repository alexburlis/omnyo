import type { QueryClient } from "@tanstack/react-query";
import type { DiffPatchEntry } from "@omnyo/server-contract";
import { HEAVY_PAYLOAD_GC_TIME_MS } from "../queries/query-policies";
import {
  environmentDiffPatchQueryKey,
  environmentDiffPatchQueryKeyPrefix,
} from "../queries/query-keys";

export interface PatchQueryIdentity {
  environmentId: string;
  targetType: string | null;
  targetKey: string | null;
}

const MAX_DIFF_PATCH_TARGETS_PER_ENV = 2;

const MAX_DIFF_PATCH_BYTES_PER_ENV = 16 * 1024 * 1024;

function diffPatchTargetKey(
  targetType: string | null,
  targetKey: string | null,
): string {
  return JSON.stringify([targetType, targetKey]);
}

function estimateDiffPatchBytes(entry: DiffPatchEntry): number {
  let total = entry.path.length * 2 + 64;

  for (const [key, value] of Object.entries(entry)) {
    if (typeof value === "string") total += key.length * 2 + value.length * 2;
  }

  return total;
}

const diffPatchEvictionGenerations = new Map<string, number>();

const diffPatchFreshnessGenerations = new Map<string, number>();

let allEnvironmentsEvictionGeneration = 0;

export function getDiffPatchEvictionGeneration(environmentId: string): number {
  return (
    (diffPatchEvictionGenerations.get(environmentId) ?? 0) +
    allEnvironmentsEvictionGeneration
  );
}

export function bumpDiffPatchEvictionGeneration(environmentId: string): void {
  diffPatchEvictionGenerations.set(
    environmentId,
    (diffPatchEvictionGenerations.get(environmentId) ?? 0) + 1,
  );
  bumpDiffPatchFreshnessGeneration(environmentId);
}

export function getDiffPatchFreshnessGeneration(environmentId: string): number {
  return diffPatchFreshnessGenerations.get(environmentId) ?? 0;
}

export function bumpDiffPatchFreshnessGeneration(environmentId: string): void {
  diffPatchFreshnessGenerations.set(
    environmentId,
    getDiffPatchFreshnessGeneration(environmentId) + 1,
  );
}

export function bumpAllDiffPatchEvictionGenerations(): void {
  allEnvironmentsEvictionGeneration += 1;
}

interface ReadDiffPatchEntryArgs {
  queryClient: QueryClient;
  identity: PatchQueryIdentity;
  path: string;
}

const diffPatchFreshnessByClient = new WeakMap<
  QueryClient,
  Map<string, Map<string, number>>
>();

const diffPatchTargetOrderByClient = new WeakMap<
  QueryClient,
  Map<string, string[]>
>();

const diffPatchBytesByClient = new WeakMap<
  QueryClient,
  Map<string, Map<string, number>>
>();

function getDiffPatchTargetOrder(
  queryClient: QueryClient,
  environmentId: string,
): string[] {
  let byEnv = diffPatchTargetOrderByClient.get(queryClient);

  if (byEnv === undefined) {
    byEnv = new Map();
    diffPatchTargetOrderByClient.set(queryClient, byEnv);
  }

  let order = byEnv.get(environmentId);

  if (order === undefined) {
    order = [];
    byEnv.set(environmentId, order);
  }

  return order;
}

function getDiffPatchBytesMap(
  queryClient: QueryClient,
  environmentId: string,
): Map<string, number> {
  let byEnv = diffPatchBytesByClient.get(queryClient);

  if (byEnv === undefined) {
    byEnv = new Map();
    diffPatchBytesByClient.set(queryClient, byEnv);
  }

  let bytes = byEnv.get(environmentId);

  if (bytes === undefined) {
    bytes = new Map();
    byEnv.set(environmentId, bytes);
  }

  return bytes;
}

function touchDiffPatchTarget(
  queryClient: QueryClient,
  environmentId: string,
  targetId: string,
): void {
  const order = getDiffPatchTargetOrder(queryClient, environmentId);
  const index = order.indexOf(targetId);

  if (index >= 0) order.splice(index, 1);
  order.push(targetId);
}

function evictTargetEntries(
  queryClient: QueryClient,
  environmentId: string,
  targetId: string,
): void {
  const entries = getDiffPatchFreshnessEntries(queryClient, environmentId);
  const bytes = getDiffPatchBytesMap(queryClient, environmentId);

  for (const key of Array.from(entries.keys())) {
    const [targetType, targetKey, path] = JSON.parse(key) as [
      string | null,
      string | null,
      string,
    ];

    if (diffPatchTargetKey(targetType, targetKey) !== targetId) continue;

    entries.delete(key);
    bytes.delete(key);
    queryClient.removeQueries({
      exact: true,
      queryKey: environmentDiffPatchQueryKey(
        environmentId,
        targetType,
        targetKey,
        path,
      ),
    });
  }
}

function enforceDiffPatchBudget(
  queryClient: QueryClient,
  environmentId: string,
  activeTargetId: string,
): void {
  const order = getDiffPatchTargetOrder(queryClient, environmentId);

  while (order.length > MAX_DIFF_PATCH_TARGETS_PER_ENV) {
    const oldest = order.shift();

    if (oldest === undefined || oldest === activeTargetId) break;
    evictTargetEntries(queryClient, environmentId, oldest);
  }

  const bytes = getDiffPatchBytesMap(queryClient, environmentId);
  const entries = getDiffPatchFreshnessEntries(queryClient, environmentId);
  let totalBytes = 0;

  for (const size of bytes.values()) totalBytes += size;

  if (totalBytes <= MAX_DIFF_PATCH_BYTES_PER_ENV) return;

  for (const key of Array.from(bytes.keys())) {
    if (totalBytes <= MAX_DIFF_PATCH_BYTES_PER_ENV) break;

    const [targetType, targetKey, path] = JSON.parse(key) as [
      string | null,
      string | null,
      string,
    ];

    totalBytes -= bytes.get(key) ?? 0;
    bytes.delete(key);
    entries.delete(key);
    queryClient.removeQueries({
      exact: true,
      queryKey: environmentDiffPatchQueryKey(
        environmentId,
        targetType,
        targetKey,
        path,
      ),
    });
  }
}

function getDiffPatchFreshnessEntries(
  queryClient: QueryClient,
  environmentId: string,
): Map<string, number> {
  let entriesByEnvironment = diffPatchFreshnessByClient.get(queryClient);

  if (entriesByEnvironment === undefined) {
    entriesByEnvironment = new Map();
    diffPatchFreshnessByClient.set(queryClient, entriesByEnvironment);
  }

  let entries = entriesByEnvironment.get(environmentId);

  if (entries === undefined) {
    entries = new Map();
    entriesByEnvironment.set(environmentId, entries);
  }

  return entries;
}

function diffPatchEntryFreshnessKey(
  identity: PatchQueryIdentity,
  path: string,
): string {
  return JSON.stringify([identity.targetType, identity.targetKey, path]);
}

export function isDiffPatchEntryFresh({
  queryClient,
  identity,
  path,
}: ReadDiffPatchEntryArgs): boolean {
  const freshnessGeneration = getDiffPatchFreshnessGeneration(
    identity.environmentId,
  );

  const entryGeneration = getDiffPatchFreshnessEntries(
    queryClient,
    identity.environmentId,
  ).get(diffPatchEntryFreshnessKey(identity, path));

  return entryGeneration === undefined
    ? freshnessGeneration === 0
    : entryGeneration === freshnessGeneration;
}

export function readDiffPatchEntry({
  queryClient,
  identity,
  path,
}: ReadDiffPatchEntryArgs): DiffPatchEntry | undefined {
  return queryClient.getQueryData<DiffPatchEntry>(
    environmentDiffPatchQueryKey(
      identity.environmentId,
      identity.targetType,
      identity.targetKey,
      path,
    ),
  );
}

interface WriteDiffPatchEntryArgs {
  queryClient: QueryClient;
  identity: PatchQueryIdentity;
  entry: DiffPatchEntry;
  freshnessGeneration?: number;
}

export function writeDiffPatchEntry({
  queryClient,
  identity,
  entry,
  freshnessGeneration = getDiffPatchFreshnessGeneration(identity.environmentId),
}: WriteDiffPatchEntryArgs): void {
  const queryKey = environmentDiffPatchQueryKey(
    identity.environmentId,
    identity.targetType,
    identity.targetKey,
    entry.path,
  );

  const hasActiveLease =
    (getDiffPatchRetentionLeases(queryClient).get(identity.environmentId)
      ?.readers ?? 0) > 0;

  queryClient.getQueryCache().build(queryClient, {
    queryKey,
    gcTime: hasActiveLease ? Infinity : HEAVY_PAYLOAD_GC_TIME_MS,
  });
  queryClient.setQueryData<DiffPatchEntry>(queryKey, entry);
  const entryKey = diffPatchEntryFreshnessKey(identity, entry.path);
  getDiffPatchFreshnessEntries(queryClient, identity.environmentId).set(
    entryKey,
    freshnessGeneration,
  );
  const bytes = getDiffPatchBytesMap(queryClient, identity.environmentId);
  bytes.delete(entryKey);
  bytes.set(entryKey, estimateDiffPatchBytes(entry));
  const targetId = diffPatchTargetKey(identity.targetType, identity.targetKey);
  touchDiffPatchTarget(queryClient, identity.environmentId, targetId);
  enforceDiffPatchBudget(queryClient, identity.environmentId, targetId);
}

export function pruneDiffPatchEntries({
  queryClient,
  identity,
  paths,
}: {
  queryClient: QueryClient;
  identity: PatchQueryIdentity;
  paths: readonly string[];
}): void {
  const retainedPaths = new Set(paths);

  const activeTargetId = diffPatchTargetKey(
    identity.targetType,
    identity.targetKey,
  );

  touchDiffPatchTarget(queryClient, identity.environmentId, activeTargetId);

  const entries = getDiffPatchFreshnessEntries(
    queryClient,
    identity.environmentId,
  );

  const bytes = getDiffPatchBytesMap(queryClient, identity.environmentId);

  for (const key of Array.from(entries.keys())) {
    const [targetType, targetKey, path] = JSON.parse(key) as [
      string | null,
      string | null,
      string,
    ];

    if (
      targetType !== identity.targetType ||
      targetKey !== identity.targetKey ||
      retainedPaths.has(path)
    ) {
      continue;
    }

    entries.delete(key);
    bytes.delete(key);
    queryClient.removeQueries({
      exact: true,
      queryKey: environmentDiffPatchQueryKey(
        identity.environmentId,
        identity.targetType,
        identity.targetKey,
        path,
      ),
    });
  }

  enforceDiffPatchBudget(queryClient, identity.environmentId, activeTargetId);
}

interface DiffPatchRetentionLease {
  readers: number;
  evictionTimer: ReturnType<typeof setTimeout> | null;
}

const diffPatchRetentionLeases = new WeakMap<
  QueryClient,
  Map<string, DiffPatchRetentionLease>
>();

function getDiffPatchRetentionLeases(
  queryClient: QueryClient,
): Map<string, DiffPatchRetentionLease> {
  let leases = diffPatchRetentionLeases.get(queryClient);

  if (leases === undefined) {
    leases = new Map();
    diffPatchRetentionLeases.set(queryClient, leases);
  }

  return leases;
}

export function retainDiffPatchQueries({
  queryClient,
  environmentId,
}: {
  queryClient: QueryClient;
  environmentId: string;
}): () => void {
  const leases = getDiffPatchRetentionLeases(queryClient);
  let lease = leases.get(environmentId);

  if (lease === undefined) {
    lease = { readers: 0, evictionTimer: null };
    leases.set(environmentId, lease);
  }

  if (lease.evictionTimer !== null) {
    clearTimeout(lease.evictionTimer);
    lease.evictionTimer = null;
  }

  lease.readers += 1;
  let released = false;

  return () => {
    if (released) {
      return;
    }

    released = true;
    lease.readers -= 1;

    if (lease.readers > 0) {
      return;
    }

    lease.evictionTimer = setTimeout(() => {
      lease.evictionTimer = null;

      if (lease.readers > 0) {
        return;
      }

      leases.delete(environmentId);
      bumpDiffPatchEvictionGeneration(environmentId);
      diffPatchFreshnessByClient.get(queryClient)?.delete(environmentId);
      diffPatchTargetOrderByClient.get(queryClient)?.delete(environmentId);
      diffPatchBytesByClient.get(queryClient)?.delete(environmentId);
      diffPatchEvictionGenerations.delete(environmentId);
      diffPatchFreshnessGenerations.delete(environmentId);
      queryClient.removeQueries({
        queryKey: environmentDiffPatchQueryKeyPrefix(environmentId),
      });
    }, HEAVY_PAYLOAD_GC_TIME_MS);
  };
}
