import { availableModelFixture } from "../helpers/available-models.js";
import { execFileSync } from "node:child_process";
import { mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createHash, createHmac, randomUUID } from "node:crypto";
import { executeAttentionCommand } from "../../src/services/interactions/thread-attention.js";
import { threadQuestionInputSchema, turnScope } from "@omnyo/domain";
import { eq } from "drizzle-orm";
import { expect, it, vi } from "vitest";
import { createFakePluginHost } from "@omnyo/plugin-sdk/testing";
import type { PluginApi } from "@omnyo/plugin-sdk";
import {
  heartbeatSession,
  replaceStoredProviderModelCatalog,
  nativeSessionExclusions,
  threads,
  botReservations,
  ensureCoordinatorStoreId,
  environments,
  getThread,
  isPrivateBotThread,
  listEnvironments,
  assertNativeSessionScope,
} from "@omnyo/db";
import { createInvestigationService } from "../../src/services/threads/pr-investigation-service.js";
import { workAssignmentCore } from "../../src/services/threads/work-assignments.js";
import { createPrivateAskRuntime } from "../../src/services/threads/private-ask.js";
import { createBotSourceRegistry } from "../../src/services/plugins/bot-source-registry.js";
import { installFakePersonalWorkspaceProvider } from "../helpers/environment-provider.js";
import { stubHostArtifact } from "../helpers/provider-registry.js";
import { registerHostRpcResponder } from "../helpers/host-rpc.js";
import {
  seedEvent,
  seedThread,
  seedTurnStarted,
  seedThreadIdentity,
  seedHostSession,
  seedProjectWithSource,
} from "../helpers/seed.js";
import { withTestHarness } from "../helpers/test-app.js";

const path = (file: string) =>
  new URL("../../../../plugins/" + file + ".ts", import.meta.url).pathname;

const ctx = {
  experimental_callerUser: { userId: "local-owner", role: "owner" as const },
  callerSurface: "app" as const,
  experimental_humanActionContext: {
    sessionId: "owner",
    ownerKey: "workspace",
    ownerInteractive: true as const,
    ownerAdminInteractive: true,
    expiresAt: Date.now() + 600000,
  },
};

type View = {
  homeId: string | null;
  hold: string | null;
  requests: Array<{
    id: string;
    phase: string;
    question: string | null;
    answer: { outcome: string } | null;
    threadId: string;
    placement: string;
  }>;
};

type HostModule = {
  default: {
    handlers: Record<
      string,
      (input: unknown, context: unknown) => Promise<unknown>
    >;
  };
};

