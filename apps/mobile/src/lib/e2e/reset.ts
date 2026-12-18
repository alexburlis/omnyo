import type { ProfileStore } from "../profiles/profile-store";
import type { AccountSessionStore } from "../session/account-session-store";

export interface E2eEnv {
  EXPO_PUBLIC_OMNYO_E2E?: string;
}

export function isE2eModeEnabled(env: E2eEnv, isDevBuild: boolean): boolean {
  return env.EXPO_PUBLIC_OMNYO_E2E === "1" || isDevBuild;
}

export function shouldResetOnLaunch(env: E2eEnv): boolean {
  return env.EXPO_PUBLIC_OMNYO_E2E === "1";
}

export interface ClearableStorage {
  clearAll(): void;
}

export interface ResetAppStateDeps {
  profileStore: ProfileStore;
  accountSessionStore?: Pick<AccountSessionStore, "load" | "clearAll">;
  preferences: ClearableStorage;
  disposeClients?: () => void;
}

export async function resetAppState(deps: ResetAppStateDeps): Promise<void> {
  await Promise.all([
    deps.profileStore.load(),
    deps.accountSessionStore?.load(),
  ]);

  for (const profile of deps.profileStore.listProfiles()) {
    await deps.profileStore.removeProfile(profile.id);
  }

  await deps.accountSessionStore?.clearAll();
  deps.disposeClients?.();
  deps.preferences.clearAll();
}
