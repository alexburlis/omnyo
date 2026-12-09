import type { QueryClient } from "@tanstack/react-query";
import type { SetStateAction, WritableAtom } from "jotai";
import { getDefaultStore } from "jotai";
import {
  getUiPreferenceDefault,
  parseUiPreferenceValue,
  type UiPreferenceEntry,
  type UiPreferenceKey,
  type UiPreferenceValue,
} from "@omnyo/domain";
import type { UiPreferencesResponse } from "@omnyo/server-contract";
import { appToast } from "@/components/ui/app-toast";
import {
  getCachedUiPreferences,
  invalidateCachedUiPreferences,
  setCachedUiPreferences,
} from "@/hooks/cache-owners/ui-preferences-cache-owner";
import { OmnyoHttpError, sdk } from "../sdk";

type JotaiStore = ReturnType<typeof getDefaultStore>;

type ValueAtom<Key extends UiPreferenceKey> = WritableAtom<
  UiPreferenceValue<Key>,
  [UiPreferenceValue<Key>],
  void
>;

interface RegisteredPreference<Key extends UiPreferenceKey> {
  valueAtom: ValueAtom<Key>;
}

type PreferenceSyncState<Key extends UiPreferenceKey> =
  | { kind: "idle" }
  | {
      kind: "writing";
      inFlight: Promise<void>;
      pending: SetStateAction<UiPreferenceValue<Key>>[] | null;
    };

interface UiPreferencesSyncContext {
  queryClient: QueryClient;
  store: JotaiStore;
}

const MAX_WRITE_ATTEMPTS = 2;

const registry = new Map<
  UiPreferenceKey,
  RegisteredPreference<UiPreferenceKey>
>();

const syncStates = new Map<
  UiPreferenceKey,
  PreferenceSyncState<UiPreferenceKey>
>();

let context: UiPreferencesSyncContext | null = null;

let syncFailureNotified = false;

const syncStateListeners = new Set<() => void>();

function getSyncState<Key extends UiPreferenceKey>(
  key: Key,
): PreferenceSyncState<Key> {
  return (syncStates.get(key) ?? { kind: "idle" }) as PreferenceSyncState<Key>;
}

function setSyncState<Key extends UiPreferenceKey>(
  key: Key,
  state: PreferenceSyncState<Key>,
): void {
  const previousKind = syncStates.get(key)?.kind ?? "idle";

  if (state.kind === "idle") {
    syncStates.delete(key);
  } else {
    syncStates.set(key, state as PreferenceSyncState<UiPreferenceKey>);
  }

  if (previousKind !== state.kind) {
    for (const listener of syncStateListeners) listener();
  }
}

export function subscribeUiPreferenceSyncState(
  listener: () => void,
): () => void {
  syncStateListeners.add(listener);

  return () => {
    syncStateListeners.delete(listener);
  };
}

