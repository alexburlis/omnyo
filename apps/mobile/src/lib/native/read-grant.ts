import { digestStringAsync, CryptoDigestAlgorithm } from "expo-crypto";
import {
  fetchNativeReadGrant,
  nativeReadGrantNarrowsAccess,
  type NativeReadGrant,
  type ReadGrantOperation,
} from "@omnyo/client-core/mobile-bridge";
import type { ServerProfile } from "../profiles/profile";
import { createReadGrantStore } from "../session/read-grant-store";
import { expoSecureStorage } from "./expo-secure-storage";
import { isShellNavigation, parseServerUrl } from "../shell/shell-url";

export const nativeReadGrantStore = createReadGrantStore(expoSecureStorage);

const revisions = new Map<string, number>();

const refreshOrders = new Map<string, number>();

const revocationListeners = new Map<string, Set<() => void>>();

export function subscribeNativeReadGrantRevocation(
  profileId: string,
  listener: () => void,
): () => void {
  const listeners = revocationListeners.get(profileId) ?? new Set();

  listeners.add(listener);
  revocationListeners.set(profileId, listeners);

  return () => {
    listeners.delete(listener);

    if (listeners.size === 0) revocationListeners.delete(profileId);
  };
}

function notifyRevocationObserver(observer?: () => void): void {
  try {
    observer?.();
  } catch {
    console.error("Native read grant revocation observer failed");
  }
}

function invalidateNativeReadGrant(profileId: string): number {
  const revision = (revisions.get(profileId) ?? 0) + 1;

  revisions.set(profileId, revision);

  for (const listener of revocationListeners.get(profileId) ?? [])
    notifyRevocationObserver(listener);

  return revision;
}

export function clearNativeReadGrant(profileId: string): Promise<void> {
  invalidateNativeReadGrant(profileId);

  return nativeReadGrantStore.clear(profileId);
}

type Binding = {
  profile: ServerProfile | null;
  fetchImpl: typeof fetch | null;
  authRevoked: boolean;
};

export async function nativeReadGrantRequest(
  operation: ReadGrantOperation,
  pageUrl: string,
  current: () => Binding,
  onRevoked?: () => void,
): Promise<NativeReadGrant | null> {
  const start = current();
  const profile = start.profile;

  if (
    !profile ||
    profile.mode !== "connect" ||
    !isShellNavigation(pageUrl, profile.serverUrl)
  )
    return null;
  const server = parseServerUrl(profile.serverUrl);

  if (!server || !server.origin.startsWith("https://")) return null;

  if (operation === "clear" || start.authRevoked) {
    const clearing = clearNativeReadGrant(profile.id);

    notifyRevocationObserver(onRevoked);
    await clearing;

    return null;
  }

  let revision = revisions.get(profile.id) ?? 0;

  const refreshOrder =
    (refreshOrders.get(profile.id) ?? 0) + (operation === "refresh" ? 1 : 0);

  if (operation === "refresh") refreshOrders.set(profile.id, refreshOrder);

  const fingerprint = await digestStringAsync(
    CryptoDigestAlgorithm.SHA256,
    JSON.stringify([profile.id, profile.serverUrl, profile.credential]),
  );

  const isCurrent = () => {
    const next = current();

    return (
      next.profile?.mode === "connect" &&
      next.profile.id === profile.id &&
      next.profile.serverUrl === profile.serverUrl &&
      next.profile.credential === profile.credential &&
      !next.authRevoked &&
      (revisions.get(profile.id) ?? 0) === revision
    );
  };

  if (!isCurrent()) return null;

  if (operation === "refresh" && start.fetchImpl) {
    const previous = await nativeReadGrantStore.read(
      profile.id,
      fingerprint,
      Date.now(),
    );

    const result = await fetchNativeReadGrant({
      serverOrigin: server.origin,
      serverIdentity: `mobile-profile:${encodeURIComponent(profile.id)}@${server.origin}${server.prefix}`,
      fetchImpl: (input, init) => {
        const url = new URL(
          typeof input === "string"
            ? input
            : input instanceof URL
              ? input.href
              : input.url,
        );

        url.pathname = server.prefix + url.pathname;

        return start.fetchImpl!(url.href, init);
      },
    });

    const canCommit = () =>
      isCurrent() && refreshOrders.get(profile.id) === refreshOrder;

    if (!canCommit()) return null;

    if (result.kind === "revoked") {
      const clearing = clearNativeReadGrant(profile.id);

      notifyRevocationObserver(onRevoked);
      await clearing;

      return null;
    }

    if (result.kind === "authorized") {
      if (previous && nativeReadGrantNarrowsAccess(previous, result.grant)) {
        revision = invalidateNativeReadGrant(profile.id);
        notifyRevocationObserver(onRevoked);
      }

      await nativeReadGrantStore.write(
        profile.id,
        fingerprint,
        result.grant,
        canCommit,
      );
    }
  }

  const grant = await nativeReadGrantStore.read(
    profile.id,
    fingerprint,
    Date.now(),
  );

  return isCurrent() ? grant : null;
}
