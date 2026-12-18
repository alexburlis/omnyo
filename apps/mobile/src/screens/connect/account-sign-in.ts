import type {
  AccountServerWithUrl,
  MobileAccountSession,
} from "@omnyo/connect-client";
import type { ServerProfile } from "@/lib/profiles";

export function accountLabelForSession(session: MobileAccountSession): string {
  return session.user.githubLogin !== null
    ? `@${session.user.githubLogin}`
    : session.user.email || session.user.name;
}

export type PostSignInOutcome =
  | { kind: "open-existing"; profileId: string }
  | { kind: "add-and-open"; server: AccountServerWithUrl }
  | { kind: "choose-server" };

export function resolvePostSignInOutcome(input: {
  profiles: readonly ServerProfile[];
  servers: readonly AccountServerWithUrl[];
  reauthProfileId: string | null;
  firstRun: boolean;
}): PostSignInOutcome {
  if (input.reauthProfileId !== null) {
    return { kind: "open-existing", profileId: input.reauthProfileId };
  }

  if (input.firstRun && input.servers.length === 1 && input.servers[0]) {
    const server = input.servers[0];

    const existing = input.profiles.find(
      (profile) =>
        profile.mode === "connect" && profile.serverUrl === server.url,
    );

    if (existing) {
      return { kind: "open-existing", profileId: existing.id };
    }

    return { kind: "add-and-open", server };
  }

  return { kind: "choose-server" };
}