it
  .runIf(process.platform === "darwin")
  .each([
    "intake",
    "review",
    "private",
    "sentry",
    "publication",
    "interrupted",
    "stale",
    "new-attempt",
    "reassigned",
    "events",
    "connector-revoked",
    "mentions",
    "manual-first",
    "rule-first",
    "scheduled",
    "check",
    "placement",
    "graph",
    "expired",
    "revoked",
    "issued",
  ])(
  "enforces %s Ask access through the registered host and included account",
  (scenario) =>
    withTestHarness(async (h) => {
      const { host, session } = seedHostSession(h.deps);

      const root = join(await realpath(h.deps.config.dataDir), "web");
      await mkdir(root);

      const git = (...args: string[]) =>
        execFileSync(
          "/usr/bin/git",
          [
            "-c",
            "user.name=Fixture",
            "-c",
            "user.email=fixture@example.invalid",
            ...args,
          ],
          {
            cwd: root,
            env: {
              PATH: "/usr/bin:/bin",
              GIT_CONFIG_NOSYSTEM: "1",
              GIT_CONFIG_GLOBAL: "/dev/null",
            },
            encoding: "utf8",
          },
        ).trim();

      git("init", "--initial-branch=main");
      git("remote", "add", "origin", "https://github.com/acme/web.git");
      git("commit", "--allow-empty", "-m", "Green base");
      git("switch", "-c", "feature");
      await writeFile(join(root, "log"), "broken\n");
      git("add", "log");
      git("commit", "-m", "Lint failure");
      const sha = git("rev-parse", "HEAD");

      const { project } = seedProjectWithSource(h.deps, {
        hostId: host.id,
        path: root,
      });

      ensureCoordinatorStoreId(h.db);
      const source = seedThread(h.deps, { projectId: project.id });
      const selected = "approved excerpt";
      const full = "unselected prefix " + selected + " unselected suffix";
      seedTurnStarted(h.deps, {
        threadId: source.id,
        turnId: "turn",
        sequence: 1,
      });
      seedEvent(h.deps, {
        threadId: source.id,
        providerThreadId: "provider-turn",
        sequence: 2,
        type: "item/completed",
        scope: turnScope("turn"),
        data: { item: { type: "agentMessage", id: "m1", text: full } },
      });
      const hash = (s: string) => createHash("sha256").update(s).digest("hex");
      installFakePersonalWorkspaceProvider();
      const fake = createFakePluginHost({ pluginId: "automations" });
      const { api, harness } = fake;
      const clock = vi.spyOn(Date, "now");

      try {
        const [automation, personal, codex, gitHost] = await Promise.all([
          vi.importActual<{ default(api: PluginApi): Promise<void> }>(
            path("automations/src/server"),
          ),
          vi.importActual<HostModule>(
            path("environment-personal-workspace/host"),
          ),
          vi.importActual<HostModule>(path("provider-codex/src/host")),
          vi.importActual<HostModule>(
            new URL(
              "../../../../standalone-plugins/workspace-github/host.ts",
              import.meta.url,
            ).pathname,
          ),
        ]);

        let accountRevision = 1;

        const ids = [
          "automations",
          "sentry",
          "workspace-github",
          "tasks",
          "provider-codex",
          "account-pool",
          "environment-personal-workspace",
        ];

        const rows = ids.map((id) => ({
          id,
          sourceKind: "builtin" as const,
          sourceBuiltinName: id,
          version:
            id === "sentry"
              ? "0.3.10"
              : id === "workspace-github"
                ? "0.2.3"
                : "0.1.0",
          activeArtifactId: null,
          installedAt: 1,
          enabled: true,
          removedAt: null,
          rootDir: "/builtin/" + id,
        }));

        const registry = createBotSourceRegistry({
          installed: (id) => rows.find((r) => r.id === id),
          active: (id) => ({
            handle: rows.find((r) => r.id === id),
            status: "running",
          }),
          checkScope: () => "allowed",
          activeGrantSession: () => true,
          catalog: ids.map((id) => ({ pluginId: id, name: id })),
        });

        const runtime = createPrivateAskRuntime(h.deps, registry);

        const investigations = createInvestigationService(h.deps, runtime);

        const activateInvestigation = new Map<string, () => void>();

        const port = (id: string, plugin: PluginApi) =>
          investigations.bind(
            id,
            () => plugin,
            () => {},
            () => ({ actor: "github/owner", userId: "local-owner" }),
            (f) => {
              activateInvestigation.set(id, f);
              f();
            },
          );

        let investigating = false;
        let fixing = false;
        let rerunDuringReply: (() => void) | undefined;

        const core = runtime.bind(
          () => ({
            actor: "automations/owner",
            userId: "local-owner",
          }),
          undefined,
          (userId, sessionId) => {
            expect([userId, sessionId]).toEqual(["local-owner", "owner"]);

            return { userId, actor: "automations/scheduled" };
          },
        );

        const turns: string[] = [];
        let beforeScheduledReply: (() => Promise<unknown>) | undefined;
        const dataDir = h.deps.config.dataDir;

        for (const row of rows) {
          const registration = registry.candidate(row, row);

          if (row.id === "account-pool")
            registration.directory.registerPrivatePool!({
              async review() {
                return {
                  accountIdentity: "owner",
                  label: "Owner",
                  revision: accountRevision,
                  validUntil: Date.now() + 60000,
                  upstream: "https://fixture.invalid",
                };
              },
              async send(route, instructions, input) {
                expect(runtime.route(route.sessionId)).toEqual(route);
                expect(instructions).toBe("Review selected evidence");
                turns.push(input);
                await beforeScheduledReply?.();

                if (investigating) {
                  rerunDuringReply?.();

                  const message = JSON.stringify(
                    fixing
                      ? { changes: [{ file: "log", content: "fixed\n" }] }
                      : {
                          observed: "lint failed",
                          likelyCause: "A lint rule",
                          uncertainty: "No full log",
                          next: "Inspect the rule",
                          classification: "insufficient-evidence",
                        },
                  );

                  return new Response(
                    "data: " +
                      JSON.stringify({
                        type: "response.output_text.delta",
                        delta: message,
                      }) +
                      '\n\ndata: {"type":"response.completed","response":{"status":"completed"}}\n\n',
                    { headers: { "content-type": "text/event-stream" } },
                  );
                }

                return new Response(
                  'data: {"type":"response.output_text.delta","delta":"Verified reply"}\n\ndata: {"type":"response.completed","response":{"status":"completed"}}\n\n',
                  { headers: { "content-type": "text/event-stream" } },
                );
              },
            });

          if (row.id === "automations") {
            harness.sdk.stub("threads.get", async () => source);
            harness.sdk.stub("threads.message", async () => ({
              message: { messageSeq: 2, text: full },
            }));
            harness.sdk.stub("projects.get", async () => ({
              id: project.id,
              name: project.name,
              kind: "standard",
              createdAt: 1,
              updatedAt: 1,
              gitRemoteUrl: null,
              sources: [],
            }));
            harness.sdk.stub("projects.list", async () => [
              {
                id: project.id,
                name: project.name,
                kind: "standard",
                sources: [{ hostId: host.id }],
              },
            ]);
            harness.sdk.stub("plugins.list", async () => ({ plugins: [] }));
            harness.sdk.stub("system.config", async () => ({
              primaryHostId: host.id,
            }));
            await automation.default({
              ...api,
              experimental_botSources: registration.directory,
              experimental_botSubmissions: core,
              experimental_connectorReady: () => true,
              experimental_investigations: port(row.id, {
                ...api,
                experimental_botSources: registration.directory,
              }),
            });
          }

          registration.bind(row, row.id + "-build");
          h.deps.pluginHostArtifacts.set(row.id, stubHostArtifact(row.id));
        }

        const calls: string[] = [];
        let holdCleanup = false;
        let beforePlacementAck: (() => Promise<unknown>) | undefined;
        registerHostRpcResponder(h, {
          hostId: host.id,
          sessionId: session.id,
          handle: async ({ command }) => {
            if (command.type !== "plugin.host.call")
              throw new Error(command.type);
            expect(command.contributedEnv).toEqual([]);
            calls.push(command.method);

            if (holdCleanup && command.method === "retireProtectedEmpty")
              return { ok: true, result: { output: { removed: false } } };

            const entry =
              command.pluginId === "provider-codex"
                ? codex
                : command.pluginId === "workspace-github"
                  ? gitHost
                  : personal;

            const output = await entry.default.handlers[command.method]!(
              command.input,
              {
                signal: new AbortController().signal,
                experimental_paths: { dataDir },
              },
            );

            if (command.method === "protectedEmpty")
              await beforePlacementAck?.();

            return {
              ok: true,
              result: { output: JSON.parse(JSON.stringify(output)) },
            };
          },
        });
        const db = api.storage.database();

        const target = {
          projectId: project.id,
          assignmentId: "a",
          generation: 1,
        };

        const rpc = (method: string, input: unknown) =>
          harness.callRpc(method, input, ctx);

        async function runEventSweep() {
          const service = harness.behavior.runService("bot-event-sweep");
          service.controller.abort();
          await service.done;
        }

        const inspect = () => rpc("bot_home_inspect", target) as Promise<View>;

        for (let n = 0; n < 20; n++) {
          const id = "bot-" + n,
            assignmentId = n === 0 ? "a" : "a" + n;

          db.prepare("INSERT INTO bot_profiles VALUES(?,?,'active',1,1,?)").run(
            id,
            "workspace",
            id,
          );
          db.prepare("INSERT INTO bot_roles VALUES(?,1,?)").run(
            id,
            JSON.stringify({
              name: "Reviewer",
              role: "Review selected evidence",
              playbook: "",
              handle: id,
              skills: [],
            }),
          );
          db.prepare(
            "INSERT INTO bot_assignments VALUES(?,?,?,1,1,'active',NULL,NULL,?)",
          ).run(
            assignmentId,
            id,
            project.id,
            JSON.stringify({
              instructions: "",
              pinned: false,
              hostId: host.id,
              providerId: "codex",
              model: "gpt-5-mini",
              reasoning: "medium",
              ceiling: "interactive",
              backgroundLimit: 0,
            }),
          );
          expect(
            await rpc("bot_home_inspect", { ...target, assignmentId }),
          ).toMatchObject({ homeId: null, requests: [] });
        }

        expect(calls).toEqual([]);
        expect(h.db.select().from(environments).all()).toHaveLength(0);
        expect((await inspect()).hold).toMatch(/access/);
        const key = { projectId: project.id, operationId: "ask", revision: 1 };
        await rpc("bot_access_save", {
          ...key,
          required: true,
          scope: {
            profileId: "bot-0",
            workspaceId: "workspace",
            assignmentId: "a",
            generation: 1,
            assignmentRevision: 1,
            audience: "private",
            hostId: host.id,
            operation: "private.ask",
            resourceId: project.id,
            accountId: "account",
            organizationId: "account-pool",
            purpose: "private-ask",
            unattended: false,
            rule: null,
          },
        });

        const review = (await rpc("bot_access_review", key)) as {
          connection: { reviewId: string };
        };

        const approved = (await rpc("bot_access_allow", {
          ...key,
          reviewId: review.connection.reviewId,
          duration: "project",
          expiresAt: Date.now() + 3600000,
        })) as { grant: { id: string; revision: number } };

        expect((await inspect()).hold).toBeNull();

        if (scenario === "sentry") {
          const sentry = createFakePluginHost({ pluginId: "sentry" });

          try {
            const row = rows.find((r) => r.id === "sentry")!;
            const registered = registry.candidate(row, row);

            const load = (name: string) =>
              new URL(
                "../../../../standalone-plugins/sentry/src/" + name + ".ts",
                import.meta.url,
              ).pathname;

            const { registerBotIssues } = await vi.importActual<{
              registerBotIssues: (
                api: PluginApi,
                settings: () => Promise<{
                  apiToken: string;
                  apiOrigin: string;
                }>,
                transport: typeof fetch,
              ) => void;
            }>(load("bot-issues"));

            const { WorkflowWebhook } = await vi.importActual<{
              WorkflowWebhook: new (
                api: PluginApi,
                secret: () => Promise<string>,
                scan: () => Promise<void>,
              ) => {
                registerBotWake(): void;
                receive(r: Request): Promise<Response>;
                drain(): Promise<void>;
              };
            }>(load("workflow-webhook"));

            const receiver = new WorkflowWebhook(
              sentry.api,
              async () => "fixture",
              async () => {},
            );

            receiver.registerBotWake();
            let scans = 0;
            registerBotIssues(
              { ...sentry.api, experimental_botSources: registered.directory },
              async () => ({
                apiOrigin: "https://sentry.io",
                apiToken: "fixture",
              }),
              async (raw) => {
                const url = new URL(String(raw));

                if (url.pathname === "/api/0/organizations/acme/projects/")
                  return Response.json([
                    { id: "42", slug: "web", name: "Web" },
                  ]);
                expect(url.pathname).toBe("/api/0/organizations/acme/issues/");
                expect(url.searchParams.get("project")).toBe("42");
                expect(url.searchParams.get("query")).toBe("is:unresolved");
                scans++;

                if (scans === 1) return Response.json([{ id: "incomplete" }]);
                const lastSeen = new Date().toISOString();

                return Response.json([
                  {
                    id: "71",
                    project: { id: "42" },
                    shortId: "WEB-1",
                    level: "error",
                    status: "unresolved",
                    firstSeen: lastSeen,
                    lastSeen,
                    title: "not included",
                  },
                ]);
              },
            );
            registered.bind(row, row.id + "-build");
            harness.sdk.stub(
              "plugins.callRpc",
              async ({ pluginId, method, input }) => {
                expect(pluginId).toBe("sentry");

                return sentry.harness.callRpc(method, input, {
                  callerSurface: "plugin",
                  experimental_caller: {
                    kind: "plugin",
                    pluginId: "automations",
                  },
                  experimental_callerUser: null,
                });
              },
            );
            db.prepare(
              "UPDATE bot_assignments SET local=json_set(local,'$.ceiling','schedule','$.backgroundLimit',2) WHERE id='a'",
            ).run();
            const accessKey = { ...key, operationId: "sentry-scan" };
            await rpc("bot_access_save", {
              ...accessKey,
              required: true,
              scope: {
                profileId: "bot-0",
                workspaceId: "workspace",
                assignmentId: "a",
                generation: 1,
                assignmentRevision: 1,
                audience: "private",
                hostId: host.id,
                operation: "sentry.issues.summary",
                resourceId: "42",
                accountId: "acme",
                organizationId: "acme",
                purpose: "source-read",
                unattended: true,
                rule: null,
              },
            });

            const permission = (await rpc("bot_access_review", accessKey)) as {
              connection: { reviewId: string };
            };

            await rpc("bot_access_allow", {
              ...accessKey,
              reviewId: permission.connection.reviewId,
              duration: "project",
              expiresAt: Date.now() + 3600000,
            });

            const {
              sources: [selectedSource],
            } = (await rpc("bot_event_sources", target)) as {
              sources: { target: object }[];
            };

            const rule = selectedSource!.target;

            const preview = (await rpc("bot_event_rule", {
              ...rule,
              command: { kind: "view" },
            })) as { choices: { level: string; digest: string | null }[] };

            const digest = preview.choices.find(
              (c) => c.level === "notify",
            )!.digest;

            expect(digest).toBeTruthy();
            await rpc("bot_event_rule", {
              ...rule,
              command: { kind: "enable", level: "notify", revision: 0, digest },
            });

            const wake = async (id: string) => {
              const body = JSON.stringify({
                action: "created",
                data: { issue: { id, project: { id: 42 } } },
              });

              const result = await receiver.receive(
                new Request("http://localhost/webhook", {
                  method: "POST",
                  body,
                  headers: {
                    "request-id": "wake",
                    "sentry-hook-signature": createHmac("sha256", "fixture")
                      .update(body)
                      .digest("hex"),
                  },
                }),
              );

              await receiver.drain();

              return result.status;
            };

            const records = db.prepare(
              "SELECT phase,json_extract(event,'$.issueId') issue FROM bot_event_receipts",
            );

            expect(await wake("99")).toBe(202);
            expect(records.all()).toEqual([]);

            const scanState = () =>
              db
                .prepare(
                  "SELECT state FROM bot_grant_calls WHERE operation_key LIKE '%:%' ORDER BY rowid",
                )
                .pluck()
                .all();

            await runEventSweep();
            expect(scanState()).toEqual(["reserved"]);
            expect(records.all()).toEqual([]);
            await runEventSweep();
            expect(scanState()).toEqual(["cancelled"]);
            expect(records.all()).toEqual([]);
            await runEventSweep();
            expect(records.all()).toEqual([{ phase: "done", issue: "71" }]);
            expect(scanState()).toEqual(["cancelled", "completed"]);
            expect(await wake("99")).toBe(202);
            expect(await wake("100")).toBe(409);
            expect(scans).toBe(2);
            expect(turns).toEqual([]);
            expect(records.all()).toHaveLength(1);

            return;
          } finally {
            await sentry.harness.lifecycle.dispose();
          }
        }

        const draft = {
          target,
          operationKey: randomUUID(),
          roleRevision: "1",
          selection: {
            kind: "picked",
            threadId: source.id,
            messageId: "2",
            start: full.indexOf(selected),
            end: full.indexOf(selected) + selected.length,
            digest: hash(selected),
            revision: hash(full),
          },
          sourceThreadId: source.id,
          question: "First",
        };

        const ask = (input: unknown) =>
          rpc("bot_home_ask", input) as Promise<View>;

        if (scenario === "intake") {
          const second = {
            target,
            roleRevision: "1",
            selection: null,
            operationKey: randomUUID(),
            question: "Second",
          };

          const first = {
            ...second,
            operationKey: randomUUID(),
            question: "First",
          };

          const race = await Promise.all([ask(first), ask(second), ask(first)]);
          expect(new Set(race.map((r) => r.homeId)).size).toBe(1);
          await rpc("bot_home_refresh", target);
          const completed = await inspect();
          expect(completed.requests.map((r) => r.phase)).toEqual([
            "completed",
            "completed",
          ]);
          expect(new Set(completed.requests.map((r) => r.threadId)).size).toBe(
            1,
          );
          expect(turns.map((t) => JSON.parse(t).question)).toEqual([
            "First",
            "Second",
          ]);
          expect(
            h.db
              .select()
              .from(botReservations)
              .all()
              .map((row) => row.state.phase),
          ).toEqual(["terminal", "terminal"]);
          expect(await rpc("bot_home_pause", target)).toMatchObject({
            paused: true,
          });
          await expect(
            ask({ ...second, operationKey: randomUUID() }),
          ).rejects.toThrow();
          expect(turns).toHaveLength(2);

          return;
        }

        if (
          ![
            "review",
            "private",
            "stale",
            "publication",
            "interrupted",
            "new-attempt",
            "reassigned",
            "events",
            "connector-revoked",
            "mentions",
            "manual-first",
            "rule-first",
          ].includes(scenario)
        ) {
          const local = new Date(
            Date.now() + (scenario === "expired" ? 180000 : 65000),
          )
            .toISOString()
            .slice(0, 16);

          const due = Date.parse(local + ":00Z");

          const scheduled = {
            target,
            source: {
              kind: "ask",
              local,
              question: "Scheduled once",
              attachments: [
                {
                  id: source.id + "#msg=2",
                  revision: hash(full),
                  selection: {
                    start: draft.selection.start,
                    end: draft.selection.end,
                    digest: hash(selected),
                  },
                },
              ],
            },
            timezone: "UTC",
            missed: "skip",
            delivery: "home",
            maxAgeMs: 86400000,
          };

          const preview = () =>
            rpc("bot_schedule_preview", scheduled) as Promise<{
              revision: string;
            }>;

          await expect(preview()).rejects.toThrow();
          db.prepare(
            "UPDATE bot_assignments SET local=json_set(local,'$.ceiling','schedule','$.backgroundLimit',2,'$.model','schedule-alias') WHERE id='a'",
          ).run();
          await expect(preview()).rejects.toThrow(/grant/);

          if (scenario === "check") {
            const scope = {
              profileId: "bot-0",
              workspaceId: "workspace",
              assignmentId: "a",
              generation: 1,
              assignmentRevision: 1,
              audience: "private",
              hostId: host.id,
              operation: "schedule.input",
              resourceId: source.id + "#msg=2",
              accountId: "workspace",
              organizationId: project.id,
              purpose: "source-read",
              unattended: true,
              rule: null,
            };

            const input = { ...key, operationId: "check" };
            await rpc("bot_access_save", { ...input, required: true, scope });

            const permission = (await rpc("bot_access_review", input)) as {
              connection: { reviewId: string };
            };

            const allow = (reviewId: string) =>
              rpc("bot_access_allow", {
                ...input,
                reviewId,
                duration: "project",
                expiresAt: Date.now() + 3600000,
              }) as Promise<{ grant: { id: string; revision: number } }>;

            const initial = await allow(permission.connection.reviewId);

            const job = (await rpc("automations_create", {
              projectId: project.id,
              name: "Morning checks",
              enabled: false,
              trigger: {
                triggerType: "schedule",
                cron: "* * * * *",
                timezone: "UTC",
              },
              execution: {
                mode: "script",
                interpreter: "sh",
                script: "/usr/bin/grep -Fq -- 'approved'",
              },
              origin: "human",
            })) as { id: string };

            const draft = {
              ...scheduled,
              source: { kind: "job", automationId: job.id },
              inputId: scope.resourceId,
            };

            const { revision } = (await rpc("bot_schedule_preview", draft)) as {
              revision: string;
            };

            const status = (await rpc("bot_schedule_confirm", {
              draft,
              revision,
            })) as { next: { at: number } };

            heartbeatSession(h.db, session.id, status.next.at + 60000);
            clock.mockReturnValue(status.next.at);

            try {
              await rpc("automations_run", {
                projectId: project.id,
                automationId: job.id,
                idempotencyKey: "once",
              });
              expect(
                await rpc("bot_schedule_list", {
                  projectId: project.id,
                  assignmentId: "a",
                }),
              ).toMatchObject({
                schedules: [
                  {
                    runs: [
                      {
                        phase: "succeeded",
                        delivered: true,
                        result: "Check met.",
                      },
                    ],
                  },
                ],
              });
              expect(
                h.db
                  .select()
                  .from(botReservations)
                  .all()
                  .map((row) => row.intent.kind)
                  .sort(),
              ).toEqual(["check", "source"]);
              expect(turns).toEqual([]);
              expect(h.db.select().from(environments).all()).toEqual([]);
              await rpc("bot_access_revoke", {
                ...input,
                grantId: initial.grant.id,
                grantRevision: initial.grant.revision,
              });

              const list = () =>
                rpc("bot_schedule_list", {
                  projectId: project.id,
                  automationId: job.id,
                });

              expect(await list()).toMatchObject({
                schedules: [],
                recovery: [{ automationId: job.id, revision, action: "pause" }],
              });
              expect(JSON.stringify(await list())).not.toContain("Check met.");
              await rpc("bot_schedule_control", {
                projectId: project.id,
                automationId: job.id,
                revision,
                action: "pause",
                requestId: randomUUID(),
              });
              expect(await list()).toMatchObject({
                schedules: [],
                jobs: [{ id: job.id }],
                recovery: [{ action: "review" }],
              });
              await expect(
                rpc("bot_schedule_preview", draft),
              ).rejects.toThrow();

              const renewed = (await rpc(
                "bot_access_review",
                input,
              )) as typeof permission;

              const fresh = await allow(renewed.connection.reviewId);

              const review = (await rpc("bot_schedule_preview", draft)) as {
                revision: string;
              };

              expect(review.revision).not.toBe(revision);
              expect(JSON.stringify(review)).not.toContain(initial.grant.id);
              await expect(
                rpc("bot_schedule_confirm", {
                  draft,
                  revision: review.revision,
                }),
              ).resolves.toMatchObject({
                automationId: job.id,
                phase: "active",
                runs: [],
                review: { access: { grantId: fresh.grant.id } },
              });
              expect(h.db.select().from(botReservations).all()).toHaveLength(2);
              expect(await inspect()).toMatchObject({ scheduledReplies: [] });
              h.db
                .update(threads)
                .set({ archivedAt: Date.now() })
                .where(eq(threads.id, source.id))
                .run();
              expect(await inspect()).toMatchObject({ scheduledReplies: [] });
            } finally {
              clock.mockRestore();
            }

            return;
          }

          const catalog = (providerId: string, alias: string) =>
            replaceStoredProviderModelCatalog(h.db, {
              row: {
                hostId: host.id,
                providerId,
                scopeKey: "",
                fingerprint: "scheduled-" + providerId,
                modelsJson: JSON.stringify([
                  {
                    ...availableModelFixture({
                      model: "schedule-model-" + providerId,
                    }),
                    id: alias,
                  },
                ]),
                selectedOnlyModelsJson: "[]",
                fetchedAt: Date.now(),
              },
              pruneWorkspaceRowsFetchedBefore: null,
            });

          catalog("codex", "schedule-alias");
          const background = { ...key, operationId: "scheduled" };
          await rpc("bot_access_save", {
            ...background,
            required: true,
            scope: {
              profileId: "bot-0",
              workspaceId: "workspace",
              assignmentId: "a",
              generation: 1,
              assignmentRevision: 1,
              audience: "private",
              hostId: host.id,
              operation: "private.ask",
              resourceId: project.id,
              accountId: "account",
              organizationId: "account-pool",
              purpose: "private-ask",
              unattended: true,
              rule: null,
            },
          });

          const permission = (await rpc("bot_access_review", background)) as {
            connection: { reviewId: string };
          };

          const allowed = (await rpc("bot_access_allow", {
            ...background,
            reviewId: permission.connection.reviewId,
            duration: "project",
            expiresAt:
              scenario === "expired" ? due - 1000 : Date.now() + 3600000,
          })) as { grant: { id: string; revision: number } };

          if (scenario === "graph") {
            const sm = createFakePluginHost({ pluginId: "state-machines" });

            try {
              const modulePath = (name: string) =>
                new URL(
                  "../../../../standalone-plugins/state-machines/src/imported/" +
                    name +
                    ".ts",
                  import.meta.url,
                ).pathname;

              const [
                { ImportedWorkflowService },
                { importedWorkflowHandlers },
                { createImportedTextRunner },
              ] = await Promise.all([
                vi.importActual<{
                  ImportedWorkflowService: new (
                    database: typeof db,
                    runner: object,
                  ) => object;
                }>(modulePath("service")),
                vi.importActual<{
                  importedWorkflowHandlers: (
                    service: object,
                  ) => Record<
                    string,
                    (input: unknown, ctx: object) => Promise<unknown>
                  >;
                }>(modulePath("rpc")),
                vi.importActual<{
                  createImportedTextRunner: (api: PluginApi) => object;
                }>(modulePath("provider")),
              ]);

              const graphDb = sm.api.storage.database();

              const service = new ImportedWorkflowService(
                graphDb,
                createImportedTextRunner(sm.api),
              );

              const handlers = importedWorkflowHandlers(service);
              sm.harness.sdk.stub(
                "plugins.callRpc",
                async ({ method, input }) => {
                  if (method === "workflowModelCapabilities")
                    return { available: true };

                  if (
                    !["bot_workflow_verify", "bot_workflow_text"].includes(
                      method,
                    )
                  )
                    throw new Error("Unreviewed provider");

                  return harness.callRpc(method, input, {
                    experimental_caller: {
                      kind: "plugin",
                      pluginId: "state-machines",
                    },
                  });
                },
              );
              harness.sdk.stub("plugins.callRpc", async ({ method, input }) =>
                handlers[method]!(input, {
                  experimental_caller: {
                    kind: "plugin",
                    pluginId: "automations",
                  },
                  experimental_signal: new AbortController().signal,
                }),
              );
              const projectId = project.id;

              const review = (await rpc("workflow_inspect", {
                kind: "file",
                text: JSON.stringify({
                  schemaVersion: 1,
                  revision: 1,
                  title: "Private reviews",
                  description: "Review selected notes",
                  skills: [],
                  inputs: [{ id: "notes", label: "Notes", type: "text" }],
                  trigger: {
                    kind: "weekly",
                    weekday: 1,
                    time: "09:00",
                    timezone: "UTC",
                  },
                  flow: {
                    kind: "graph",
                    engine: "restricted",
                    startStepId: "one",
                    steps: [
                      {
                        kind: "model",
                        id: "one",
                        prompt: "Summarize notes.",
                        nextStepId: "two",
                      },
                      {
                        kind: "model",
                        id: "two",
                        prompt: "Review summary.",
                        nextStepId: "end",
                      },
                      { kind: "export", id: "end" },
                    ],
                  },
                }),
              })) as {
                reviewId: string;
                packageDigest: string;
                executionDigest: string;
              };

              const copy = (await rpc("workflow_install", {
                projectId,
                reviewId: review.reviewId,
                packageDigest: review.packageDigest,
                requestId: "install",
              })) as { importId: string };

              const job = { projectId, importId: copy.importId };
              await rpc("workflow_bind", {
                ...job,
                expectedRevision: 0,
                bindings: {
                  hostId: host.id,
                  providerId: "codex",
                  model: "schedule-alias",
                  inputs: { notes: "Approved notes" },
                },
              });
              await rpc("workflow_preview", job);
              await rpc("workflow_confirm", {
                ...job,
                expectedRevision: 1,
                executionDigest: review.executionDigest,
              });

              const { automationId } = (await rpc("workflow_enable", job)) as {
                automationId: string;
              };

              const draft = {
                ...scheduled,
                source: { kind: "job", automationId, cron: "* * * * *" },
              };

              const { revision } = (await rpc(
                "bot_schedule_preview",
                draft,
              )) as { revision: string };

              const status = (await rpc("bot_schedule_confirm", {
                draft,
                revision,
              })) as { next: { at: number } };

              heartbeatSession(h.db, session.id, status.next.at + 60000);

              clock.mockReturnValue(status.next.at);

              try {
                await rpc("workflow_run", { ...job, requestId: "due" });
                await rpc("automations_run", {
                  projectId,
                  automationId,
                  idempotencyKey: "due",
                });
                expect(turns).toHaveLength(2);
                expect(turns[0]).toContain("Summarize notes.");
                expect(turns[1]).toContain("Review summary.");
                expect(await inspect()).toMatchObject({
                  scheduledReplies: [
                    {
                      title: "Private reviews",
                      result: expect.stringContaining("Verified reply"),
                    },
                  ],
                });
                expect(
                  graphDb
                    .prepare("SELECT count(*) n FROM sm_imported_runs")
                    .get(),
                ).toEqual({ n: 1 });
                expect(
                  h.db
                    .select()
                    .from(botReservations)
                    .all()
                    .map((row) => row.intent.rule?.id),
                ).toEqual([automationId, automationId]);
              } finally {
                clock.mockRestore();
              }
            } finally {
              await sm.harness.dispose();
            }

            return;
          }

          const confirm = async () => {
            const { revision } = await preview();

            return rpc("bot_schedule_confirm", {
              draft: scheduled,
              revision,
            }) as Promise<{ automationId: string }>;
          };

          const { automationId } = await confirm();
          expect(await confirm()).toMatchObject({ automationId });
          expect(turns).toEqual([]);
          heartbeatSession(h.db, session.id, due + 60000);
          clock.mockReturnValue(due);

          try {
            const run = () =>
              rpc("automations_run", {
                projectId: project.id,
                automationId,
                idempotencyKey: "due",
              });

            if (
              scenario === "expired" ||
              scenario === "revoked" ||
              scenario === "issued"
            ) {
              const revoke = () =>
                rpc("bot_access_revoke", {
                  ...background,
                  grantId: allowed.grant.id,
                  grantRevision: allowed.grant.revision,
                });

              if (scenario === "revoked") await revoke();

              if (scenario === "issued") beforeScheduledReply = revoke;
              await run();
              expect(turns).toHaveLength(scenario === "issued" ? 1 : 0);

              const restricted = () =>
                rpc("bot_schedule_list", {
                  projectId: project.id,
                  assignmentId: "a",
                }) as Promise<{
                  recovery: {
                    automationId: string;
                    revision: string;
                    action: string;
                  }[];
                }>;

              const view = await restricted();
              const action = scenario === "issued" ? "reconcile" : "cancel";
              expect(view).toMatchObject({
                schedules: [],
                recovery: [{ automationId, action }],
              });
              expect(JSON.stringify(view)).not.toMatch(
                /Scheduled once|Verified reply|schedule-alias|#msg=|account-pool/,
              );

              const command = {
                ...view.recovery[0],
                projectId: project.id,
                requestId: randomUUID(),
              };

              await expect(
                rpc("bot_schedule_control", command),
              ).resolves.toBeNull();
              await expect(
                rpc("bot_schedule_control", command),
              ).resolves.toBeNull();
              expect(await restricted()).toMatchObject({
                schedules: [],
                recovery: [],
              });
              expect(await inspect()).toMatchObject({ scheduledReplies: [] });
              expect(
                db.prepare("SELECT phase FROM bot_schedules").get(),
              ).toEqual({
                phase: scenario === "issued" ? "finished" : "cancelled",
              });
              expect(
                db.prepare("SELECT phase FROM bot_schedule_runs").get(),
              ).toEqual({
                phase: scenario === "issued" ? "failed" : "skipped",
              });
              expect(
                db
                  .prepare("SELECT COUNT(*) FROM bot_schedule_inbox")
                  .pluck()
                  .get(),
              ).toBe(0);
              expect(turns).toHaveLength(scenario === "issued" ? 1 : 0);

              return;
            }

            if (scenario === "placement") {
              const { revision } = db
                .prepare<[], { revision: string }>(
                  "SELECT revision FROM bot_schedules",
                )
                .get()!;

              beforePlacementAck = () =>
                rpc("bot_schedule_control", {
                  projectId: project.id,
                  automationId,
                  requestId: "8bb55c6e-0993-4f4f-9777-f6e387047df4",
                  action: "pause",
                  revision,
                });
              await run();
              expect(turns).toEqual([]);
              expect(
                db.prepare("SELECT phase,started FROM bot_schedule_runs").get(),
              ).toEqual({ phase: "failed", started: null });
              expect(calls).toContain("retireProtectedEmpty");
              expect(
                db
                  .prepare("SELECT cleanup_pending FROM bot_schedule_calls")
                  .all(),
              ).toEqual([{ cleanup_pending: 0 }]);
              expect(
                h.db
                  .select()
                  .from(botReservations)
                  .all()
                  .filter((r) => r.intent.kind === "turn"),
              ).toEqual([]);

              return;
            }

            db.prepare(
              "INSERT INTO bot_roles SELECT profile_id,2,json_set(role,'$.role','New instructions') FROM bot_roles WHERE profile_id='bot-0' AND revision=1",
            ).run();
            db.prepare(
              "UPDATE bot_profiles SET role_revision=2 WHERE id='bot-0'",
            ).run();
            catalog("codex", "replacement");
            catalog("claude-code", "schedule-alias");
            await run();
            await run();
            expect(turns).toEqual([]);
            expect(h.db.select().from(botReservations).all()).toEqual([]);
            expect(
              db.prepare("SELECT started,reason FROM bot_schedule_runs").all(),
            ).toEqual([
              { started: null, reason: expect.stringContaining("Held") },
            ]);
            catalog("codex", "schedule-alias");
            accountRevision++;
            await run();
            expect(h.db.select().from(botReservations).all()).toEqual([]);
            expect(calls).toEqual([]);
            accountRevision--;
            await run();
            await run();

            const list = () =>
              rpc("bot_schedule_list", {
                projectId: project.id,
                assignmentId: "a",
              });

            expect(await inspect()).toMatchObject({
              scheduledReplies: [
                { title: "Scheduled once", result: "Verified reply" },
              ],
            });
            const view = await list();
            expect(view, JSON.stringify({ calls, turns })).toMatchObject({
              schedules: [
                {
                  phase: "finished",
                  runs: [
                    {
                      phase: "succeeded",
                      delivered: true,
                      result: "Verified reply",
                    },
                  ],
                },
              ],
            });
            expect(turns).toHaveLength(1);
            expect(JSON.parse(turns[0]!)).toMatchObject({
              question: "Scheduled once",
              evidence: [{ text: selected }],
            });
            expect(turns[0]).not.toContain("unselected");
            const rows = h.db.select().from(botReservations).all();
            const parent = rows.find((r) => r.intent.kind === "check")!;
            expect(parent.state).toMatchObject({
              phase: "terminal",
              outcome: "completed",
            });
            expect(
              rows.find((r) => r.intent.kind === "source")?.intent,
            ).toMatchObject({ parentId: parent.id, rootId: parent.id });
            expect(
              rows.filter((r) => r.intent.kind === "turn").map((r) => r.intent),
            ).toMatchObject([
              {
                mode: "unattended",
                roleRevision: 1,
                route: { model: "schedule-alias" },
                rule: { id: automationId },
              },
            ]);
            expect(
              db.prepare("SELECT count(*) n FROM bot_schedule_inbox").get(),
            ).toEqual({ n: 1 });
            catalog("codex", "replacement");
            catalog("claude-code", "schedule-alias");
            scheduled.source.local = new Date(due + 60000)
              .toISOString()
              .slice(0, 16);
            await expect(preview()).rejects.toThrow();
            expect(turns).toHaveLength(1);
            await rpc("bot_access_revoke", {
              ...background,
              grantId: allowed.grant.id,
              grantRevision: allowed.grant.revision,
            });
            expect(await inspect()).toMatchObject({ scheduledReplies: [] });
            expect(JSON.stringify(await list())).not.toContain(
              "Verified reply",
            );
          } finally {
            clock.mockRestore();
          }

          return;
        }

        const first = await ask(draft);
        expect(
          first.requests[0],
          JSON.stringify({ calls, turns }),
        ).toMatchObject({
          phase: "completed",
          answer: { outcome: "Verified reply" },
          placement: expect.stringMatching(/removed/),
        });
        expect(await ask(draft)).toEqual(first);
        expect(first.requests[0]).toMatchObject({
          checkpoint: {
            objective: "First",
            result: "Verified reply",
            artifacts: [],
          },
        });
        expect(
          await rpc("bot_home_targets", {
            threadId: source.id,
            statusOnly: true,
          }),
        ).toMatchObject([{ target, hasConversation: true }]);
        h.db
          .update(threads)
          .set({ archivedAt: Date.now() })
          .where(eq(threads.id, source.id))
          .run();
        expect((await inspect()).requests[0]).toMatchObject({
          phase: "restricted",
          answer: null,
          excerpt: null,
        });
        expect(
          await rpc("bot_home_targets", {
            threadId: source.id,
            statusOnly: true,
          }),
        ).toEqual([]);
        holdCleanup = true;

        const next = await ask({
          target,
          roleRevision: "1",
          selection: null,
          operationKey: randomUUID(),
          question: "Second",
        });

        expect(next.homeId).toBe(first.homeId);
        expect(next.requests.map((r) => r.phase)).toEqual([
          "restricted",
          "completed",
        ]);
        const id = first.requests[0]!.threadId;
        expect(next.requests[1]!.threadId).toEqual(id);
        expect(isPrivateBotThread(h.db, id)).toBe(true);
        expect(getThread(h.db, id)?.projectId).toBe(project.id);
        expect((await h.app.request("/api/v1/threads/" + id)).status).toBe(404);
        expect(() =>
          assertNativeSessionScope(
            h.db,
            {
              hostId: host.id,
              providerId: "codex",
              sourceProviderThreadId: id,
            },
            "local-owner",
            "/.omnyo-protected/" + id,
          ),
        ).toThrow();
        expect(
          h.db
            .select()
            .from(botReservations)
            .all()
            .map((row) => row.state.phase),
        ).toEqual(["terminal", "terminal"]);
        expect(turns.map((t) => JSON.parse(t))).toEqual([
          {
            question: "First",
            evidence: [
              { id: "excerpt", revision: expect.any(String), text: selected },
            ],
          },
          { question: "Second", evidence: [] },
        ]);
        expect(calls).toEqual(
          Array(2)
            .fill([
              "protectedEmpty",
              "preparePrivateTurn",
              "retireProtectedEmpty",
            ])
            .flat(),
        );
        expect(next.requests[1]?.placement).toMatch(/pending/);
        await expect(
          rpc("bot_home_close", { target, homeId: next.homeId, transfer: [] }),
        ).rejects.toThrow();
        holdCleanup = false;
        const checked = (await rpc("bot_home_refresh", target)) as View;
        expect(checked.requests[1]?.placement).toMatch(/removed/);
        expect(calls.slice(6)).toEqual(["retireProtectedEmpty"]);
        expect(
          h.db
            .select()
            .from(environments)
            .all()
            .map((row) => row.status),
        ).toEqual(["destroyed", "destroyed"]);
        expect(listEnvironments(h.db)).toHaveLength(0);
        const nativeId = randomUUID();
        seedThreadIdentity(h.deps, {
          threadId: id,
          providerThreadId: nativeId,
          environmentId: getThread(h.db, id)?.environmentId ?? null,
        });

        const visible = await h.app.request(
          "/api/v1/threads/native-sessions?hostId=" +
            host.id +
            "&providerId=codex",
        );

        expect(visible.status).toBe(200);
        expect(await visible.text()).not.toContain(nativeId);

        const exclusions = [
          ...nativeSessionExclusions(h.db, "new-host", "local-owner"),
        ];

        expect(() =>
          assertNativeSessionScope(
            h.db,
            {
              hostId: "new-host",
              providerId: "codex",
              sourceProviderThreadId: nativeId,
            },
            "local-owner",
            "/new/rollout.jsonl",
          ),
        ).toThrow();
        await verifyImporter(nativeId, exclusions);
        investigating = true;

        let attempt = 1;
        let completedAt = new Date(Date.now() - 10000).toISOString();
        const projectId = project.id;

        const repo = {
          private: false,
          visibility: "public",
          id: 37,
          owner: { id: 42 },
          full_name: "acme/web",
          fork: false,
        };

        const sdk = {
          projects: {
            list: async () => [
              {
                id: projectId,
                name: "Web",
                kind: "standard",
                sources: [{ type: "local_path", hostId: host.id, path: root }],
              },
            ],
          },
          hosts: { list: async () => [{ id: host.id, status: "connected" }] },
          system: { config: async () => ({ primaryHostId: host.id }) },
          plugins: {
            list: async () => ({ plugins: [] }),
            getSettings: async () => ({ ok: true, schema: {}, values: {} }),
          },
        };

        let merged = false;
        let resolved = false;
        let overlap = false;
        let comment = "Check the missing fixture";
        const mergeSha = "1".repeat(40);
        let onRead: (() => Promise<void>) | undefined;

        let commentBody = "@bot-0 Please explain the check.";
        let mentionReads = 0;

        const writes: string[] = [];
        const approvals = new Set<string>();
        let afterPush: (() => Promise<unknown>) | undefined;
        let signal: (nonce: string) => Promise<void>;
        const newHead = "a".repeat(40);

        const github = createFakePluginHost({
          pluginId: "workspace-github",
          sdk,
          settings: { connection: "personal" },
          experimental_callHostRpc: async (call) => {
            if (call.method === "confirmBotHandoff") {
              const { nonce, allow } = call.input as {
                nonce: string;
                allow: boolean;
              };

              if (allow) approvals.add(nonce);

              return null;
            }

            if (call.method === "personalBotDraft") {
              const { nonce, job } = call.input as {
                nonce: string;
                job: {
                  kind: string;
                  seed: object;
                  change: {
                    patch: string;
                    retained: { tree: string; files: string[] };
                  };
                };
              };

              expect(call.hostId).toBe(host.id);

              if (job.kind === "preview") {
                expect(job.change.patch).toContain("+fixed");

                return {
                  kind: "preview",
                  intent: {
                    ...job.seed,
                    ...job.change.retained,
                    publishedHead: newHead,
                  },
                };
              }

              if (!["push", "draft"].includes(job.kind))
                throw new Error("Unreviewed operation");
              await signal(nonce);

              if (!approvals.delete(nonce)) throw new Error("Denied handoff");
              writes.push(job.kind);

              if (job.kind === "push") {
                await afterPush?.();

                return { kind: "push", head: newHead };
              }

              return { kind: "draft", number: 87, head: newHead };
            }

            if (call.method === "authStatus")
              return { state: "ready", error: null };

            if (call.method === "discover")
              return {
                repos: [{ repo: repo.full_name, path: root }],
                problems: [],
              };
            const { args } = call.input as { args: string[] };
            const endpoint = args[1]!;
            const json = (data: unknown) => ({ stdout: JSON.stringify(data) });

            if (
              endpoint === "graphql" &&
              args[4]?.includes("query GitHubMentions")
            ) {
              expect(args.slice(0, 4)).toEqual([
                "api",
                "graphql",
                "--include",
                "-f",
              ]);
              const pageInfo = { hasNextPage: false, endCursor: null };
              const empty = { pageInfo, nodes: [] };
              mentionReads++;

              const item = {
                id: "pr",
                number: 84,
                reviews: empty,
                reviewThreads: empty,
                comments: {
                  pageInfo,
                  nodes: [
                    {
                      id: "C1",
                      body: commentBody,
                      updatedAt: completedAt,
                      url: "https://github.com/acme/web/pull/84#issuecomment-1",
                      author: { __typename: "User", id: "mia", login: "Mia" },
                      isMinimized: false,
                    },
                  ],
                },
              };

              return {
                stdout:
                  "HTTP/2 200 OK\nServer: Mock\n\n" +
                  JSON.stringify({
                    data: {
                      viewer: { id: "U9", databaseId: 9 },
                      repository: {
                        databaseId: 37,
                        nameWithOwner: repo.full_name,
                        item,
                      },
                    },
                  }),
              };
            }

            if (endpoint === "graphql" && args[5]?.includes("openIssues")) {
              const empty = { nodes: [] };

              return json({
                data: {
                  repository: {
                    nameWithOwner: repo.full_name,
                    hasIssuesEnabled: true,
                    viewerPermission: "READ",
                    openIssues: empty,
                    closedIssues: empty,
                    openPrs: empty,
                    closedPrs: empty,
                  },
                },
              });
            }

            if (
              endpoint === "graphql" &&
              args.some((a) => a.startsWith("query=query PrivateReview"))
            ) {
              await onRead?.();
              const pageInfo = { hasNextPage: false };

              const feedback = {
                id: "C1",
                bodyText: comment,
                author: { login: "reviewer-two" },
                state: "SUBMITTED",
                url: "https://github.com/acme/web/pull/84#discussion_r1",
                updatedAt: "2026-10-14T01:00:00Z",
              };

              return json({
                data: {
                  repository: {
                    databaseId: repo.id,
                    nameWithOwner: repo.full_name,
                    pullRequest: {
                      id: "pr",
                      number: 84,
                      headRefOid: sha,
                      isDraft: false,
                      baseRefOid: "b".repeat(40),
                      mergeable: merged ? "MERGEABLE" : "CONFLICTING",
                      updatedAt: feedback.updatedAt,
                      state: merged ? "MERGED" : "OPEN",
                      reviewDecision: "CHANGES_REQUESTED",
                      mergedAt: merged ? "2026-10-15T00:00:00Z" : null,
                      mergeCommit: merged ? { oid: mergeSha } : null,
                      reviewThreads: {
                        pageInfo,
                        nodes: [
                          {
                            id: "R1",
                            isResolved: resolved,
                            isOutdated: false,
                            comments: {
                              pageInfo,
                              nodes: [
                                feedback,
                                feedback,
                                {
                                  ...feedback,
                                  id: "C2",
                                  author: { login: "dev" },
                                },
                              ],
                            },
                          },
                        ],
                      },
                    },
                  },
                },
              });
            }

            if (endpoint === "user") return json({ id: 9, login: "dev" });

            if (endpoint === "repos/acme/web") return json(repo);

            if (endpoint.startsWith("repos/acme/web/pulls/84/files?"))
              return json([
                { filename: "log", patch: "@@ -0,0 +1 @@\n+broken" },
              ]);

            if (endpoint === "repos/acme/web/pulls/84")
              return json({
                number: 84,
                node_id: "pr",
                head: { repo, ref: "feature", sha },
                base: { repo },
                state: merged ? "closed" : "open",
                draft: false,
                merged,
                updated_at: "2026-10-14T01:00:00Z",
              });

            if (endpoint.includes("/actions/runs?"))
              return json({
                total_count: 1,
                workflow_runs: [
                  {
                    id: 14,
                    head_branch: "feature",
                    head_sha: sha,
                    head_repository: repo,
                    workflow_id: 5,
                    run_number: 6,
                    run_attempt: attempt,
                    check_suite_id: 29,
                    status: "completed",
                    conclusion: "failure",
                  },
                ],
              });

            if (endpoint.includes("/actions/runs/14/jobs?"))
              return json({
                total_count: 1,
                jobs: [
                  {
                    id: attempt,
                    completed_at: completedAt,
                    run_id: 14,
                    run_attempt: attempt,
                    head_sha: sha,
                    name: "lint",
                    status: "completed",
                    conclusion: "failure",
                    check_run_url:
                      "https://api.github.com/repos/acme/web/check-runs/" +
                      (90 + attempt),
                    steps: [
                      { name: "Run lint", number: 3, conclusion: "failure" },
                    ],
                  },
                ],
              });

            if (
              endpoint.includes("/check-runs/91/annotations?") ||
              endpoint.includes("/check-runs/92/annotations?") ||
              endpoint.includes("/check-runs/93/annotations?") ||
              endpoint.includes("/check-runs/94/annotations?")
            )
              return json([
                {
                  annotation_level: "failure",
                  message: "Fixture missing",
                  path: "log",
                  start_line: 1,
                },
                {
                  annotation_level: "notice",
                  message: "Unrelated",
                  path: "other",
                  start_line: 2,
                },
              ]);

            if (endpoint.includes("/check-runs?"))
              return json({ total_count: 0, check_runs: [] });

            if (endpoint.includes("/statuses?")) return json([]);
            throw new Error("Unreviewed operation");
          },
        });

        signal = (nonce) =>
          github.harness.behavior.experimental_emitHostSignal(
            host.id,
            "draftReady",
            { nonce },
          );
        let tasks = createFakePluginHost({ pluginId: "tasks", sdk });

        try {
          const internal = (pluginId: string) => ({
            experimental_caller: { kind: "plugin" as const, pluginId },
          });

          github.harness.sdk.stub(
            "plugins.callRpc",
            async ({ pluginId, method, input }) => {
              if (
                pluginId === "state-machines" &&
                method === "sm_github_overlap"
              )
                return { ok: true, value: overlap };

              if (method !== "resolveGithubLaunchIntent")
                throw new Error(method);

              return (pluginId === "tasks" ? tasks.harness : harness).callRpc(
                method,
                input,
                internal("workspace-github"),
              );
            },
          );

          let interruptAttach = false;

          for (const [client, plugin] of [
            [harness, "automations"],
            [tasks.harness, "tasks"],
          ] as const) {
            client.sdk.stub("plugins.callRpc", async ({ method, input }) => {
              const command: unknown = input;

              if (
                method === "githubLaunch" &&
                interruptAttach &&
                command &&
                typeof command === "object" &&
                "action" in command &&
                command.action === "attach"
              ) {
                interruptAttach = false;
                throw new Error("Interrupted before attachment");
              }

              return github.harness.callRpc(method, input, internal(plugin));
            });
          }

          const activate = async (
            client: PluginApi,
            plugin: string,
            filename: string,
            options?: unknown,
          ) => {
            const row = rows.find((r) => r.id === plugin)!;
            const registration = registry.candidate(row, row);

            const mod = await vi.importActual<{
              default(api: PluginApi, options?: unknown): Promise<void>;
            }>(
              new URL("../../../../" + filename + ".ts", import.meta.url)
                .pathname,
            );

            await mod.default(
              {
                ...client,
                experimental_connectorReady: () => true,
                experimental_botSources: registration.directory,
                experimental_investigations: port(plugin, client),
              },
              options,
            );
            registration.bind(row, row.id + "-build");
          };

          const personalProvider = {
            status: async () => ({
              connected: false,
              personalFallbackAllowed: true,
              appSlug: null,
              repositories: [],
            }),
          };

          Object.defineProperty(github.api.server, "experimental_githubApp", {
            configurable: true,
            value: personalProvider,
          });
          await activate(
            github.api,
            "workspace-github",
            "standalone-plugins/workspace-github/server",
          );
          const watchKey = { projectId, operationId: "checks", revision: 1 };
          await rpc("bot_access_save", {
            ...watchKey,
            required: true,
            scope: {
              profileId: "bot-0",
              workspaceId: "workspace",
              assignmentId: "a",
              generation: 1,
              assignmentRevision: 1,
              audience: "private",
              hostId: host.id,
              operation: "github.checks.read",
              resourceId: "github:37:acme/web#84",
              organizationId: "42",
              accountId: "personal:9",
              purpose: "Watch CI",
              unattended: true,
              rule: null,
            },
          });

          const permission = (await rpc("bot_access_review", watchKey)) as {
            connection: { reviewId: string };
          };

          const { grant } = (await rpc("bot_access_allow", {
            ...watchKey,
            reviewId: permission.connection.reviewId,
            duration: "project",
            expiresAt: Date.now() + 3600000,
          })) as { grant: { id: string; revision: number } };

          const watch = (await github.harness.callRpc(
            "privateChecks",
            {
              repo: repo.full_name,
              number: 84,
              projectId,
              command: {
                kind: "watch",
                projectId,
                grantId: grant.id,
                grantRevision: grant.revision,
              },
            },
            ctx,
          )) as {
            watches: {
              watchId: string;
              epoch: number;
              evidence: { checks: { revision: string }[] };
            }[];
          };

          const { watchId, epoch, evidence } = watch.watches[0]!;
          const revision = evidence.checks[0]!.revision;

          async function allowEvidence(
            kind: "diff" | "logs" | "reviews",
            background = false,
          ) {
            const evidenceKey = {
              ...watchKey,
              operationId: background ? "event-" + kind : kind,
            };

            await rpc("bot_access_save", {
              ...evidenceKey,
              required: true,
              scope: {
                profileId: "bot-0",
                workspaceId: "workspace",
                assignmentId: "a",
                generation: 1,
                assignmentRevision: 1,
                audience: "private",
                hostId: host.id,
                operation: "github." + kind + ".read",
                resourceId: "github:37:acme/web#84",
                organizationId: "42",
                accountId: "personal:9",
                purpose: kind === "reviews" ? "private-review" : "private-ask",
                unattended: background,
                rule: null,
              },
            });

            const evidencePermission = (await rpc(
              "bot_access_review",
              evidenceKey,
            )) as { connection: { reviewId: string } };

            const granted = (await rpc("bot_access_allow", {
              ...evidenceKey,
              reviewId: evidencePermission.connection.reviewId,
              duration: "project",
              expiresAt: Date.now() + 3600000,
            })) as { grant: { id: string; revision: number } };

            return {
              ...evidenceKey,
              grantId: granted.grant.id,
              grantRevision: granted.grant.revision,
            };
          }

          const selection = {
            watchId,
            head: sha,
            revision,
            epoch,
            home: false,
          };

          const edit = (action: object) =>
            github.harness.callRpc(
              "privateInvestigation",
              { ...selection, action },
              ctx,
            );

          expect(await edit({ kind: "review" })).toMatchObject({
            kind: "held",
          });
          await allowEvidence("logs");

          const selectedBot = { ...target, profileId: "bot-0" };
          expect(
            await rpc("botSuggestionTargets", { projectId }),
          ).toContainEqual(expect.objectContaining(selectedBot));

          const inbox = async (
            work: { reference: string; expiresAt: number } | null,
          ) =>
            rpc("botSuggestions", { target: selectedBot, work }) as Promise<{
              suggestions: {
                pin: { key: string; revision: number; binding: string };
                shareable?: boolean;
              }[];
              problems: string[];
            }>;

          async function suggestion(
            work: { reference: string; expiresAt: number } | null,
          ) {
            const { suggestions, problems } = await inbox(work);
            expect(suggestions).toHaveLength(1);

            if (!work) expect(problems).toContain("Work");
            const pin = suggestions[0]!.pin;
            const input = { target: selectedBot, work, pin };

            const review = (await rpc("botSuggestionAction", {
              ...input,
              command: work ? "publish" : "review",
            })) as {
              check: {
                watchId: string;
                head: string;
                epoch: number;
                revision: string;
              };
            };

            expect(review).toMatchObject({
              state: "review",
              action: work ? "publish" : "investigate",
              check: { watchId, head: sha, revision, epoch },
            });

            return { input, check: review.check };
          }

          const run = async (taskId?: string) => {
            const selection = {
              ...(taskId
                ? { watchId, epoch, revision, head: sha }
                : (await suggestion(null)).check),
              home: !!taskId,
              taskId,
            };

            const invoke = (action: object) =>
              github.harness.callRpc(
                "privateInvestigation",
                { ...selection, action },
                ctx,
              );

            const preview = (await invoke({ kind: "review" })) as {
              review: { decisionId: string };
            };

            expect(preview).toMatchObject({ kind: "finding", head: sha });

            const decision = {
              kind: "diagnose",
              decisionId: preview.review.decisionId,
            };

            interruptAttach = true;

            const pending = () =>
              github.api.storage
                .database()
                .prepare(
                  "SELECT count(*) FROM github_launch_claims WHERE state!='settled'",
                )
                .pluck()
                .get();

            const count = turns.length;
            await expect(invoke(decision)).rejects.toThrow(
              "Interrupted before attachment",
            );
            expect(pending()).toBe(1);
            expect(turns).toHaveLength(count + 1);

            activateInvestigation.get(taskId ? "tasks" : "workspace-github")!();
            await vi.waitFor(() => expect(pending()).toBe(0));
            expect(turns).toHaveLength(count + 1);
            const report = await invoke({ kind: "status" });
            expect(report).toMatchObject({
              kind: "report",
              head: sha,
              report: {
                observed: "lint failed",
                reproduction: { kind: "skipped" },
              },
            });
            expect(await invoke(decision)).toEqual(report);
            expect(await invoke({ kind: "status" })).toEqual(report);
          };

          if (
            !["private", "review", "publication", "interrupted"].includes(
              scenario,
            )
          ) {
            db.prepare(
              "UPDATE bot_assignments SET local=json_set(local,'$.ceiling','schedule','$.backgroundLimit',2) WHERE id='a'",
            ).run();
            const background = { ...key, operationId: "event-ask" };
            await rpc("bot_access_save", {
              ...background,
              required: true,
              scope: {
                profileId: "bot-0",
                workspaceId: "workspace",
                assignmentId: "a",
                generation: 1,
                assignmentRevision: 1,
                audience: "private",
                hostId: host.id,
                operation: "private.ask",
                resourceId: projectId,
                accountId: "account",
                organizationId: "account-pool",
                purpose: "private-ask",
                unattended: true,
                rule: null,
              },
            });

            const permission = (await rpc("bot_access_review", background)) as {
              connection: { reviewId: string };
            };

            const model = (await rpc("bot_access_allow", {
              ...background,
              reviewId: permission.connection.reviewId,
              duration: "project",
              expiresAt: Date.now() + 3600000,
            })) as { grant: { id: string; revision: number } };

            if (scenario === "mentions") {
              investigating = false;
              const grantKey = { ...key, operationId: "mention" };

              const config = {
                installationId: "personal:9",
                connectionId: "personal:9",
                credentialKey: "workspace-github",
                actors: ["mia"],
                events: ["mention"],
                details: { objectId: "pr", objectKind: "pr" },
              };

              const destination = {
                repo: repo.full_name,
                number: 84,
                kind: "pr",
              };

              const drafts = () =>
                github.harness.callRpc("mentionDrafts", destination, ctx);

              const refresh = () =>
                github.harness.callRpc("refresh", null, ctx);

              await rpc("bot_access_save", {
                ...grantKey,
                required: true,
                scope: {
                  assignmentId: "a",
                  generation: 1,
                  profileId: "bot-0",
                  workspaceId: "workspace",
                  assignmentRevision: 1,
                  audience: "private",
                  hostId: host.id,
                  operation: "github.events.receive",
                  resourceId: "github:37:acme/web#84",
                  organizationId: "42",
                  accountId: "personal:9",
                  purpose: "Private mention drafts",
                  unattended: true,
                  rule: { id: "installation-personal:9", revision: 1 },
                  connector: config,
                },
              });

              const review = (await rpc("bot_access_review", grantKey)) as {
                connection: { reviewId: string };
              };

              expect(review).toMatchObject({ status: "review" });

              const approved = (await rpc("bot_access_allow", {
                ...grantKey,
                reviewId: review.connection.reviewId,
                duration: "rule",
                expiresAt: Date.now() + 3600000,
              })) as {
                grant: { id: string; revision: number };
                connection: { reviewId: string };
              };

              const setup = async (
                kind: "status" | "enable" | "pause",
                version?: string,
              ) =>
                rpc("bot_connector_setup", {
                  ...grantKey,
                  command: version
                    ? { kind, version, reviewId: approved.connection.reviewId }
                    : { kind },
                }) as Promise<{ version: string }>;

              const paused = await setup("status");
              expect(await drafts()).toEqual([]);
              const start = turns.length;
              await setup("enable", paused.version);
              expect(await drafts()).toMatchObject([
                { state: "gap", handle: "bot-0" },
              ]);
              await refresh();
              expect(mentionReads).toBe(1);
              expect(turns.slice(start)).toHaveLength(1);
              expect(turns[start]).toContain(commentBody);
              expect(turns[start]).not.toContain("Private review comment");
              expect(await drafts()).toMatchObject([
                {
                  state: "current",
                  drafts: [{ body: "Verified reply", author: "Mia" }],
                },
              ]);
              await refresh();
              expect(turns.slice(start)).toHaveLength(1);
              expect(
                db
                  .prepare(
                    "SELECT count(*) n FROM bot_connector_calls WHERE cleanup_pending=0 AND receipt IS NOT NULL",
                  )
                  .get(),
              ).toEqual({ n: 1 });
              expect(
                db.prepare("SELECT count(*) n FROM bot_connector_outbox").get(),
              ).toEqual({ n: 0 });
              expect(
                await github.harness.callRpc(
                  "mentionDrafts",
                  destination,
                  internal("tasks"),
                ),
              ).toEqual([]);
              const active = await setup("status");
              await setup("pause", active.version);
              expect(await drafts()).toEqual([]);
              const disabled = await setup("status");
              await setup("enable", disabled.version);
              expect(await drafts()).toMatchObject([{ drafts: [] }]);
              commentBody = "@bot-0 New question";
              completedAt = new Date().toISOString();
              beforePlacementAck = () =>
                rpc("bot_access_revoke", {
                  ...grantKey,
                  grantId: approved.grant.id,
                  grantRevision: approved.grant.revision,
                });
              await refresh();
              expect(await drafts()).toEqual([]);
              expect(mentionReads).toBe(3);
              expect(turns.slice(start)).toHaveLength(1);

              return;
            }

            await allowEvidence("logs", true);
            await allowEvidence("diff", true);

            const { sources: list } = (await rpc(
              "bot_event_sources",
              target,
            )) as {
              sources: {
                target: typeof target & { triggerId: string };
              }[];
            };

            expect(list).toHaveLength(1);
            const rule = list[0]!.target;

            const options = {
              edit: {
                file: "log",
                test: [
                  "/bin/dash",
                  "-c",
                  'read -r line < log && test "$line" = fixed',
                ],
              },
            };

            const review = (command: object) =>
              rpc("bot_event_rule", { ...rule, command, options }) as Promise<{
                revision: number;
                choices: {
                  level: string;
                  digest: string | null;
                  reason: string | null;
                }[];
                status: string;
              }>;

            const enable = async (level: string) => {
              const v = await review({ kind: "view" });
              const choice = v.choices.find((c) => c.level === level)!;
              expect(choice.reason).toBeNull();
              expect(choice.digest).toBeTruthy();

              return review({
                kind: "enable",
                level,
                digest: choice.digest,
                revision: v.revision,
              });
            };

            const next = async () => {
              attempt++;
              await new Promise((resolve) => setTimeout(resolve, 5));
              completedAt = new Date().toISOString();

              return github.harness.callRpc(
                "privateChecks",
                {
                  repo: repo.full_name,
                  number: 84,
                  projectId,
                  command: { kind: "refresh", watchId },
                },
                ctx,
              ) as Promise<typeof watch>;
            };

            const receipts = db.prepare(
              "SELECT phase,detail,effect FROM bot_event_receipts ORDER BY seq",
            );

            const sweep = async (n: number) => {
              await runEventSweep();
              expect(receipts.all()).toMatchObject(
                Array.from({ length: n }, () => ({ phase: "done" })),
              );
            };

            await enable("notify");
            await next();
            await sweep(1);
            expect(turns).toHaveLength(2);
            const activeRule = await enable("investigate");
            let withdrawIntake: (() => Promise<unknown>) | undefined;

            if (scenario === "events" || scenario === "connector-revoked") {
              const intake = { ...watchKey, operationId: "intake" };
              await rpc("bot_access_save", {
                ...intake,
                required: true,
                scope: {
                  profileId: "bot-0",
                  workspaceId: "workspace",
                  assignmentId: "a",
                  generation: 1,
                  assignmentRevision: 1,
                  audience: "private",
                  hostId: host.id,
                  operation: "github.events.receive",
                  resourceId: "github:37:acme/web#84",
                  organizationId: "42",
                  accountId: "personal:9",
                  purpose: "Receive failed checks",
                  unattended: true,
                  rule: { id: rule.triggerId, revision: activeRule.revision },
                },
              });

              const reviewIntake = (await rpc("bot_access_review", intake)) as {
                connection: { reviewId: string };
              };

              expect(reviewIntake).toMatchObject({ status: "review" });

              const allowed = (await rpc("bot_access_allow", {
                ...intake,
                reviewId: reviewIntake.connection.reviewId,
                duration: "rule",
                expiresAt: Date.now() + 3600000,
              })) as { grant: { id: string; revision: number } };

              expect(allowed).toMatchObject({ status: "ready" });
              withdrawIntake = () =>
                rpc("bot_access_revoke", {
                  ...intake,
                  grantId: allowed.grant.id,
                  grantRevision: allowed.grant.revision,
                });
            }

            const latest = await next();

            if (
              [
                "stale",
                "new-attempt",
                "reassigned",
                "connector-revoked",
              ].includes(scenario)
            ) {
              beforePlacementAck = async () => {
                beforePlacementAck = undefined;

                if (scenario === "connector-revoked") {
                  await withdrawIntake!();
                  expect(
                    db
                      .prepare("SELECT phase FROM bot_connector_requests")
                      .pluck()
                      .all(),
                  ).toEqual(["stopped"]);

                  return;
                }

                if (scenario === "new-attempt") {
                  await next();

                  return;
                }

                if (scenario === "reassigned") {
                  db.prepare(
                    "UPDATE bot_assignments SET generation=generation+1 WHERE id='a'",
                  ).run();

                  return;
                }

                await rpc("bot_access_revoke", {
                  ...background,
                  grantId: model.grant.id,
                  grantRevision: model.grant.revision,
                });
              };

              await runEventSweep();
              expect(receipts.all()).toMatchObject([
                { phase: "done" },
                { phase: expect.stringMatching(/held|failed/) },
              ]);

              expect(turns).toHaveLength(2);

              return;
            }

            if (scenario !== "events") {
              const invoke = (action: object) =>
                github.harness.callRpc(
                  "privateInvestigation",
                  {
                    ...selection,
                    revision: latest.watches[0]!.evidence.checks[0]!.revision,
                    action,
                  },
                  ctx,
                );

              const manual = (await invoke({ kind: "review" })) as {
                review: { decisionId: string };
              };

              const start = () =>
                invoke({
                  kind: "diagnose",
                  decisionId: manual.review.decisionId,
                });

              let loser: unknown;
              beforePlacementAck = async () => {
                beforePlacementAck = undefined;

                if (scenario === "manual-first") await sweep(2);
                else loser = await start();
              };

              if (scenario === "manual-first") {
                expect(await start()).toMatchObject({ kind: "report" });
                expect((await review({ kind: "view" })).status).toMatch(
                  /existing/,
                );
              } else {
                await sweep(2);
                expect(loser).toMatchObject({ kind: "held" });
              }

              expect(turns).toHaveLength(3);
              expect(
                github.api.storage
                  .database()
                  .prepare("SELECT state FROM github_launch_claims")
                  .pluck()
                  .all()
                  .sort(),
              ).toEqual(["declined", "settled"]);

              return;
            }

            await sweep(2);
            expect(
              db
                .prepare(`SELECT r.phase, e.phase AS result FROM bot_connector_admissions c
              JOIN bot_connector_requests r USING (request)
              JOIN bot_event_receipts e ON e.receipt=c.event_receipt`)
                .all(),
            ).toEqual([{ phase: "admitted", result: "done" }]);
            expect(
              db
                .prepare("SELECT count(*) FROM bot_connector_outbox")
                .pluck()
                .get(),
            ).toBe(0);
            expect(turns).toHaveLength(3);
            expect((await review({ kind: "view" })).status).toContain(
              "lint failed",
            );
            fixing = true;
            await enable("fix");
            await next();
            await sweep(3);
            expect(turns).toHaveLength(4);

            const effect = JSON.parse(
              (receipts.all()[2] as { effect: string }).effect,
            );

            expect(effect.kind).toBe("patch");

            const content = await readFile(
              join(effect.retained, effect.patchDigest + ".patch"),
              "utf8",
            );

            expect(hash(content)).toBe(effect.patchDigest);
            expect(content).toContain("+fixed");
            expect(await readFile(join(root, "log"), "utf8")).toBe("broken\n");
            expect(git("status", "--porcelain")).toBe("");
            expect(
              h.db
                .select()
                .from(botReservations)
                .all()
                .filter(
                  (r) =>
                    r.intent.mode === "unattended" && r.intent.kind === "turn",
                ),
            ).toHaveLength(2);
            expect(
              github.api.storage
                .database()
                .prepare("SELECT state FROM github_launch_claims")
                .pluck()
                .all(),
            ).toEqual(["settled", "settled"]);

            return;
          }

          const questionThread = seedThread(h.deps, { projectId });
          const threadId = questionThread.id;
          const native = { kind: "thread" as const, threadId };

          const origin = {
            kind: "native" as const,
            invokingThreadId: threadId,
          };

          const question = threadQuestionInputSchema.parse({
            prompt: "Review this change",
            mode: "required",
            delegable: false,
          });

          const signal = vi.spyOn(h.deps.hub, "notifyPluginSignal");

          const opened = await executeAttentionCommand(
            h.deps,
            threadId,
            { action: "open", questions: [question] },
            native,
            origin,
          );

          expect(signal).toHaveBeenCalledWith(
            "automations",
            "bot-suggestions-changed",
            {},
            expect.anything(),
          );
          signal.mockRestore();
          expect(await inbox(null)).toMatchObject({
            decisions: [
              {
                title: question.prompt,
                link: "/projects/" + projectId + "/threads/" + threadId,
              },
            ],
          });
          const currentQuestion = opened.questions[0]!;
          await executeAttentionCommand(
            h.deps,
            threadId,
            {
              action: "withdraw",
              id: currentQuestion.id,
              revision: currentQuestion.revision,
            },
            native,
            origin,
          );
          expect(await inbox(null)).toMatchObject({ decisions: [] });
          expect(await suggestion(null)).toEqual(await suggestion(null));
          expect(turns).toHaveLength(2);
          await run();
          expect(turns).toHaveLength(3);
          expect(turns[2]).toContain("Run lint");
          expect(turns[2]).toContain("Fixture missing");
          expect(turns[2]).not.toContain("Unrelated");
          expect(turns[2]).not.toContain(selected);

          type Review = {
            version: string;
            workers: { id: string }[];
            events: { kind: string }[];
            remaining: { comment: number };
            work: { key: string } | null;
            merge: { sha: string } | null;
            deployment: { ancestry: string } | null;
            answer?: string;
            delivery: string | null;
          };

          const follow = (
            command: object = { kind: "status" },
            ownerKey = "workspace",
          ) =>
            github.harness.callRpc(
              "reviewFollowUp",
              { repo: repo.full_name, number: 84, command },
              {
                ...ctx,
                experimental_humanActionContext: {
                  ...ctx.experimental_humanActionContext,
                  ownerKey,
                },
              },
            ) as Promise<{ rows: Review[] }>;

          expect(await follow()).toEqual({ rows: [] });
          const reviewGrant = await allowEvidence("reviews");
          expect(await follow(undefined, "other")).toEqual({ rows: [] });
          const status = async () => (await follow()).rows[0]!;
          const initial = await status();
          expect(initial.workers).toHaveLength(1);
          expect(
            initial.events.filter((e) => e.kind === "conflict"),
          ).toHaveLength(1);
          expect(
            initial.events.filter((e) => e.kind === "comment"),
          ).toHaveLength(1);
          expect(initial).toMatchObject({
            work: null,
            deployment: null,
            merge: null,
          });
          expect(turns).toHaveLength(3);

          if (scenario === "review") {
            const command = {
              kind: "continue",
              version: initial.version,
              watchId,
              batch: "comment",
              workerId: initial.workers[0]!.id,
            };

            overlap = true;
            expect((await follow(command)).rows[0]).toMatchObject({
              delivery: "verified-nonstart",
              remaining: { comment: 10 },
            });
            overlap = false;
            expect(turns).toHaveLength(3);
            const retry = { ...command, version: (await status()).version };
            let reads = 0;
            onRead = async () => {
              if (++reads === 2) comment = "Changed while reviewing";
            };

            const changed = await follow(retry);
            expect(changed.rows[0]?.remaining.comment).toBe(10);
            expect(turns).toHaveLength(3);
            onRead = undefined;
            const selected = { ...command, version: (await status()).version };
            const reply = await follow(selected);
            expect(reply.rows[0]).toMatchObject({
              remaining: { comment: 9 },
              delivery: "admitted",
              answer: expect.stringContaining("lint failed"),
            });
            await expect(follow(selected)).rejects.toThrow();
            expect(turns).toHaveLength(4);
            expect(turns[3]).toContain("Changed while reviewing");
            expect(
              (await status()).events.filter((e) => e.kind === "comment"),
            ).toHaveLength(0);
            resolved = true;
            merged = true;
            await github.harness.callRpc(
              "privateChecks",
              {
                repo: repo.full_name,
                number: 84,
                projectId,
                command: { kind: "refresh", watchId },
              },
              ctx,
            );
            expect(await status()).toMatchObject({
              merge: { sha: mergeSha },
              deployment: null,
            });
            const workDb = tasks.api.storage.database();
            Object.assign(tasks.api.experimental_team!, {
              workAssignments: workAssignmentCore(h.db, () => {}),
            });
            Object.defineProperty(tasks.api.server, "experimental_githubApp", {
              configurable: true,
              value: personalProvider,
            });

            const run = vi.fn(async (args: string[]) => {
              if (args[1]?.includes("compare/"))
                return { ok: true, stdout: "ahead" };

              const environment = args
                .find((a) => a.startsWith("env="))!
                .slice(4);

              const exact = environment === "production";

              return {
                ok: true,
                stdout: JSON.stringify({
                  data: {
                    repository: {
                      databaseId: repo.id,
                      environments: { nodes: [{ name: environment }] },
                      deployments: {
                        nodes: [
                          {
                            databaseId: exact ? 1 : 2,
                            environment,
                            commitOid: exact ? mergeSha : "2".repeat(40),
                            createdAt: "2026-10-16T00:00:00Z",
                            statuses: {
                              nodes: [
                                {
                                  state: "SUCCESS",
                                  createdAt: "2026-10-16T00:01:00Z",
                                  environmentUrl: null,
                                },
                              ],
                            },
                          },
                        ],
                      },
                    },
                  },
                }),
              };
            });

            await activate(tasks.api, "tasks", "plugins/tasks/server", {
              gh: { run },
              now: () => new Date(),
            });

            const work = (method: string, input: unknown) =>
              tasks.harness.callRpc(method, input, ctx);

            const { project: destination } = (await work("createProject", {
              name: "Web",
              prefix: "WEB",
              color: "blue",
              linkedAppProjectId: projectId,
            })) as { project: { id: string } };

            const save = (environment: string | null) =>
              work("setDeploySource", {
                projectId: destination.id,
                source: environment
                  ? { repo: repo.full_name, environment }
                  : null,
              });

            const check = async (row: Review) =>
              (
                await follow({
                  kind: "check-deployment",
                  version: row.version,
                  watchId,
                })
              ).rows[0]!;

            await save("production");
            const exact = await check(await status());
            expect(exact).toMatchObject({
              deployment: { ancestry: "exact", mergeSha },
              work: null,
            });
            await save("staging");
            await expect(check(exact)).rejects.toThrow(/current evidence/);
            const next = await status();
            expect(next).toMatchObject({
              deployment: null,
              history: [{ ancestry: "exact" }],
            });
            expect(await check(next)).toMatchObject({
              deployment: { ancestry: "descendant" },
            });
            await save(null);
            expect(await status()).toMatchObject({
              deployment: null,
              merge: { sha: mergeSha },
            });

            for (const table of [
              "tasks",
              "task_pull_requests",
              "work_bot_review_links",
            ])
              expect(
                workDb
                  .prepare("SELECT count(*) FROM " + table)
                  .pluck()
                  .get(),
              ).toBe(0);
            expect(
              workDb
                .prepare(
                  "SELECT COUNT(*) FROM work_bot_deploy_proofs WHERE pr_id IS NULL",
                )
                .pluck()
                .get(),
            ).toBe(2);
            onRead = async () => {
              await rpc("bot_access_revoke", reviewGrant);
            };

            await expect(follow()).rejects.toThrow();
            expect(await follow()).toEqual({ rows: [] });
            expect(turns).toHaveLength(4);

            return;
          }

          const activateTasks = async (api: PluginApi) => {
            Object.assign(api.experimental_team!, {
              workAssignments: workAssignmentCore(h.db, () => {}),
            });
            await activate(api, "tasks", "plugins/tasks/server");
          };

          await activateTasks(tasks.api);

          const plan = {
            kind: "prepare-edit",
            file: "log",
            test: [
              "/bin/dash",
              "-c",
              'read -r line < log && test "$line" = fixed',
            ],
          };

          expect(await edit(plan)).toMatchObject({ kind: "held" });
          await allowEvidence("diff");

          const approval = (await edit(plan)) as {
            edit: { decisionId: string };
          };

          expect(approval).toMatchObject({
            kind: "report",
            edit: { files: ["log"], tests: [plan.test] },
          });
          expect(turns).toHaveLength(3);
          fixing = true;
          const fix = { kind: "fix", decisionId: approval.edit.decisionId };

          const patch = (await edit(fix)) as {
            retained: string;
            diffDigest: string;
            tree: string;
          };

          expect(patch).toMatchObject({
            kind: "patch",
            head: sha,
            outcome: "completed",
            files: ["log"],
            tests: [{ argv: plan.test, tree: patch.tree, outcome: "passed" }],
          });
          expect(await edit(fix)).toEqual(patch);

          const saved = await readFile(
            join(patch.retained, patch.diffDigest + ".patch"),
            "utf8",
          );

          expect(hash(saved)).toBe(patch.diffDigest);
          expect(saved).toContain("+fixed");
          expect(await readFile(join(root, "log"), "utf8")).toBe("broken\n");
          expect(git("status", "--porcelain")).toBe("");
          expect(turns).toHaveLength(4);
          fixing = false;
          expect(
            tasks.api.storage
              .database()
              .prepare("SELECT count(*) FROM tasks")
              .pluck()
              .get(),
          ).toBe(0);

          if (scenario === "publication" || scenario === "interrupted") {
            const point = { repo: repo.full_name, number: 84 };

            const list = () =>
              github.harness.callRpc("draftRequests", point, ctx) as Promise<
                string[]
              >;

            const allow = async (operation: string) => {
              const operationId = operation.replaceAll(".", "-");
              const scopeKey = { ...key, operationId };
              await rpc("bot_access_save", {
                ...scopeKey,
                required: true,
                scope: {
                  profileId: "bot-0",
                  workspaceId: "workspace",
                  assignmentId: "a",
                  generation: 1,
                  assignmentRevision: 1,
                  audience: "private",
                  hostId: host.id,
                  operation,
                  resourceId: "github:37:acme/web#84",
                  organizationId: "42",
                  accountId: "personal:9",
                  purpose: "reviewed-draft",
                  unattended: false,
                  rule: null,
                },
              });

              const review = (await rpc("bot_access_review", scopeKey)) as {
                connection: { reviewId: string };
              };

              expect(review).toMatchObject({ status: "review" });

              const approve = {
                ...scopeKey,
                reviewId: review.connection.reviewId,
                duration: "project",
                expiresAt: Date.now() + 3600000,
              };

              await expect(
                rpc("bot_access_allow", {
                  ...approve,
                  duration: "once",
                  expiresAt: null,
                }),
              ).rejects.toThrow();

              const { grant } = (await rpc("bot_access_allow", approve)) as {
                grant: { id: string; revision: number };
              };

              return () =>
                rpc("bot_access_revoke", {
                  ...scopeKey,
                  grantId: grant.id,
                  grantRevision: grant.revision,
                });
            };

            expect(await list()).toEqual([]);
            await allow("github.branch.push");
            expect(await list()).toEqual([]);
            const revoke = await allow("github.draft.open");
            const ids = await list();
            expect(ids).toHaveLength(1);
            const origin = { ...point, requestId: ids[0]! };

            const preview = (await github.harness.callRpc(
              "botDraft",
              { ...origin, action: "review" },
              ctx,
            )) as { digest: string; patch: string };

            expect(preview.patch).toBe(saved);
            expect(writes).toEqual([]);

            const decision = {
              ...origin,
              action: "approve",
              digest: preview.digest,
            };

            await expect(
              github.harness.callRpc("botDraft", decision, internal("tasks")),
            ).rejects.toThrow();
            expect(writes).toEqual([]);

            if (scenario === "interrupted") afterPush = revoke;

            const publish = () =>
              github.harness.callRpc("botDraft", decision, ctx);

            const result = await publish();
            const known = await publish();
            expect(known).toMatchObject({ digest: preview.digest });

            if (scenario === "interrupted") {
              expect(result).toMatchObject({ state: { phase: "branch" } });
              expect(known).toMatchObject({ state: { phase: "branch" } });
              db.prepare(
                "UPDATE bot_pr_investigations_reviews SET expires=1",
              ).run();
              expect(await list()).toEqual(ids);
              expect(await publish()).toMatchObject({
                state: { phase: "branch" },
              });
              expect(writes).toEqual(["push"]);
              expect(
                db
                  .prepare("SELECT number FROM bot_investigation_publications")
                  .all(),
              ).toEqual([]);
            } else {
              expect(result).toMatchObject({
                state: { phase: "delivered", number: 87 },
              });
              expect(writes).toEqual(["push", "draft"]);
              merged = true;
              expect(await publish()).toMatchObject({
                state: { phase: "delivered", number: 87 },
                problem: "changed",
              });
              expect(writes).toEqual(["push", "draft"]);
              merged = false;
              expect(await edit(fix)).toMatchObject({
                publication: { number: 87, head: newHead },
              });
            }

            expect(await readFile(join(root, "log"), "utf8")).toBe("broken\n");

            return;
          }

          const work = (method: string, input: unknown) =>
            tasks.harness.callRpc(method, input, ctx);

          const created = (await work("createProject", {
            name: "Web",
            prefix: "WEB",
            color: "blue",
            linkedAppProjectId: projectId,
          })) as { project: { id: string } };

          const publish = async (action: object) => {
            const { request } = (await work("workReview", {
              projectId: created.project.id,
              appProjectId: projectId,
              action,
            })) as { request: string };

            return work("workAccept", { request }) as Promise<{
              taskId: string;
            }>;
          };

          const { reference, expiresAt } = (await work(
            "botEvidenceSlice",
            selectedBot,
          )) as { reference: string; expiresAt: number };

          const { input } = await suggestion({ reference, expiresAt });

          const draft = {
            kind: "create",
            title: "Investigate acme/web #84",
            summary: null,
            owner: null,
            milestone: null,
            proposal: null,
            source: {
              kind: "finding",
              head: sha,
              watchId,
              epoch,
              selected: [revision],
              suggestion: input,
            },
          };

          const reviewDraft = async (action: object) =>
            work("workReview", {
              projectId: created.project.id,
              appProjectId: projectId,
              action,
            }) as Promise<{ request: string }>;

          await expect(
            reviewDraft({
              ...draft,
              source: {
                ...draft.source,
                suggestion: {
                  ...input,
                  work: { reference: "0".repeat(64), expiresAt },
                },
              },
            }),
          ).rejects.toThrow();
          const abandoned = await reviewDraft(draft);
          db.prepare(
            "UPDATE bot_assignments SET state='paused' WHERE id='a'",
          ).run();
          await expect(
            work("workAccept", { request: abandoned.request }),
          ).rejects.toThrow();
          expect(
            tasks.api.storage.database().prepare("SELECT * FROM tasks").all(),
          ).toEqual([]);
          db.prepare(
            "UPDATE bot_assignments SET state='active' WHERE id='a'",
          ).run();
          const first = await reviewDraft(draft);
          const second = await reviewDraft(draft);

          const accept = (request: string) =>
            work("workAccept", { request }) as Promise<{ taskId: string }>;

          const [result, repeat] = await Promise.all([
            accept(first.request),
            accept(second.request),
          ]);

          expect(repeat).toEqual(result);
          const { taskId } = result;
          expect(await work("workReceipt", { request: first.request })).toEqual(
            { state: "complete", result },
          );
          expect(
            tasks.api.storage.database().prepare("SELECT id FROM tasks").all(),
          ).toEqual([{ id: taskId }]);
          expect(
            (await inbox({ reference, expiresAt })).suggestions[0]?.shareable,
          ).toBeUndefined();
          await publish({ kind: "assign", taskId, profileId: "bot-0" });
          expect(turns).toHaveLength(4);
          expect(
            await work("workChoices", {
              taskId,
              appProjectId: projectId,
              projectId: created.project.id,
            }),
          ).toMatchObject({
            findings: [
              {
                head: sha,
                pull: { repo: repo.full_name, number: 84 },
                checks: [{ revision }],
              },
            ],
          });
          expect((await status()).work).toMatchObject({ key: "WEB-1" });
          await run(taskId);
          expect(turns).toHaveLength(5);
          expect(
            db
              .prepare("SELECT count(*) FROM bot_investigation_callbacks")
              .pluck()
              .get(),
          ).toBe(1);
          expect(await inspect()).toMatchObject({
            investigationCallbacks: [
              { head: sha, summary: "lint failed", historical: false },
            ],
          });
          expect(
            tasks.api.storage
              .database()
              .prepare("SELECT state FROM task_bot_attempts")
              .pluck()
              .all(),
          ).toEqual(["settled"]);

          const setReceiptState = tasks.api.storage
            .database()
            .prepare("UPDATE task_bot_attempts SET state=? WHERE task_id=?");

          expect(setReceiptState.run("held", taskId).changes).toBe(1);
          expect(await status()).toMatchObject({
            obligations: [{ label: expect.stringMatching(/receipts/) }],
          });
          await expect(
            work("updateTask", { taskId, status: "done" }),
          ).rejects.toThrow(/outstanding/);
          setReceiptState.run("settled", taskId);
          const reviews = tasks.api.storage.database();
          const draftId = randomUUID();
          reviews
            .prepare(
              "INSERT INTO work_reviews(request,owner,intent,digest,expires) VALUES (?,?,?,?,?)",
            )
            .run(
              draftId,
              "owner",
              JSON.stringify({
                intent: { action: { kind: "followup", taskId } },
              }),
              "digest",
              Date.now() + 60000,
            );
          expect(await status()).toMatchObject({
            obligations: [{ kind: "draft", threadId: null }],
          });
          await expect(
            work("updateTask", { taskId, status: "done" }),
          ).rejects.toThrow(/outstanding/);
          reviews
            .prepare("UPDATE work_reviews SET expires=? WHERE request=?")
            .run(Date.now() - 1, draftId);
          expect(await status()).toMatchObject({
            obligations: [],
            merge: null,
            deployment: null,
          });
          expect(
            JSON.stringify(
              tasks.api.storage.database().prepare("SELECT * FROM tasks").all(),
            ),
          ).not.toContain("A lint rule");
          expect(
            h.db.$client
              .prepare(
                "SELECT count(*) FROM bot_investigation_completions WHERE settlement_id IS NOT NULL",
              )
              .pluck()
              .get(),
          ).toBe(3);
          expect(
            github.api.storage
              .database()
              .prepare("SELECT state FROM github_launch_claims")
              .pluck()
              .all(),
          ).toEqual(["settled", "settled", "settled"]);

          const next = (await edit({ kind: "retry" })) as {
            review: { decisionId: string };
          };

          attempt++;
          expect(
            await edit({
              kind: "diagnose",
              decisionId: next.review.decisionId,
            }),
          ).toMatchObject({ kind: "held" });
          expect(turns).toHaveLength(5);
          expect(
            github.api.storage
              .database()
              .prepare(
                "SELECT count(*) FROM github_launch_claims WHERE state!='settled'",
              )
              .pluck()
              .get(),
          ).toBe(0);

          const fresh = (await github.harness.callRpc(
            "privateChecks",
            {
              repo: repo.full_name,
              number: 84,
              projectId,
              command: { kind: "status" },
            },
            ctx,
          )) as typeof watch;

          const changed = {
            ...selection,
            revision: fresh.watches[0]!.evidence.checks[0]!.revision,
          };

          expect(changed.revision).not.toBe(revision);

          const invoke = (action: object) =>
            github.harness.callRpc(
              "privateInvestigation",
              { ...changed, action },
              ctx,
            );

          const again = (await invoke({ kind: "review" })) as typeof next;
          rerunDuringReply = () => {
            attempt = 3;
          };

          const historical = await invoke({
            kind: "diagnose",
            decisionId: again.review.decisionId,
          });

          expect(historical).toMatchObject({
            kind: "report",
            historical: true,
            head: sha,
            checks: [{ attempt: 2 }],
          });
          expect(await invoke({ kind: "status" })).toEqual(historical);
          await expect(invoke(plan)).rejects.toThrow();
          expect(turns).toHaveLength(6);
          expect(await inspect()).toMatchObject({
            investigationCallbacks: [{ head: sha, historical: true }],
          });
          tasks = await tasks.harness.lifecycle.reload(activateTasks);
          expect(await work("workReceipt", { request: first.request })).toEqual(
            { state: "complete", result },
          );
          expect(
            tasks.api.storage.database().prepare("SELECT id FROM tasks").all(),
          ).toEqual([{ id: taskId }]);
        } finally {
          await tasks.harness.dispose();
          await github.harness.dispose();
        }

        const beforeRevocation = calls.length;
        beforePlacementAck = () =>
          rpc("bot_access_revoke", {
            ...key,
            grantId: approved.grant.id,
            grantRevision: approved.grant.revision,
          });
        await ask({
          target,
          roleRevision: "1",
          selection: null,
          operationKey: randomUUID(),
          question: "Revoked while provisioning",
        });
        expect((await inspect()).requests).toMatchObject([
          { phase: "restricted", answer: null },
          { phase: "restricted", question: null },
          { phase: "restricted", answer: null },
        ]);
        expect(calls.slice(beforeRevocation)).toEqual([
          "protectedEmpty",
          "retireProtectedEmpty",
        ]);
        expect(
          h.db
            .select()
            .from(environments)
            .all()
            .filter((row) => row.status !== "destroyed"),
        ).toHaveLength(1);
        await expect(
          ask({ ...draft, operationKey: randomUUID() }),
        ).rejects.toThrow();
        expect(turns).toHaveLength(6);
      } finally {
        clock.mockRestore();
        await harness.dispose();
      }
    }),
  30000,
);

