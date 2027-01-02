import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { OWNER_AUDIENCE } from "../../src/ws/audience.js";
import { eq } from "drizzle-orm";
import {
  archiveThread,
  unarchiveThread,
  createPendingInteraction,
  createQueuedThreadMessage,
  getThread,
  publishThreadWork,
  queuedThreadMessages,
  setPendingInteractionResolving,
  setPluginKvValue,
  setPluginSettingsValues,
  threadFailures,
  threads,
} from "@omnyo/db";
import {
  INBOX_CALLER_THREAD_HEADER,
  LEGACY_CODEX_GOAL_EXTENSION_KIND,
  inboxSnapshotSchema,
  threadSchema,
  threadScope,
  threadWorkSummarySchema,
  turnScope,
  type ThreadEventType,
  type ThreadWorkContribution,
  type ThreadWorkSummary,
} from "@omnyo/domain";
import { withTestHarness, type TestAppHarness } from "../helpers/test-app.js";
import {
  seedChatCompletionReport,
  seedArchiveTasks,
  seedQueuedMessage,
  seedStoredEvent,
  seedThread,
  seedThreadFixture,
} from "../helpers/seed.js";
import { textInput } from "../helpers/prompt-input.js";
import { setThreadWorkContributorStates } from "../../src/services/threads/thread-work.js";
import { archiveRequestContext } from "../../src/services/threads/archive-scope.js";
import { writeReceipt } from "../../src/services/inbox/engine.js";
import {
  insertConditions,
  insertWait,
} from "../../src/services/inbox/store.js";
import {
  createAllowOnceResolution,
  createCommandApprovalPayload,
} from "../helpers/pending-interactions.js";

async function read(harness: TestAppHarness, id: string) {
  const response = await harness.app.request(`/api/v1/threads/${id}/work`);
  expect(response.status).toBe(200);

  return threadWorkSummarySchema.parse(await response.json());
}

async function publish(
  harness: TestAppHarness,
  id: string,
  pluginId: string,
  contribution: ThreadWorkContribution,
) {
  return harness.app.request(`/api/v1/threads/${id}/work`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ pluginId, contribution }),
  });
}

function seedConversationEvent(
  harness: TestAppHarness,
  threadId: string,
  sequence: number,
  type: ThreadEventType,
): void {
  seedStoredEvent(harness.deps, {
    threadId,
    sequence,
    type,
    scope: type.startsWith("turn/") ? turnScope("turn-1") : threadScope(),
    data:
      type === "client/turn/requested"
        ? {
            initiator: "user",
            input: [{ type: "text", text: "Implement the requested fix" }],
          }
        : {},
  });
}

async function seedAssessedTurn(
  harness: TestAppHarness,
  threadId: string,
  {
    requestSeq = 1,
    earlier = [] as number[],
    completedSeq = 3,
    completedAt = Date.now() - 24 * 60 * 60_000,
    report = true,
    pluginId = "composer-predictions",
  } = {},
) {
  seedConversationEvent(harness, threadId, requestSeq, "client/turn/requested");
  seedStoredEvent(harness.deps, {
    threadId,
    sequence: requestSeq + 1,
    type: "item/completed",
    scope: turnScope("turn-1"),
    data: {
      item: {
        type: "fileChange",
        id: "edit",
        approvalStatus: null,
        status: "completed",
        changes: [{ path: "example.ts", kind: "update", diff: "+fixed" }],
      },
    },
  });
  seedStoredEvent(harness.deps, {
    threadId,
    sequence: completedSeq,
    createdAt: completedAt,
    type: "turn/completed",
    scope: turnScope("turn-1"),
    data: { status: "completed" },
  });

  const commitments = seedArchiveTasks(...earlier, requestSeq);

  if (report)
    seedChatCompletionReport(
      harness.db,
      threadId,
      "turn-1",
      requestSeq,
      commitments,
    );

  const { basis } = await read(harness, threadId);

  const published = await publish(harness, threadId, pluginId, {
    kind: "assessment",
    assessment: {
      basis,
      contractVersion: 1,
      availability: "available",
      reason: "The requested change is complete.",
      sourceSeq: completedSeq,
      text: null,
      noSuggestionReason: "No reply is needed.",
      waitingOn: null,
      ask: null,
      recap: null,
      objective: {
        goal: "Implement the requested fix",
        status: "fulfilled",
        commitments,
      },
      archiveReady: true,
    },
  });

  expect(published.status).toBe(200);

  return basis;
}

const activeSignals: ThreadWorkContribution = {
  kind: "signals",
  signals: {
    complete: true,
    validUntil: Date.now() + 600_000,
    activity: [
      {
        id: "release-1",
        kind: "command",
        label: "Release job running.",
        phase: "running",
        actor: { kind: "agent", id: "release-1", label: "Release job" },
      },
    ],
    waits: [],
    failures: [],
    postponement: null,
  },
};

const archiveDismissal: ThreadWorkContribution = {
  kind: "signals",
  signals: {
    complete: true,
    validUntil: null,
    activity: [],
    waits: [],
    failures: [],
    postponement: {
      reason: "Not ready to archive",
      until: null,
      resumeActor: { kind: "user", id: null, label: "Continue the chat" },
    },
  },
};

