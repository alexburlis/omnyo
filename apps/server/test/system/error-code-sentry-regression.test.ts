import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { getAppSettings, setAppSettings } from "@omnyo/db";
import { inboxSnapshotSchema, threadScope, turnScope } from "@omnyo/domain";
import {
  closeProcessErrorReporting,
  flushProcessErrorReports,
  initProcessErrorReporting,
  setProcessErrorReportingEnabled,
} from "@omnyo/process-utils/error-reporting";
import {
  threadTimelineResponseSchema,
  type TimelineRow,
} from "@omnyo/server-contract";
import { describe, expect, it } from "vitest";
import {
  insertFailure,
  insertReceipt,
} from "../../src/services/inbox/store.js";
import { captureDueProviderFailures } from "../../src/services/threads/provider-error-reporting.js";
import { loadFailedTurn } from "../../src/services/threads/turn-failed.js";
import {
  seedEnvironment,
  seedEvent,
  seedHost,
  seedPrimaryHost,
  seedProjectWithSource,
  seedThread,
  seedThreadRuntimeState,
  seedTurnStarted,
} from "../helpers/seed.js";
import { withTestHarness } from "../helpers/test-app.js";

interface CapturedEnvelopeRequest {
  url: string | undefined;
  headers: Record<string, string | string[] | undefined>;
  raw: string;
  events: Array<Record<string, unknown>>;
}

function parseEnvelopeEvents(raw: string): Array<Record<string, unknown>> {
  const parts = raw.split("\n").filter((line) => line.length > 0);
  const events: Array<Record<string, unknown>> = [];

  for (let i = 1; i + 1 < parts.length; i += 2) {
    const header = JSON.parse(parts[i]!) as { type?: unknown };
    const payload = JSON.parse(parts[i + 1]!) as Record<string, unknown>;

    if (header.type === "event") {
      events.push(payload);
    }
  }

  return events;
}

function flattenTimelineRows(rows: readonly TimelineRow[]): TimelineRow[] {
  const flattened: TimelineRow[] = [];

  for (const row of rows) {
    flattened.push(row);

    if (row.kind === "turn" && row.children !== null) {
      flattened.push(...flattenTimelineRows(row.children));
    }
  }

  return flattened;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : undefined;
}

