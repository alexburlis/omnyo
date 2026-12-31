import { listQueuedThreadMessages } from "@omnyo/db";
import { turnScope, type ProviderErrorInfo } from "@omnyo/domain";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { classifyFailureScope } from "../../src/services/inbox/failure-incidents.js";
import { declineRetry } from "../../src/services/inbox/engine.js";
import { getLatestThreadFailure } from "../../src/services/inbox/store.js";
import { runQueuedMessageDispatch } from "../../src/services/threads/queued-message-dispatch.js";
import { withTestHarness } from "../helpers/test-app.js";
import {
  agentRequest,
  entryOf,
  ownerSend,
  postDaemonEvents,
  seedChat,
  seedInboxWorld,
  snapshot,
  startSubmittedTurn,
  type InboxWorld,
} from "./inbox-driver.js";

const outage: ProviderErrorInfo = {
  category: "internal",
  httpStatusCode: 503,
  providerCode: "unavailable",
  endpointId: "west",
};

function scope(
  overrides: Partial<Parameters<typeof classifyFailureScope>[0]> = {},
) {
  return classifyFailureScope({
    hostId: "machine1",
    model: "model1",
    profileId: null,
    providerId: "provider1",
    error: outage,
    errorCode: null,
    rateLimits: null,
    ...overrides,
  })?.scope;
}

describe("shared failure evidence", () => {
  it("uses the provider endpoint and error classification for outages", () => {
    expect(scope()).toBeDefined();
    expect(scope({ hostId: "machine2" })).toEqual(scope());
    expect(scope({ providerId: "provider2" })).not.toEqual(scope());
    expect(scope({ error: { ...outage, endpointId: "east" } })).not.toEqual(
      scope(),
    );
    expect(scope({ error: { ...outage, httpStatusCode: 502 } })).not.toEqual(
      scope(),
    );
    expect(
      scope({ error: { ...outage, category: "connection-failed" } }),
    ).not.toEqual(scope());
  });

  it("keeps overloads model-specific and disconnects machine-specific", () => {
    const error: ProviderErrorInfo = { ...outage, category: "overloaded" };
    expect(scope({ error })).toBeDefined();
    expect(scope({ error, model: null })).toBeUndefined();
    expect(scope({ error, model: "model2" })).not.toEqual(scope({ error }));
    const disconnected = { error: null, errorCode: "host_connection_lost" };
    expect(scope(disconnected)).toBeDefined();
    expect(scope({ ...disconnected, providerId: "provider2" })).toEqual(
      scope(disconnected),
    );
    expect(scope({ ...disconnected, hostId: "machine2" })).not.toEqual(
      scope(disconnected),
    );
    expect(scope({ ...disconnected, hostId: null })).toBeUndefined();
  });

  it("only groups authentication failures with the same known account", () => {
    const error: ProviderErrorInfo = {
      category: "unauthorized",
      httpStatusCode: 401,
      providerCode: null,
    };

    expect(scope({ error })).toBeUndefined();
    const account = scope({ error: { ...error, accountId: "account1" } });
    expect(account).toBeDefined();
    expect(scope({ error: { ...error, accountId: "account2" } })).not.toEqual(
      account,
    );
    expect(scope({ error, profileId: "profile1" })).not.toEqual(
      scope({ error, profileId: "profile2" }),
    );
  });

  it("keeps different quota types, accounts and reset windows separate", () => {
    const error: ProviderErrorInfo = {
      category: "rate-limit",
      httpStatusCode: 429,
      providerCode: null,
      accountId: "a",
    };

    const window = {
      providerKey: "primary",
      label: null,
      status: "blocked" as const,
      resetsAtMs: 5000,
    };

    const rateLimits = {
      providerId: "provider1",
      status: "blocked" as const,
      kind: "subscription-window" as const,
      windows: [window],
      reachedReason: null,
      overageStatus: null,
      overageReason: null,
    };

    const limit = scope({ error, rateLimits });
    expect(limit).toBeDefined();
    expect(
      scope({ error: { ...error, accountId: "b" }, rateLimits }),
    ).not.toEqual(limit);
    expect(
      scope({ error, rateLimits: { ...rateLimits, kind: "credits" } }),
    ).not.toEqual(limit);
    expect(
      scope({
        error,
        rateLimits: {
          ...rateLimits,
          windows: [{ ...window, resetsAtMs: 6000 }],
        },
      }),
    ).not.toEqual(limit);
    expect(
      scope({ error, rateLimits: { ...rateLimits, windows: [] } }),
    ).toBeUndefined();
  });

  it("never infers an outage from timing, a generic error or a bad request", () => {
    expect(scope({ error: null })).toBeUndefined();
    expect(
      scope({ error: { ...outage, httpStatusCode: null } }),
    ).toBeUndefined();
    expect(
      scope({ error: { ...outage, category: "bad-request" } }),
    ).toBeUndefined();
    expect(
      scope({ error: { ...outage, category: "context-window-exceeded" } }),
    ).toBeUndefined();
    expect(scope({ error: { ...outage, category: "policy" } })).toBeUndefined();
  });
});

