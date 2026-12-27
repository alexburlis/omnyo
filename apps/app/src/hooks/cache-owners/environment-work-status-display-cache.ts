import {
  environmentStatusResponseSchema,
  type EnvironmentStatusResponse,
} from "@omnyo/server-contract";
import { z } from "zod";
import { getLocalStorage } from "@/lib/browser-storage";
import { serializedByteLength } from "./serialized-byte-length";

export const ENVIRONMENT_WORK_STATUS_DISPLAY_MAX_RECORDS = 32;

export const ENVIRONMENT_WORK_STATUS_DISPLAY_MAX_RECORD_BYTES = 64 * 1024;

export const ENVIRONMENT_WORK_STATUS_DISPLAY_MAX_TOTAL_BYTES = 512 * 1024;

export const ENVIRONMENT_WORK_STATUS_DISPLAY_MAX_AGE_MS = 24 * 60 * 60_000;

const DISPLAY_CACHE_STORAGE_KEY = "omnyo.environmentWorkStatusDisplay.v1";

const DISPLAY_CACHE_VERSION = 1;

const persistedDisplayRecordSchema = z
  .object({
    origin: z.string().min(1),
    environmentId: z.string().min(1),
    mergeBaseBranch: z.string().nullable(),
    savedAt: z.number().int().nonnegative(),
    response: z.unknown(),
  })
  .strict();

const persistedDisplayCacheSchema = z
  .object({
    version: z.literal(DISPLAY_CACHE_VERSION),
    records: z.array(persistedDisplayRecordSchema),
  })
  .strict();

type PersistedDisplayRecord = z.infer<typeof persistedDisplayRecordSchema>;

export interface EnvironmentWorkStatusDisplay {
  response: EnvironmentStatusResponse;
  savedAt: number;
}

interface DisplayScope {
  environmentId: string;
  mergeBaseBranch: string | null;
  origin: string;
}

function resolveDisplayScope(
  environmentId: string,
  mergeBaseBranch: string | null,
): DisplayScope | null {
  if (typeof window === "undefined") return null;

  return { environmentId, mergeBaseBranch, origin: window.location.origin };
}

function isScopeRecord(
  record: PersistedDisplayRecord,
  scope: DisplayScope,
): boolean {
  return (
    record.origin === scope.origin &&
    record.environmentId === scope.environmentId &&
    record.mergeBaseBranch === scope.mergeBaseBranch
  );
}

function readDisplayRecords(storage: Storage): PersistedDisplayRecord[] {
  try {
    const serialized = storage.getItem(DISPLAY_CACHE_STORAGE_KEY);

    if (!serialized) return [];

    const parsed = persistedDisplayCacheSchema.safeParse(
      JSON.parse(serialized),
    );

    if (parsed.success) return parsed.data.records;

    storage.removeItem(DISPLAY_CACHE_STORAGE_KEY);

    return [];
  } catch {
    return [];
  }
}

function writeDisplayRecords(
  storage: Storage,
  records: PersistedDisplayRecord[],
  now: number,
): void {
  const retained = records
    .filter(
      (record) =>
        now - record.savedAt <= ENVIRONMENT_WORK_STATUS_DISPLAY_MAX_AGE_MS,
    )
    .sort((left, right) => right.savedAt - left.savedAt)
    .slice(0, ENVIRONMENT_WORK_STATUS_DISPLAY_MAX_RECORDS);

  let serialized: string | undefined;

  while (retained.length > 0) {
    const candidate = JSON.stringify({
      version: DISPLAY_CACHE_VERSION,
      records: retained,
    });

    if (
      serializedByteLength(candidate) <=
      ENVIRONMENT_WORK_STATUS_DISPLAY_MAX_TOTAL_BYTES
    ) {
      serialized = candidate;
      break;
    }

    retained.pop();
  }

  try {
    if (serialized === undefined) storage.removeItem(DISPLAY_CACHE_STORAGE_KEY);
    else storage.setItem(DISPLAY_CACHE_STORAGE_KEY, serialized);
  } catch {
    return;
  }
}

export function readEnvironmentWorkStatusDisplay(
  environmentId: string,
  mergeBaseBranch: string | null,
): EnvironmentWorkStatusDisplay | null {
  const storage = getLocalStorage();
  const scope = resolveDisplayScope(environmentId, mergeBaseBranch);

  if (!storage || !scope) return null;

  const record = readDisplayRecords(storage).find((candidate) =>
    isScopeRecord(candidate, scope),
  );

  if (
    !record ||
    Date.now() - record.savedAt > ENVIRONMENT_WORK_STATUS_DISPLAY_MAX_AGE_MS
  ) {
    return null;
  }

  const response = environmentStatusResponseSchema.safeParse(record.response);

  return response.success && response.data.outcome === "available"
    ? { response: response.data, savedAt: record.savedAt }
    : null;
}

const ENVIRONMENT_WORK_STATUS_DEDUPE_MS = 60_000;

export function rememberEnvironmentWorkStatusDisplay(
  environmentId: string,
  mergeBaseBranch: string | null,
  response: EnvironmentStatusResponse,
): void {
  const storage = getLocalStorage();
  const scope = resolveDisplayScope(environmentId, mergeBaseBranch);

  if (!storage || !scope) return;

  const now = Date.now();
  const existing = readDisplayRecords(storage);
  const previous = existing.find((record) => isScopeRecord(record, scope));

  if (
    previous !== undefined &&
    now - previous.savedAt < ENVIRONMENT_WORK_STATUS_DEDUPE_MS &&
    JSON.stringify(previous.response) === JSON.stringify(response)
  ) {
    return;
  }

  const others = existing.filter((record) => !isScopeRecord(record, scope));

  const record: PersistedDisplayRecord = { ...scope, savedAt: now, response };

  writeDisplayRecords(
    storage,
    response.outcome === "available" &&
      serializedByteLength(JSON.stringify(record)) <=
        ENVIRONMENT_WORK_STATUS_DISPLAY_MAX_RECORD_BYTES
      ? [record, ...others]
      : others,
    now,
  );
}