async function verifyImporter(nativeId: string, exclusions: string[]) {
  const fixtures = await vi.importActual<{
    NOW_MS: number;
    createFixtureHome(): Promise<{
      homeDir: string;
      codexHome: string;
      cleanup(): Promise<void>;
    }>;
    writeSimpleCodexChat(
      root: string,
      chat: {
        id: string;
        cwd: string;
        startAt: number;
        lastAt: number;
        prompt: string;
      },
    ): Promise<string>;
  }>(path("chat-importer/src/native/testing/fixture-store"));

  const importer = await vi.importActual<{
    scanNativeChats(
      environment: unknown,
      input: unknown,
    ): Promise<{ chats: unknown[]; dropped: unknown[] }>;
    readNativeChat(environment: unknown, input: unknown): Promise<unknown>;
  }>(path("chat-importer/src/host"));

  const home = await fixtures.createFixtureHome();

  try {
    const environment = { homeDir: home.homeDir, env: {}, platform: "darwin" };
    const nowMs = fixtures.NOW_MS;

    const sourcePath = await fixtures.writeSimpleCodexChat(home.codexHome, {
      id: nativeId,
      cwd: home.homeDir,
      startAt: nowMs - 3600000,
      lastAt: nowMs - 3600000,
      prompt: "Private launch",
    });

    const query = { days: 2, nowMs, resolvePaths: [], exclusions };
    expect(
      (
        await importer.scanNativeChats(environment, {
          ...query,
          exclusions: [],
        })
      ).chats,
    ).toHaveLength(1);
    const scan = await importer.scanNativeChats(environment, query);
    expect(scan.chats).toEqual([]);
    expect(scan.dropped).toEqual([]);
    await expect(
      importer.readNativeChat(environment, {
        providerId: "codex",
        sourcePath,
        sourceProviderThreadId: nativeId,
        exclusions,
      }),
    ).rejects.toThrow();
  } finally {
    await home.cleanup();
  }
}
