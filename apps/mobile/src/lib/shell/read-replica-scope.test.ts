import { describe, expect, it } from "vitest";
import { resolveReadReplicaScope } from "./read-replica-scope";
import type { SessionState } from "../session/session-scheduler";

const profile = {
  id: "enrollment-one",
  mode: "connect",
  serverUrl: "https://paired.example/server",
} as const;

const authenticated: SessionState = {
  status: "authenticated",
  expiresAt: 2000,
  restored: false,
};

const input = {
  profile,
  connectionProfile: profile,
  session: authenticated,
  pageUrl: "https://paired.example/server/threads/a",
  now: 1000,
};

describe("native read replica scope", () => {
  it("binds a valid installed session to its enrollment and mounted server", () => {
    expect(resolveReadReplicaScope(input)).toEqual({
      serverOrigin: "https://paired.example",
      serverIdentity:
        "mobile-profile:enrollment-one@https://paired.example/server",
    });
    expect(
      resolveReadReplicaScope({
        ...input,
        session: { ...authenticated, restored: true },
      }),
    ).not.toBeNull();
  });
  it.each(["idle", "authenticating", "auth-required", "error"])(
    "revokes on %s",
    (status) => {
      const sessions: Record<string, SessionState> = {
        idle: { status: "idle" },
        authenticating: { status: "authenticating" },
        "auth-required": { status: "auth-required", detail: "revoked" },
        error: { status: "error", detail: "unavailable", retryAt: 0 },
      };

      expect(
        resolveReadReplicaScope({ ...input, session: sessions[status] }),
      ).toBeNull();
    },
  );
  it("rejects stale profile connections, expiry, direct mode and unrelated pages", () => {
    expect(
      resolveReadReplicaScope({
        ...input,
        connectionProfile: { ...profile, id: "old" },
      }),
    ).toBeNull();
    expect(
      resolveReadReplicaScope({
        ...input,
        connectionProfile: { ...profile, serverUrl: "https://old.example" },
      }),
    ).toBeNull();
    expect(
      resolveReadReplicaScope({ ...input, connectionProfile: null }),
    ).toBeNull();
    expect(resolveReadReplicaScope({ ...input, now: 2000 })).toBeNull();
    expect(
      resolveReadReplicaScope({
        ...input,
        profile: { ...profile, mode: "direct" },
      }),
    ).toBeNull();

    for (const pageUrl of [
      "https://other.example/server",
      "https://paired.example/server-other",
      "https://paired.example/login",
    ])
      expect(resolveReadReplicaScope({ ...input, pageUrl })).toBeNull();
  });
});