describe("error code rendering and Sentry privacy regression", () => {
  it("projects error codes in inbox + timeline and enforces strict zero-PII Sentry envelopes", async () => {
    const captured: CapturedEnvelopeRequest[] = [];

    const receiver = createServer(async (req, res) => {
      let raw = "";

      for await (const chunk of req) raw += String(chunk);

      const events = req.url?.startsWith("/api/42/envelope")
        ? parseEnvelopeEvents(raw)
        : [];

      captured.push({
        url: req.url,
        headers: req.headers,
        raw,
        events,
      });

      const firstId =
        typeof events[0]?.event_id === "string" ? events[0].event_id : "ok";

      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ id: firstId }));
    });

    await new Promise<void>((resolve) =>
      receiver.listen(0, "127.0.0.1", resolve),
    );
    const { port } = receiver.address() as AddressInfo;
    const dsn = `http://public@127.0.0.1:${port}/42`;

    try {
      await closeProcessErrorReporting();

      await withTestHarness(async (harness) => {
        setAppSettings(harness.db, {
          ...getAppSettings(harness.db),
          crashReportsEnabled: true,
        });
        setProcessErrorReportingEnabled(true);
        harness.config.isDevelopment = false;
        harness.config.appUrl = "https://private-smoke.example";
        harness.config.errorReportingDsn = dsn;

        const initStatus = initProcessErrorReporting({
          dsn,
          nodeEnv: "production",
          release: "1.0.99",
          service: "coordinator",
          homeDir: "/Users/smoke-owner",
        });

        expect(initStatus).toEqual({ enabled: true });

        try {
          const now = Date.now();
          const host = seedHost(harness.deps, { name: "Smoke Host" });
          seedPrimaryHost(harness.deps, host.id);

          const { project } = seedProjectWithSource(harness.deps, {
            hostId: host.id,
            name: "Smoke Project",
            path: "/tmp/smoke-project",
          });

          const environment = seedEnvironment(harness.deps, {
            hostId: host.id,
            projectId: project.id,
            path: "/tmp/smoke-env",
          });

          const thrLegacy = seedThread(harness.deps, {
            projectId: project.id,
            environmentId: environment.id,
            providerId: "claude-code",
            status: "error",
            title: "Legacy Stale Generic Row",
            titleFallback: "Legacy Stale Generic Row",
          });

          seedThreadRuntimeState(harness.deps, {
            threadId: thrLegacy.id,
            environmentId: environment.id,
            providerThreadId: "prov-leg",
            inputText: "PRIVATE-PROMPT-ALPHA",
            initialSpawn: true,
          });
          seedTurnStarted(harness.deps, {
            threadId: thrLegacy.id,
            environmentId: environment.id,
            providerThreadId: "prov-leg",
            turnId: "turn-leg-1",
          });
          seedEvent(harness.deps, {
            threadId: thrLegacy.id,
            environmentId: environment.id,
            providerThreadId: "prov-leg",
            sequence: 4,
            type: "system/error",
            scope: turnScope("turn-leg-1"),
            data: {
              code: "thread_command_failed",
              commandErrorCode: "host_daemon_restarted",
              message: "Turn interrupted because the host daemon restarted.",
            },
          });
          seedEvent(harness.deps, {
            threadId: thrLegacy.id,
            environmentId: environment.id,
            providerThreadId: "prov-leg",
            sequence: 5,
            type: "turn/completed",
            scope: turnScope("turn-leg-1"),
            data: {
              providerThreadId: "prov-leg",
              status: "interrupted",
            },
          });
          seedEvent(harness.deps, {
            threadId: thrLegacy.id,
            environmentId: environment.id,
            sequence: 6,
            type: "system/thread/interrupted",
            scope: threadScope(),
            data: {
              reason: "host-daemon-restarted",
            },
          });
          const reqLegacy = loadFailedTurn(harness.db, thrLegacy.id);

          if (reqLegacy === null) throw new Error("Missing reqLegacy");

          const failureLegacy = insertFailure(harness.db, {
            threadId: thrLegacy.id,
            turnId: "turn-leg-1",
            requestId: reqLegacy.request.requestId,
            waitId: null,
            state: "actionable",
            reason: "The turn failed.",
            errorCode: null,
            decisionDeadline: null,
            now: now - 86_400_000,
          });

          insertReceipt(harness.db, {
            rootThreadId: thrLegacy.id,
            threadId: thrLegacy.id,
            cause: "problem",
            summary: "Failed: The turn failed.",
            outcomeRef: failureLegacy.id,
            waitId: null,
            coveredInputIds: [],
            now: now - 86_400_000,
          });
          insertReceipt(harness.db, {
            rootThreadId: thrLegacy.id,
            threadId: thrLegacy.id,
            cause: "problem",
            summary: "Failed: The turn failed.",
            outcomeRef: failureLegacy.id,
            waitId: null,
            coveredInputIds: [],
            now: now - 86_399_000,
          });
          insertReceipt(harness.db, {
            rootThreadId: thrLegacy.id,
            threadId: thrLegacy.id,
            cause: "result",
            summary: "Retry limit reached",
            outcomeRef: null,
            waitId: null,
            coveredInputIds: [],
            now: now - 86_398_000,
          });

          const thrProvider = seedThread(harness.deps, {
            projectId: project.id,
            environmentId: environment.id,
            providerId: "claude-code",
            status: "error",
            title: "Provider 422 Failure",
            titleFallback: "Provider 422 Failure",
          });

          seedThreadRuntimeState(harness.deps, {
            threadId: thrProvider.id,
            environmentId: environment.id,
            providerThreadId: "prov-422",
            inputText: "PRIVATE-PROMPT-BETA",
            initialSpawn: true,
          });
          seedTurnStarted(harness.deps, {
            threadId: thrProvider.id,
            environmentId: environment.id,
            providerThreadId: "prov-422",
            turnId: "turn-422-1",
          });
          seedEvent(harness.deps, {
            threadId: thrProvider.id,
            environmentId: environment.id,
            providerThreadId: "prov-422",
            sequence: 4,
            type: "provider/error",
            scope: turnScope("turn-422-1"),
            data: {
              providerThreadId: "prov-422",
              message: "Provider rejected request (HTTP 422)",
              detail: "PRIVATE-UPSTREAM-BETA: invalid schema",
              errorInfo: {
                category: "bad-request",
                providerCode: "private-vendor-code-beta",
                httpStatusCode: 422,
              },
            },
          });
          seedEvent(harness.deps, {
            threadId: thrProvider.id,
            environmentId: environment.id,
            providerThreadId: "prov-422",
            sequence: 5,
            type: "turn/completed",
            scope: turnScope("turn-422-1"),
            data: {
              providerThreadId: "prov-422",
              status: "failed",
              error: { message: "Provider rejected request (HTTP 422)" },
            },
          });
          const reqProvider = loadFailedTurn(harness.db, thrProvider.id);

          if (reqProvider === null) throw new Error("Missing reqProvider");

          const failureProvider = insertFailure(harness.db, {
            threadId: thrProvider.id,
            turnId: "turn-422-1",
            requestId: reqProvider.request.requestId,
            waitId: null,
            state: "actionable",
            reason: "Provider rejected request (HTTP 422)",
            errorCode: "provider_bad_request_422",
            decisionDeadline: null,
            now: now + 30_000,
          });

          insertReceipt(harness.db, {
            rootThreadId: thrProvider.id,
            threadId: thrProvider.id,
            cause: "problem",
            summary: "Failed: Provider rejected request (HTTP 422)",
            outcomeRef: failureProvider.id,
            waitId: null,
            coveredInputIds: [],
            now: now + 30_000,
          });

          const thrInterrupted = seedThread(harness.deps, {
            projectId: project.id,
            environmentId: environment.id,
            providerId: "codex",
            status: "error",
            title: "Host Daemon Restarted Live",
            titleFallback: "Host Daemon Restarted Live",
          });

          seedThreadRuntimeState(harness.deps, {
            threadId: thrInterrupted.id,
            environmentId: environment.id,
            providerThreadId: "prov-int",
            inputText: "PRIVATE-PROMPT-GAMMA",
            initialSpawn: true,
          });
          seedTurnStarted(harness.deps, {
            threadId: thrInterrupted.id,
            environmentId: environment.id,
            providerThreadId: "prov-int",
            turnId: "turn-int-1",
          });
          seedEvent(harness.deps, {
            threadId: thrInterrupted.id,
            environmentId: environment.id,
            providerThreadId: "prov-int",
            sequence: 4,
            type: "system/error",
            scope: turnScope("turn-int-1"),
            data: {
              code: "thread_command_failed",
              commandErrorCode: "host_daemon_restarted",
              message: "Turn interrupted because the host daemon restarted.",
              detail: "PRIVATE-HOST-GAMMA socket drop",
            },
          });
          seedEvent(harness.deps, {
            threadId: thrInterrupted.id,
            environmentId: environment.id,
            providerThreadId: "prov-int",
            sequence: 5,
            type: "turn/completed",
            scope: turnScope("turn-int-1"),
            data: {
              providerThreadId: "prov-int",
              status: "interrupted",
            },
          });
          seedEvent(harness.deps, {
            threadId: thrInterrupted.id,
            environmentId: environment.id,
            sequence: 6,
            type: "system/thread/interrupted",
            scope: threadScope(),
            data: {
              reason: "host-daemon-restarted",
            },
          });
          const reqInterrupted = loadFailedTurn(harness.db, thrInterrupted.id);

          if (reqInterrupted === null)
            throw new Error("Missing reqInterrupted");

          const failureInterrupted = insertFailure(harness.db, {
            threadId: thrInterrupted.id,
            turnId: "turn-int-1",
            requestId: reqInterrupted.request.requestId,
            waitId: null,
            state: "actionable",
            reason: "Turn interrupted because the host daemon restarted.",
            errorCode: "host_daemon_restarted",
            decisionDeadline: null,
            now: now + 30_000,
          });

          insertReceipt(harness.db, {
            rootThreadId: thrInterrupted.id,
            threadId: thrInterrupted.id,
            cause: "problem",
            summary:
              "Failed: Turn interrupted because the host daemon restarted.",
            outcomeRef: failureInterrupted.id,
            waitId: null,
            coveredInputIds: [],
            now: now + 30_000,
          });

          const inboxRes = await harness.app.request("/api/v1/inbox");
          expect(inboxRes.status).toBe(200);

          const inboxSnapshot = inboxSnapshotSchema.parse(
            await inboxRes.json(),
          );

          const legacyEntry = inboxSnapshot.inbox.find(
            (item) => item.threadId === thrLegacy.id,
          );

          expect(legacyEntry?.card?.failure).toMatchObject({
            reason: "Turn interrupted because the host daemon restarted.",
            errorCode: "host_daemon_restarted",
          });
          expect(legacyEntry?.reason.text).toContain("[host_daemon_restarted]");
          expect(
            legacyEntry?.card?.causes.some(
              (cause) => cause.summary === "Retry limit reached",
            ),
          ).toBe(true);

          const providerEntry = inboxSnapshot.inbox.find(
            (item) => item.threadId === thrProvider.id,
          );

          expect(providerEntry?.card?.failure).toMatchObject({
            reason: "Provider rejected request (HTTP 422)",
            errorCode: "provider_bad_request_422",
          });

          const legacyTimelineRes = await harness.app.request(
            `/api/v1/threads/${thrLegacy.id}/timeline?deltaFormat=assistant-text-append-v1&runtimeIdentity=server-v1&deferContent=true`,
          );

          expect(legacyTimelineRes.status).toBe(200);

          const legacyTimeline = threadTimelineResponseSchema.parse(
            await legacyTimelineRes.json(),
          );

          const legacyErrorRow = flattenTimelineRows(legacyTimeline.rows).find(
            (row) => row.kind === "system" && row.systemKind === "error",
          );

          expect(legacyErrorRow).toMatchObject({
            kind: "system",
            systemKind: "error",
            title: "Turn interrupted because the host daemon restarted.",
            errorCode: "host_daemon_restarted",
            detail: null,
          });

          const providerTimelineRes = await harness.app.request(
            `/api/v1/threads/${thrProvider.id}/timeline?deltaFormat=assistant-text-append-v1&runtimeIdentity=server-v1&deferContent=true`,
          );

          expect(providerTimelineRes.status).toBe(200);

          const providerTimeline = threadTimelineResponseSchema.parse(
            await providerTimelineRes.json(),
          );

          const providerErrorRow = flattenTimelineRows(
            providerTimeline.rows,
          ).find((row) => row.kind === "system" && row.systemKind === "error");

          expect(providerErrorRow).toMatchObject({
            kind: "system",
            systemKind: "error",
            errorCode: "private-vendor-code-beta_422",
            detail: "PRIVATE-UPSTREAM-BETA: invalid schema",
          });

          captureDueProviderFailures(harness.db);
          await flushProcessErrorReports();

          const relayHeaders = {
            "content-type": "application/json",
            origin: "https://private-smoke.example",
            referer: "https://private-smoke.example/threads/thr_secret",
            "x-forwarded-for": "192.0.2.123",
          };

          const classifiedWebRes = await harness.app.request(
            "/api/v1/system/web-errors",
            {
              method: "POST",
              headers: relayHeaders,
              body: JSON.stringify({
                envelope: [
                  JSON.stringify({ dsn }),
                  JSON.stringify({ type: "event" }),
                  JSON.stringify({
                    event_id: "1".repeat(32),
                    platform: "javascript",
                    level: "error",
                    environment: "production",
                    release: `web-${"b".repeat(64)}`,
                    tags: {
                      service: "web",
                      failure_code: "web_null_dereference",
                    },
                    contexts: {
                      artifact: {
                        runtimeRelease: "1.0.99",
                        sourceRevision: "c".repeat(40),
                      },
                      diagnostic: {
                        operation: "web-runtime",
                        stage: "execute",
                        failureClass: "internal",
                        outcome: "terminal",
                        failureCode: "web_null_dereference",
                      },
                    },
                    exception: {
                      values: [
                        {
                          type: "TypeError",
                          value:
                            "Web runtime error: internal [web_null_dereference]",
                          stacktrace: {
                            frames: [
                              {
                                filename:
                                  "https://private-smoke.example/assets/app-1234.js?secret=1",
                                lineno: 10,
                                colno: 2,
                                in_app: true,
                              },
                            ],
                          },
                        },
                      ],
                    },
                  }),
                ].join("\n"),
              }),
            },
          );

          expect(classifiedWebRes.status).toBe(204);

          const unclassifiedWebRes = await harness.app.request(
            "/api/v1/system/web-errors",
            {
              method: "POST",
              headers: relayHeaders,
              body: JSON.stringify({
                envelope: [
                  JSON.stringify({ dsn }),
                  JSON.stringify({ type: "event" }),
                  JSON.stringify({
                    event_id: "2".repeat(32),
                    platform: "javascript",
                    level: "error",
                    environment: "production",
                    release: `web-${"b".repeat(64)}`,
                    tags: { service: "web" },
                    contexts: {
                      artifact: {
                        runtimeRelease: "1.0.99",
                        sourceRevision: "c".repeat(40),
                      },
                    },
                    exception: {
                      values: [
                        {
                          type: "TypeError",
                          value: "PRIVATE-WEB-UNCLASSIFIED-2",
                          stacktrace: {
                            frames: [
                              {
                                filename:
                                  "https://private-smoke.example/assets/app-1234.js?secret=1",
                                lineno: 20,
                                colno: 4,
                                in_app: true,
                              },
                            ],
                          },
                        },
                      ],
                    },
                  }),
                ].join("\n"),
              }),
            },
          );

          expect(unclassifiedWebRes.status).toBe(204);

          const allEvents = captured.flatMap((req) => req.events);
          expect(allEvents).toHaveLength(4);

          const providerEvent = allEvents.find(
            (event) =>
              asRecord(asRecord(event.contexts)?.diagnostic)?.operation ===
              "provider-request",
          );

          expect(providerEvent).toBeDefined();
          expect(providerEvent).toMatchObject({
            tags: {
              service: "coordinator",
              failure_code: "provider_invalid_request",
              provider: "claude-code",
              provider_category: "invalid_request",
            },
            contexts: {
              diagnostic: {
                operation: "provider-request",
                failureCode: "provider_invalid_request",
                providerId: "claude-code",
                providerCategory: "invalid_request",
                status: 422,
              },
            },
          });

          const interruptedEvent = allEvents.find(
            (event) =>
              asRecord(asRecord(event.contexts)?.diagnostic)?.operation ===
              "thread-interrupted",
          );

          expect(interruptedEvent).toBeDefined();
          expect(interruptedEvent).toMatchObject({
            tags: {
              service: "coordinator",
              failure_code: "host_daemon_restarted",
              provider: "codex",
            },
            contexts: {
              diagnostic: {
                operation: "thread-interrupted",
                failureCode: "host_daemon_restarted",
                dependency: "host-daemon",
                providerId: "codex",
              },
            },
          });

          const webClassifiedEvent = allEvents.find(
            (event) =>
              asRecord(event.tags)?.service === "web" &&
              asRecord(event.tags)?.failure_code === "web_null_dereference",
          );

          expect(webClassifiedEvent).toBeDefined();
          expect(webClassifiedEvent).toMatchObject({
            tags: {
              service: "web",
              failure_code: "web_null_dereference",
            },
            contexts: {
              diagnostic: {
                operation: "web-runtime",
                failureCode: "web_null_dereference",
              },
            },
            exception: {
              values: [
                {
                  type: "TypeError",
                  value: "Web runtime error: internal [web_null_dereference]",
                  stacktrace: {
                    frames: [{ filename: "app:///assets/app-1234.js" }],
                  },
                },
              ],
            },
          });

          const webUnclassifiedEvent = allEvents.find(
            (event) =>
              asRecord(event.tags)?.service === "web" &&
              asRecord(event.tags)?.failure_code === undefined,
          );

          expect(webUnclassifiedEvent).toBeDefined();
          expect(webUnclassifiedEvent).toMatchObject({
            tags: { service: "web" },
            exception: {
              values: [
                {
                  type: "TypeError",
                  value: "TypeError",
                  stacktrace: {
                    frames: [{ filename: "app:///assets/app-1234.js" }],
                  },
                },
              ],
            },
          });

          const forbiddenFields = [
            "request",
            "user",
            "breadcrumbs",
            "extra",
            "server_name",
            "culprit",
          ] as const;

          const forbiddenSubstrings = [
            "PRIVATE-",
            "private-vendor-code",
            "providerCode",
            host.id,
            project.id,
            environment.id,
            thrLegacy.id,
            thrProvider.id,
            thrInterrupted.id,
            "prov-leg",
            "prov-422",
            "prov-int",
            "turn-leg-1",
            "turn-422-1",
            "turn-int-1",
            "Smoke Host",
            "Smoke Project",
            "Legacy Stale Generic Row",
            "Provider 422 Failure",
            "Host Daemon Restarted Live",
            "invalid schema",
            "socket drop",
            "127.0.0.1",
            "/Users/",
            "smoke-owner",
            "192.0.2.123",
            "private-smoke.example",
            "secret=1",
          ];

          for (const event of allEvents) {
            for (const field of forbiddenFields) {
              expect(event).not.toHaveProperty(field);
            }

            const serialized = JSON.stringify(event).toLowerCase();

            for (const needle of forbiddenSubstrings) {
              expect(serialized).not.toContain(needle.toLowerCase());
            }
          }

          for (const req of captured.filter((item) =>
            item.events.some((ev) => asRecord(ev.tags)?.service === "web"),
          )) {
            const rawSerialized = JSON.stringify({
              headers: req.headers,
              events: req.events,
            }).toLowerCase();

            for (const needle of [
              "192.0.2.123",
              "private-smoke.example",
              "secret=1",
              "private-",
            ]) {
              expect(rawSerialized).not.toContain(needle.toLowerCase());
            }
          }
        } finally {
          await closeProcessErrorReporting();
        }
      });
    } finally {
      await new Promise<void>((resolve, reject) =>
        receiver.close((error) => (error ? reject(error) : resolve())),
      );
    }
  });
});
