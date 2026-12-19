import { afterEach, describe, expect, it, vi } from "vitest";
import * as reporting from "@omnyo/process-utils/error-reporting";
import { eq } from "drizzle-orm";
import {
  getAppSettings,
  setAppSettings,
  getLatestThreadSequence,
  threadFailures,
  threads,
} from "@omnyo/db";
import type { ProviderErrorInfo } from "@omnyo/domain";
import {
  captureActionableProviderFailures,
  captureDueProviderFailures,
} from "../../../src/services/threads/provider-error-reporting.js";
import { applyLoggedThreadLifecycleEventInTransaction } from "../../../src/services/threads/lifecycle-outcome.js";
import { NotificationBuffer } from "../../../src/services/lib/notification-buffer.js";
import {
  insertFailure,
  updateFailure,
} from "../../../src/services/inbox/store.js";
import { loadFailedTurn } from "../../../src/services/threads/turn-failed.js";
import {
  seedEnvironment,
  seedEvent,
  seedHostSession,
  seedProjectWithSource,
  seedThread,
  seedThreadRuntimeState,
} from "../../helpers/seed.js";
import {
  withTestHarness,
  type TestAppHarness,
} from "../../helpers/test-app.js";

afterEach(() => vi.restoreAllMocks());

function seedFailure(
  harness: TestAppHarness,
  info: ProviderErrorInfo | null,
  state: "actionable" | "deciding" | "held" = "actionable",
  createdAt = Date.now(),
  providerError?: {
    providerId: string;
    detail: string;
    inputAccepted?: boolean;
  },
) {
  const { host } = seedHostSession(harness.deps);
  const { project } = seedProjectWithSource(harness.deps, { hostId: host.id });

  const environment = seedEnvironment(harness.deps, {
    hostId: host.id,
    projectId: project.id,
  });

  const thread = seedThread(harness.deps, {
    environmentId: environment.id,
    projectId: project.id,
    providerId: providerError?.providerId,
    status: "error",
  });

  seedThreadRuntimeState(harness.deps, {
    environmentId: environment.id,
    providerThreadId: "provider",
    threadId: thread.id,
    inputText: "private-prompt-marker",
  });
  const request = loadFailedTurn(harness.db, thread.id);

  if (request === null) throw new Error("Missing request");

  if (providerError?.inputAccepted) {
    seedEvent(harness.deps, {
      threadId: thread.id,
      environmentId: environment.id,
      providerThreadId: "provider",
      sequence: request.requestSequence + 1,
      type: "turn/input/accepted",
      scope: { kind: "turn", turnId: "current" },
      data: {
        providerThreadId: "provider",
        clientRequestId: request.request.requestId,
      },
    });
  }

  seedEvent(harness.deps, {
    threadId: thread.id,
    environmentId: environment.id,
    providerThreadId: "provider",
    sequence: getLatestThreadSequence(harness.db, { threadId: thread.id }) + 1,
    type: "provider/error",
    scope: { kind: "thread" },
    data: {
      providerThreadId: "provider",
      message: "private-error-marker",
      ...(providerError === undefined ? {} : { detail: providerError.detail }),
      ...(info === null ? {} : { errorInfo: info }),
    },
  });

  const failure = insertFailure(harness.db, {
    threadId: thread.id,
    turnId: null,
    requestId: request.request.requestId,
    waitId: null,
    state,
    reason: "private-reason-marker",
    decisionDeadline: null,
    now: createdAt,
  });

  return { thread, failure };
}

const unexpected: ProviderErrorInfo = {
  category: "bad-request",
  providerCode: "badRequest",
  httpStatusCode: 422,
};

