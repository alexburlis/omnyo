import { toast } from "sonner";
import { z } from "zod";
import { atom, getDefaultStore, type PrimitiveAtom } from "jotai";

type PreferencesStore = ReturnType<typeof getDefaultStore>;

import {
  defaultPreferences,
  getPreferenceDefault,
  parsePreferenceValue,
  parseStoredPreferenceValue,
  PREFERENCE_KEYS,
  preferencesChangedSignalSchema,
  preferenceWriteReplySchema,
  type PreferenceKey,
  type PreferenceValue,
  type PreferenceValues,
} from "../../shared/preferences.js";

const WRITE_DEBOUNCE_MS = 150;

export function preferencesMirrorStorageKey(pluginId: string): string {
  return `omnyo.${pluginId}.preferences.v1`;
}

const mirrorPayloadSchema = z.record(z.string(), z.unknown());

function parseMirrorPayload(raw: string): Record<string, unknown> {
  try {
    return mirrorPayloadSchema.parse(JSON.parse(raw));
  } catch {
    throw new Error(
      "Saved sidebar preferences are invalid. The original bytes were preserved.",
    );
  }
}

export interface PreferencesRpc {
  call(method: "listPreferences", input: null): Promise<unknown>;
  call(
    method: "setPreference",
    input: { key: PreferenceKey; value: unknown; origin: string },
  ): Promise<unknown>;
}

interface SyncState {
  valueAtoms: Map<PreferenceKey, PrimitiveAtom<unknown>>;
  readyAtom: PrimitiveAtom<boolean>;
  errorAtom: PrimitiveAtom<Error | null>;
  hasServerSnapshot: boolean;
  serverValues: Partial<PreferenceValues>;
  pendingWrites: Map<
    PreferenceKey,
    { timer: number | null; inFlight: boolean; value: unknown }
  >;
  rpc: PreferencesRpc | null;
  store: PreferencesStore | null;
  pluginId: string | null;
  hydrateGeneration: number;
  origin: string;
}

