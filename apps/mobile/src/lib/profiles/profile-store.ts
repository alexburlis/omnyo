import {
  migrateLegacyPrivateServerUrl,
  migrateLegacyRelayServerUrl,
} from "@omnyo/connect-client";
import { z } from "zod";
import {
  serverProfileSchema,
  type NewServerProfile,
  type ServerProfile,
  type ServerProfilePatch,
} from "./profile";
import {
  SECURE_STORAGE_MAX_VALUE_BYTES,
  utf8ByteLength,
  type SecureStorageLike,
} from "./secure-storage";

export const PROFILE_INDEX_STORAGE_KEY = "omnyo.profiles.index";

const PROFILE_STORAGE_KEY_PREFIX = "omnyo.profile.";

const profileIndexSchema = z
  .object({
    ids: z.array(z.string().min(1)),
    activeProfileId: z.string().min(1).nullable(),
  })
  .strict()
  .refine(
    (index) =>
      new Set(index.ids).size === index.ids.length &&
      (index.activeProfileId === null ||
        index.ids.includes(index.activeProfileId)),
  );

type ProfileIndex = z.infer<typeof profileIndexSchema>;

function parseProfileIndex(raw: string): ProfileIndex {
  try {
    return profileIndexSchema.parse(JSON.parse(raw));
  } catch {
    throw new Error(
      "Saved server profile index is invalid; no profiles were replaced.",
    );
  }
}

export function profileStorageKey(profileId: string): string {
  return `${PROFILE_STORAGE_KEY_PREFIX}${profileId}`;
}

export type ProfileStoreStatus = "idle" | "loading" | "ready" | "error";

export interface ProfileStoreState {
  status: ProfileStoreStatus;
  profiles: readonly ServerProfile[];
  activeProfileId: string | null;
  loadError: string | null;
}

export interface ProfileStore {
  load(): Promise<ProfileStoreState>;
  getSnapshot(): ProfileStoreState;
  subscribe(listener: () => void): () => void;
  listProfiles(): readonly ServerProfile[];
  addProfile(input: NewServerProfile): Promise<ServerProfile>;
  updateProfile(id: string, patch: ServerProfilePatch): Promise<ServerProfile>;
  removeProfile(id: string): Promise<void>;
  setActiveProfile(id: string | null): Promise<void>;
}

export interface CreateProfileStoreDeps {
  storage: SecureStorageLike;
  now?: () => number;
  generateId?: () => string;
  beforeDeactivate?: (profile: ServerProfile) => Promise<void>;
}

