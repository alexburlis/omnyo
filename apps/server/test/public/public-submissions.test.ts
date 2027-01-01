import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import {
  createConnection,
  isThreadQueueAutoSendPaused,
  listQueuedThreadMessages,
  createResourceGrant,
  ensureLocalOwnerTeamMember,
  getThread,
  projects,
  queuedThreadMessages,
  submissionReceipts,
  threads,
} from "@omnyo/db";
import {
  INBOX_CALLER_THREAD_HEADER,
  type ThreadMessageSource,
} from "@omnyo/domain";
import {
  submissionContractSchema,
  submissionReceiptSchema,
  threadQueuedMessageListResponseSchema,
  threadTimelineResponseSchema,
  type SubmissionReceipt,
} from "@omnyo/server-contract";
import { describe, expect, it, vi } from "vitest";
import * as queueWaits from "../../src/services/threads/queue-waits.js";
import { applyLoggedThreadLifecycleEvent } from "../../src/services/threads/lifecycle-outcome.js";
import { runQueuedMessageDispatch } from "../../src/services/threads/queued-message-dispatch.js";
import {
  listQueuedThreadCommands,
  reportQueuedCommandSuccess,
  waitForQueuedCommand,
} from "../helpers/commands.js";
import { readJson } from "../helpers/json.js";
import {
  seedEnvironment,
  seedHostSession,
  seedProjectWithSource,
  seedThread,
  seedThreadFixture,
  seedThreadRuntimeState,
  seedTurnStarted,
} from "../helpers/seed.js";
import {
  createTestAppHarness,
  createTestDb,
  withTestHarness,
  type TestAppHarness,
} from "../helpers/test-app.js";

const SUBMISSION_A = "sub_0123456789abcdef0123456789abcdef";

const SUBMISSION_B = "sub_fedcba9876543210fedcba9876543210";

interface BusyThread {
  hostId: string;
  projectId: string;
  threadId: string;
}

interface SubmitOutcome {
  code: string | null;
  receipt: SubmissionReceipt | null;
  retryable: boolean | null;
  status: number;
}

function text(value: string) {
  return [{ type: "text" as const, text: value, mentions: [] }];
}

function seedBusyThread(harness: TestAppHarness, id: string): BusyThread {
  const { host } = seedHostSession(harness.deps, { id: `host-${id}` });
  const { project } = seedProjectWithSource(harness.deps, { hostId: host.id });

  const environment = seedEnvironment(harness.deps, {
    hostId: host.id,
    projectId: project.id,
    path: `/tmp/${id}`,
  });

  const thread = seedThread(harness.deps, {
    projectId: project.id,
    environmentId: environment.id,
    status: "active",
  });

  seedThreadRuntimeState(harness.deps, {
    threadId: thread.id,
    environmentId: environment.id,
    providerThreadId: `provider-${id}`,
  });
  seedTurnStarted(harness.deps, {
    environmentId: environment.id,
    providerThreadId: `provider-${id}`,
    threadId: thread.id,
    turnId: "turn-current",
  });

  return { hostId: host.id, projectId: project.id, threadId: thread.id };
}

async function readStoreId(harness: TestAppHarness): Promise<string> {
  const response = await harness.app.request("/api/v1/submissions/contract");

  expect(response.status).toBe(200);

  return submissionContractSchema.parse(await readJson(response)).storeId;
}

async function submit(
  harness: TestAppHarness,
  body: Record<string, unknown>,
  headers: Record<string, string> = {},
): Promise<SubmitOutcome> {
  const response = await harness.app.request("/api/v1/submissions", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });

  const payload = (await readJson(response)) as {
    code?: string;
    retryable?: boolean;
  };

  return {
    code: payload.code ?? null,
    receipt:
      response.status === 200 ? submissionReceiptSchema.parse(payload) : null,
    retryable: payload.retryable ?? null,
    status: response.status,
  };
}