function createOrigin(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

function createSyncState(): SyncState {
  return {
    valueAtoms: new Map(),
    readyAtom: atom(false),
    errorAtom: atom<Error | null>(null),
    hasServerSnapshot: false,
    serverValues: {},
    pendingWrites: new Map(),
    rpc: null,
    store: null,
    pluginId: null,
    hydrateGeneration: 0,
    origin: createOrigin(),
  };
}

const state = createSyncState();

function activeStore(): PreferencesStore {
  return state.store ?? getDefaultStore();
}

export function attachPreferencesStore(
  store: PreferencesStore,
  pluginId: string,
): void {
  state.store = store;
  state.pluginId = pluginId;
}

function mirrorStorageKey(): string | null {
  return state.pluginId === null
    ? null
    : preferencesMirrorStorageKey(state.pluginId);
}

function logPrefix(): string {
  return state.pluginId === null ? "" : `${state.pluginId}: `;
}

function valueAtomFor<Key extends PreferenceKey>(
  key: Key,
): PrimitiveAtom<PreferenceValue<Key>> {
  let existing = state.valueAtoms.get(key);

  if (existing === undefined) {
    existing = atom<unknown>(getPreferenceDefault(key));
    state.valueAtoms.set(key, existing);
  }

  return existing as PrimitiveAtom<PreferenceValue<Key>>;
}

export function preferenceValueAtom<Key extends PreferenceKey>(
  key: Key,
): PrimitiveAtom<PreferenceValue<Key>> {
  return valueAtomFor(key);
}

export function preferencesReadyAtom(): PrimitiveAtom<boolean> {
  return state.readyAtom;
}

export function preferencesErrorAtom(): PrimitiveAtom<Error | null> {
  return state.errorAtom;
}

export function reportPreferencesSyncError(error: unknown): void {
  const failure =
    error instanceof Error
      ? error
      : new Error("Could not load saved sidebar preferences.");

  activeStore().set(state.errorAtom, failure);
  activeStore().set(state.readyAtom, false);

  if (state.pluginId !== null)
    toast.error("Sidebar preferences need attention", {
      id: `${state.pluginId}:preferences-sync`,
      description: failure.message,
    });
}

export function clearPreferencesSyncError(): void {
  activeStore().set(state.errorAtom, null);
  activeStore().set(state.readyAtom, false);
}

function readMirror(storage: Storage | null): Partial<PreferenceValues> | null {
  const storageKey = mirrorStorageKey();

  if (storage === null || storageKey === null) return null;
  const raw = storage.getItem(storageKey);

  if (raw === null) return null;
  const parsed = parseMirrorPayload(raw);
  const values: Partial<PreferenceValues> = {};

  for (const key of PREFERENCE_KEYS) {
    const candidate = parsed[key];

    if (candidate === undefined) continue;
    const result = parseStoredPreferenceValue(key, candidate);

    if (result.success)
      (values as Record<PreferenceKey, unknown>)[key] = result.value;
  }

  return values;
}

function writeMirror(
  storage: Storage | null,
  changedKeys: readonly PreferenceKey[],
): void {
  const storageKey = mirrorStorageKey();

  if (storage === null || storageKey === null) return;
  const raw = storage.getItem(storageKey);
  const snapshot = raw === null ? {} : parseMirrorPayload(raw);
  const store = activeStore();

  for (const key of PREFERENCE_KEYS) {
    if (
      !changedKeys.includes(key) &&
      snapshot[key] !== undefined &&
      !parseStoredPreferenceValue(key, snapshot[key]).success
    )
      continue;

    snapshot[key] = store.get(valueAtomFor(key));
  }

  const serialized = JSON.stringify(snapshot);
  storage.setItem(storageKey, serialized);

  if (storage.getItem(storageKey) !== serialized)
    throw new Error("Saved sidebar preferences could not be verified.");
}

let mirrorStorageOverride: Storage | null | undefined;

function mirrorStorage(): Storage | null {
  if (mirrorStorageOverride !== undefined) return mirrorStorageOverride;

  try {
    return typeof window === "undefined" ? null : (window.localStorage ?? null);
  } catch {
    return null;
  }
}

export function setPreferencesMirrorStorageForTest(
  storage: Storage | null | undefined,
): void {
  mirrorStorageOverride = storage;
}

function applyValues(values: Partial<PreferenceValues>): void {
  const store = activeStore();

  for (const key of PREFERENCE_KEYS) {
    const value = values[key];

    if (value === undefined) continue;

    if (state.pendingWrites.has(key)) continue;
    store.set(valueAtomFor(key), value);
  }
}

export function hydratePreferencesFromMirror(): boolean {
  const mirrored = readMirror(mirrorStorage());

  if (mirrored === null) return false;
  applyValues(mirrored);

  return true;
}

export async function hydratePreferences(rpc: PreferencesRpc): Promise<void> {
  state.rpc = rpc;
  const generation = ++state.hydrateGeneration;
  const response = await rpc.call("listPreferences", null);

  if (generation !== state.hydrateGeneration) return;

  const preferences =
    typeof response === "object" && response !== null
      ? (response as { preferences?: unknown }).preferences
      : undefined;

  const values: Partial<PreferenceValues> = {};

  if (typeof preferences === "object" && preferences !== null) {
    for (const key of PREFERENCE_KEYS) {
      const result = parseStoredPreferenceValue(
        key,
        (preferences as Record<string, unknown>)[key],
      );

      if (result.success) {
        (values as Record<PreferenceKey, unknown>)[key] = result.value;
      }
    }
  }

  state.hasServerSnapshot = true;
  state.serverValues = values;
  applyValues({ ...defaultPreferences(), ...values });

  try {
    writeMirror(mirrorStorage(), []);
  } catch (error: unknown) {
    reportPreferencesSyncError(error);
    throw error;
  }

  activeStore().set(state.errorAtom, null);
  activeStore().set(state.readyAtom, true);

  if (state.pluginId !== null)
    toast.dismiss(`${state.pluginId}:preferences-sync`);
}

export function applyRemotePreferenceSignal(payload: unknown): void {
  try {
    const parsed = preferencesChangedSignalSchema.safeParse(payload);

    if (!parsed.success) return;
    const { key, value, origin } = parsed.data;

    if (origin === state.origin) return;
    const result = parsePreferenceValue(key, value);

    if (!result.success) return;
    const values = { [key]: result.value } as Partial<PreferenceValues>;
    state.serverValues = { ...state.serverValues, ...values };
    applyValues(state.hasServerSnapshot ? state.serverValues : values);
    writeMirror(mirrorStorage(), [key]);
  } catch (error: unknown) {
    reportPreferencesSyncError(error);
    throw error;
  }
}

function flushWrite(key: PreferenceKey): void {
  const pending = state.pendingWrites.get(key);

  if (pending === undefined) return;
  pending.timer = null;

  if (pending.inFlight) return;
  const rpc = state.rpc;

  if (rpc === null) {
    state.pendingWrites.delete(key);

    return;
  }

  pending.inFlight = true;
  const value = pending.value;
  void rpc
    .call("setPreference", { key, value, origin: state.origin })
    .then((response: unknown) => {
      const reply = preferenceWriteReplySchema.safeParse(response);

      if (!reply.success || reply.data.key !== key)
        throw new Error(
          "Preference write acknowledgement did not match its requested field.",
        );
      const actual = parsePreferenceValue(key, reply.data.value);
      const requested = parsePreferenceValue(key, value);

      if (
        !actual.success ||
        !requested.success ||
        JSON.stringify(actual.value) !== JSON.stringify(requested.value)
      )
        throw new Error(
          "Preference write acknowledgement did not match its requested value.",
        );
      const values = { [key]: actual.value } as Partial<PreferenceValues>;
      state.serverValues = { ...state.serverValues, ...values };

      if (state.hasServerSnapshot) applyValues(state.serverValues);
      writeMirror(mirrorStorage(), [key]);
    })
    .catch((error: unknown) => {
      reportPreferencesSyncError(error);
      console.warn(
        `${logPrefix()}saving preference ${key} failed: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    })
    .finally(() => {
      const current = state.pendingWrites.get(key);

      if (current !== pending) return;

      current.inFlight = false;

      if (current.timer !== null) return;

      if (!Object.is(current.value, value)) {
        flushWrite(key);

        return;
      }

      state.pendingWrites.delete(key);
    });
}

export function schedulePreferenceWrite(
  key: PreferenceKey,
  value: unknown,
): void {
  writeMirror(mirrorStorage(), [key]);
  let pending = state.pendingWrites.get(key);

  if (pending === undefined) {
    pending = { timer: null, inFlight: false, value };
    state.pendingWrites.set(key, pending);
  }

  pending.value = value;

  if (pending.timer !== null) window.clearTimeout(pending.timer);
  pending.timer = window.setTimeout(() => flushWrite(key), WRITE_DEBOUNCE_MS);
}

export async function flushPreferenceWritesForTest(): Promise<void> {
  for (const [key, pending] of [...state.pendingWrites]) {
    if (pending.timer !== null) {
      window.clearTimeout(pending.timer);
      flushWrite(key);
    }
  }

  await Promise.resolve();
  await Promise.resolve();
}

export function resetPreferencesSyncForTest(): void {
  for (const pending of state.pendingWrites.values()) {
    if (pending.timer !== null) window.clearTimeout(pending.timer);
  }

  state.pendingWrites.clear();
  state.rpc = null;
  state.hasServerSnapshot = false;
  state.serverValues = {};
  state.hydrateGeneration += 1;
  const store = activeStore();

  for (const key of PREFERENCE_KEYS) {
    store.set(valueAtomFor(key), getPreferenceDefault(key));
  }

  store.set(state.readyAtom, false);
  store.set(state.errorAtom, null);
  state.store = null;
  state.pluginId = null;
}