function defaultGenerateId(): string {
  const bytes = new Uint8Array(12);
  globalThis.crypto.getRandomValues(bytes);

  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function withoutUndefined<T extends object>(value: T): T {
  return Object.fromEntries(
    Object.entries(value).filter(([, v]) => v !== undefined),
  ) as T;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function serializeProfile(profile: ServerProfile): string {
  const json = JSON.stringify(profile);
  const bytes = utf8ByteLength(json);

  if (bytes > SECURE_STORAGE_MAX_VALUE_BYTES) {
    throw new Error(
      `Profile "${profile.label}" is too large to store securely (${bytes} bytes > ${SECURE_STORAGE_MAX_VALUE_BYTES}).`,
    );
  }

  return json;
}

function parseIndex(raw: string | null): ProfileIndex {
  if (raw === null) return { ids: [], activeProfileId: null };

  return parseProfileIndex(raw);
}

function parseProfile(raw: string | null): ServerProfile | null {
  if (raw === null) return null;

  try {
    const parsed = serverProfileSchema.safeParse(JSON.parse(raw));

    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export function createProfileStore(deps: CreateProfileStoreDeps): ProfileStore {
  const { storage } = deps;
  const now = deps.now ?? Date.now;
  const generateId = deps.generateId ?? defaultGenerateId;
  const listeners = new Set<() => void>();

  let state: ProfileStoreState = {
    status: "idle",
    profiles: [],
    activeProfileId: null,
    loadError: null,
  };

  let loadPromise: Promise<ProfileStoreState> | null = null;
  let mutationChain: Promise<unknown> = Promise.resolve();

  function setState(next: ProfileStoreState): void {
    state = next;

    for (const listener of listeners) listener();
  }

  async function persist<T>(operation: () => Promise<T>): Promise<T> {
    try {
      return await operation();
    } catch (error) {
      setState({
        ...state,
        status: "error",
        loadError: errorMessage(error),
      });
      throw error;
    }
  }

  async function writeIndex(index: ProfileIndex): Promise<void> {
    await persist(() =>
      storage.setItem(PROFILE_INDEX_STORAGE_KEY, JSON.stringify(index)),
    );
  }

  async function writeProfileItem(key: string, json: string): Promise<void> {
    await persist(() => storage.setItem(key, json));
  }

  async function deleteProfileItem(key: string): Promise<void> {
    await persist(() => storage.deleteItem(key));
  }

  function currentIndex(): ProfileIndex {
    return {
      ids: state.profiles.map((p) => p.id),
      activeProfileId: state.activeProfileId,
    };
  }

  async function doLoad(): Promise<ProfileStoreState> {
    setState({ ...state, status: "loading", loadError: null });

    try {
      const savedIndex = await storage.getItem(PROFILE_INDEX_STORAGE_KEY);
      const index = parseIndex(savedIndex);

      const loaded = await Promise.all(
        index.ids.map(async (id) => ({
          id,
          profile: parseProfile(await storage.getItem(profileStorageKey(id))),
        })),
      );

      const profiles: ServerProfile[] = [];

      for (const { id, profile } of loaded) {
        if (profile && profile.id === id) {
          profiles.push(profile);
        } else {
          throw new Error(
            "Saved server profile could not be read. No profiles were replaced.",
          );
        }
      }

      const migratedProfiles = profiles.map((profile) => {
        const serverUrl =
          migrateLegacyRelayServerUrl(profile.serverUrl) ??
          (profile.mode === "direct"
            ? migrateLegacyPrivateServerUrl(profile.serverUrl)
            : null);

        return serverUrl === null ? profile : { ...profile, serverUrl };
      });

      await Promise.all(
        migratedProfiles.map((profile, idx) =>
          profile !== profiles[idx]
            ? storage.setItem(
                profileStorageKey(profile.id),
                serializeProfile(profile),
              )
            : Promise.resolve(),
        ),
      );

      setState({
        status: "ready",
        profiles: migratedProfiles,
        activeProfileId: index.activeProfileId,
        loadError: null,
      });

      return state;
    } catch (error) {
      setState({
        ...state,
        status: "error",
        loadError: errorMessage(error),
      });
      throw error;
    }
  }

  function load(): Promise<ProfileStoreState> {
    if (state.status === "ready") return Promise.resolve(state);

    if (!loadPromise) {
      loadPromise = doLoad().finally(() => {
        loadPromise = null;
      });
    }

    return loadPromise;
  }

  async function deactivate(): Promise<void> {
    const active = state.profiles.find((p) => p.id === state.activeProfileId);

    if (active) await deps.beforeDeactivate?.(active);
  }

  function mutate<T>(fn: () => Promise<T>): Promise<T> {
    const run = mutationChain.then(load).then(fn);
    mutationChain = run.catch(() => undefined);

    return run;
  }

  return {
    load,
    getSnapshot: () => state,
    subscribe(listener) {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },
    listProfiles: () => state.profiles,
    addProfile(input) {
      return mutate(async () => {
        const profile = serverProfileSchema.parse({
          ...input,
          id: generateId(),
          createdAt: now(),
        });

        const json = serializeProfile(profile);
        await writeProfileItem(profileStorageKey(profile.id), json);
        const profiles = [...state.profiles, profile];
        const activeProfileId = state.activeProfileId ?? profile.id;
        await writeIndex({ ids: profiles.map((p) => p.id), activeProfileId });
        setState({ ...state, profiles, activeProfileId });

        return profile;
      });
    },

    updateProfile(id, patch) {
      return mutate(async () => {
        const existing = state.profiles.find((p) => p.id === id);

        if (!existing) throw new Error(`Unknown server profile: ${id}`);

        if (
          existing.mode === "direct" &&
          (patch.handle !== undefined || patch.credential !== undefined)
        ) {
          throw new Error("Direct profiles have no connect handle/credential");
        }

        const merged = { ...existing, ...withoutUndefined(patch) };
        const profile = serverProfileSchema.parse(merged);

        if (
          id === state.activeProfileId &&
          (profile.serverUrl !== existing.serverUrl ||
            (profile.mode === "connect" &&
              existing.mode === "connect" &&
              profile.credential !== existing.credential) ||
            (profile.mode === "direct" &&
              existing.mode === "direct" &&
              profile.localAuthToken !== existing.localAuthToken))
        ) {
          await deactivate();
        }

        await writeProfileItem(
          profileStorageKey(id),
          serializeProfile(profile),
        );
        setState({
          ...state,
          profiles: state.profiles.map((p) => (p.id === id ? profile : p)),
        });

        return profile;
      });
    },

    removeProfile(id) {
      return mutate(async () => {
        if (!state.profiles.some((p) => p.id === id)) return;

        if (state.activeProfileId === id) await deactivate();
        const profiles = state.profiles.filter((p) => p.id !== id);

        const activeProfileId =
          state.activeProfileId === id
            ? (profiles[0]?.id ?? null)
            : state.activeProfileId;

        await writeIndex({ ids: profiles.map((p) => p.id), activeProfileId });
        setState({ ...state, profiles, activeProfileId });
        await deleteProfileItem(profileStorageKey(id));
      });
    },

    setActiveProfile(id) {
      return mutate(async () => {
        if (id !== null && !state.profiles.some((p) => p.id === id)) {
          throw new Error(`Unknown server profile: ${id}`);
        }

        if (id === state.activeProfileId) return;
        await deactivate();
        await writeIndex({ ...currentIndex(), activeProfileId: id });
        setState({ ...state, activeProfileId: id });
      });
    },
  };
}
