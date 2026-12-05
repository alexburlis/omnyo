import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import {
  createConnection,
  createResourceGrant,
  migrate,
  noopNotifier,
  openSession,
  revokeResourceGrant,
  upsertHost,
  upsertTeamMember,
} from "@omnyo/db";
import { assertHostAllowsExecutionForUser } from "./thread-host-admission.js";

let db: ReturnType<typeof createConnection>;

let dataDir: string;

let sessionId: string;

const hostId = "shared-machine";

const ownerUserId = "member-one";

beforeEach(() => {
  db = createConnection(":memory:");
  migrate(db);
  dataDir = mkdtempSync(join(tmpdir(), "host-admission-"));
  upsertHost(db, noopNotifier, { id: hostId, name: "Shared machine" });
  sessionId = openSession(db, {
    hostId,
    hostName: "Shared machine",
    instanceId: "fixture",
    dataDir,
    protocolVersion: 270,
    heartbeatIntervalMs: 1_000,
    leaseTimeoutMs: 60_000,
  }).id;
  upsertTeamMember(db, {
    userId: ownerUserId,
    role: "member",
    handle: "one",
    displayName: "One",
    membershipGeneration: 2,
  });
});

afterEach(() => {
  db.$client.close();
  rmSync(dataDir, { recursive: true, force: true });
});

function admit(mode?: "full" | "sandboxed" | "vm" | "dedicated-user") {
  assertHostAllowsExecutionForUser(
    {
      db,
      config: { dataDir },
      hub: {
        getDaemonSessionIdForHost: (id) => (id === hostId ? sessionId : null),
        getVerifiedDaemonIsolation: (id) =>
          id === sessionId ? (mode ?? null) : null,
      },
    },
    { hostId, ownerUserId },
  );
}

function grant(permission: "edit" | "use", membershipGeneration: number) {
  return createResourceGrant(db, {
    grantedByUserId: "local-owner",
    resourceKind: "host",
    resourceId: hostId,
    subjectType: "user",
    subjectId: ownerUserId,
    permission,
    membershipGeneration,
  });
}

it("requires a current use grant and a verified isolated session on every admission", () => {
  grant("edit", 2);
  grant("use", 1);
  expect(() => admit("vm")).toThrow();
  const active = grant("use", 2);
  expect(() => admit()).toThrow();
  expect(() => admit("full")).toThrow();

  for (const mode of ["sandboxed", "vm", "dedicated-user"] as const)
    expect(() => admit(mode)).not.toThrow();
  revokeResourceGrant(db, { id: active.id, membershipGeneration: 2 });
  expect(() => admit("sandboxed")).toThrow();
});

it("preserves owner execution on a full host", () => {
  expect(() =>
    assertHostAllowsExecutionForUser(
      { db, config: { dataDir } },
      { hostId, ownerUserId: "local-owner" },
    ),
  ).not.toThrow();
});

it("rejects an attestation from a closed or replaced session", () => {
  grant("use", 2);
  expect(() => admit("sandboxed")).not.toThrow();
  openSession(db, {
    hostId,
    hostName: "Replacement",
    instanceId: "replacement",
    dataDir,
    protocolVersion: 270,
    heartbeatIntervalMs: 1_000,
    leaseTimeoutMs: 60_000,
  });
  expect(() => admit("sandboxed")).toThrow("verified isolation");
});