describe("terminal provider diagnostics", () => {
  it.each([true, false])(
    "reports inputAccepted=%s once for an unclassified provider failure",
    async (inputAccepted) => {
      const capture = vi
        .spyOn(reporting, "captureProcessError")
        .mockImplementation(() => {});

      await withTestHarness(async (harness) => {
        const { thread } = seedFailure(
          harness,
          { category: "unknown", providerCode: null, httpStatusCode: null },
          "actionable",
          Date.now(),
          { providerId: "codex", detail: "private-detail", inputAccepted },
        );

        captureActionableProviderFailures(harness.db, [thread.id]);
        captureDueProviderFailures(harness.db);
        expect(capture).toHaveBeenCalledTimes(1);
        expect(capture.mock.calls[0]?.[1]?.diagnostic).toMatchObject({
          operation: "provider-request",
          failureClass: "unknown",
          failureCode: "provider_error",
          inputAccepted,
        });
        expect(JSON.stringify(capture.mock.calls)).not.toContain("private-");
      });
    },
  );

  it("classifies an otherwise unknown HTTP 404 from the inbox sweep", async () => {
    const capture = vi
      .spyOn(reporting, "captureProcessError")
      .mockImplementation(() => {});

    await withTestHarness(async (harness) => {
      seedFailure(harness, {
        category: "unknown",
        providerCode: "NOT_FOUND",
        httpStatusCode: 404,
      });
      captureDueProviderFailures(harness.db);
      expect(capture).toHaveBeenCalledTimes(1);
      expect(capture.mock.calls[0]?.[1]?.diagnostic).toMatchObject({
        operation: "provider-request",
        failureClass: "upstream-rejected",
        failureCode: "provider_not_found",
        providerCategory: "not_found",
        status: 404,
        outcome: "terminal",
        retryable: false,
      });
      expect(capture.mock.calls[0]?.[1]?.diagnostic).not.toHaveProperty(
        "inputAccepted",
      );
    });
  });

  it("excludes the retired Claude pool response while reporting other conflicts", async () => {
    const capture = vi
      .spyOn(reporting, "captureProcessError")
      .mockImplementation(() => {});

    await withTestHarness(async (harness) => {
      const detail =
        "API Error: 409 This conversation used an older Claude account pool. Use Account Pooler bypass for this thread to sign in directly through Claude Code, or start a new conversation to use a pooled Anthropic API key.";

      const info: ProviderErrorInfo = {
        category: "bad-request",
        providerCode: null,
        httpStatusCode: 409,
      };

      const retired = seedFailure(harness, info, "actionable", Date.now(), {
        providerId: "claude-code",
        detail,
      });

      const upstream = seedFailure(harness, info, "actionable", Date.now(), {
        providerId: "claude-code",
        detail: `API Error: 409 private-upstream-marker: ${detail}`,
      });

      const otherProvider = seedFailure(
        harness,
        info,
        "actionable",
        Date.now(),
        { providerId: "codex", detail },
      );

      captureActionableProviderFailures(harness.db, [retired.thread.id]);
      expect(capture).not.toHaveBeenCalled();
      captureActionableProviderFailures(harness.db, [
        upstream.thread.id,
        otherProvider.thread.id,
      ]);
      captureDueProviderFailures(harness.db);
      expect(capture).toHaveBeenCalledTimes(2);

      for (const [, options] of capture.mock.calls) {
        expect(options?.diagnostic).toMatchObject({
          failureClass: "upstream-rejected",
          status: 409,
        });
      }
    });
  });

  it("captures one actionable bound failure with safe deterministic correlation", async () => {
    const capture = vi
      .spyOn(reporting, "captureProcessError")
      .mockImplementation(() => {});

    await withTestHarness(async (harness) => {
      const { thread } = seedFailure(harness, unexpected);
      captureActionableProviderFailures(harness.db, [thread.id]);
      captureDueProviderFailures(harness.db);
      expect(capture).toHaveBeenCalledTimes(1);
      expect(capture).toHaveBeenCalledWith(
        expect.any(Error),
        expect.objectContaining({
          eventId: expect.stringMatching(/^[a-f0-9]{32}$/u),
          diagnostic: expect.objectContaining({
            operation: "provider-request",
            failureClass: "upstream-rejected",
            failureCode: "provider_invalid_request",
            providerCategory: "invalid_request",
            status: 422,
            outcome: "terminal",
          }),
        }),
      );
      expect(JSON.stringify(capture.mock.calls)).not.toMatch(
        /private-|providerCode|threadId|requestId/u,
      );
    });
  });

  it.each(["deciding", "held"] as const)(
    "waits while the failure is %s",
    async (state) => {
      const capture = vi
        .spyOn(reporting, "captureProcessError")
        .mockImplementation(() => {});

      await withTestHarness(async (harness) => {
        const { thread, failure } = seedFailure(harness, unexpected, state);
        captureActionableProviderFailures(harness.db, [thread.id]);
        expect(capture).not.toHaveBeenCalled();
        updateFailure(
          harness.db,
          failure.id,
          { state: "actionable" },
          Date.now(),
        );
        captureDueProviderFailures(harness.db);
        expect(capture).toHaveBeenCalledTimes(1);
      });
    },
  );

  it.each(["rate-limit", "billing", "budget-exceeded"] as const)(
    "does not report expected %s",
    async (category) => {
      const capture = vi
        .spyOn(reporting, "captureProcessError")
        .mockImplementation(() => {});

      await withTestHarness(async (harness) => {
        const { thread } = seedFailure(harness, { ...unexpected, category });
        captureActionableProviderFailures(harness.db, [thread.id]);
        expect(capture).not.toHaveBeenCalled();
      });
    },
  );

  it("does not report historical, unbound, mismatched or resolved failures", async () => {
    const capture = vi
      .spyOn(reporting, "captureProcessError")
      .mockImplementation(() => {});

    await withTestHarness(async (harness) => {
      seedFailure(harness, unexpected, "actionable", Date.now() - 86_400_000);
      const unbound = seedFailure(harness, unexpected);
      updateFailure(
        harness.db,
        unbound.failure.id,
        { requestId: null },
        Date.now(),
      );
      const mismatched = seedFailure(harness, unexpected);
      updateFailure(
        harness.db,
        mismatched.failure.id,
        { requestId: "creq_bbbbbbbbbb" },
        Date.now(),
      );
      const resolved = seedFailure(harness, unexpected);
      updateFailure(
        harness.db,
        resolved.failure.id,
        { state: "resolved" },
        Date.now(),
      );
      captureDueProviderFailures(harness.db);
      expect(capture).not.toHaveBeenCalled();
    });
  });

  it.each([
    ["manual-stop", "interrupted", "current"],
    ["app-update", "interrupted", "current"],
    ["host-removed", "interrupted", "current"],
    [null, "completed", "current"],
    [null, "interrupted", "stale"],
  ] as const)(
    "rejects an idle failure with marker %s, status %s and %s turn",
    async (reason, status, turnId) => {
      const capture = vi
        .spyOn(reporting, "captureProcessError")
        .mockImplementation(() => {});

      await withTestHarness(async (harness) => {
        const { thread, failure } = seedFailure(harness, unexpected);
        const threadId = thread.id;
        harness.db
          .update(threads)
          .set({ status: "idle" })
          .where(eq(threads.id, threadId))
          .run();
        updateFailure(
          harness.db,
          failure.id,
          { turnId, errorCode: "turn_interrupted_unknown" },
          Date.now(),
        );

        const next = () =>
          getLatestThreadSequence(harness.db, { threadId }) + 1;

        if (reason !== null) {
          seedEvent(harness.deps, {
            threadId,
            sequence: next(),
            type: "system/thread/interrupted",
            scope: { kind: "thread" },
            data: { reason },
          });
        }

        seedEvent(harness.deps, {
          threadId,
          sequence: next(),
          type: "turn/completed",
          scope: { kind: "turn", turnId: "current" },
          data: { status, providerThreadId: "provider" },
        });
        captureDueProviderFailures(harness.db);
        expect(capture).not.toHaveBeenCalled();
      });
    },
  );

  it("reports the provider inactivity watchdog as a timeout", async () => {
    const capture = vi
      .spyOn(reporting, "captureProcessError")
      .mockImplementation(() => {});

    await withTestHarness(async (harness) => {
      const { failure } = seedFailure(harness, null);
      updateFailure(
        harness.db,
        failure.id,
        { errorCode: "provider_turn_idle" },
        Date.now(),
      );
      captureDueProviderFailures(harness.db);
      expect(capture.mock.calls[0]?.[1]?.diagnostic).toMatchObject({
        operation: "thread-interrupted",
        failureClass: "timeout",
        failureCode: "provider_turn_idle",
        dependency: "provider",
      });
    });
  });

  it("does not emit from a transaction that rolls back", async () => {
    const capture = vi
      .spyOn(reporting, "captureProcessError")
      .mockImplementation(() => {});

    await withTestHarness(async (harness) => {
      const { thread, failure } = seedFailure(harness, unexpected);
      harness.db
        .update(threads)
        .set({ status: "active" })
        .where(eq(threads.id, thread.id))
        .run();
      harness.db
        .delete(threadFailures)
        .where(eq(threadFailures.id, failure.id))
        .run();
      expect(() =>
        harness.db.transaction((tx) => {
          applyLoggedThreadLifecycleEventInTransaction(
            {
              db: tx,
              hub: new NotificationBuffer(),
              logger: harness.deps.logger,
            },
            { threadId: thread.id, event: { type: "run.failed" } },
          );
          throw new Error("rollback");
        }),
      ).toThrow("rollback");
      captureDueProviderFailures(harness.db);
      expect(capture).not.toHaveBeenCalled();
    });
  });
});

