import {
  ConnectListError,
  deriveConnectBaseUrl,
  signOutMobileAuthSession,
  type MobileAccountSession,
} from "@omnyo/connect-client";
import {
  QueryClientProvider,
  focusManager,
  type QueryClient,
} from "@tanstack/react-query";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import {
  resolveDefaultConnectApexUrl,
  runMobileConnectSignIn,
  type MobileConnectSignInResult,
} from "@/data/connect";
import type { ActiveProfileConnection } from "@/lib/connection";
import { describeThisDevice } from "@/lib/device-label";
import {
  getAccountSessionStore,
  getProfileStore,
  nativeAppState,
  nativeOpenAuthSession,
  nativePkceCrypto,
  nativeSessionCache,
} from "@/lib/native";
import {
  useProfileStoreState,
  type NewServerProfile,
  type ProfileStoreStatus,
  type ServerProfile,
  type ServerProfilePatch,
} from "@/lib/profiles";
import { isSupportedRelayServer } from "@/lib/profiles/supported-relay";
import { installAppStateQueryEvents } from "@/lib/query/app-state-query-events";
import { createProfileQueryClient } from "@/lib/query/query-client";
import type { ProfileClient } from "@/lib/sdk";
import { getAppProfileClientRegistry } from "./client-registry";
import { getActiveProfileConnector } from "./connector";

export type ProfileRemoval =
  | { sessionCleared: true }
  | { sessionCleared: false; error: unknown };

export interface ProfilesContextValue {
  status: ProfileStoreStatus;
  profiles: readonly ServerProfile[];
  activeProfile: ServerProfile | null;
  connection: ActiveProfileConnection | null;
  accountSessions: Readonly<Record<string, MobileAccountSession>>;
  addProfile(input: NewServerProfile): Promise<ServerProfile>;
  updateProfile(id: string, patch: ServerProfilePatch): Promise<ServerProfile>;
  removeProfile(id: string): Promise<ProfileRemoval>;
  setActiveProfile(id: string): Promise<void>;
  renewSession(profileId: string): Promise<void>;
  reportShellAuthFailure(profileId: string): void;
  signInConnectAccount(apexUrl?: string): Promise<MobileConnectSignInResult>;
  signOutConnectAccount(apexUrl: string): Promise<{ remoteRevoked: boolean }>;
}

const ProfilesContext = createContext<ProfilesContextValue | null>(null);

let placeholderQueryClient: QueryClient | null = null;

function getPlaceholderQueryClient(): QueryClient {
  placeholderQueryClient ??= createProfileQueryClient();

  return placeholderQueryClient;
}

function profileMatchesApex(
  profile: ServerProfile | null,
  apexOrigin: string,
): boolean {
  return (
    profile !== null &&
    profile.mode === "connect" &&
    isSupportedRelayServer(profile.serverUrl) &&
    deriveConnectBaseUrl(profile.serverUrl) === apexOrigin
  );
}