describe("shared thread work API", () => {
  it("keeps complete earlier requests within budget without duplicating current input", async () => {
    await withTestHarness(async (harness) => {
      const { thread } = seedThreadFixture(harness);
      const first = "x".repeat(1210) + " and test";

      const add = (sequence: number, text: string) =>
        seedStoredEvent(harness.deps, {
          threadId: thread.id,
          sequence,
          type: "client/turn/requested",
          scope: threadScope(),
          data: { initiator: "user", input: [{ type: "text", text }] },
        });

      add(1, first);
      expect(archiveRequestContext(harness.db, thread.id)).toEqual([]);
      add(2, "ok");
      add(3, "y".repeat(5000));
      add(4, "latest");
      expect(archiveRequestContext(harness.db, thread.id)).toEqual([
        [1, first],
        [2, "ok"],
        [3],
      ]);
    });
  });
  it("keeps every commitment across detours, checks cancellations and rejects failed command evidence", async () => {
    await withTestHarness(async (harness) => {
      const { thread } = seedThreadFixture(harness);
      const id = thread.id;
      const pluginId = "omnyo--composer-predictions";
      setThreadWorkContributorStates(
        harness.db,
        () => new Map([[pluginId, true]]),
      );

      const owner = (sequence: number, text: string) =>
        seedStoredEvent(harness.deps, {
          threadId: id,
          sequence,
          type: "client/turn/requested",
          scope: threadScope(),
          data: { initiator: "user", input: [{ type: "text", text }] },
        });

      const end = (sequence: number) =>
        seedStoredEvent(harness.deps, {
          threadId: id,
          sequence,
          type: "turn/completed",
          scope: turnScope("turn-1"),
          createdAt: Date.now() - 25 * 60 * 60_000,
          data: { status: "completed" },
        });

      type Task = NonNullable<
        Awaited<ReturnType<typeof read>>["archive"]["commitments"]
      >[number];

      const decide = async (
        requestSeq: number,
        sourceSeq: number,
        commitments?: Task[],
      ) => {
        const objective = {
          goal: "Release",
          status: "fulfilled" as const,
          commitments,
        };

        setPluginKvValue(
          harness.db,
          pluginId,
          `completion-report:v1:${id}`,
          JSON.stringify({
            turnId: "turn-1",
            requestSeq,
            report: {
              status: "complete",
              kind: requestSeq === 1 ? "action" : "informational",
              objective,
              outcome: "Done",
              evidence: "Checked",
            },
          }),
        );
        const { basis } = await read(harness, id);

        const response = await publish(harness, id, pluginId, {
          kind: "assessment",
          assessment: {
            basis,
            sourceSeq,
            objective,
            availability: "available",
            contractVersion: 1,
            text: null,
            ask: null,
            recap: null,
            waitingOn: null,
            noSuggestionReason: null,
            reason: "Checked",
            archiveReady: true,
          },
        });

        expect(response.status).toBe(200);

        return (await read(harness, id)).archive.recommended;
      };

      owner(1, "Build and ship");
      seedConversationEvent(harness, id, 2, "turn/started");

      for (const [sequence, exitCode] of [
        [3, 1],
        [4, 0],
      ] as const)
        seedStoredEvent(harness.deps, {
          threadId: id,
          sequence,
          type: "item/completed",
          scope: turnScope("turn-1"),
          data: {
            item: {
              type: "commandExecution",
              command: "pnpm build",
              status: exitCode ? "failed" : "completed",
              exitCode,
            },
          },
        });
      end(5);

      const build: Task = {
        requestSeq: 1,
        task: "Build",
        status: "verified",
        referenceSeq: 4,
        evidence: "Build passed",
      };

      const ship: Task = {
        ...build,
        task: "Ship",
        status: "open",
        referenceSeq: null,
        evidence: "",
      };

      expect(await decide(1, 5)).toBe(false);
      expect(await decide(1, 5, [build, ship])).toBe(false);
      expect(await decide(1, 5, [build])).toBe(false);
      expect(
        await decide(1, 5, [
          build,
          { ...ship, status: "verified", referenceSeq: 4, evidence: "Shipped" },
        ]),
      ).toBe(false);
      owner(6, "Skip shipping. What changed?");
      seedConversationEvent(harness, id, 7, "turn/started");
      end(8);

      const side: Task = {
        ...build,
        requestSeq: 0,
        task: "Explain changes",
        referenceSeq: null,
        evidence: "Explained the fix",
      };

      const cancel: Task = {
        ...ship,
        status: "cancelled",
        referenceSeq: 6,
        evidence: "Skip shipping.",
      };

      expect(archiveRequestContext(harness.db, id)).toEqual([
        [1, "Build and ship"],
      ]);
      expect(await decide(6, 8, [side])).toBe(false);
      expect(
        await decide(6, 8, [build, { ...ship, status: "verified" }, side]),
      ).toBe(false);
      expect(
        await decide(6, 8, [build, { ...cancel, referenceSeq: 1 }, side]),
      ).toBe(false);
      expect(
        await decide(6, 8, [
          build,
          { ...cancel, evidence: "Never build" },
          side,
        ]),
      ).toBe(false);
      expect(
        await decide(6, 8, [{ ...build, referenceSeq: 3 }, cancel, side]),
      ).toBe(false);
      expect(await decide(6, 8, [build, cancel, side])).toBe(true);
      writeReceipt(harness.db, {
        threadId: id,
        cause: "result",
        summary: "Turn finished",
        outcomeRef: "turn-1",
        waitId: null,
        coveredInputIds: [],
        now: Date.now(),
      });
      expect((await read(harness, id)).archive.recommended).toBe(true);
      owner(9, "Still failing");
      end(10);

      const correctionTask: Task = {
        ...side,
        task: "Check regression",
        evidence: "Investigated",
      };

      expect(
        await decide(9, 10, [
          build,
          cancel,
          { ...side, requestSeq: 6 },
          correctionTask,
        ]),
      ).toBe(false);

      harness.hub.notifyThread(id, ["queue-changed"], OWNER_AUDIENCE);
      expect(await decide(6, 8, [build, cancel, side])).toBe(false);
    });
  });
  it("withholds a side-only verdict even before an initial assessment exists", async () => {
    await withTestHarness(async (harness) => {
      const { thread } = seedThreadFixture(harness);
      seedConversationEvent(harness, thread.id, 1, "client/turn/requested");
      await seedAssessedTurn(harness, thread.id, {
        requestSeq: 4,
        completedSeq: 6,
      });
      expect((await read(harness, thread.id)).archive.recommended).toBe(false);
    });
  });
  it("exposes a producer epoch stable through completion but invalidated by new input and reopen", async () => {
    await withTestHarness(async (harness) => {
      const { thread } = seedThreadFixture(harness);
      const epoch = async () => (await read(harness, thread.id)).producerEpoch;
      seedConversationEvent(harness, thread.id, 1, "client/turn/requested");
      seedConversationEvent(harness, thread.id, 2, "turn/started");
      const active = await epoch();
      expect(active).toMatch(/^[a-f0-9]{64}$/);
      expect((await read(harness, thread.id)).unarchiveRevision).toBe(0);
      seedStoredEvent(harness.deps, {
        threadId: thread.id,
        sequence: 3,
        type: "turn/completed",
        scope: turnScope("turn-1"),
        data: { status: "completed" },
      });
      expect(await epoch()).toBe(active);
      archiveThread(harness.db, harness.hub, thread.id);
      unarchiveThread(harness.db, harness.hub, thread.id);
      const resumed = await epoch();
      expect(resumed).toBeDefined();
      expect(resumed).not.toBe(active);
      expect((await read(harness, thread.id)).unarchiveRevision).toBe(1);
      seedConversationEvent(harness, thread.id, 4, "client/turn/requested");
      expect(await epoch()).not.toBe(resumed);
      expect((await read(harness, thread.id)).unarchiveRevision).toBe(1);
    });
  });

  it("clears required input after a permission is answered while its acknowledgement is pending", async () => {
    await withTestHarness(async (harness) => {
      const { thread } = seedThreadFixture(harness, {
        thread: { status: "active" },
      });

      const interaction = createPendingInteraction(harness.db, {
        threadId: thread.id,
        turnId: "turn-permission",
        providerId: "codex",
        providerThreadId: "provider-permission",
        providerRequestId: "request-permission",
        payload: JSON.stringify(
          createCommandApprovalPayload({
            itemId: "permission-command",
            reason: "Approve the command",
            command: "git status",
            cwd: "/tmp/project",
          }),
        ),
      });

      expect((await read(harness, thread.id)).primary.label).toBe("needs-you");
      setPendingInteractionResolving(harness.db, {
        id: interaction.id,
        resolution: JSON.stringify(createAllowOnceResolution()),
      });

      const answered = await read(harness, thread.id);
      expect(answered.requiredInput).toEqual([]);
      expect(answered.primary.label).toBe("working");
      expect(answered.waits.map((wait) => wait.id)).toContain(interaction.id);
      harness.db
        .update(threads)
        .set({ status: "idle" })
        .where(eq(threads.id, thread.id))
        .run();
      const acknowledging = await read(harness, thread.id);
      expect(acknowledging.primary.label).toBe("waiting");
      expect(acknowledging.archive.eligible).toBe(false);
    });
  });

  it("keeps another chat's required answer on its owner instead of fabricating a callback question", async () => {
    await withTestHarness(async (harness) => {
      const {
        project,
        environment,
        thread: waiter,
      } = seedThreadFixture(harness);

      const source = seedThread(harness.deps, {
        projectId: project.id,
        environmentId: environment.id,
        title: "Source chat",
      });

      const opened = await harness.app.request(
        `/api/v1/threads/${source.id}/attention`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            action: "open",
            questions: [{ prompt: "Choose the scope.", mode: "required" }],
          }),
        },
      );

      expect(opened.status).toBe(200);
      const now = Date.now();

      const callback = insertWait(harness.db, {
        threadId: waiter.id,
        key: `callback:${source.id}`,
        generation: 1,
        kind: "chat",
        status: "live",
        readiness: "all",
        createdBy: "agent",
        automationId: null,
        ownerAccepted: false,
        forText: "Await the source result",
        resumeText: null,
        marker: "[omnyo wait callback-required-source]",
        deadline: now + 60_000,
        chainStartAt: now,
        nextCheckAt: null,
        checkIntervalMs: null,
        reminderAt: null,
        questionId: null,
        questionRevision: null,
        coversReceiptIds: [],
        proposalKind: null,
        afterWaitId: null,
        now,
      });

      insertConditions(harness.db, callback.id, [
        {
          key: `chat:${source.id}`,
          kind: "chat",
          target: source.id,
          label: "Source chat",
          afterSeq: 0,
        },
      ]);

      const waiting = await read(harness, waiter.id);
      expect(waiting.requiredInput).toEqual([]);
      expect(waiting.primary.label).toBe("waiting");
      expect(waiting.waits.filter((wait) => wait.id === callback.id)).toEqual([
        expect.objectContaining({
          actor: { kind: "thread", id: source.id, label: "Source chat" },
        }),
      ]);

      const snapshot = inboxSnapshotSchema.parse(
        await (await harness.app.request("/api/v1/inbox")).json(),
      );

      expect(
        snapshot.waiting.find((entry) => entry.threadId === waiter.id),
      ).toMatchObject({ state: "waiting", reason: { kind: "wait" } });
      const sourceWork = await read(harness, source.id);
      expect(sourceWork.primary.label).toBe("blocked");
      expect(sourceWork.requiredInput).toMatchObject([
        { label: "Choose the scope.", textOnly: true },
      ]);
    });
  });

  it.each([null, "Schedule the Round 9 comparison."])(
    "keeps a predicted external run without a real wait out of Waiting (suggestion: %s)",
    async (suggestion) => {
      await withTestHarness(async (harness) => {
        const { thread } = seedThreadFixture(harness);
        const basis = await seedAssessedTurn(harness, thread.id);
        writeReceipt(harness.db, {
          threadId: thread.id,
          cause: "result",
          summary: "Turn finished",
          outcomeRef: "turn-1",
          waitId: null,
          coveredInputIds: [],
          now: Date.now(),
        });

        const response = await publish(
          harness,
          thread.id,
          "composer-predictions",
          {
            kind: "assessment",
            assessment: {
              basis,
              contractVersion: 1,
              availability: "available",
              reason: "The candidate run is still pending.",
              sourceSeq: 3,
              text: suggestion,
              noSuggestionReason:
                suggestion === null ? "The run is still pending." : null,
              waitingOn: "held-out candidate run and paired grading",
              ask: null,
              recap: null,
              archiveReady: false,
            },
          },
        );

        expect(response.status).toBe(200);
        expect((await read(harness, thread.id)).primary.label).toBe("external");

        const snapshot = inboxSnapshotSchema.parse(
          await (await harness.app.request("/api/v1/inbox")).json(),
        );

        expect(
          snapshot.waiting.find((entry) => entry.threadId === thread.id),
        ).toBeUndefined();
        expect(
          snapshot.inbox.find((entry) => entry.threadId === thread.id),
        ).toMatchObject({
          state: "finished",
          archiveReady: false,
        });
      });
    },
  );

  it.each([null, "Schedule the Round 9 comparison."])(
    "keeps a free-text ask open even while it also predicts an external wait (suggestion: %s)",
    async (suggestion) => {
      await withTestHarness(async (harness) => {
        const { thread } = seedThreadFixture(harness);
        const basis = await seedAssessedTurn(harness, thread.id);
        writeReceipt(harness.db, {
          threadId: thread.id,
          cause: "result",
          summary: "Turn finished",
          outcomeRef: "turn-1",
          waitId: null,
          coveredInputIds: [],
          now: Date.now(),
        });

        const response = await publish(
          harness,
          thread.id,
          "composer-predictions",
          {
            kind: "assessment",
            assessment: {
              basis,
              contractVersion: 1,
              availability: "available",
              reason: "The candidate run is still pending.",
              sourceSeq: 3,
              text: suggestion,
              noSuggestionReason:
                suggestion === null ? "The run is still pending." : null,
              waitingOn: "held-out candidate run and paired grading",
              ask: "Decide whether to schedule the Round 9 head-to-head comparison.",
              recap: null,
              archiveReady: false,
            },
          },
        );

        expect(response.status).toBe(200);

        const work = await read(harness, thread.id);

        expect(work.primary).toEqual({
          label: "open",
          reason: {
            code: "assessed-ask",
            text: "Decide whether to schedule the Round 9 head-to-head comparison.",
          },
        });
        expect(work.nextActors).toEqual([
          { kind: "user", id: null, label: "You" },
        ]);
        expect(work.archive.recommended).toBe(false);

        const snapshot = inboxSnapshotSchema.parse(
          await (await harness.app.request("/api/v1/inbox")).json(),
        );

        expect(
          snapshot.waiting.some((entry) => entry.threadId === thread.id),
        ).toBe(false);
        expect(
          snapshot.inbox.find((entry) => entry.threadId === thread.id),
        ).toMatchObject({
          state: "finished",
          view: "inbox",
          reason: {
            kind: "ask",
            text: "Decide whether to schedule the Round 9 head-to-head comparison.",
          },
          card: { kind: "result" },
          archiveReady: false,
        });
        expect(snapshot.counts.needsYou).toBe(0);
      });
    },
  );

  it("preserves repeated legacy Tidy dismissals after local rows expired", async () => {
    await withTestHarness(async (harness) => {
      const { thread } = seedThreadFixture(harness);

      const dismiss = () =>
        publishThreadWork(harness.db, thread.id, {
          pluginId: "tidy",
          contribution: archiveDismissal,
        });

      dismiss();
      await publish(harness, thread.id, "callback-owner", activeSignals);
      dismiss();
      await publish(harness, thread.id, "callback-owner", {
        kind: "signals",
        signals: { ...activeSignals.signals, activity: [] },
      });
      await seedAssessedTurn(harness, thread.id);
      expect((await read(harness, thread.id)).archive).toMatchObject({
        dismissal: { count: 2 },
        recommended: false,
      });

      archiveThread(harness.db, harness.hub, thread.id);
      expect(await read(harness, thread.id)).toMatchObject({
        archive: { dismissal: { count: 2 } },
        postponement: null,
      });
    });
  });

  it("pauses only the Tidy dismissal while the chat is archived", async () => {
    await withTestHarness(async (harness) => {
      const { thread } = seedThreadFixture(harness);
      const id = thread.id;
      await seedAssessedTurn(harness, id);
      expect(
        (await publish(harness, id, "tidy", archiveDismissal)).status,
      ).toBe(200);
      const dismissed = await read(harness, id);
      expect(dismissed.primary.reason.code).toBe("archive-suggestions-paused");
      expect(dismissed.postponement).toMatchObject({
        archiveDismissal: { count: 1, inputSeq: 1 },
      });

      archiveThread(harness.db, harness.hub, id);
      expect(await read(harness, id)).toMatchObject({
        archive: { dismissal: dismissed.archive.dismissal, eligible: false },
        postponement: null,
      });
      unarchiveThread(harness.db, harness.hub, id);
      expect((await read(harness, id)).postponement).toEqual(
        dismissed.postponement,
      );

      const dependency = {
        reason: "Waiting for a release",
        until: null,
        resumeActor: {
          kind: "user" as const,
          id: null,
          label: "Confirm release",
        },
      };

      await publish(harness, id, "callback-owner", {
        kind: "signals",
        signals: {
          ...activeSignals.signals,
          activity: [],
          postponement: dependency,
        },
      });
      archiveThread(harness.db, harness.hub, id);
      expect((await read(harness, id)).postponement).toEqual(dependency);

      const incomplete = await publish(harness, id, "callback-owner", {
        kind: "signals",
        signals: { ...activeSignals.signals, activity: [], complete: false },
      });

      expect(incomplete.status).toBe(200);
      const unverified = await read(harness, id);
      expect(unverified.primary.reason.code).toBe("postponed");
      expect(unverified.postponement).toEqual(dismissed.postponement);
    });
  });

  it.each([
    { kind: "action", hours: 1 },
    { kind: "informational", hours: 24 },
  ])(
    "waits $hours hours after the latest $kind completion before recommending archive",
    async ({ kind, hours }) => {
      await withTestHarness(async (harness) => {
        const { thread } = seedThreadFixture(harness);
        const id = thread.id;
        const completedAt = Date.now();
        const basis = await seedAssessedTurn(harness, id, { completedAt });
        setPluginKvValue(
          harness.db,
          "omnyo--composer-predictions",
          `completion-report:v1:${id}`,
          JSON.stringify({
            turnId: "turn-1",
            requestSeq: 1,
            report: {
              status: "complete",
              kind,
              outcome: "Delivered the request",
              evidence: "Verified delivery",
              objective: {
                commitments: seedArchiveTasks(1),
                goal: "Deliver the request",
                status: "fulfilled",
              },
            },
          }),
        );

        const fresh = await read(harness, id);
        expect(fresh).toMatchObject({
          archive: {
            recommended: false,
            eligible: true,
            verifiedObjective: "Deliver the request",
          },
          primary: { label: "open" },
          assessment: { availability: "available", outcome: { kind } },
          postponement: null,
        });

        const denied = await harness.app.request(
          `/api/v1/threads/${id}/archive-ready`,
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ basis }),
          },
        );

        expect(denied.status).toBe(409);

        const threshold = completedAt + hours * 60 * 60_000;
        const clock = vi.spyOn(Date, "now").mockReturnValue(threshold - 1);

        try {
          expect((await read(harness, id)).archive.recommended).toBe(false);
          clock.mockReturnValue(threshold);
          const ready = await read(harness, id);
          expect(ready.archive.recommended).toBe(true);
          expect(ready.revision).not.toBe(fresh.revision);
          expect(ready.basis).toBe(basis);
          await seedAssessedTurn(harness, id, {
            requestSeq: 4,
            completedSeq: 6,
            completedAt: threshold,
          });
          expect((await read(harness, id)).archive.recommended).toBe(false);
          seedConversationEvent(harness, id, 7, "client/turn/requested");
          clock.mockReturnValue(threshold + 24 * 60 * 60_000);
          expect((await read(harness, id)).archive.recommended).toBe(false);
        } finally {
          clock.mockRestore();
        }
      });
    },
  );

  it("holds one Not done across input, duplicate clicks and verified completion until resumed", async () => {
    await withTestHarness(async (harness) => {
      const { thread } = seedThreadFixture(harness);
      const id = thread.id;

      const decide = async (dismiss: boolean) => {
        const response = await publish(harness, id, "tidy", {
          kind: "signals",
          signals: {
            ...archiveDismissal.signals,
            postponement: dismiss
              ? archiveDismissal.signals.postponement
              : null,
          },
        });

        expect(response.status).toBe(200);

        return read(harness, id);
      };

      await seedAssessedTurn(harness, id);
      expect((await decide(true)).archive.recommended).toBe(false);
      expect((await decide(true)).archive.dismissal?.count).toBe(1);

      const basis = await seedAssessedTurn(harness, id, {
        requestSeq: 4,
        completedSeq: 6,
        report: false,
      });

      const report = (objective?: unknown) =>
        setPluginKvValue(
          harness.db,
          "omnyo--composer-predictions",
          `completion-report:v1:${id}`,
          JSON.stringify({
            turnId: "turn-1",
            requestSeq: 4,
            report: {
              status: "complete",
              kind: "informational",
              outcome: "Explained prerequisites",
              evidence: "Checklist reviewed",
              objective,
            },
          }),
        );

      for (const status of [undefined, "ongoing", "uncertain"]) {
        report(status && { goal: "Submit to both stores", status });
        expect((await read(harness, id)).archive.recommended).toBe(false);
      }

      report({ goal: "Explain the prerequisites", status: "fulfilled" });
      expect((await read(harness, id)).archive.recommended).toBe(false);
      seedChatCompletionReport(harness.db, id, "turn-1", 4);
      expect((await read(harness, id)).archive.recommended).toBe(false);
      expect((await decide(true)).archive.dismissal?.count).toBe(1);

      const denied = await harness.app.request(
        `/api/v1/threads/${id}/archive-ready`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ basis }),
        },
      );

      expect(denied.status).toBe(409);
      await seedAssessedTurn(harness, id, {
        requestSeq: 7,
        earlier: [1, 4],
        completedSeq: 9,
      });
      expect((await read(harness, id)).archive.recommended).toBe(false);
      const resumed = await decide(false);
      expect(resumed.archive.recommended).toBe(true);
      expect(resumed.archive.dismissal).toBeUndefined();
      expect((await decide(true)).archive.dismissal?.count).toBe(1);
    });
  });

  it("retains a strategy objective when a later answer only verifies the budget", async () => {
    await withTestHarness(async (harness) => {
      const { thread } = seedThreadFixture(harness);
      const pluginId = "omnyo--composer-predictions";
      const goal = "Deliver the campaign strategy";
      setThreadWorkContributorStates(
        harness.db,
        () => new Map([[pluginId, true]]),
      );

      const assess = async (
        requestSeq: number,
        name: string,
        status: "ongoing" | "fulfilled",
      ) => {
        const basis = await seedAssessedTurn(harness, thread.id, {
          requestSeq,
          completedSeq: requestSeq + 2,
          pluginId,
          report: false,
        });

        const objective = {
          goal: name,
          status,
          commitments: seedArchiveTasks(
            ...[1, 4, 7].filter((n) => n <= requestSeq),
          ),
        };

        setPluginKvValue(
          harness.db,
          pluginId,
          `completion-report:v1:${thread.id}`,
          JSON.stringify({
            requestSeq,
            turnId: "turn-1",
            report: {
              status: "complete",
              kind: "informational",
              objective,
              outcome: name,
              evidence: "Delivered the requested analysis",
            },
          }),
        );

        const response = await publish(harness, thread.id, pluginId, {
          kind: "assessment",
          assessment: {
            basis,
            contractVersion: 1,
            availability: "available",
            sourceSeq: requestSeq + 2,
            text: null,
            reason: "Analysis delivered",
            noSuggestionReason: null,
            ask: null,
            waitingOn: null,
            recap: name,
            objective,
            outcome: { kind: "informational" },
            archiveReady: status === "fulfilled",
          },
        });

        expect(response.status).toBe(200);

        return (await read(harness, thread.id)).archive;
      };

      expect(await assess(1, goal, "ongoing")).toMatchObject({
        recommended: false,
        pendingObjective: goal,
      });
      expect(
        await assess(4, "Calculate campaign costs", "fulfilled"),
      ).toMatchObject({ recommended: false, pendingObjective: goal });
      const complete = await assess(7, goal, "fulfilled");
      expect(complete.recommended).toBe(true);
      expect(complete.pendingObjective).toBeUndefined();
    });
  });

  it.each([undefined, "codex"])(
    "accepts a current Fixed Codex prediction (%s) only in its originating mode",
    async (provider) => {
      await withTestHarness(async (harness) => {
        const { thread } = seedThreadFixture(harness);
        const pluginId = "omnyo--composer-predictions";
        setPluginSettingsValues(harness.db, pluginId, {
          provider: JSON.stringify("codex"),
        });

        const basis = await seedAssessedTurn(harness, thread.id, {
          report: false,
          pluginId,
        });

        const prediction = {
          provider,
          sourceSeq: 3,
          state: {
            threadId: thread.id,
            basis,
            status: "ready",
            archiveReadiness: {
              ready: true,
              kind: "action",
              reason: "Release verified",
              objective: {
                commitments: seedArchiveTasks(1),
                goal: "Release",
                status: "fulfilled",
              },
            },
          },
        };

        const save = (record: unknown) =>
          setPluginKvValue(
            harness.db,
            pluginId,
            `prediction:v1:${thread.id}`,
            JSON.stringify(record),
          );

        save(prediction);
        const contributor = new Map([[pluginId, false]]);
        setThreadWorkContributorStates(harness.db, () => contributor);
        expect((await read(harness, thread.id)).archive.recommended).toBe(
          false,
        );
        contributor.set(pluginId, true);
        const initial = await read(harness, thread.id);
        expect(initial.archive.recommended, initial.archive.reason).toBe(true);
        seedChatCompletionReport(harness.db, thread.id, "turn-1", 1);
        setPluginSettingsValues(harness.db, pluginId, {
          provider: JSON.stringify("same-chat"),
        });
        expect((await read(harness, thread.id)).archive.recommended).toBe(
          false,
        );
        setPluginSettingsValues(harness.db, pluginId, {
          provider: JSON.stringify("codex"),
        });

        for (const status of ["ready", "none"]) {
          save({
            ...prediction,
            state: {
              ...prediction.state,
              status,
              archiveReadiness: {
                ...prediction.state.archiveReadiness,
                kind: "informational",
              },
            },
          });
          expect((await read(harness, thread.id)).archive.recommended).toBe(
            true,
          );
        }

        for (const stale of [
          { ...prediction, sourceSeq: 2 },
          {
            ...prediction,
            state: {
              ...prediction.state,
              status: "none",
              archiveReadiness: null,
            },
          },
          {
            ...prediction,
            state: {
              ...prediction.state,
              archiveReadiness: { ready: true, kind: "open" },
            },
          },
          {
            ...prediction,
            state: {
              ...prediction.state,
              archiveReadiness: { ready: true, kind: undefined },
            },
          },
          {
            ...prediction,
            state: { ...prediction.state, basis: "stale-basis" },
          },
          { ...prediction, provider: "same-chat" },
        ]) {
          save(stale);
          expect((await read(harness, thread.id)).archive.recommended).toBe(
            false,
          );
        }

        save(prediction);

        for (const status of ["ongoing", "uncertain"]) {
          setPluginKvValue(
            harness.db,
            pluginId,
            `completion-report:v1:${thread.id}`,
            JSON.stringify({
              turnId: "turn-1",
              requestSeq: 1,
              report: {
                status: "complete",
                kind: "informational",
                outcome: "Explained prerequisites",
                evidence: "Reviewed the checklist",
                objective: { goal: "Release", status },
              },
            }),
          );
          expect((await read(harness, thread.id)).archive.recommended).toBe(
            false,
          );
        }

        seedChatCompletionReport(harness.db, thread.id, "turn-1", 1);
        setPluginSettingsValues(harness.db, pluginId, { enabled: "false" });
        expect((await read(harness, thread.id)).archive.recommended).toBe(
          false,
        );
        setPluginSettingsValues(harness.db, pluginId, { enabled: "true" });
        setPluginKvValue(
          harness.db,
          pluginId,
          `completion-report:v1:${thread.id}`,
          JSON.stringify({
            turnId: "turn-1",
            requestSeq: 1,
            report: {
              status: "open",
              blocker: "Verification is incomplete.",
              next: "Run the acceptance check.",
            },
          }),
        );
        expect((await read(harness, thread.id)).archive.recommended).toBe(
          false,
        );
        seedChatCompletionReport(harness.db, thread.id, "turn-1", 1);
        expect((await read(harness, thread.id)).archive.recommended).toBe(true);
        await publish(harness, thread.id, "callback-owner", activeSignals);
        expect((await read(harness, thread.id)).archive.recommended).toBe(
          false,
        );
        await publish(harness, thread.id, "callback-owner", {
          kind: "signals",
          signals: { ...activeSignals.signals, activity: [] },
        });
        expect((await read(harness, thread.id)).archive.recommended).toBe(
          false,
        );
        seedConversationEvent(harness, thread.id, 4, "client/turn/requested");
        expect((await read(harness, thread.id)).archive.recommended).toBe(
          false,
        );
      });
    },
  );

  it.each([
    { kind: "informational", keepOpenReason: undefined, expected: true },
    {
      kind: "informational",
      keepOpenReason: "Keep this chat open.",
      expected: false,
    },
    { kind: undefined, keepOpenReason: undefined, expected: false },
  ])(
    "checks the current report for an informational result ($kind, $keepOpenReason)",
    async ({ kind, keepOpenReason, expected }) => {
      await withTestHarness(async (harness) => {
        const { thread } = seedThreadFixture(harness);
        const pluginId = "omnyo--composer-predictions";
        await seedAssessedTurn(harness, thread.id, { pluginId });
        setThreadWorkContributorStates(
          harness.db,
          () => new Map([[pluginId, true]]),
        );
        expect((await read(harness, thread.id)).archive.recommended).toBe(true);
        setPluginKvValue(
          harness.db,
          pluginId,
          `completion-report:v1:${thread.id}`,
          JSON.stringify({
            turnId: "turn-1",
            requestSeq: 1,
            report: {
              status: "complete",
              kind,
              keepOpenReason,
              objective: {
                commitments: seedArchiveTasks(1),
                goal: "Explain the delay",
                status: "fulfilled",
              },
              outcome: "Delay explained.",
              evidence: "Matched logs.",
            },
          }),
        );
        expect((await read(harness, thread.id)).archive.recommended).toBe(
          expected,
        );
      });
    },
  );

  it("replays Heyclicky: a historical plan does not clear the latest open outcome", async () => {
    await withTestHarness(async (harness) => {
      const { thread } = seedThreadFixture(harness);
      seedChatCompletionReport(harness.db, thread.id, "earlier-plan-turn", 376);

      const basis = await seedAssessedTurn(harness, thread.id, {
        requestSeq: 2262,
        completedSeq: 2285,
        report: false,
      });

      const work = await read(harness, thread.id);
      expect(work.archive.recommended).toBe(false);
      expect(work.assessment.reason).toMatch(/completion report/i);

      const archive = await harness.app.request(
        `/api/v1/threads/${thread.id}/archive-ready`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ basis }),
        },
      );

      expect(archive.status).toBe(409);
    });
  });

  it("replays the landing-page continuation: a handoff withdraws the predecessor's Ready verdict", async () => {
    await withTestHarness(async (harness) => {
      const { project, thread } = seedThreadFixture(harness);

      const basis = await seedAssessedTurn(harness, thread.id, {
        requestSeq: 208,
        completedSeq: 311,
      });

      expect((await read(harness, thread.id)).archive.recommended).toBe(true);

      const fork = seedThread(harness.deps, {
        projectId: project.id,
        sourceThreadId: thread.id,
        originKind: "fork",
      });

      seedConversationEvent(harness, fork.id, 7, "turn/input/accepted");
      expect((await read(harness, thread.id)).archive.recommended).toBe(true);

      const continuation = seedThread(harness.deps, {
        projectId: project.id,
        sourceThreadId: thread.id,
        originKind: "handoff",
      });

      seedConversationEvent(harness, continuation.id, 7, "turn/input/accepted");
      const work = await read(harness, thread.id);
      expect(work.basis).toBe(basis);
      expect(work.archive.recommended).toBe(false);
      expect(work.assessment.reason).toMatch(/continued in another chat/i);
    });
  });

  it("treats a persisted pre-veto Ready verdict as stale without a new message", async () => {
    await withTestHarness(async (harness) => {
      const { thread } = seedThreadFixture(harness);
      seedConversationEvent(harness, thread.id, 1, "client/turn/requested");
      seedConversationEvent(harness, thread.id, 2, "turn/started");
      seedConversationEvent(harness, thread.id, 3, "turn/completed");

      const basis = createHash("sha256")
        .update(JSON.stringify([2, thread.id, 1, 2, 3, 0]))
        .digest("hex");

      publishThreadWork(harness.db, thread.id, {
        pluginId: "composer-predictions",
        contribution: {
          kind: "assessment",
          assessment: {
            basis,
            contractVersion: 1,
            availability: "available",
            reason: "The local patch passed lint.",
            sourceSeq: 3,
            text: null,
            noSuggestionReason: null,
            waitingOn: null,
            ask: null,
            recap: null,
            archiveReady: true,
          },
        },
      });

      const work = await read(harness, thread.id);
      expect(work.assessment).toMatchObject({
        availability: "stale",
        sourceSeq: 3,
      });
      expect(work.archive.recommended).toBe(false);
    });
  });

  it("reads work, list, detail and notification snapshots without assembling the plugin catalogue", async () => {
    await withTestHarness(async (harness) => {
      const { thread } = seedThreadFixture(harness);
      expect(
        (await publish(harness, thread.id, "release:1", activeSignals)).status,
      ).toBe(200);

      const catalogue = vi
        .spyOn(harness.pluginService, "list")
        .mockImplementation(() => {
          throw new Error("The full plugin catalogue is unavailable.");
        });

      try {
        const work = await read(harness, thread.id);
        expect(work.activity.map((activity) => activity.id)).toEqual([
          "release-1",
        ]);

        const listed = await harness.app.request(
          `/api/v1/threads?threadIds=${thread.id}`,
        );

        expect(listed.status).toBe(200);
        expect(await listed.json()).toEqual([
          expect.objectContaining({ id: thread.id, work }),
        ]);

        const detail = await harness.app.request(
          `/api/v1/threads/${thread.id}`,
        );

        expect(detail.status).toBe(200);
        expect(await detail.json()).toMatchObject({ id: thread.id, work });

        const notifications: ThreadWorkSummary[] = [];

        const unsubscribe = harness.hub.onChangedMessage((message) => {
          if (message.entity !== "thread" || message.id !== thread.id) return;
          const snapshot = message.metadata?.listEntry?.work;

          if (snapshot !== null && snapshot !== undefined)
            notifications.push(snapshot);
        });

        try {
          harness.hub.notifyThread(
            thread.id,
            ["status-changed"],
            OWNER_AUDIENCE,
          );
          expect(notifications).toHaveLength(1);
          expect(notifications[0]).toEqual(await read(harness, thread.id));
        } finally {
          unsubscribe();
        }

        expect(catalogue).not.toHaveBeenCalled();
      } finally {
        catalogue.mockRestore();
      }
    });
  });

  it("retains required and optional input alongside the same producer snapshot in list and detail", async () => {
    await withTestHarness(async (harness) => {
      const { thread } = seedThreadFixture(harness);
      expect(
        (await publish(harness, thread.id, "release:1", activeSignals)).status,
      ).toBe(200);

      const opened = await harness.app.request(
        `/api/v1/threads/${thread.id}/attention`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            action: "open",
            questions: [
              { prompt: "Choose the scope.", mode: "required" },
              { prompt: "Any preferences?", mode: "optional" },
            ],
          }),
        },
      );

      expect(opened.status).toBe(200);
      const work = await read(harness, thread.id);
      expect(work.primary.label).toBe("blocked");
      expect(work.requiredInput[0]?.textOnly).toBe(true);

      const inbox = inboxSnapshotSchema.parse(
        await (await harness.app.request("/api/v1/inbox")).json(),
      );

      expect(inbox.counts.needsYou).toBe(0);
      expect(
        inbox.inbox.find((item) => item.threadId === thread.id)?.card,
      ).toMatchObject({ kind: "question", textOnly: true });
      expect(work.activity).toHaveLength(1);
      expect(work.requiredInput).toHaveLength(1);
      expect(work.optionalInput).toHaveLength(1);
      expect(work.nextActors.map((actor) => actor.kind)).toEqual([
        "user",
        "agent",
      ]);

      const listed = await harness.app.request(
        `/api/v1/threads?threadIds=${thread.id}`,
      );

      const entries = await listed.json();
      const detail = await harness.app.request(`/api/v1/threads/${thread.id}`);
      expect(entries[0].work).toEqual(work);
      expect((await detail.json()).work).toEqual(work);
    });
  });

  it("rejects an assessment of an older conversation and rechecks the basis for ready-only archive", async () => {
    await withTestHarness(async (harness) => {
      const { thread } = seedThreadFixture(harness);
      const basis = await seedAssessedTurn(harness, thread.id);

      const assessment = {
        kind: "assessment" as const,
        assessment: {
          basis,
          contractVersion: 1 as const,
          availability: "available" as const,
          reason: "The requested change is complete.",
          sourceSeq: 3,
          text: null,
          noSuggestionReason: "No reply is needed.",
          waitingOn: null,
          ask: null,
          recap: null,
          objective: {
            goal: "Implement the requested fix",
            status: "fulfilled" as const,
            commitments: seedArchiveTasks(1),
          },
          archiveReady: true,
        },
      };

      expect(
        (await publish(harness, thread.id, "composer-predictions", assessment))
          .status,
      ).toBe(200);
      expect((await read(harness, thread.id)).archive.recommended).toBe(true);

      seedConversationEvent(harness, thread.id, 4, "client/turn/requested");
      expect(
        (await publish(harness, thread.id, "composer-predictions", assessment))
          .status,
      ).toBe(409);

      const stale = await harness.app.request(
        `/api/v1/threads/${thread.id}/archive-ready`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ basis }),
        },
      );

      expect(stale.status).toBe(409);
      const moved = await read(harness, thread.id);
      expect(moved.assessment.availability).toBe("stale");
      expect(moved.archive.recommended).toBe(false);
      expect(
        (
          await publish(harness, thread.id, "composer-predictions", {
            ...assessment,
            assessment: { ...assessment.assessment, basis: moved.basis },
          })
        ).status,
      ).toBe(200);

      expect((await read(harness, thread.id)).archive.recommended).toBe(false);

      const settled = await seedAssessedTurn(harness, thread.id, {
        requestSeq: 5,
        earlier: [1, 4],
        completedSeq: 7,
      });

      const archived = await harness.app.request(
        `/api/v1/threads/${thread.id}/archive-ready`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ basis: settled }),
        },
      );

      expect(archived.status).toBe(200);
      expect((await archived.json()).archivedThreadIds).toEqual([thread.id]);
    });
  });

  it.each([false, true])(
    "archives all descendants of a ready nested chat (already archived child: %s)",
    async (archivedChild) => {
      await withTestHarness(async (harness) => {
        const { project, thread: root } = seedThreadFixture(harness);

        const childOf = (parentThreadId: string) =>
          seedThread(harness.deps, { projectId: project.id, parentThreadId });

        const parent = childOf(root.id);
        const sibling = childOf(root.id);
        const child = childOf(parent.id);
        const grandchild = childOf(child.id);

        if (archivedChild) archiveThread(harness.db, harness.hub, child.id);

        const basis = await seedAssessedTurn(harness, parent.id);

        const archive = () =>
          harness.app.request(`/api/v1/threads/${parent.id}/archive-ready`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ basis }),
          });

        if (archivedChild) {
          harness.db
            .update(threads)
            .set({ status: "active" })
            .where(eq(threads.id, grandchild.id))
            .run();
        }

        const response = await archive();

        expect(response.status).toBe(200);

        const newlyArchived = archivedChild
          ? [parent.id, grandchild.id]
          : [parent.id, child.id, grandchild.id];

        expect((await response.json()).archivedThreadIds.sort()).toEqual(
          newlyArchived.sort(),
        );

        for (const thread of [parent, child, grandchild])
          expect(getThread(harness.db, thread.id)?.archivedAt).toEqual(
            expect.any(Number),
          );

        for (const thread of [root, sibling])
          expect(getThread(harness.db, thread.id)?.archivedAt).toBeNull();
      });
    },
  );

  it("keeps a formed verdict when only non-conversation evidence changes", async () => {
    await withTestHarness(async (harness) => {
      const { thread } = seedThreadFixture(harness);
      const basis = await seedAssessedTurn(harness, thread.id);
      expect((await read(harness, thread.id)).archive.recommended).toBe(true);

      seedConversationEvent(
        harness,
        thread.id,
        4,
        "thread/contextWindowUsage/updated",
      );
      seedConversationEvent(
        harness,
        thread.id,
        5,
        "provider/rateLimits/updated",
      );
      seedConversationEvent(harness, thread.id, 6, "system/git-activity");
      harness.hub.notifyThread(thread.id, ["status-changed"], OWNER_AUDIENCE);

      const settled = await read(harness, thread.id);
      expect(settled.basis).toBe(basis);
      expect(settled.assessment.availability).toBe("available");
      expect(settled.archive.recommended).toBe(true);
      expect(settled.primary.label).toBe("ready-to-archive");
    });
  });

  it("keeps a chat with a live Inbox wait out of Ready to archive until the wait ends", async () => {
    await withTestHarness(async (harness) => {
      const { thread } = seedThreadFixture(harness);
      const basis = await seedAssessedTurn(harness, thread.id);
      const agent = { [INBOX_CALLER_THREAD_HEADER]: thread.id };

      const registered = await harness.app.request(
        `/api/v1/threads/${thread.id}/waits`,
        {
          method: "POST",
          headers: { "content-type": "application/json", ...agent },
          body: JSON.stringify({
            key: "deploy",
            for: "the deploy",
            check: { what: "The deploy finished", at: Date.now() + 60_000 },
          }),
        },
      );

      expect(registered.status).toBe(200);
      const { wait } = (await registered.json()) as { wait: { id: string } };

      const waiting = await read(harness, thread.id);
      expect(waiting.basis).toBe(basis);
      expect(waiting.primary.label).toBe("waiting");
      expect(waiting.archive.recommended).toBe(false);
      expect(waiting.waits).toEqual([
        {
          id: wait.id,
          reason: "Waiting for: the deploy",
          actor: { kind: "external", id: null, label: "The deploy finished" },
        },
      ]);

      const cancelled = await harness.app.request(
        `/api/v1/threads/${thread.id}/waits/${wait.id}/cancel`,
        { method: "POST", headers: agent },
      );

      expect(cancelled.status).toBe(200);
      const restored = await read(harness, thread.id);
      expect(restored.archive.recommended).toBe(false);
    });
  });

  it("invalidates an old verdict even after a job is no longer active", async () => {
    await withTestHarness(async (harness) => {
      const { thread } = seedThreadFixture(harness);
      const basis = await seedAssessedTurn(harness, thread.id);

      expect(
        (await publish(harness, thread.id, "release:1", activeSignals)).status,
      ).toBe(200);
      const owned = await read(harness, thread.id);
      expect(owned.primary.label).toBe("working");
      expect(owned.archive.recommended).toBe(false);

      const refused = await harness.app.request(
        `/api/v1/threads/${thread.id}/archive-ready`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ basis }),
        },
      );

      expect(refused.status).toBe(409);

      expect(
        (
          await publish(harness, thread.id, "release:1", {
            kind: "signals",
            signals: { ...activeSignals.signals, activity: [] },
          })
        ).status,
      ).toBe(200);
      const cleared = await read(harness, thread.id);
      expect(cleared.basis).toBe(basis);
      expect(cleared.archive.recommended).toBe(false);
    });
  });

  it("makes a formed verdict stale after a history rewrite such as a context clear", async () => {
    await withTestHarness(async (harness) => {
      const { thread } = seedThreadFixture(harness);
      const basis = await seedAssessedTurn(harness, thread.id);

      harness.hub.notifyThread(
        thread.id,
        ["history-rewritten"],
        OWNER_AUDIENCE,
      );

      const moved = await read(harness, thread.id);
      expect(moved.basis).not.toBe(basis);
      expect(moved.assessment.availability).toBe("stale");
      expect(moved.archive.recommended).toBe(false);
    });
  });

  it.each([
    ["new input", "client/turn/requested"],
    ["a provider-started turn", "turn/started"],
    ["a later completed turn", "turn/completed"],
  ] as const)("makes a formed verdict stale after %s", async (_label, type) => {
    await withTestHarness(async (harness) => {
      const { thread } = seedThreadFixture(harness);
      const basis = await seedAssessedTurn(harness, thread.id);

      seedConversationEvent(harness, thread.id, 4, type);

      const moved = await read(harness, thread.id);
      expect(moved.basis).not.toBe(basis);
      expect(moved.assessment.availability).toBe("stale");
      expect(moved.archive.recommended).toBe(false);
    });
  });

  it("expires an unverified producer without hiding its durable terminal failure", async () => {
    await withTestHarness(async (harness) => {
      const { thread } = seedThreadFixture(harness);
      expect(
        (
          await publish(harness, thread.id, "release:expired", {
            kind: "signals",
            signals: { ...activeSignals.signals, validUntil: Date.now() - 1 },
          })
        ).status,
      ).toBe(200);
      const expired = await read(harness, thread.id);
      expect(expired.primary.label).toBe("open");
      expect(expired.activity).toHaveLength(0);
      expect(expired.archive.eligible).toBe(false);
      expect(
        (
          await publish(harness, thread.id, "release:expired", {
            kind: "signals",
            signals: {
              ...activeSignals.signals,
              validUntil: null,
              activity: [],
              failures: [
                {
                  code: "release-failed",
                  text: "The release job failed before verification.",
                  sourceId: "release:expired",
                },
              ],
            },
          })
        ).status,
      ).toBe(200);
      const failed = await read(harness, thread.id);
      expect(failed.primary.label).toBe("failed");
      expect(failed.failures[0]?.code).toBe("release-failed");
      expect(failed.archive.recommended).toBe(false);
    });
  });

  it("keeps read state and Shelf placement independent of a recorded failure", async () => {
    await withTestHarness(async (harness) => {
      const { thread } = seedThreadFixture(harness);
      await publish(harness, thread.id, "release:failed", {
        kind: "signals",
        signals: {
          ...activeSignals.signals,
          validUntil: null,
          activity: [],
          failures: [
            {
              code: "release-failed",
              text: "The release job failed before verification.",
              sourceId: "release:failed",
            },
          ],
        },
      });
      const failed = await read(harness, thread.id);

      for (const action of ["read", "unread", "shelve"]) {
        expect(
          (
            await harness.app.request(
              `/api/v1/threads/${thread.id}/${action}`,
              { method: "POST" },
            )
          ).status,
        ).toBe(200);
        expect(await read(harness, thread.id)).toEqual(failed);
      }
    });
  });

  it("clears only the reporting producer and invalidates old completion after its start and finish", async () => {
    await withTestHarness(async (harness) => {
      const { thread } = seedThreadFixture(harness);
      await publish(harness, thread.id, "release:first", activeSignals);
      await publish(harness, thread.id, "release:second", {
        kind: "signals",
        signals: {
          ...activeSignals.signals,
          activity: activeSignals.signals.activity.map((activity) => ({
            ...activity,
            id: "release-2",
          })),
        },
      });
      expect((await read(harness, thread.id)).activity).toHaveLength(2);
      await publish(harness, thread.id, "release:first", {
        kind: "signals",
        signals: { ...activeSignals.signals, activity: [] },
      });
      const remaining = await read(harness, thread.id);
      expect(remaining.primary.label).toBe("working");
      expect(remaining.activity.map((activity) => activity.id)).toEqual([
        "release-2",
      ]);
    });
  });

  it.each(["thread-busy", "stopping", "turn-starting"] as const)(
    "shows a message held by %s behind a failed run as Failed rather than Working",
    async (kind) => {
      await withTestHarness(async (harness) => {
        const { thread } = seedThreadFixture(harness, {
          thread: { status: "error" },
        });

        seedQueuedMessage(harness.deps, {
          threadId: thread.id,
          content: textInput("Continue with the next step"),
          waitingOn: { kind },
        });
        const held = await read(harness, thread.id);
        expect(held.primary.label).toBe("failed");
        expect(held.primary.reason.code).toBe("run-failed");
        expect(held.activity).toHaveLength(0);
        expect(held.nextActors.map((actor) => actor.label)).not.toContain(
          "Agent queue",
        );
      });
    },
  );

  it("keeps a due retry on a failed run as queued work", async () => {
    await withTestHarness(async (harness) => {
      const { thread } = seedThreadFixture(harness, {
        thread: { status: "error" },
      });

      seedQueuedMessage(harness.deps, {
        threadId: thread.id,
        content: textInput("Retry"),
        sendAt: Date.now() - 1_000,
        waitingOn: { kind: "time" },
      });
      const due = await read(harness, thread.id);
      expect(due.primary.label).toBe("working");
      expect(due.activity.map((activity) => activity.kind)).toEqual(["queue"]);
    });
  });

  it.each(["held", "deciding", "actionable"] as const)(
    "counts a failed run with a %s failure as Failed only when actionable",
    async (state) => {
      await withTestHarness(async (harness) => {
        const { thread } = seedThreadFixture(harness, {
          thread: { status: "error" },
        });

        const now = Date.now();

        harness.db
          .insert(threadFailures)
          .values({
            id: "failure-1",
            threadId: thread.id,
            state,
            reason: "The turn failed.",
            createdAt: now,
            updatedAt: now,
          })
          .run();
        const work = await read(harness, thread.id);

        if (state === "actionable") {
          expect(work.primary.label).toBe("failed");
          expect(work.primary.reason.code).toBe("run-failed");
        } else {
          expect(work.primary.label).toBe("waiting");
          expect(work.failures).toHaveLength(0);
          expect(work.nextActors.map((actor) => actor.label)).toContain(
            "Automatic retry",
          );
        }
      });
    },
  );

  it("shows a future scheduled dispatch as Waiting rather than advancing work", async () => {
    await withTestHarness(async (harness) => {
      const { thread } = seedThreadFixture(harness);
      seedQueuedMessage(harness.deps, {
        threadId: thread.id,
        content: textInput("Resume later"),
        sendAt: Date.now() + 600_000,
        waitingOn: { kind: "time" },
      });
      const waiting = await read(harness, thread.id);
      expect(waiting.primary.label).toBe("waiting");
      expect(waiting.activity).toHaveLength(0);
      expect(waiting.nextActors[0]?.label).toBe("Scheduled dispatch");
    });
  });
});