function messageSubmission(args: {
  attachments?: unknown[];
  input?: unknown[];
  messageSource?: ThreadMessageSource;
  storeId: string;
  submissionId: string;
  threadId: string;
  value?: string;
}): Record<string, unknown> {
  return {
    version: 1,
    submissionId: args.submissionId,
    storeId: args.storeId,
    action: {
      kind: "thread-message",
      threadId: args.threadId,
      message: {
        input: args.input ?? text(args.value ?? "Follow up"),
        messageSource: args.messageSource,
      },
    },
    attachments: args.attachments ?? [],
  };
}

function queuedCount(harness: TestAppHarness, threadId: string): number {
  return listQueuedThreadMessages(harness.db, threadId).length;
}

function receiptCount(harness: TestAppHarness): number {
  return harness.db.select().from(submissionReceipts).all().length;
}

async function uploadText(
  harness: TestAppHarness,
  projectId: string,
  content: string,
): Promise<string> {
  const form = new FormData();
  form.append("file", new File([content], "notes.txt", { type: "text/plain" }));

  const response = await harness.app.request(
    `/api/v1/projects/${projectId}/attachments`,
    { method: "POST", body: form },
  );

  expect(response.status).toBe(201);

  return ((await readJson(response)) as { path: string }).path;
}

function declared(path: string, content: string) {
  return {
    path,
    sha256: createHash("sha256").update(content).digest("hex"),
    sizeBytes: Buffer.byteLength(content),
  };
}

function fileInput(path: string, content: string) {
  return [
    ...text("See the attached notes"),
    {
      type: "localFile" as const,
      path,
      name: "notes.txt",
      sizeBytes: Buffer.byteLength(content),
      mimeType: "text/plain",
    },
  ];
}

async function reviewFixture(harness: TestAppHarness) {
  ensureLocalOwnerTeamMember(harness.db, { relayUserId: "reviewer" });

  const { threadId, hostId, projectId } = seedBusyThread(harness, "review");
  const thread = getThread(harness.db, threadId)!;

  const response = await harness.app.request(
    "/api/v1/submissions/contract?review=1",
  );

  const { storeId, reviewer } = submissionContractSchema.parse(
    await readJson(response),
  );

  expect(reviewer).toMatchObject({
    authorId: "local-owner",
    relayUserId: "reviewer",
  });

  const review = {
    ...reviewer,
    projectId,
    environmentId: thread.environmentId,
    providerId: thread.providerId,
    hostId,
    repository: "/tmp/review",
    grantIds: [] as string[],
    notes: [{ id: "note", revision: 1, anchorDigest: "1".repeat(64) }],
  };

  const request = (diffReview: typeof review) => ({
    ...messageSubmission({ threadId, storeId, submissionId: SUBMISSION_A }),
    action: {
      kind: "thread-message",
      threadId,
      diffReview,
      message: { input: text("reviewed batch") },
    },
  });

  return { threadId, projectId, request, review };
}

