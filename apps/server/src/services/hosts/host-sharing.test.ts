import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  auditEvents,
  createConnection,
  migrate,
  noopNotifier,
  openSession,
  upsertHost,
  upsertTeamMember,
} from "@omnyo/db";
import type { Host } from "@omnyo/domain";
import type { RequestPrincipal } from "../../request-context.js";
import type { HostIsolationSource } from "../threads/thread-host-admission.js";
import { setHostSharing, withHostSharing } from "./host-sharing.js";

let db: ReturnType<typeof createConnection>;

let dataDir: string;

let sessionId: string;

const hostId = "shared-host";

const ownerUserId = "owner-user";

const memberUserId = "member-user";

const ownerPrincipal: RequestPrincipal = { userId: ownerUserId, role: "owner" };

const baseHost: Host = {
  id: hostId,
  name: "Shared Mac",
  type: "persistent",
  status: "connected",
  machineProviderId: null,
  lifecycle: {
    phase: "active",
    suspendedAt: null,
    message: null,
    pendingLog: "",
    teardown: null,
  },
  maxPermissionMode: "full",
  availability: "available",
  lastSeenAt: null,
  lastRejectedProtocolVersion: null,
  createdAt: 0,
  updatedAt: 0,
};

function sandboxHub(): HostIsolationSource {
  return {
    getDaemonSessionIdForHost: (id) => (id === hostId ? sessionId : null),
    getVerifiedDaemonIsolation: (id) => (id === sessionId ? "sandboxed" : null),
  };
}

beforeEach(() => {
  db = createConnection(":memory:");
  migrate(db);
  dataDir = mkdtempSync(join(tmpdir(), "host-sharing-"));
  upsertHost(db, noopNotifier, { id: hostId, name: "Shared Mac" });
  sessionId = openSession(db, {
    hostId,
    hostName: "Shared Mac",
    instanceId: "fixture",
    dataDir,
    protocolVersion: 270,
    heartbeatIntervalMs: 1_000,
    leaseTimeoutMs: 60_000,
  }).id;
  upsertTeamMember(db, {
    userId: ownerUserId,
    role: "owner",
    handle: "owner",
    displayName: "Owner",
  });
  upsertTeamMember(db, {
    userId: memberUserId,
    role: "member",
    handle: "member",
    displayName: "Member",
  });
});

afterEach(() => {
  db.$client.close();
  rmSync(dataDir, { recursive: true, force: true });
});

describe("host sharing", () => {
  it("projects personal, restricted, and workspace sharing states and ignores stale member generations", () => {
    expect(
      withHostSharing({ db, hub: sandboxHub() }, baseHost).sharing,
    ).toEqual({
      sandboxed: true,
      audience: "personal",
      allowedUserIds: [],
    });

    setHostSharing(
      { db },
      {
        hostId,
        hostOwnerUserId: ownerUserId,
        audience: "restricted",
        allowedUserIds: [memberUserId, ownerUserId],
        principal: ownerPrincipal,
      },
    );

    expect(
      withHostSharing({ db, hub: sandboxHub() }, baseHost).sharing,
    ).toEqual({
      sandboxed: true,
      audience: "restricted",
      allowedUserIds: [memberUserId],
    });

    upsertTeamMember(db, {
      userId: memberUserId,
      role: "member",
      handle: "member",
      displayName: "Member",
      membershipGeneration: 2,
    });

    expect(
      withHostSharing({ db, hub: sandboxHub() }, baseHost).sharing,
    ).toEqual({
      sandboxed: true,
      audience: "personal",
      allowedUserIds: [],
    });

    setHostSharing(
      { db },
      {
        hostId,
        hostOwnerUserId: ownerUserId,
        audience: "workspace",
        allowedUserIds: [],
        principal: ownerPrincipal,
      },
    );

    expect(
      withHostSharing({ db, hub: sandboxHub() }, baseHost).sharing,
    ).toEqual({
      sandboxed: true,
      audience: "workspace",
      allowedUserIds: [],
    });
    expect(db.select().from(auditEvents).all()).toHaveLength(2);
  });

  it("rejects restricted sharing without a valid teammate", () => {
    expect(() =>
      setHostSharing(
        { db },
        {
          hostId,
          hostOwnerUserId: ownerUserId,
          audience: "restricted",
          allowedUserIds: [ownerUserId],
          principal: ownerPrincipal,
        },
      ),
    ).toThrow("Choose at least one teammate");

    expect(() =>
      setHostSharing(
        { db },
        {
          hostId,
          hostOwnerUserId: ownerUserId,
          audience: "restricted",
          allowedUserIds: ["missing-user"],
          principal: ownerPrincipal,
        },
      ),
    ).toThrow("no longer on this team");
  });
});