function makeActionable(world: InboxWorld, threadId: string) {
  const failure = getLatestThreadFailure(world.harness.db, threadId);

  if (!failure) throw new Error("Missing failed turn");

  expect(
    declineRetry(world.harness.db, {
      threadId,
      turnRequestId: failure.requestId,
      reason: "attempts-exhausted",
      incident: null,
      now: Date.now(),
    }),
  ).toBe("actionable");

  return failure;
}

async function failChat(
  world: InboxWorld,
  message: string,
  errorInfo: ProviderErrorInfo,
  parentThreadId?: string,
) {
  const child = seedChat(world, parentThreadId ? { parentThreadId } : {});
  await ownerSend(world, child.id, "Audit");
  const turn = await startSubmittedTurn(world, child.id);
  const threadId = child.id;
  const providerThreadId = world.providerThreadIds.get(threadId)!;
  const scope = turnScope(turn.turnId);

  await postDaemonEvents(world, [
    {
      threadId,
      event: {
        type: "provider/error",
        threadId,
        providerThreadId,
        scope,
        message,
        willRetry: false,
        errorInfo,
      },
    },
    {
      threadId,
      event: {
        type: "turn/completed",
        threadId,
        providerThreadId,
        scope,
        status: "failed",
        error: { message },
      },
    },
  ]);

  if (parentThreadId) {
    await vi.waitFor(() => {
      const queued = listQueuedThreadMessages(world.harness.db, parentThreadId);
      expect(queued.some((row) => row.systemNotice?.includes(child.id))).toBe(
        true,
      );
    });
  } else {
    makeActionable(world, child.id);
  }

  return child;
}

