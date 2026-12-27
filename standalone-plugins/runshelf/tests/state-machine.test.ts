import { describe, expect, it } from "vitest";
import type { SessionReference } from "../contracts.ts";
import {
  applyCleanupOutcome,
  applyReconciledInspect,
  beginReconcile,
  markCleanupPending,
  markUnavailable,
  updateEpochAndRetention,
} from "../state-machine.ts";

function makeRef(overrides: Partial<SessionReference> = {}): SessionReference {
  return {
    machineId: "host-mac-pro",
    sessionId: "11111111-1111-4111-8111-111111111111",
    sessionName: "research",
    backend: "chromium",
    taskId: "thr_abc",
    actorId: "build-agent",
    ownershipEpoch: 1,
    retentionPolicy: "temporary",
    profileName: null,
    state: "available",
    cleanupReason: null,
    createdAt: 1000,
    updatedAt: 1000,
    lastRenewedAt: 1000,
    lastVerifiedAt: 1000,
    ...overrides,
  };
}

describe("RunShelf reference state machine", () => {
  it("preserves cleanup_pending across host disconnects", () => {
    const queued = markCleanupPending(makeRef(), "task-archived", 2000);
    expect(queued.state).toBe("cleanup_pending");
    const offline = markUnavailable(queued, 3000);
    expect(offline.state).toBe("cleanup_pending");
    expect(beginReconcile(offline, 4000).state).toBe("cleanup_pending");
  });

  it("never queues automatic cleanup for persistent or human-held sessions", () => {
    const persistent = makeRef({ retentionPolicy: "persistent" });
    expect(markCleanupPending(persistent, "task-archived", 2000)).toBe(persistent);
    const preserved = makeRef({ state: "preserved" });
    expect(markCleanupPending(preserved, "task-deleted", 2000)).toBe(preserved);
  });

  it("transitions to preserved when inspect reports human takeover", () => {
    const ref = makeRef({ state: "cleanup_pending", cleanupReason: "done" });

    const reconciled = applyReconciledInspect(
      ref,
      {
        control: {
          state: "human",
          epoch: 4,
          browserRetention: "persistent",
        },
      },
      null,
      5000,
    );

    expect(reconciled.state).toBe("preserved");
    expect(reconciled.retentionPolicy).toBe("persistent");
    expect(reconciled.ownershipEpoch).toBe(4);
    expect(reconciled.cleanupReason).toBeNull();
  });

  it("closes references on missing inspect or finished cleanup", () => {
    const missing = applyReconciledInspect(
      makeRef({ state: "unavailable" }),
      null,
      "not-found",
      6000,
    );

    expect(missing.state).toBe("closed");

    const cleaned = applyCleanupOutcome(makeRef({ state: "cleanup_pending" }), "cleaned", 7000);

    expect(cleaned.state).toBe("closed");
  });

  it("updates epoch and closes when command returns deleted: true", () => {
    const updated = updateEpochAndRetention(
      makeRef(),
      { epoch: 3, retentionMode: "savedProfile", profileName: "github" },
      8000,
    );

    expect(updated.ownershipEpoch).toBe(3);
    expect(updated.retentionPolicy).toBe("savedProfile");
    expect(updated.profileName).toBe("github");

    const closed = updateEpochAndRetention(updated, { deleted: true }, 9000);
    expect(closed.state).toBe("closed");
  });
});