it.each([true, undefined, false])(
  "respects explicit startup expected-failure classification %s",
  async (expectedFailure) => {
    const capture = vi
      .spyOn(reporting, "captureProcessError")
      .mockImplementation(() => {});

    await withTestHarness(async (harness) => {
      const { thread } = seedFailure(harness, null);
      seedEvent(harness.deps, {
        threadId: thread.id,
        sequence:
          getLatestThreadSequence(harness.db, { threadId: thread.id }) + 1,
        type: "system/error",
        scope: { kind: "thread" },
        data: {
          code: "thread_command_failed",
          commandErrorCode: "command_failed",
          expectedFailure,
          message: "private-provider-message",
        },
      });
      captureActionableProviderFailures(harness.db, [thread.id]);
      expect(capture).toHaveBeenCalledTimes(expectedFailure === false ? 1 : 0);

      if (expectedFailure === false) {
        expect(capture).toHaveBeenCalledWith(
          expect.any(Error),
          expect.objectContaining({
            diagnostic: expect.objectContaining({
              operation: "thread-startup",
              commandErrorCode: "command_failed",
              failureClass: "internal",
            }),
          }),
        );
      }
    });
  },
);

it.each([
  ["provider_bridge_unavailable", "connection"],
  ["credential_rejected", "upstream-rejected"],
  ["command_failed", "internal"],
  ["windows_job_timeout", "timeout"],
  ["workspace_read_timeout", "timeout"],
] as const)(
  "maps startup command error code %s to failureClass %s",
  async (commandErrorCode, expectedFailureClass) => {
    const capture = vi
      .spyOn(reporting, "captureProcessError")
      .mockImplementation(() => {});

    await withTestHarness(async (harness) => {
      const { thread } = seedFailure(harness, null);
      seedEvent(harness.deps, {
        threadId: thread.id,
        sequence:
          getLatestThreadSequence(harness.db, { threadId: thread.id }) + 1,
        type: "system/error",
        scope: { kind: "thread" },
        data: {
          code: "thread_command_failed",
          commandErrorCode,
          expectedFailure: false,
          message: "private-provider-message",
        },
      });
      captureActionableProviderFailures(harness.db, [thread.id]);
      expect(capture).toHaveBeenCalledTimes(1);
      expect(capture).toHaveBeenCalledWith(
        expect.any(Error),
        expect.objectContaining({
          diagnostic: expect.objectContaining({
            operation: "thread-startup",
            commandErrorCode,
            failureClass: expectedFailureClass,
          }),
        }),
      );
    });
  },
);

