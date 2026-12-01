import { describe, expect, it } from "vitest";
import {
  DAEMON_SESSION_LIFECYCLE,
  evaluateDaemonSessionLifecycleEvent,
  type DaemonSessionLifecycleEvent,
  type DaemonSessionLifecycleEventType,
  type DaemonSessionStatus,
} from "../src/daemon-session-lifecycle.js";

const allStatuses: readonly DaemonSessionStatus[] = ["active", "closed"];

const allEventTypes: readonly DaemonSessionLifecycleEventType[] = [
  "session.heartbeat",
  "session.closed",
];

function eventOfType(
  type: DaemonSessionLifecycleEventType,
): DaemonSessionLifecycleEvent {
  return type === "session.closed"
    ? { type: "session.closed", reason: "replaced" }
    : { type: "session.heartbeat" };
}

describe("DAEMON_SESSION_LIFECYCLE", () => {
  it("covers every session status", () => {
    expect(Object.keys(DAEMON_SESSION_LIFECYCLE).sort()).toEqual(
      [...allStatuses].sort(),
    );
  });

  it("evaluates legal and illegal transitions exhaustively", () => {
    for (const status of allStatuses) {
      for (const eventType of allEventTypes) {
        const expected = DAEMON_SESSION_LIFECYCLE[status][eventType];

        const result = evaluateDaemonSessionLifecycleEvent({
          session: { status },
          event: eventOfType(eventType),
        });

        if (expected === undefined) {
          expect(result).toEqual({
            noop: "illegal-transition",
            detail: `no transition for ${eventType} from status ${status}`,
          });
        } else {
          expect(result).toEqual({ to: expected });
        }
      }
    }
  });
});
