import { queuedMessageWork } from "@omnyo/domain";
import { makeThreadListEntry } from "@omnyo/test-helpers/domain-fixtures";
import { describe, expect, it } from "vitest";
import { projectLocalThreadWork } from "./local-thread-work";

describe("projectLocalThreadWork", () => {
  const thread = makeThreadListEntry({ id: "thr_1", status: "idle" });

  it("projects Stop-paused and superseded queued messages as blocked without creating waits", () => {
    const paused = queuedMessageWork(
      {
        id: "q_paused",
        pausedAfterStop: true,
        sendAt: Date.now() + 60_000,
        waitingOn: { kind: "time" },
      },
      {
        threadId: thread.id,
        threadStatus: thread.status,
        waitingForHost: false,
        hasRequiredInput: false,
        pluginAvailable: () => true,
        now: Date.now(),
      },
    );

    const pausedWork = projectLocalThreadWork(thread, [paused]);
    expect(pausedWork.primary.label).toBe("blocked");
    expect(pausedWork.primary.reason.code).toBe("queue-paused");
    expect(pausedWork.waits).toEqual([]);

    const superseded = queuedMessageWork(
      {
        id: "q_superseded",
        pausedAfterStop: false,
        sendAt: Date.now() + 60_000,
        waitingOn: { kind: "superseded" },
      },
      {
        threadId: thread.id,
        threadStatus: thread.status,
        waitingForHost: false,
        hasRequiredInput: false,
        pluginAvailable: () => true,
        now: Date.now(),
      },
    );

    const supersededWork = projectLocalThreadWork(thread, [superseded]);
    expect(supersededWork.primary.label).toBe("blocked");
    expect(supersededWork.primary.reason.code).toBe("retry-superseded");
    expect(supersededWork.waits).toEqual([]);
  });

  it("preserves real server-update waits as waiting", () => {
    const updateWait = queuedMessageWork(
      {
        id: "q_update",
        pausedAfterStop: false,
        sendAt: null,
        waitingOn: { kind: "server-update" },
      },
      {
        threadId: thread.id,
        threadStatus: thread.status,
        waitingForHost: false,
        hasRequiredInput: false,
        pluginAvailable: () => true,
        now: Date.now(),
      },
    );

    const work = projectLocalThreadWork(thread, [updateWait]);
    expect(work.primary.label).toBe("waiting");
    expect(work.waits).toHaveLength(1);
  });
});