it("maps unknown startup command error codes to other without leaking raw strings", async () => {
  const capture = vi
    .spyOn(reporting, "captureProcessError")
    .mockImplementation(() => {});

  await withTestHarness(async (harness) => {
    const { thread } = seedFailure(harness, null);
    seedEvent(harness.deps, {
      threadId: thread.id,
      sequence:
        getLatestThreadSequence(harness.db, { threadId: thread.id }) + 1,
      type: "system/error",
      scope: { kind: "thread" },
      data: {
        code: "thread_command_failed",
        commandErrorCode: "private_unlisted_reason",
        expectedFailure: false,
        message: "private-provider-message",
      },
    });
    captureActionableProviderFailures(harness.db, [thread.id]);
    expect(capture).toHaveBeenCalledTimes(1);
    expect(capture).toHaveBeenCalledWith(
      expect.any(Error),
      expect.objectContaining({
        diagnostic: expect.objectContaining({
          operation: "thread-startup",
          commandErrorCode: "other",
          failureClass: "unknown",
        }),
      }),
    );
    expect(JSON.stringify(capture.mock.calls)).not.toContain(
      "private_unlisted_reason",
    );
  });
});

it("classifies host daemon interruptions as thread-interrupted instead of provider-request", async () => {
  const capture = vi
    .spyOn(reporting, "captureProcessError")
    .mockImplementation(() => {});

  await withTestHarness(async (harness) => {
    const { thread, failure } = seedFailure(
      harness,
      null,
      "actionable",
      Date.now(),
      {
        providerId: "claude-code",
        detail: "private-host-detail",
      },
    );

    harness.db
      .update(threadFailures)
      .set({ errorCode: "host_daemon_restarted" })
      .where(eq(threadFailures.id, failure.id))
      .run();

    seedEvent(harness.deps, {
      threadId: thread.id,
      sequence:
        getLatestThreadSequence(harness.db, { threadId: thread.id }) + 1,
      type: "system/error",
      scope: { kind: "thread" },
      data: {
        code: "thread_command_failed",
        commandErrorCode: "host_daemon_restarted",
        message: "Turn interrupted because the host daemon restarted.",
      },
    });

    captureActionableProviderFailures(harness.db, [thread.id]);
    expect(capture).toHaveBeenCalledTimes(1);
    expect(capture).toHaveBeenCalledWith(
      expect.any(Error),
      expect.objectContaining({
        diagnostic: expect.objectContaining({
          operation: "thread-interrupted",
          stage: "execute",
          failureClass: "connection",
          dependency: "host-daemon",
          providerId: "claude-code",
          failureCode: "host_daemon_restarted",
        }),
      }),
    );
    expect(JSON.stringify(capture.mock.calls)).not.toMatch(
      /private-|providerCode|threadId|requestId/u,
    );
  });
});