export function ProfilesProvider({ children }: { children: ReactNode }) {
  const store = getProfileStore();
  const accountSessionStore = getAccountSessionStore();
  const connector = getActiveProfileConnector();
  const storeState = useProfileStoreState(store);

  const accountSessionState = useSyncExternalStore(
    accountSessionStore.subscribe,
    accountSessionStore.getSnapshot,
    accountSessionStore.getSnapshot,
  );

  const connection = useSyncExternalStore(
    connector.subscribe,
    connector.getSnapshot,
    connector.getSnapshot,
  );

  const activeProfile = useMemo(
    () =>
      storeState.profiles.find((p) => p.id === storeState.activeProfileId) ??
      null,
    [storeState.profiles, storeState.activeProfileId],
  );

  useEffect(
    () =>
      installAppStateQueryEvents({ AppState: nativeAppState, focusManager }),
    [],
  );

  useEffect(() => {
    if (storeState.status !== "ready") return;
    connector.activate(activeProfile);
  }, [connector, storeState.status, activeProfile]);

  const clearConnectCachesForApex = useCallback(
    async (apexOrigin: string) => {
      const targets = store
        .listProfiles()
        .filter((profile) => profileMatchesApex(profile, apexOrigin));

      await Promise.all(
        targets.map((profile) =>
          nativeSessionCache.clear(profile.id).catch(() => undefined),
        ),
      );
    },
    [store],
  );

  const signInConnectAccount = useCallback(
    async (
      apexUrl = resolveDefaultConnectApexUrl(),
    ): Promise<MobileConnectSignInResult> => {
      const result = await runMobileConnectSignIn({
        apexUrl,
        deviceName: describeThisDevice(),
        openAuthSession: nativeOpenAuthSession,
        crypto: nativePkceCrypto,
      });

      if (result.status !== "signed-in") return result;

      await accountSessionStore.save(result.apexUrl, result.session);
      await clearConnectCachesForApex(result.apexUrl);

      const currentActive =
        store
          .listProfiles()
          .find((p) => p.id === store.getSnapshot().activeProfileId) ?? null;

      if (profileMatchesApex(currentActive, result.apexUrl) && currentActive) {
        await connector.renewSession(currentActive.id);
      }

      return result;
    },
    [accountSessionStore, clearConnectCachesForApex, connector, store],
  );

  const signOutConnectAccount = useCallback(
    async (apexUrl: string): Promise<{ remoteRevoked: boolean }> => {
      const apexOrigin = new URL(apexUrl).origin;
      const existing = accountSessionStore.getForApex(apexOrigin);
      let remoteRevoked = true;

      if (existing !== null) {
        try {
          await signOutMobileAuthSession({
            apexUrl: apexOrigin,
            sessionToken: existing.sessionToken,
          });
        } catch (error) {
          if (
            !(
              error instanceof ConnectListError && error.code === "unauthorized"
            )
          ) {
            remoteRevoked = false;
          }
        }
      }

      await accountSessionStore.clear(apexOrigin);
      await clearConnectCachesForApex(apexOrigin);

      const currentActive =
        store
          .listProfiles()
          .find((p) => p.id === store.getSnapshot().activeProfileId) ?? null;

      if (profileMatchesApex(currentActive, apexOrigin) && currentActive) {
        await connector.renewSession(currentActive.id);
      }

      return { remoteRevoked };
    },
    [accountSessionStore, clearConnectCachesForApex, connector, store],
  );

  const value = useMemo<ProfilesContextValue>(
    () => ({
      status: storeState.status,
      profiles: storeState.profiles,
      activeProfile,
      connection,
      accountSessions: accountSessionState.sessions,
      addProfile: (input) => store.addProfile(input),
      updateProfile: (id, patch) => store.updateProfile(id, patch),
      async removeProfile(id) {
        await store.removeProfile(id);
        getAppProfileClientRegistry().disposeClient(id);

        try {
          await nativeSessionCache.clear(id);
        } catch (error) {
          return { sessionCleared: false, error };
        }

        return { sessionCleared: true };
      },
      setActiveProfile: (id) => store.setActiveProfile(id),
      renewSession: (profileId) => connector.renewSession(profileId),
      reportShellAuthFailure: (profileId) =>
        connector.reportShellAuthFailure(profileId),
      signInConnectAccount,
      signOutConnectAccount,
    }),
    [
      store,
      connector,
      storeState,
      activeProfile,
      connection,
      accountSessionState.sessions,
      signInConnectAccount,
      signOutConnectAccount,
    ],
  );

  return (
    <ProfilesContext.Provider value={value}>
      <QueryClientProvider
        client={connection?.client?.queryClient ?? getPlaceholderQueryClient()}
      >
        {children}
      </QueryClientProvider>
    </ProfilesContext.Provider>
  );
}

export function useProfiles(): ProfilesContextValue {
  const value = useContext(ProfilesContext);

  if (!value) {
    throw new Error("useProfiles must be used inside <ProfilesProvider>");
  }

  return value;
}

export function useProfileClient(): ProfileClient {
  const { connection } = useProfiles();

  if (!connection?.client) {
    throw new Error("useProfileClient requires an active server profile");
  }

  return connection.client;
}