describe("incident projection on the server", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.UTC(2026, 9, 29, 9, 0, 29));
  });
  afterEach(() => vi.useRealTimers());

  it("anchors the window at the first failure and keeps the individual errors", async () => {
    await withTestHarness(async (harness) => {
      const world = seedInboxWorld(harness, "host-incidents");
      const first = await failChat(world, "Audit A failed", outage);
      const failure = getLatestThreadFailure(harness.db, first.id);
      expect(failure?.incidentKey).toBeTruthy();

      vi.setSystemTime(Date.now() + 30_000);
      const second = await failChat(world, "Audit B failed", outage);
      expect(getLatestThreadFailure(harness.db, second.id)?.incidentKey).toBe(
        failure!.incidentKey,
      );
      vi.setSystemTime(Date.now() + 1);
      const later = await failChat(world, "Audit C failed", outage);

      expect(
        getLatestThreadFailure(harness.db, later.id)?.incidentKey,
      ).not.toBe(failure!.incidentKey);

      const other = await failChat(world, "Audit A failed", {
        ...outage,
        endpointId: "east",
      });

      const invalid = await failChat(world, "Audit A failed", {
        ...outage,
        category: "bad-request",
      });

      const { inbox } = await snapshot(world);
      const groupedRow = inbox.find((row) => row.incident);
      expect(groupedRow?.card?.primary.kind).toBe("your-call");
      const group = groupedRow?.incident;
      expect(group?.label).toContain("503");
      expect(group?.key).not.toContain("west");
      expect(group?.members).toMatchObject([
        {
          threadId: second.id,
          failure: { reason: expect.stringContaining("Audit B failed") },
        },
        {
          threadId: first.id,
          failure: { reason: expect.stringContaining("Audit A failed") },
        },
      ]);
      expect(
        inbox
          .filter((row) => !row.incident)
          .map((row) => row.threadId)
          .sort(),
      ).toEqual([later.id, other.id, invalid.id].sort());
    });
  });

  it("links later reports after dispatch and isolates failures under another parent", async () => {
    await withTestHarness(async (harness) => {
      const world = seedInboxWorld(harness, "host-child-continuation");
      const parent = seedChat(world);
      const other = seedChat(world);
      const first = await failChat(world, "First failed", outage, parent.id);
      const key = getLatestThreadFailure(harness.db, first.id)?.incidentKey;
      expect(key).toBeTruthy();
      const [original] = listQueuedThreadMessages(harness.db, parent.id);
      expect(original!.sendAt).toBe(original!.createdAt + 2_000);
      expect(original!.content).not.toContain("earlier subchat failure");
      vi.setSystemTime(original!.sendAt! + 1);
      await runQueuedMessageDispatch(harness.deps, {
        kind: "time-reached",
        now: Date.now(),
      });
      expect(listQueuedThreadMessages(harness.db, parent.id)).toHaveLength(0);

      const next = await failChat(world, "Second failed", outage, parent.id);
      const [continuation] = listQueuedThreadMessages(harness.db, parent.id);
      expect(JSON.parse(continuation!.systemNotice!).subject.outcomes).toEqual([
        { threadId: next.id, status: "failed", incidentKey: key },
      ]);
      expect(continuation!.content).toContain("earlier subchat failure");
      expect(continuation!.content).toContain("Second failed");
      expect(continuation!.content).not.toContain("First failed");

      const unrelated = await failChat(
        world,
        "Another failed",
        outage,
        other.id,
      );

      const unrelatedKey = getLatestThreadFailure(
        harness.db,
        unrelated.id,
      )?.incidentKey;

      expect(unrelatedKey).toBeTruthy();
      expect(unrelatedKey).not.toBe(key);
      expect(
        listQueuedThreadMessages(harness.db, other.id)[0]!.content,
      ).not.toContain("earlier subchat failure");
    });
  });

  it("updates the parent's affected subchats across dispatch without promoting child failures", async () => {
    await withTestHarness(async (harness) => {
      const world = seedInboxWorld(harness, "host-child-count");
      const parent = seedChat(world);
      const other = seedChat(world);
      const first = await failChat(world, "First failed", outage, parent.id);
      const second = await failChat(world, "Second failed", outage, parent.id);
      const before = await snapshot(world);
      const row = entryOf(before, parent.id)!;
      expect(row.affectedSubchats).toHaveLength(2);
      expect(row.card?.kind).not.toBe("problem");
      expect(row.incident).toBeNull();

      const [notice] = listQueuedThreadMessages(harness.db, parent.id);
      vi.setSystemTime(notice!.sendAt! + 1);
      await runQueuedMessageDispatch(harness.deps, {
        kind: "time-reached",
        now: Date.now(),
      });
      expect(listQueuedThreadMessages(harness.db, parent.id)).toHaveLength(0);

      vi.setSystemTime(Date.now() + 8_000);
      const third = await failChat(world, "Third failed", outage, parent.id);
      await failChat(world, "Other failed", outage, other.id);
      const after = await snapshot(world);
      const updated = entryOf(after, parent.id)!;
      expect(updated.state).not.toBe("failed");
      expect(updated.card?.kind).not.toBe("problem");
      expect(updated.affectedSubchats).toHaveLength(3);

      for (const [thread, reason] of [
        [first, "First failed"],
        [second, "Second failed"],
        [third, "Third failed"],
      ] as const) {
        expect(updated.affectedSubchats).toContainEqual({
          threadId: thread.id,
          title: expect.any(String),
          reason: expect.stringContaining(reason),
        });
        expect(entryOf(after, thread.id)).toBeNull();
      }

      expect(entryOf(after, other.id)?.affectedSubchats).toHaveLength(1);

      const acknowledge = async (threadId: string) => {
        const failure = makeActionable(world, threadId);

        const response = await agentRequest(
          world,
          parent.id,
          `/threads/${threadId}/failures/${failure.id}/acknowledge`,
          {
            turnId: failure.turnId,
            reason: "The parent handled this failure.",
          },
        );

        expect(response.status).toBe(200);
        expect(await response.json()).toMatchObject({ acknowledged: true });
      };

      await acknowledge(second.id);
      const partial = await snapshot(world);
      expect(partial.revision).not.toBe(after.revision);
      const remaining = entryOf(partial, parent.id)!;
      expect(remaining.affectedSubchats).toEqual(
        updated.affectedSubchats!.filter((item) => item.threadId !== second.id),
      );
      expect(remaining.latch).toBe(updated.latch);
      expect(remaining.sortAt).toBe(updated.sortAt);
      expect(partial.counts).toEqual(after.counts);
      await acknowledge(first.id);
      await acknowledge(third.id);
      const cleared = entryOf(await snapshot(world), parent.id)!;
      expect(cleared.affectedSubchats).toBeUndefined();
      expect(cleared.state).toBe(updated.state);
    });
  });

  it("names the affected siblings in a mixed parent notice without merging other failures", async () => {
    await withTestHarness(async (harness) => {
      const world = seedInboxWorld(harness, "host-child-incidents");
      const parent = seedChat(world);
      const a = await failChat(world, "Audit A failed", outage, parent.id);
      const b = await failChat(world, "Audit B failed", outage, parent.id);

      const c = await failChat(
        world,
        "Audit C failed",
        { ...outage, category: "bad-request" },
        parent.id,
      );

      const rows = listQueuedThreadMessages(harness.db, parent.id);
      expect(rows).toHaveLength(1);
      const notice = JSON.parse(rows[0]!.systemNotice!);
      const key = getLatestThreadFailure(harness.db, a.id)?.incidentKey;
      expect(key).toBeTruthy();
      expect(notice.subject.outcomes).toEqual([
        { threadId: a.id, status: "failed", incidentKey: key },
        { threadId: b.id, status: "failed", incidentKey: key },
        { threadId: c.id, status: "failed" },
      ]);
      const content = rows[0]!.content;
      expect(content).toContain("Possible shared incident");
      expect(content).toContain("2 subchats");

      for (const name of ["Audit A failed", "Audit B failed", "Audit C failed"])
        expect(content).toContain(name);
    });
  });
});