it("classifies legacy unlinked host daemon interruptions from system/thread/interrupted", async () => {
  const capture = vi
    .spyOn(reporting, "captureProcessError")
    .mockImplementation(() => {});

  await withTestHarness(async (harness) => {
    const { host } = seedHostSession(harness.deps);

    const { project } = seedProjectWithSource(harness.deps, {
      hostId: host.id,
      name: "legacy-interruption-proj",
      path: "/tmp/legacy-int-proj",
    });

    const environment = seedEnvironment(harness.deps, {
      projectId: project.id,
      hostId: host.id,
      path: "/tmp/legacy-int-proj",
    });

    const thread = seedThread(harness.deps, {
      projectId: project.id,
      environmentId: environment.id,
      providerId: "claude-code",
      status: "error",
    });

    seedThreadRuntimeState(harness.deps, {
      threadId: thread.id,
      environmentId: environment.id,
      providerThreadId: "prov-legacy-int",
      inputText: "private-prompt-legacy-int",
      initialSpawn: true,
    });
    seedEvent(harness.deps, {
      threadId: thread.id,
      environmentId: environment.id,
      providerThreadId: "prov-legacy-int",
      sequence:
        getLatestThreadSequence(harness.db, { threadId: thread.id }) + 1,
      type: "turn/started",
      scope: { kind: "turn", turnId: "turn-legacy-int" },
      data: { requestId: "req-legacy-int" },
    });
    seedEvent(harness.deps, {
      threadId: thread.id,
      environmentId: environment.id,
      providerThreadId: "prov-legacy-int",
      sequence:
        getLatestThreadSequence(harness.db, { threadId: thread.id }) + 1,
      type: "turn/completed",
      scope: { kind: "turn", turnId: "turn-legacy-int" },
      data: {
        providerThreadId: "prov-legacy-int",
        status: "interrupted",
      },
    });
    seedEvent(harness.deps, {
      threadId: thread.id,
      environmentId: environment.id,
      sequence:
        getLatestThreadSequence(harness.db, { threadId: thread.id }) + 1,
      type: "system/thread/interrupted",
      scope: { kind: "thread" },
      data: {
        reason: "host-daemon-restarted",
      },
    });

    const failed = loadFailedTurn(harness.db, thread.id);

    if (failed === null) throw new Error("Missing legacy interrupted turn");

    insertFailure(harness.db, {
      threadId: thread.id,
      turnId: "turn-legacy-int",
      requestId: failed.request.requestId,
      waitId: null,
      state: "actionable",
      reason: "The turn failed.",
      errorCode: null,
      decisionDeadline: null,
      now: Date.now(),
    });

    captureActionableProviderFailures(harness.db, [thread.id]);
    expect(capture).toHaveBeenCalledTimes(1);
    expect(capture).toHaveBeenCalledWith(
      expect.any(Error),
      expect.objectContaining({
        diagnostic: expect.objectContaining({
          operation: "thread-interrupted",
          stage: "execute",
          failureClass: "connection",
          dependency: "host-daemon",
          providerId: "claude-code",
          failureCode: "host_daemon_restarted",
        }),
      }),
    );
  });
});

