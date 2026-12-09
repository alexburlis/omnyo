import type { ReadReplicaScope } from "@omnyo/client-core/mobile-bridge";
import type { ServerProfile } from "../profiles/profile";
import type { SessionState } from "../session/session-scheduler";
import { isShellNavigation, parseServerUrl } from "./shell-url";

type ProfileBinding = Pick<ServerProfile, "id" | "mode" | "serverUrl">;

export function resolveReadReplicaScope(input: {
  profile: ProfileBinding | null;
  connectionProfile: ProfileBinding | null;
  session: SessionState;
  pageUrl: string;
  now: number;
}): ReadReplicaScope | null {
  const { profile, connectionProfile, session, pageUrl, now } = input;

  if (
    !profile ||
    profile.mode !== "connect" ||
    !connectionProfile ||
    connectionProfile.mode !== "connect" ||
    connectionProfile.id !== profile.id ||
    connectionProfile.serverUrl !== profile.serverUrl ||
    session.status !== "authenticated" ||
    !Number.isFinite(session.expiresAt) ||
    session.expiresAt <= now ||
    !isShellNavigation(pageUrl, profile.serverUrl)
  )
    return null;
  const server = parseServerUrl(profile.serverUrl);

  if (!server || !server.origin.startsWith("https://")) return null;

  return {
    serverOrigin: server.origin,
    serverIdentity: `mobile-profile:${encodeURIComponent(profile.id)}@${server.origin}${server.prefix}`,
  };
}