describe("work of chats a chat launched or parents", () => {
  it("parents a CLI launch to the caller and leaves a person's launch independent", async () => {
    await withTestHarness(async (harness) => {
      const {
        project,
        environment,
        thread: launcher,
      } = seedThreadFixture(harness);

      const create = (headers: Record<string, string>) =>
        harness.app.request("/api/v1/threads", {
          method: "POST",
          headers: { "content-type": "application/json", ...headers },
          body: JSON.stringify({
            origin: "cli",
            projectId: project.id,
            providerId: "codex",
            model: "gpt-5",
            visibility: "visible",
            input: textInput("Execute the plan"),
            environment: { type: "reuse", environmentId: environment.id },
          }),
        });

      const child = await create({ [INBOX_CALLER_THREAD_HEADER]: launcher.id });
      expect(child.status).toBe(201);
      const created = threadSchema.parse(await child.json());
      expect(created.parentThreadId).toBe(launcher.id);
      expect(getThread(harness.db, created.id)).toMatchObject({
        launchedByThreadId: launcher.id,
        parentThreadId: launcher.id,
        sourceThreadId: null,
      });

      const missing = await create({
        [INBOX_CALLER_THREAD_HEADER]: "thr_unknown000",
      });

      expect(missing.status).toBe(400);
      expect(await missing.json()).toMatchObject({
        code: "parent_thread_invalid",
      });

      const standalone = await create({});

      expect(standalone.status).toBe(201);
      expect(
        threadSchema.parse(await standalone.json()).parentThreadId,
      ).toBeNull();
      expect(harness.db.select().from(threads).all()).toHaveLength(3);
    });
  });

  it("permits only the caller's own handoff and blocks unrelated parents and idle roots", async () => {
    await withTestHarness(async (harness) => {
      const {
        project,
        environment,
        thread: launcher,
      } = seedThreadFixture(harness);

      const other = seedThread(harness.deps, { projectId: project.id });

      const create = (args: Record<string, unknown>) =>
        harness.app.request("/api/v1/threads", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            [INBOX_CALLER_THREAD_HEADER]: launcher.id,
          },
          body: JSON.stringify({
            origin: "sdk",
            projectId: project.id,
            providerId: "codex",
            model: "gpt-5",
            input: textInput("Continue this task"),
            environment: { type: "reuse", environmentId: environment.id },
            ...args,
          }),
        });

      for (const invalid of [
        { parentThreadId: other.id, visibility: "hidden" },
        {
          originKind: "handoff",
          sourceThreadId: other.id,
          parentThreadId: launcher.id,
        },
        { originKind: "handoff", parentThreadId: other.id },
        { idle: true, input: [] },
      ]) {
        const response = await create(invalid);
        expect(response.status).toBe(403);
        expect(await response.json()).toMatchObject({ code: "forbidden" });
      }

      expect(harness.db.select().from(threads).all()).toHaveLength(2);
      expect(getThread(harness.db, other.id)?.parentThreadId).toBeNull();

      const handoff = await create({
        originKind: "handoff",
        sourceThreadId: launcher.id,
      });

      expect(handoff.status).toBe(201);

      const successor = threadSchema.parse(await handoff.json());

      expect(successor).toMatchObject({
        parentThreadId: null,
        sourceThreadId: launcher.id,
        originKind: "handoff",
      });
      expect(getThread(harness.db, launcher.id)?.parentThreadId).toBe(
        successor.id,
      );
    });
  });

  it("reserves detaching and moving a child for a human", async () => {
    await withTestHarness(async (harness) => {
      const { project, thread: launcher } = seedThreadFixture(harness);
      const other = seedThread(harness.deps, { projectId: project.id });

      const child = seedThread(harness.deps, {
        projectId: project.id,
        parentThreadId: launcher.id,
        launchedByThreadId: launcher.id,
      });

      const changeParent = (parentThreadId: string | null, caller?: string) =>
        harness.app.request(`/api/v1/threads/${child.id}`, {
          method: "PATCH",
          headers: {
            "content-type": "application/json",
            ...(caller && { [INBOX_CALLER_THREAD_HEADER]: caller }),
          },
          body: JSON.stringify({ parentThreadId }),
        });

      expect((await changeParent(null, launcher.id)).status).toBe(403);
      expect((await changeParent(other.id, child.id)).status).toBe(403);
      expect(getThread(harness.db, child.id)?.parentThreadId).toBe(launcher.id);
      expect((await changeParent(other.id)).status).toBe(200);
      expect(getThread(harness.db, child.id)?.parentThreadId).toBe(other.id);
      expect((await changeParent(null)).status).toBe(200);
      expect(getThread(harness.db, child.id)?.parentThreadId).toBeNull();
    });
  });

  it("keeps a launcher ready to archive even while a chat it launched still works", async () => {
    await withTestHarness(async (harness) => {
      const {
        project,
        environment,
        thread: launcher,
      } = seedThreadFixture(harness);

      await seedAssessedTurn(harness, launcher.id);
      expect((await read(harness, launcher.id)).primary.label).toBe(
        "ready-to-archive",
      );

      const launched = seedThread(harness.deps, {
        projectId: project.id,
        environmentId: environment.id,
        title: "Execute the plan",
        launchedByThreadId: launcher.id,
      });

      expect(
        (await publish(harness, launched.id, "release:1", activeSignals))
          .status,
      ).toBe(200);

      const launcherWork = await read(harness, launcher.id);
      expect(launcherWork.primary.label).toBe("ready-to-archive");
      expect(launcherWork.archive).toMatchObject({
        eligible: true,
        recommended: true,
      });
      expect(launcherWork.activity).toEqual([]);
      expect((await read(harness, launched.id)).primary.label).toBe("working");
    });
  });

  it("ignores both failed visible children and failed hidden workers on the parent", async () => {
    await withTestHarness(async (harness) => {
      const {
        project,
        environment,
        thread: parent,
      } = seedThreadFixture(harness);

      await seedAssessedTurn(harness, parent.id);

      seedThread(harness.deps, {
        projectId: project.id,
        environmentId: environment.id,
        status: "error",
        visibility: "hidden",
        lifecycleOwnerThreadId: parent.id,
        title: "Hidden worker",
      });

      const child = seedThread(harness.deps, {
        projectId: project.id,
        environmentId: environment.id,
        status: "error",
        parentThreadId: parent.id,
        title: "Child chat",
      });

      const parentWork = await read(harness, parent.id);
      expect(parentWork.primary.label).toBe("ready-to-archive");
      expect(parentWork.waits).toEqual([]);
      expect(parentWork.failures).toEqual([]);
      expect("experimental_ownState" in parentWork).toBe(false);
      expect((await read(harness, child.id)).primary.label).toBe("failed");
    });
  });

  it("keeps grandchild work local and only notifies the changed thread", async () => {
    await withTestHarness(async (harness) => {
      const { project, environment, thread: root } = seedThreadFixture(harness);
      await seedAssessedTurn(harness, root.id);

      const middle = seedThread(harness.deps, {
        projectId: project.id,
        environmentId: environment.id,
        title: "Middle",
        launchedByThreadId: root.id,
      });

      const leaf = seedThread(harness.deps, {
        projectId: project.id,
        environmentId: environment.id,
        title: "Leaf",
        launchedByThreadId: middle.id,
      });

      const notified = new Set<string>();

      const unsubscribe = harness.hub.onChangedMessage((message) => {
        if (
          message.entity === "thread" &&
          message.changes.includes("work-changed")
        )
          notified.add(message.id);
      });

      try {
        expect(
          (await publish(harness, leaf.id, "release:1", activeSignals)).status,
        ).toBe(200);
      } finally {
        unsubscribe();
      }

      expect([...notified]).toEqual([leaf.id]);

      const rootWork = await read(harness, root.id);
      expect(rootWork.primary.label).toBe("ready-to-archive");
      expect(rootWork.activity).toEqual([]);
      expect((await read(harness, middle.id)).primary.label).toBe("open");
      expect((await read(harness, leaf.id)).primary.label).toBe("working");
    });
  });

  it("keeps work strictly local even across a launch cycle", async () => {
    await withTestHarness(async (harness) => {
      const {
        project,
        environment,
        thread: first,
      } = seedThreadFixture(harness);

      const second = seedThread(harness.deps, {
        projectId: project.id,
        environmentId: environment.id,
        title: "Second",
        launchedByThreadId: first.id,
      });

      harness.db
        .update(threads)
        .set({ launchedByThreadId: second.id })
        .where(eq(threads.id, first.id))
        .run();

      expect(
        (await publish(harness, second.id, "release:1", activeSignals)).status,
      ).toBe(200);
      expect((await read(harness, first.id)).primary.label).toBe("open");
      expect((await read(harness, second.id)).primary.label).toBe("working");
    });
  });

  it("does not roll a blocked visible child onto its parent", async () => {
    await withTestHarness(async (harness) => {
      const {
        project,
        environment,
        thread: parent,
      } = seedThreadFixture(harness);

      await seedAssessedTurn(harness, parent.id);

      const child = seedThread(harness.deps, {
        projectId: project.id,
        environmentId: environment.id,
        parentThreadId: parent.id,
        status: "active",
        title: "Blocked child",
      });

      createPendingInteraction(harness.db, {
        threadId: child.id,
        turnId: "turn-child-permission",
        providerId: "codex",
        providerThreadId: "provider-child-permission",
        providerRequestId: "request-child-permission",
        payload: JSON.stringify(
          createCommandApprovalPayload({
            itemId: "child-permission-command",
          }),
        ),
      });

      const parentWork = await read(harness, parent.id);
      expect(parentWork.primary.label).toBe("ready-to-archive");
      expect(parentWork.waits).toEqual([]);
      expect(parentWork.archive.eligible).toBe(true);
      expect((await read(harness, child.id)).primary.label).toBe("needs-you");
    });
  });

  it("shows a delegated wait in the inbox without creating a parent wait", async () => {
    await withTestHarness(async (harness) => {
      const {
        project,
        environment,
        thread: parent,
      } = seedThreadFixture(harness);

      await seedAssessedTurn(harness, parent.id);

      const child = seedThread(harness.deps, {
        projectId: project.id,
        environmentId: environment.id,
        parentThreadId: parent.id,
        title: "External child",
      });

      const basis = await seedAssessedTurn(harness, child.id, {
        requestSeq: 1,
        completedSeq: 3,
      });

      expect(
        (
          await publish(harness, child.id, "composer-predictions", {
            kind: "assessment",
            assessment: {
              basis,
              contractVersion: 1,
              availability: "available",
              reason: "Waiting on an unscheduled manual deploy.",
              sourceSeq: 3,
              text: null,
              noSuggestionReason: "Waiting on manual deploy.",
              waitingOn: "manual deploy confirmation",
              ask: null,
              recap: null,
              archiveReady: false,
            },
          })
        ).status,
      ).toBe(200);

      expect((await read(harness, child.id)).primary.label).toBe("external");
      const parentWork = await read(harness, parent.id);
      expect(parentWork.waits).toEqual([]);
      expect(parentWork.primary.label).not.toBe("waiting");

      const snapshot = inboxSnapshotSchema.parse(
        await (await harness.app.request("/api/v1/inbox")).json(),
      );

      expect(
        snapshot.waiting.find((entry) => entry.threadId === parent.id),
      ).toMatchObject({
        archiveReady: false,
        waiting: {
          reason: "External child is waiting",
          waitId: null,
          guaranteed: false,
        },
      });
    });
  });

  it("treats an orphaned held failure whose retry message is gone or failed as failed", async () => {
    await withTestHarness(async (harness) => {
      const now = Date.now();

      const { thread: deletedRetryThread } = seedThreadFixture(harness, {
        thread: { status: "error" },
      });

      harness.db
        .insert(threadFailures)
        .values({
          id: "failure-missing-retry",
          threadId: deletedRetryThread.id,
          state: "held",
          reason: "Provider overloaded",
          retryQueuedMessageId: "qmsg_missing_retry",
          decisionDeadline: null,
          createdAt: now,
          updatedAt: now,
        })
        .run();

      const missingWork = await read(harness, deletedRetryThread.id);
      expect(missingWork.primary.label).toBe("failed");
      expect(missingWork.primary.reason.code).toBe("run-failed");
      expect(missingWork.waits).toEqual([]);

      const { thread: failedRetryThread } = seedThreadFixture(harness, {
        thread: { status: "error" },
      });

      const retryRow = createQueuedThreadMessage(harness.db, harness.hub, {
        threadId: failedRetryThread.id,
        content: textInput("Retry after transient error"),
        model: "gpt-5",
        reasoningLevel: "medium",
        permissionMode: "full",
        serviceTier: "default",
        waitingOn: { kind: "time" },
        sendAt: now + 60_000,
        payload: {
          kind: "retry",
          retryOfTurnRequestId: "creq_23456789cd",
          attempt: 2,
          reason: "Transient",
        },
        systemNotice: null,
      });

      harness.db
        .update(queuedThreadMessages)
        .set({ failureReason: "Delivery failed permanently" })
        .where(eq(queuedThreadMessages.id, retryRow.id))
        .run();

      harness.db
        .insert(threadFailures)
        .values({
          id: "failure-failed-retry",
          threadId: failedRetryThread.id,
          state: "held",
          reason: "Provider overloaded",
          retryQueuedMessageId: retryRow.id,
          decisionDeadline: null,
          createdAt: now,
          updatedAt: now,
        })
        .run();

      const failedRetryWork = await read(harness, failedRetryThread.id);
      expect(failedRetryWork.primary.label).toBe("failed");
      expect(failedRetryWork.waits).toEqual([]);
    });
  });

  it("ignores reparented failed children and timed children across handoff continuations", async () => {
    await withTestHarness(async (harness) => {
      const {
        project,
        environment,
        thread: first,
      } = seedThreadFixture(harness, {
        thread: { status: "error", title: "Handoff v1" },
      });

      const now = Date.now();

      seedQueuedMessage(harness.deps, {
        threadId: first.id,
        content: textInput("Stale retry v1"),
        sendAt: now + 120_000,
        waitingOn: { kind: "time" },
      });

      const continuation = seedThread(harness.deps, {
        projectId: project.id,
        environmentId: environment.id,
        originKind: "handoff",
        sourceThreadId: first.id,
        status: "idle",
        title: "Handoff v2",
      });

      harness.db
        .update(threads)
        .set({ parentThreadId: continuation.id })
        .where(eq(threads.id, first.id))
        .run();

      await seedAssessedTurn(harness, continuation.id);

      const timedChild = seedThread(harness.deps, {
        projectId: project.id,
        environmentId: environment.id,
        parentThreadId: continuation.id,
        title: "Timed child",
      });

      insertWait(harness.db, {
        threadId: timedChild.id,
        key: "child-timer",
        generation: 1,
        kind: "date",
        status: "live",
        readiness: "all",
        createdBy: "agent",
        automationId: null,
        ownerAccepted: true,
        forText: "Deployment window",
        resumeText: null,
        marker: "marker-child-timer",
        deadline: now + 600_000,
        chainStartAt: now,
        nextCheckAt: null,
        checkIntervalMs: null,
        reminderAt: null,
        questionId: null,
        questionRevision: null,
        coversReceiptIds: [],
        proposalKind: null,
        afterWaitId: null,
        now,
      });

      const failedChild = seedThread(harness.deps, {
        projectId: project.id,
        environmentId: environment.id,
        parentThreadId: continuation.id,
        launchedByThreadId: first.id,
        status: "error",
        title: "Campaign A independent verification on 3090",
      });

      const work = await read(harness, continuation.id);
      expect(work.primary.label).toBe("ready-to-archive");
      expect(work.waits).toEqual([]);
      expect(work.failures).toEqual([]);
      expect(work.archive).toMatchObject({
        eligible: true,
        recommended: true,
      });
      expect((await read(harness, timedChild.id)).primary.label).toBe(
        "waiting",
      );
      expect((await read(harness, failedChild.id)).primary.label).toBe(
        "failed",
      );
    });
  });

  it("does not roll a superseded handoff predecessor failure into its launcher chat", async () => {
    await withTestHarness(async (harness) => {
      const {
        project,
        environment,
        thread: launcher,
      } = seedThreadFixture(harness, {
        thread: { status: "idle", title: "Launcher" },
      });

      const failedChild = seedThread(harness.deps, {
        projectId: project.id,
        environmentId: environment.id,
        launchedByThreadId: launcher.id,
        status: "error",
        title: "Superseded launched child",
      });

      const continuation = seedThread(harness.deps, {
        projectId: project.id,
        environmentId: environment.id,
        originKind: "handoff",
        sourceThreadId: failedChild.id,
        status: "idle",
        title: "Clean handoff",
      });

      harness.db
        .update(threads)
        .set({ parentThreadId: continuation.id })
        .where(eq(threads.id, failedChild.id))
        .run();

      await seedAssessedTurn(harness, launcher.id);

      const launcherWork = await read(harness, launcher.id);
      expect(launcherWork.primary.label).toBe("ready-to-archive");
      expect(launcherWork.failures).toEqual([]);
    });
  });

  it("keeps child failures off the parent and surfaces plugin notices without handledChildThreadIds", async () => {
    await withTestHarness(async (harness) => {
      const {
        project,
        environment,
        thread: parent,
      } = seedThreadFixture(harness, {
        thread: { status: "idle", title: "Omnyo Sentry Auto-Solve" },
      });

      const failedChild = seedThread(harness.deps, {
        projectId: project.id,
        environmentId: environment.id,
        parentThreadId: parent.id,
        status: "error",
        title: "OMNYO-N · Replicate bug",
      });

      seedStoredEvent(harness.deps, {
        threadId: failedChild.id,
        providerThreadId: "provider-child",
        sequence: 1,
        type: "provider/error",
        scope: turnScope("turn-1"),
        data: {
          message: "Provider error",
          detail: "Hardware key required for Daybreak Blue.",
          willRetry: false,
        },
      });

      const childWork = await read(harness, failedChild.id);
      expect(childWork.primary.label).toBe("failed");
      expect(childWork.primary.reason.text).toBe(
        "Hardware key required for Daybreak Blue.",
      );
      expect(childWork.nextActors).toEqual([
        { kind: "user", id: null, label: "You" },
      ]);

      expect((await read(harness, parent.id)).primary.label).toBe("open");
      expect((await read(harness, parent.id)).failures).toEqual([]);

      const contribution = {
        kind: "signals" as const,
        signals: {
          complete: true,
          validUntil: Date.now() + 600_000,
          activity: [],
          waits: [
            {
              id: "ent_watch",
              reason: "Watch Sentry",
              actor: {
                kind: "external" as const,
                id: "ins_1",
                label: "Omnyo Sentry Auto-Solve",
              },
            },
          ],
          failures: [],
          postponement: null,
          notices: [
            {
              id: "sm-skip:inv_1",
              severity: "warning" as const,
              code: "step-skipped",
              title: "OMNYO-N · Replicate bug skipped",
              text: "Hardware key required for Daybreak Blue.",
              sourceId: failedChild.id,
              next: "Re-authenticate Codex with your hardware key, then retry or dismiss.",
              action: {
                pluginId: "state-machines",
                kind: "dismiss-skipped",
                refId: "ins_1:inv_1",
              },
            },
          ],
        },
      };

      const published = await publish(
        harness,
        parent.id,
        "release:state-machines",
        contribution,
      );

      expect(published.status).toBe(200);

      const parentWork = await read(harness, parent.id);
      expect(parentWork.primary.label).toBe("waiting");
      expect(parentWork.primary.reason.text).toBe("Watch Sentry");
      expect(parentWork.failures).toEqual([]);
      expect(parentWork.notices).toEqual([
        expect.objectContaining({
          id: "sm-skip:inv_1",
          code: "step-skipped",
          sourceId: failedChild.id,
          text: "Hardware key required for Daybreak Blue.",
        }),
      ]);
    });
  });

  it("populates real interaction labels in requiredInput for pending plugin elicitations, approvals, and questions", async () => {
    await withTestHarness(async (harness) => {
      const { thread } = seedThreadFixture(harness, {
        thread: { status: "active" },
      });

      createPendingInteraction(harness.db, {
        threadId: thread.id,
        turnId: "turn-1",
        providerId: "codex",
        providerThreadId: "provider-1",
        providerRequestId: "req-mcp",
        payload: JSON.stringify({
          kind: "provider-codex/mcp-elicitation",
          title: "Authenticate with GamesLike",
          data: {
            kind: "url",
            serverName: "gameslike",
            message: "Authenticate with GamesLike",
            url: "https://auth.example.com/oauth",
            elicitationId: "eli_1",
          },
        }),
      });

      createPendingInteraction(harness.db, {
        threadId: thread.id,
        turnId: "turn-1",
        providerId: "codex",
        providerThreadId: "provider-1",
        providerRequestId: "req-cmd",
        payload: JSON.stringify(
          createCommandApprovalPayload({
            itemId: "cmd-1",
            command: "pnpm test\necho done",
            cwd: "/tmp/project",
          }),
        ),
      });

      createPendingInteraction(harness.db, {
        threadId: thread.id,
        turnId: "turn-1",
        providerId: "claude-code",
        providerThreadId: "provider-2",
        providerRequestId: "req-q",
        payload: JSON.stringify({
          kind: "user_question",
          questions: [
            {
              id: "env",
              prompt: "Which environment should I use?\nExtra context",
              multiSelect: false,
              allowFreeText: true,
            },
          ],
        }),
      });

      const summary = await read(harness, thread.id);
      expect(summary.primary.label).toBe("needs-you");
      expect(summary.requiredInput).toEqual([
        expect.objectContaining({
          label: "Authenticate with GamesLike",
          kind: "permission",
        }),
        expect.objectContaining({
          label: "Approve command: pnpm test",
          kind: "permission",
        }),
        expect.objectContaining({
          label: "Which environment should I use?",
          kind: "question",
          textOnly: true,
        }),
      ]);
    });
  });

  it("stops reporting unverified-work for an active goal once the thread is archived", async () => {
    await withTestHarness(async (harness) => {
      const { thread } = seedThreadFixture(harness);
      seedStoredEvent(harness.deps, {
        threadId: thread.id,
        sequence: 1,
        type: "thread/extensionState/updated",
        scope: threadScope(),
        providerThreadId: "provider-goal-1",
        data: {
          providerThreadId: "provider-goal-1",
          kind: LEGACY_CODEX_GOAL_EXTENSION_KIND,
          payload: {
            objective: "Finish background work",
            status: "active",
            tokenBudget: null,
            tokensUsed: 100,
            timeUsedSeconds: 10,
          },
        },
      });

      const activeSummary = await read(harness, thread.id);
      expect(activeSummary.primary.reason.code).toBe("unverified-work");

      archiveThread(harness.db, harness.hub, thread.id);

      const archivedSummary = await read(harness, thread.id);
      expect(archivedSummary.primary.reason.code).not.toBe("unverified-work");
    });
  });
});