it("does not replay a failure observed while diagnostic choice was off", async () => {
  const capture = vi
    .spyOn(reporting, "captureProcessError")
    .mockImplementation(() => {});

  await withTestHarness(async (harness) => {
    const { thread } = seedFailure(harness, unexpected);
    setAppSettings(harness.db, {
      ...getAppSettings(harness.db),
      crashReportsEnabled: false,
    });
    captureActionableProviderFailures(harness.db, [thread.id]);
    setAppSettings(harness.db, {
      ...getAppSettings(harness.db),
      crashReportsEnabled: true,
    });
    captureDueProviderFailures(harness.db);
    expect(capture).not.toHaveBeenCalled();
  });
});

it.each([
  ["claude_model_confirmation_rejected", "sdk-rejected"],
  ["claude_model_confirmation_timeout", "timeout"],
  ["claude_model_confirmation_transport", "connection"],
  ["claude_model_confirmation_unknown", "unknown"],
] as const)(
  "includes allowlisted failureCode and owned stack frames for %s",
  async (providerCode, expectedClass) => {
    const capture = vi
      .spyOn(reporting, "captureProcessError")
      .mockImplementation(() => {});

    await withTestHarness(async (harness) => {
      const { thread } = seedFailure(harness, null, "actionable", Date.now(), {
        providerId: "claude-code",
        detail: "private-confirmation-detail",
      });

      seedEvent(harness.deps, {
        threadId: thread.id,
        sequence:
          getLatestThreadSequence(harness.db, { threadId: thread.id }) + 1,
        type: "system/error",
        scope: { kind: "thread" },
        data: {
          code: "thread_command_failed",
          commandErrorCode: "command_failed",
          expectedFailure: false,
          message: "private-provider-message",
          errorInfo: {
            category: "unknown",
            providerCode,
            httpStatusCode: null,
          },
        },
      });

      captureActionableProviderFailures(harness.db, [thread.id]);
      expect(capture).toHaveBeenCalledTimes(1);

      const [capturedError, options] = capture.mock.calls[0]!;
      expect(capturedError).toBeInstanceOf(Error);
      expect((capturedError as Error).stack).toContain(
        "captureActionableProviderFailures",
      );
      expect(options?.diagnostic).toMatchObject({
        operation: "claude-model-confirmation",
        failureClass: expectedClass,
        failureCode: providerCode,
        dependency: "provider",
        providerId: "claude-code",
      });
    });
  },
);