function areUiPreferenceValuesEqual(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

export function importUiPreferenceValueV1<Key extends UiPreferenceKey>(
  key: Key,
  value: unknown,
): UiPreferenceValue<Key> {
  const parsed = parseUiPreferenceValue(key, value);

  if (!parsed.success)
    throw new Error(`Invalid UI preference ${key}: ${parsed.message}`);

  return parsed.value;
}

function applyOperations<Key extends UiPreferenceKey>(
  operations: readonly SetStateAction<UiPreferenceValue<Key>>[],
  base: UiPreferenceValue<Key>,
): UiPreferenceValue<Key> {
  return operations.reduce<UiPreferenceValue<Key>>(
    (value, update) => (typeof update === "function" ? update(value) : update),
    base,
  );
}

function composeOperation<Key extends UiPreferenceKey>(
  operations: readonly SetStateAction<UiPreferenceValue<Key>>[],
  operation: SetStateAction<UiPreferenceValue<Key>>,
): SetStateAction<UiPreferenceValue<Key>>[] {
  return typeof operation === "function"
    ? [...operations, operation]
    : [operation];
}

export function registerSyncedUiPreference<Key extends UiPreferenceKey>(
  key: Key,
  registration: RegisteredPreference<Key>,
): void {
  registry.set(key, registration as RegisteredPreference<UiPreferenceKey>);

  if (context === null) return;
  const cached = getCachedUiPreferences(context.queryClient);

  if (cached !== undefined) {
    reconcileUiPreference(context, key, registration.valueAtom, cached);
  }
}

export function startUiPreferencesSync(
  nextContext: UiPreferencesSyncContext,
): () => void {
  context = nextContext;
  const cached = getCachedUiPreferences(nextContext.queryClient);

  if (cached !== undefined) reconcileUiPreferences(cached);

  return () => {
    if (context === nextContext) context = null;
  };
}

export function hasPendingUiPreferenceWrite(key: UiPreferenceKey): boolean {
  return getSyncState(key).kind === "writing";
}

export function resolveEffectiveUiPreferenceValue<Key extends UiPreferenceKey>(
  key: Key,
  args: {
    atomValue: UiPreferenceValue<Key>;
    queryData: UiPreferencesResponse | undefined;
    hasPendingWrite: boolean;
  },
): UiPreferenceValue<Key> {
  if (args.hasPendingWrite) {
    return importUiPreferenceValueV1(key, args.atomValue);
  }

  const entry = args.queryData?.preferences[key];

  if (entry !== undefined) {
    return importUiPreferenceValueV1(key, entry.value);
  }

  return importUiPreferenceValueV1(key, args.atomValue);
}

export function readEffectiveUiPreferenceValue<Key extends UiPreferenceKey>(
  key: Key,
  queryClient: QueryClient,
  store: JotaiStore,
): UiPreferenceValue<Key> {
  const registered = registry.get(key) as RegisteredPreference<Key> | undefined;

  const atomValue =
    registered === undefined
      ? getUiPreferenceDefault(key)
      : store.get(registered.valueAtom);

  return resolveEffectiveUiPreferenceValue(key, {
    atomValue,
    queryData: getCachedUiPreferences(queryClient),
    hasPendingWrite: hasPendingUiPreferenceWrite(key),
  });
}

export function reconcileUiPreferences(response: UiPreferencesResponse): void {
  if (context === null) return;

  for (const [key, { valueAtom }] of registry) {
    reconcileUiPreference(context, key, valueAtom, response);
  }
}

function reconcileUiPreference<Key extends UiPreferenceKey>(
  activeContext: UiPreferencesSyncContext,
  key: Key,
  valueAtom: ValueAtom<Key>,
  response: UiPreferencesResponse,
): void {
  const state = getSyncState(key);

  if (state.kind === "writing") return;
  const entry = response.preferences[key];

  if (entry === undefined) return;
  const value = importUiPreferenceValueV1(key, entry.value);

  const cachedEntry = getCachedUiPreferences(activeContext.queryClient)
    ?.preferences[key];

  if (cachedEntry !== undefined && cachedEntry.revision > entry.revision)
    return;

  if (areUiPreferenceValuesEqual(activeContext.store.get(valueAtom), value)) {
    return;
  }

  activeContext.store.set(valueAtom, value);
}

export function scheduleUiPreferenceWrite<Key extends UiPreferenceKey>(
  key: Key,
  update: SetStateAction<UiPreferenceValue<Key>>,
): void {
  if (context === null) return;
  const state = getSyncState(key);

  if (state.kind === "writing") {
    state.pending = composeOperation(state.pending ?? [], update);

    return;
  }

  void flushUiPreference(key, [update]);
}

async function readCurrentUiPreferences(
  queryClient: QueryClient,
): Promise<UiPreferencesResponse> {
  const cached = getCachedUiPreferences(queryClient);

  if (cached !== undefined) return cached;

  return refetchUiPreferences(queryClient);
}

async function refetchUiPreferences(
  queryClient: QueryClient,
): Promise<UiPreferencesResponse> {
  const response = await sdk.system.uiPreferences.list();
  syncFailureNotified = false;
  setCachedUiPreferences(queryClient, response);

  return response;
}

function isUiPreferenceConflict(error: unknown): boolean {
  return error instanceof OmnyoHttpError && error.status === 409;
}

function recordServerEntry<Key extends UiPreferenceKey>(
  queryClient: QueryClient,
  key: Key,
  entry: UiPreferenceEntry<Key>,
): void {
  const cached = getCachedUiPreferences(queryClient);

  if (
    cached === undefined ||
    (cached.preferences[key]?.revision ?? -1) >= entry.revision
  ) {
    return;
  }

  setCachedUiPreferences(queryClient, {
    preferences: {
      ...cached.preferences,
      [key]: { ...entry, value: importUiPreferenceValueV1(key, entry.value) },
    },
  });
}

async function writeUiPreference<Key extends UiPreferenceKey>(
  queryClient: QueryClient,
  key: Key,
  operations: readonly SetStateAction<UiPreferenceValue<Key>>[],
): Promise<void> {
  let base = (await readCurrentUiPreferences(queryClient)).preferences[key];

  for (let attempt = 1; attempt <= MAX_WRITE_ATTEMPTS; attempt++) {
    if (base === undefined) return;

    const value = importUiPreferenceValueV1(
      key,
      applyOperations(operations, importUiPreferenceValueV1(key, base.value)),
    );

    if (base.revision > 0 && areUiPreferenceValuesEqual(value, base.value)) {
      return;
    }

    try {
      const response = await sdk.system.uiPreferences.set({
        expectedRevision: base.revision,
        key,
        value,
      });

      syncFailureNotified = false;
      recordServerEntry(queryClient, key, {
        revision: response.revision,
        value: response.value,
      });

      return;
    } catch (error) {
      if (!isUiPreferenceConflict(error)) throw error;
    }

    base = (await refetchUiPreferences(queryClient)).preferences[key];
  }
}

function notifySyncFailure(error: unknown): void {
  if (syncFailureNotified) return;
  syncFailureNotified = true;
  appToast.error("Couldn’t sync preferences", {
    description:
      error instanceof Error ? error.message : "Changes stay on this device.",
  });
}

async function flushUiPreference<Key extends UiPreferenceKey>(
  key: Key,
  operations: SetStateAction<UiPreferenceValue<Key>>[],
): Promise<void> {
  const activeContext = context;

  if (activeContext === null || getSyncState(key).kind === "writing") {
    return;
  }

  let failed = false;

  const writingState: Extract<PreferenceSyncState<Key>, { kind: "writing" }> = {
    kind: "writing",
    inFlight: Promise.resolve(),
    pending: null,
  };

  const run = writeUiPreference(activeContext.queryClient, key, operations)
    .catch((error: unknown) => {
      failed = true;
      notifySyncFailure(error);
      invalidateCachedUiPreferences(activeContext.queryClient);
    })
    .finally(() => {
      const nextPending = writingState.pending;
      setSyncState(key, { kind: "idle" });

      if (nextPending !== null) {
        void flushUiPreference(key, nextPending);

        return;
      }

      if (failed) return;
      const cached = getCachedUiPreferences(activeContext.queryClient);

      if (cached !== undefined) reconcileUiPreferences(cached);
    });

  writingState.inFlight = run;
  setSyncState(key, writingState);
  await run;
}

export async function waitForUiPreferenceWrites(): Promise<void> {
  let settled = false;

  while (!settled) {
    settled = true;

    for (const state of syncStates.values()) {
      if (state.kind === "writing") {
        settled = false;
        await state.inFlight;
      }
    }
  }
}

export function resetUiPreferencesSyncForTest(): void {
  syncStates.clear();
  syncStateListeners.clear();
  context = null;
  syncFailureNotified = false;
}