describe("submission receipts", () => {
  it("withholds review receipts and rejects sends when the target is no longer public", () =>
    withTestHarness(async (harness) => {
      const { projectId, threadId, request, review } =
        await reviewFixture(harness);

      const body = request(review);

      const missing = {
        ...body,
        action: { ...body.action, threadId: "thr_missing" },
      };

      expect((await submit(harness, missing)).code).toBe(
        "review_target_changed",
      );
      expect(
        (await submit(harness, { ...missing, receiptOnly: true })).code,
      ).toBe("review_target_changed");
      expect((await submit(harness, body)).status).toBe(200);

      harness.db
        .update(projects)
        .set({ deletedAt: Date.now() })
        .where(eq(projects.id, projectId))
        .run();

      for (const payload of [
        body,
        { ...body, receiptOnly: true },
        { ...body, submissionId: SUBMISSION_B },
      ]) {
        expect(await submit(harness, payload)).toMatchObject({
          code: "review_target_changed",
          status: 409,
          receipt: null,
        });
      }

      expect(queuedCount(harness, threadId)).toBe(1);
      expect(receiptCount(harness)).toBe(1);
    }));

  it("binds a diff batch to its viewer, repository, chat audience and revisions", () =>
    withTestHarness(async (harness) => {
      const { threadId, request, review } = await reviewFixture(harness);

      expect(
        (await submit(harness, { ...request(review), receiptOnly: true })).code,
      ).toBe("submission_not_received");

      for (const change of [
        { authorId: "other" },
        { membershipGeneration: 44 },
        { relayUserId: "other" },
        { environmentId: "other" },
        { hostId: "unrelated" },
        { repository: "/other" },
        { providerId: "other" },
      ]) {
        expect(
          (await submit(harness, request({ ...review, ...change }))).code,
        ).toBe("review_target_changed");
      }

      const grant = createResourceGrant(harness.db, {
        resourceKind: "thread",
        resourceId: threadId,
        subjectType: "workspace",
        subjectId: "default",
        permission: "view",
        grantedByUserId: "local-owner",
        membershipGeneration: 0,
      });

      expect((await submit(harness, request(review))).code).toBe(
        "review_audience_changed",
      );
      expect(queuedCount(harness, threadId)).toBe(0);
      const accepted = { ...review, grantIds: [grant.id] };

      const [a, b] = await Promise.all([
        submit(harness, request(accepted)),
        submit(harness, request(accepted)),
      ]);

      expect([a.status, b.status]).toEqual([200, 200]);

      const replay = await submit(harness, {
        ...request(accepted),
        receiptOnly: true,
      });

      expect(replay.receipt?.replayed).toBe(true);
      expect(replay.receipt?.queuedMessageId).toBe(a.receipt?.queuedMessageId);
      expect(
        (
          await submit(
            harness,
            request({
              ...accepted,
              notes: [
                { id: "note", revision: 2, anchorDigest: "1".repeat(64) },
              ],
            }),
          )
        ).code,
      ).toBe("submission_conflict");
      ensureLocalOwnerTeamMember(harness.db, { relayUserId: "other-owner" });
      expect(
        (await submit(harness, { ...request(accepted), receiptOnly: true }))
          .code,
      ).toBe("review_target_changed");
      expect(queuedCount(harness, threadId)).toBe(1);
      expect(receiptCount(harness)).toBe(1);
    }));
  it("accepts a thread message once and replays its receipt, also after its queue entry is consumed", () =>
    withTestHarness(async (harness) => {
      const { threadId } = seedBusyThread(harness, "submission-replay");
      const storeId = await readStoreId(harness);

      const body = messageSubmission({
        storeId,
        submissionId: SUBMISSION_A,
        threadId,
      });

      const first = await submit(harness, body);
      const second = await submit(harness, body);
      const queuedAfterReplay = queuedCount(harness, threadId);

      harness.db
        .delete(queuedThreadMessages)
        .where(eq(queuedThreadMessages.threadId, threadId))
        .run();

      const afterConsumption = await submit(harness, body);

      expect({
        afterConsumption: {
          queuedMessageId: afterConsumption.receipt?.queuedMessageId,
          replayed: afterConsumption.receipt?.replayed,
          status: afterConsumption.status,
        },
        first: { replayed: first.receipt?.replayed, status: first.status },
        queuedAfterConsumption: queuedCount(harness, threadId),
        queuedAfterReplay,
        receipts: receiptCount(harness),
        second: {
          acceptedAt: second.receipt?.acceptedAt,
          queuedMessageId: second.receipt?.queuedMessageId,
          replayed: second.receipt?.replayed,
          status: second.status,
        },
      }).toEqual({
        afterConsumption: {
          queuedMessageId: first.receipt?.queuedMessageId,
          replayed: true,
          status: 200,
        },
        first: { replayed: false, status: 200 },
        queuedAfterConsumption: 0,
        queuedAfterReplay: 1,
        receipts: 1,
        second: {
          acceptedAt: first.receipt?.acceptedAt,
          queuedMessageId: first.receipt?.queuedMessageId,
          replayed: true,
          status: 200,
        },
      });
    }));

  it("starts a fresh composer send once after Stop and keeps prior work paused", () =>
    withTestHarness(async (harness) => {
      const { threadId } = seedBusyThread(harness, "submission-after-stop");
      const storeId = await readStoreId(harness);

      const target = {
        threadId,
        storeId,
        messageSource: { kind: "user" as const },
      };

      const prior = messageSubmission({
        ...target,
        submissionId: SUBMISSION_A,
      });

      const held = await submit(harness, prior);
      expect(held.status).toBe(200);

      const stopping = harness.app.request(`/api/v1/threads/${threadId}/stop`, {
        method: "POST",
      });

      const stop = await waitForQueuedCommand(
        harness,
        ({ command }) =>
          command.type === "thread.stop" && command.threadId === threadId,
      );

      await reportQueuedCommandSuccess(harness, stop, {
        providerCheckpointId: null,
      });
      expect((await stopping).status).toBe(200);
      expect(getThread(harness.db, threadId)?.status).toBe("idle");
      expect((await submit(harness, prior)).receipt?.replayed).toBe(true);

      const script = await submit(
        harness,
        messageSubmission({
          ...target,
          submissionId: "sub_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
          messageSource: { kind: "script", label: "SDK" },
          value: "Leave this paused",
        }),
      );

      expect(script.status).toBe(200);

      const fresh = messageSubmission({
        ...target,
        submissionId: SUBMISSION_B,
        input: [{ type: "text", text: "continue", submissionId: SUBMISSION_B }],
      });

      expect((await submit(harness, fresh)).status).toBe(200);
      expect((await submit(harness, fresh)).receipt?.replayed).toBe(true);

      const turn = await waitForQueuedCommand(
        harness,
        ({ command }) =>
          command.type === "turn.submit" && command.threadId === threadId,
      );

      expect(turn.command).toMatchObject({
        input: [{ text: "continue" }],
        target: { mode: "start" },
      });
      expect(
        listQueuedThreadCommands(harness, "turn.submit", threadId),
      ).toHaveLength(1);
      expect(
        listQueuedThreadMessages(harness.db, threadId).map((row) => row.id),
      ).toEqual([
        held.receipt?.queuedMessageId,
        script.receipt?.queuedMessageId,
      ]);
      expect(isThreadQueueAutoSendPaused(harness.db, threadId)).toBe(true);
      await reportQueuedCommandSuccess(harness, turn, { trace: { spans: [] } });
    }));

  it.each(["commit", "rollback"] as const)(
    "publishes the durable follow-up queue state after dispatch on %s",
    (outcome) =>
      withTestHarness(async (harness) => {
        const { threadId } = seedBusyThread(
          harness,
          "submission-queue-realtime",
        );

        const storeId = await readStoreId(harness);
        const value = "Realtime queue follow-up";

        const { receipt } = await submit(
          harness,
          messageSubmission({
            storeId,
            submissionId: SUBMISSION_A,
            threadId,
            value,
          }),
        );

        if (receipt === null) throw new Error("Expected a submission receipt");
        const { queuedMessageId } = receipt;
        const queuePath = `/api/v1/threads/${threadId}/queued-messages`;

        const serializedClaims: {
          token: string | null | undefined;
          preemptable: boolean;
        }[] = [];

        const originalClaimCheck = queueWaits.isPreemptableQueuedMessageClaim;

        const claimCheck = vi
          .spyOn(queueWaits, "isPreemptableQueuedMessageClaim")
          .mockImplementation((token) => {
            const preemptable = originalClaimCheck(token);
            serializedClaims.push({ token, preemptable });

            return preemptable;
          });

        const queueReads: {
          claimToken: string | null;
          inTransaction: boolean;
          response: Promise<Response>;
        }[] = [];

        const stopObserving = harness.hub.onThreadChanged((id, changes) => {
          if (id === threadId && changes.includes("queue-changed")) {
            queueReads.push({
              claimToken:
                listQueuedThreadMessages(harness.db, threadId, {
                  includeClaimed: true,
                })[0]?.claimToken ?? null,
              inTransaction: harness.db.$client.inTransaction,
              response: Promise.resolve(harness.app.request(queuePath)),
            });
          }
        });

        try {
          if (outcome === "rollback") {
            harness.db.$client.exec(`
              CREATE TEMP TRIGGER abort_dispatch_request
              BEFORE INSERT ON events WHEN NEW.type = 'client/turn/requested'
              BEGIN SELECT RAISE(ABORT, 'rollback before the turn request'); END;
            `);
          }

          applyLoggedThreadLifecycleEvent(harness.deps, {
            event: { type: "run.succeeded" },
            threadId,
          });
          await runQueuedMessageDispatch(harness.deps, {
            kind: "thread-ready",
            threadId,
          });

          if (outcome === "commit") {
            const command = await waitForQueuedCommand(
              harness,
              ({ command }) =>
                command.type === "turn.submit" && command.threadId === threadId,
            );

            await reportQueuedCommandSuccess(harness, command, {
              trace: { spans: [] },
            });
          }

          const observed = await Promise.all(
            queueReads.map(async ({ inTransaction, response }) => {
              expect(inTransaction).toBe(false);

              return threadQueuedMessageListResponseSchema.parse(
                await readJson(await response),
              );
            }),
          );

          const firstClaim = queueReads[0]?.claimToken;
          expect(firstClaim).toEqual(expect.any(String));
          expect(serializedClaims).toContainEqual({
            token: firstClaim,
            preemptable: true,
          });
          expect(observed[0]).toMatchObject([
            { id: queuedMessageId, editable: true },
          ]);

          const timeline = threadTimelineResponseSchema.parse(
            await readJson(
              await harness.app.request(`/api/v1/threads/${threadId}/timeline`),
            ),
          );

          const userBubbles = timeline.rows.filter(
            (row) =>
              row.kind === "conversation" &&
              row.role === "user" &&
              row.text === value,
          );

          if (outcome === "commit") {
            expect(observed).toHaveLength(2);
            expect(observed[1]).toEqual([]);
            expect(userBubbles).toMatchObject([
              { turnRequest: { submissionId: SUBMISSION_A } },
            ]);
          } else {
            expect(
              observed.flatMap((rows) => rows.map((row) => row.id)),
            ).toEqual(observed.map(() => queuedMessageId));
            expect(userBubbles).toHaveLength(0);
          }
        } finally {
          stopObserving();
          claimCheck.mockRestore();
        }
      }),
  );

  it("keeps two identical messages apart when their submission IDs differ", () =>
    withTestHarness(async (harness) => {
      const { threadId } = seedBusyThread(harness, "submission-distinct");
      const storeId = await readStoreId(harness);

      const first = await submit(
        harness,
        messageSubmission({ storeId, submissionId: SUBMISSION_A, threadId }),
      );

      const second = await submit(
        harness,
        messageSubmission({ storeId, submissionId: SUBMISSION_B, threadId }),
      );

      const rows = listQueuedThreadMessages(harness.db, threadId);
      expect(
        rows.map((row) => JSON.parse(row.content)[0].submissionId),
      ).toEqual([SUBMISSION_A, SUBMISSION_B]);
      expect(rows.map((row) => JSON.parse(row.waitingOn ?? "null"))).toEqual([
        { kind: "thread-busy", starting: false },
        { kind: "thread-busy", starting: false },
      ]);

      expect({
        distinctRows:
          first.receipt?.queuedMessageId !== second.receipt?.queuedMessageId,
        queued: queuedCount(harness, threadId),
        statuses: [first.status, second.status],
      }).toEqual({ distinctRows: true, queued: 2, statuses: [200, 200] });
    }));

  it("refuses a changed envelope, another store and an unknown field without storing anything new", () =>
    withTestHarness(async (harness) => {
      const { threadId } = seedBusyThread(harness, "submission-refusals");
      const storeId = await readStoreId(harness);

      const accepted = await submit(
        harness,
        messageSubmission({ storeId, submissionId: SUBMISSION_A, threadId }),
      );

      const changed = await submit(
        harness,
        messageSubmission({
          storeId,
          submissionId: SUBMISSION_A,
          threadId,
          value: "Different text",
        }),
      );

      const otherStore = await submit(
        harness,
        messageSubmission({
          storeId: "store_other",
          submissionId: SUBMISSION_B,
          threadId,
        }),
      );

      const unknownField = await submit(harness, {
        ...messageSubmission({ storeId, submissionId: SUBMISSION_B, threadId }),
        legacy: true,
      });

      expect({
        accepted: accepted.status,
        changed: { code: changed.code, status: changed.status },
        otherStore: { code: otherStore.code, status: otherStore.status },
        queued: queuedCount(harness, threadId),
        receipts: receiptCount(harness),
        unknownField: unknownField.status,
      }).toEqual({
        accepted: 200,
        changed: { code: "submission_conflict", status: 409 },
        otherStore: { code: "store_mismatch", status: 409 },
        queued: 1,
        receipts: 1,
        unknownField: 400,
      });
    }));

  it("treats identical bytes uploaded again under another path as the same submission and refuses mismatched content", () =>
    withTestHarness(async (harness) => {
      const { projectId, threadId } = seedBusyThread(
        harness,
        "submission-attachments",
      );

      const storeId = await readStoreId(harness);
      const content = "the same bytes";
      const firstPath = await uploadText(harness, projectId, content);
      const secondPath = await uploadText(harness, projectId, content);

      const mismatched = await submit(
        harness,
        messageSubmission({
          attachments: [declared(firstPath, "other bytes")],
          input: fileInput(firstPath, content),
          storeId,
          submissionId: SUBMISSION_B,
          threadId,
        }),
      );

      const first = await submit(
        harness,
        messageSubmission({
          attachments: [declared(firstPath, content)],
          input: fileInput(firstPath, content),
          storeId,
          submissionId: SUBMISSION_A,
          threadId,
        }),
      );

      const reuploaded = await submit(
        harness,
        messageSubmission({
          attachments: [declared(secondPath, content)],
          input: fileInput(secondPath, content),
          storeId,
          submissionId: SUBMISSION_A,
          threadId,
        }),
      );

      expect({
        differentPaths: firstPath !== secondPath,
        first: first.status,
        mismatched: { code: mismatched.code, status: mismatched.status },
        queued: queuedCount(harness, threadId),
        reuploaded: {
          queuedMessageId: reuploaded.receipt?.queuedMessageId,
          replayed: reuploaded.receipt?.replayed,
          status: reuploaded.status,
        },
      }).toEqual({
        differentPaths: true,
        first: 200,
        mismatched: { code: "attachment_content_mismatch", status: 400 },
        queued: 1,
        reuploaded: {
          queuedMessageId: first.receipt?.queuedMessageId,
          replayed: true,
          status: 200,
        },
      });
    }));

  it("attaches submitted launches to their caller once and rejects mismatched parents before acceptance", () =>
    withTestHarness(async (harness) => {
      const {
        project,
        environment,
        thread: caller,
      } = seedThreadFixture(harness);

      const other = seedThread(harness.deps, { projectId: project.id });
      const storeId = await readStoreId(harness);

      const launch = (parentThreadId?: string) =>
        submit(
          harness,
          {
            version: 1,
            storeId,
            submissionId: SUBMISSION_A,
            action: {
              kind: "new-thread",
              thread: {
                origin: "cli",
                parentThreadId,
                projectId: project.id,
                providerId: "codex",
                model: "gpt-5",
                input: text("Work on this"),
                environment: { type: "reuse", environmentId: environment.id },
              },
            },
            attachments: [],
          },
          { [INBOX_CALLER_THREAD_HEADER]: caller.id },
        );

      expect(await launch(other.id)).toMatchObject({
        status: 403,
        code: "forbidden",
      });
      expect(receiptCount(harness)).toBe(0);
      const { receipt } = await launch();
      expect(receipt?.replayed).toBe(false);
      expect(getThread(harness.db, receipt!.threadId)).toMatchObject({
        parentThreadId: caller.id,
        launchedByThreadId: caller.id,
      });
      expect((await launch()).receipt).toMatchObject({
        replayed: true,
        threadId: receipt!.threadId,
      });
      expect(receiptCount(harness)).toBe(1);
      expect(harness.db.select().from(threads).all()).toHaveLength(3);
    }));

  it("keeps automatic review for an agent's submitted child launch", () =>
    withTestHarness(async (harness) => {
      const { project, environment, thread } = seedThreadFixture(harness);
      seedThreadRuntimeState(harness.deps, {
        threadId: thread.id,
        environmentId: environment.id,
        providerThreadId: "provider-parent",
        permissionMode: "auto",
      });

      const { receipt, status } = await submit(
        harness,
        {
          version: 1,
          storeId: await readStoreId(harness),
          submissionId: SUBMISSION_A,
          action: {
            kind: "new-thread",
            thread: {
              origin: "cli",
              projectId: project.id,
              providerId: "codex",
              model: "gpt-5",
              permissionMode: "accept-edits",
              input: text("Check project metadata"),
              environment: { type: "reuse", environmentId: environment.id },
            },
          },
          attachments: [],
        },
        { [INBOX_CALLER_THREAD_HEADER]: thread.id },
      );

      expect(status).toBe(200);

      const start = await waitForQueuedCommand(
        harness,
        ({ command }) =>
          command.type === "thread.start" &&
          command.threadId === receipt?.threadId,
      );

      expect(start.command).toMatchObject({
        options: {
          permissionMode: "auto",
          permissionScope: "workspace",
          approvalReviewer: "automatic",
        },
      });
    }));

  it.each(["accept-edits", "full"] as const)(
    "keeps automatic review for a queued %s follow-up from the parent",
    (permissionMode) =>
      withTestHarness(async (harness) => {
        const {
          project,
          environment,
          thread: parent,
        } = seedThreadFixture(harness);

        const child = seedThread(harness.deps, {
          projectId: project.id,
          environmentId: environment.id,
          parentThreadId: parent.id,
          launchedByThreadId: parent.id,
          status: "active",
        });

        for (const thread of [parent, child]) {
          seedThreadRuntimeState(harness.deps, {
            threadId: thread.id,
            environmentId: environment.id,
            providerThreadId: "provider-" + thread.id,
            permissionMode: "auto",
          });
        }

        seedTurnStarted(harness.deps, {
          threadId: child.id,
          environmentId: environment.id,
          providerThreadId: "provider-" + child.id,
          turnId: "current",
        });

        const { status } = await submit(
          harness,
          {
            version: 1,
            storeId: await readStoreId(harness),
            submissionId: SUBMISSION_A,
            action: {
              kind: "thread-message",
              threadId: child.id,
              message: {
                input: text("Check again"),
                permissionMode,
              },
            },
            attachments: [],
          },
          { [INBOX_CALLER_THREAD_HEADER]: parent.id },
        );

        expect(status).toBe(200);
        expect(listQueuedThreadMessages(harness.db, child.id)).toMatchObject([
          { permissionMode: "auto" },
        ]);
      }),
  );

  it("creates one chat for overlapping first prompts that share a submission ID and starts it through the queue", () =>
    withTestHarness(async (harness) => {
      const { host } = seedHostSession(harness.deps);

      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
        path: "/tmp/submission-first-prompt",
      });

      seedEnvironment(harness.deps, {
        hostId: host.id,
        projectId: project.id,
        path: "/tmp/submission-first-prompt",
      });

      const storeId = await readStoreId(harness);

      const body = {
        version: 1,
        submissionId: SUBMISSION_A,
        storeId,
        action: {
          kind: "new-thread",
          thread: {
            origin: "app",
            projectId: project.id,
            providerId: "codex",
            model: "gpt-5-mini",
            input: text("Start a chat from the outbox"),
            environment: {
              type: "host",
              hostId: host.id,
              workspace: { type: "unmanaged", path: null },
            },
          },
        },
        attachments: [],
      };

      const emptiedQueues: { id: string; inTransaction: boolean }[] = [];

      const stopObserving = harness.hub.onThreadChanged((id, changes) => {
        if (
          changes.includes("queue-changed") &&
          listQueuedThreadMessages(harness.db, id, { includeClaimed: true })
            .length === 0
        ) {
          emptiedQueues.push({
            id,
            inTransaction: harness.db.$client.inTransaction,
          });
        }
      });

      const [first, second] = await Promise.all([
        submit(harness, body),
        submit(harness, body),
      ]);

      const later = await submit(harness, body);
      const threadId = first.receipt?.threadId ?? "";

      const started = await waitForQueuedCommand(
        harness,
        ({ command }) =>
          command.type === "thread.start" && command.threadId === threadId,
      );

      stopObserving();
      expect(emptiedQueues).toEqual([{ id: threadId, inTransaction: false }]);

      expect({
        chats: harness.db
          .select({ id: threads.id })
          .from(threads)
          .where(eq(threads.projectId, project.id))
          .all().length,
        later: {
          replayed: later.receipt?.replayed,
          threadId: later.receipt?.threadId,
        },
        receipts: receiptCount(harness),
        replayedFlags: [
          first.receipt?.replayed,
          second.receipt?.replayed,
        ].sort(),
        sameChat: first.receipt?.threadId === second.receipt?.threadId,
        startedCommand: started.command.type,
        statuses: [first.status, second.status, later.status],
      }).toEqual({
        chats: 1,
        later: { replayed: true, threadId },
        receipts: 1,
        replayedFlags: [false, true],
        sameChat: true,
        startedCommand: "thread.start",
        statuses: [200, 200, 200],
      });
    }));

  it("refuses within the bound under a held write lock, stores nothing, then accepts once and keeps its store identity", async () => {
    const directory = await mkdtemp(join(tmpdir(), "omnyo-submissions-"));
    const file = join(directory, "omnyo.db");
    const template = createTestDb();
    await writeFile(file, template.$client.serialize());
    template.$client.close();

    let harness = await createTestAppHarness({ databaseSource: file });

    try {
      const { threadId } = seedBusyThread(harness, "submission-lock");
      const storeId = await readStoreId(harness);

      const body = messageSubmission({
        storeId,
        submissionId: SUBMISSION_A,
        threadId,
      });

      const peer = createConnection(file);
      peer.$client.exec("BEGIN IMMEDIATE");
      const startedAt = performance.now();
      let refused: SubmitOutcome;

      try {
        refused = await submit(harness, body);
      } finally {
        peer.$client.exec("ROLLBACK");
        peer.$client.close();
      }

      const refusedWithinOneSecond = performance.now() - startedAt < 1_000;
      const storedWhileRefused = queuedCount(harness, threadId);
      const accepted = await submit(harness, body);

      await harness.cleanup();
      harness.db.$client.close();
      harness = await createTestAppHarness({ databaseSource: file });

      expect({
        accepted: {
          replayed: accepted.receipt?.replayed,
          status: accepted.status,
        },
        queued: queuedCount(harness, threadId),
        refused: {
          code: refused.code,
          retryable: refused.retryable,
          status: refused.status,
        },
        refusedWithinOneSecond,
        sameStoreAfterReopen: (await readStoreId(harness)) === storeId,
        storedWhileRefused,
      }).toEqual({
        accepted: { replayed: false, status: 200 },
        queued: 1,
        refused: { code: "coordinator_busy", retryable: true, status: 503 },
        refusedWithinOneSecond: true,
        sameStoreAfterReopen: true,
        storedWhileRefused: 0,
      });
    } finally {
      await harness.cleanup();
      harness.db.$client.close();
      await rm(directory, { recursive: true, force: true });
    }
  });
});
