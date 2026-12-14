import { privateKnowledgeRequest } from "../../src/services/threads/private-knowledge.js";
import { createKnowledgeCore } from "../../src/services/threads/knowledge-selection.js";
import { invokingToolScope } from "../../src/services/plugins/plugin-tool-calls.js";
import { z } from "zod";
import { availableModelFixture } from "../helpers/available-models.js";
import { execFileSync } from "node:child_process";
import { mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createHash, createHmac, randomUUID } from "node:crypto";
import { Hono } from "hono";
import { createDeferredPromise } from "@omnyo/test-helpers";
import {
  turnScope,
  threadQuestionInputSchema,
  threadQuestionAnswerSchema,
} from "@omnyo/domain";
import { privateWorkerQuestions } from "../../src/services/interactions/bot-worker-questions.js";
import {
  executeAttentionCommand,
  threadAttentionSnapshot,
} from "../../src/services/interactions/thread-attention.js";
import { eq } from "drizzle-orm";
import { expect, it, vi } from "vitest";
import { createFakePluginHost } from "@omnyo/plugin-sdk/testing";
import { experimental_workflowModelV1 as workflow } from "@omnyo/plugin-sdk/workflow-model";
import type { PluginApi } from "@omnyo/plugin-sdk";
import {
  listQueuedThreadMessages,
  wasQueuedThreadMessageDispatched,
  archiveThread,
  ensureLocalOwnerTeamMember,
  heartbeatSession,
  replaceStoredProviderModelCatalog,
  nativeSessionExclusions,
  threads,
  threadWaits,
  botReservations,
  workAttemptThreads,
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
    replySequence?: number;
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
    "selection",
    "upkeep",
    "recall",
    "withdrawn",
    "verified",
    "sentry",
    "publication",
    "interrupted",
    "stale",
    "new-attempt",
    "reassigned",
    "events",
    "connector-revoked",
    "mentions",
    "luna",
    "luna-off",
    "luna-withdraw",
    "luna-stop",
    "luna-timer",
    "luna-timer-revoke",
    "luna-timer-withdraw",
    "manual-first",
    "rule-first",
    "scheduled",
    "check",
    "placement",
    "webhook",
    "webhook-paused",
    "webhook-key-removed",
    "graph",
    "expired",
    "revoked",
    "issued",
  ])(
  "enforces %s Ask access through the registered host and included account",
  (scenario) =>
    withTestHarness(async (h) => {
      const ctx = {
        experimental_callerUser: {
          userId: "local-owner",
          role: "owner" as const,
        },
        callerSurface: "app" as const,
        experimental_humanActionContext: {
          sessionId: "owner",
          ownerKey: "workspace",
          ownerInteractive: true as const,
          ownerAdminInteractive: true,
          expiresAt: Date.now() + 600000,
        },
      };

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
      const routing = scenario.startsWith("luna");

      if (routing) ensureLocalOwnerTeamMember(h.db);

      const source = seedThread(h.deps, {
        projectId: project.id,
        status: "idle",
      });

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

      const memory = [
        "private",
        "recall",
        "withdrawn",
        "verified",
        "upkeep",
        "selection",
      ].includes(scenario)
        ? createFakePluginHost({ pluginId: "memory" })
        : null;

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
          "workflows",
          "side-chat",
          "sentry",
          "workspace-github",
          "tasks",
          "simple-notes",
          "provider-codex",
          "account-pool",
          "environment-personal-workspace",
          ...(memory ? ["memory"] : []),
        ];

        const rows = ids.map((id) => ({
          id,
          sourceKind: "builtin" as const,
          sourceBuiltinName: id,
          version:
            id === "sentry"
              ? "0.3.10"
              : id === "memory"
                ? "0.2.0"
                : id === "workspace-github" || id === "simple-notes"
                  ? "0.2.3"
                  : "0.1.0",
          activeArtifactId: null,
          installedAt: 1,
          enabled: true,
          removedAt: null,
          rootDir: "/builtin/" + id,
        }));

        let memoryAllowed = true;

        const registry = createBotSourceRegistry({
          ...(routing && { luna: { db: h.db, workspace: () => "workspace" } }),
          knowledgeCore: {
            ...createKnowledgeCore(h.db),
            privateCheck: (key) => investigations.privateCheck(key),
          },
          installed: (id) => rows.find((r) => r.id === id),
          active: (id) => ({
            handle: rows.find((r) => r.id === id),
            status: "running",
          }),
          checkScope: ({ operation }) =>
            operation === "memory.read" && !memoryAllowed
              ? "host-policy"
              : "allowed",
          activeGrantSession: () => true,
          catalog: ids.map((id) => ({ pluginId: id, name: id })),
        });

        const runtime = createPrivateAskRuntime(h.deps, registry);

        const investigations: ReturnType<typeof createInvestigationService> =
          createInvestigationService(h.deps, runtime, registry.prepareCheck);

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

        let lostSelectionReply = false;
        let lostRepairReply = false;

        let openSelectionQuestion:
          | ((threadId: string) => Promise<void>)
          | undefined;

        const turns: string[] = [];
        let beforeScheduledReply: (() => Promise<unknown>) | undefined;
        const dataDir = h.deps.config.dataDir;

        const accountId = scenario === "upkeep" ? randomUUID() : "account";
        const callsToModel: string[] = [];

        if (scenario === "upkeep") {
          const principal = ensureLocalOwnerTeamMember(h.db);
          harness.experimental_setTeamMembers([principal]);
          memory!.harness.experimental_setTeamMembers([principal]);
          harness.sdk.stub(
            "plugins.callRpc",
            async ({
              pluginId,
              method,
              input,
            }: {
              pluginId: string;
              method: string;
              input: unknown;
            }) => {
              if (
                pluginId === "account-pool" &&
                method === "workflowMaintenanceAccount"
              )
                return {
                  route: "pool",
                  accountId,
                  accountRevision: "a".repeat(64),
                };
              expect([pluginId, method]).toEqual([
                "state-machines",
                "bot_text_maintenance",
              ]);

              const { hostId, model, maintenance, attemptId, prompt } =
                workflow.maintenanceInput.parse(input);

              for (const phase of ["prepare", "handoff", "result"]) {
                const permission = await harness.callRpc(
                  "bot_maintenance_check",
                  { maintenance, hostId, model, phase },
                  {
                    experimental_caller: {
                      kind: "plugin",
                      pluginId: "account-pool",
                    },
                  },
                );

                if (!workflow.maintenanceDecision.parse(permission).allowed)
                  throw new Error("Denied request");

                if (phase === "handoff") callsToModel.push(attemptId);
              }

              const {
                facts: [fact],
              } = z
                .object({
                  facts: z.tuple([
                    z.object({
                      id: z.string(),
                      version: z.number(),
                      deletionGeneration: z.number(),
                      value: z.literal("one\ntwo"),
                      sources: z
                        .array(
                          z.object({
                            issuer: z.string(),
                            object: z.string(),
                            revision: z.string(),
                          }),
                        )
                        .min(1),
                    }),
                  ]),
                })
                .parse(JSON.parse(prompt.slice(prompt.indexOf("\n") + 1)));

              const { id, version, deletionGeneration, value, sources } = fact;

              const change = {
                operation: "split",
                members: [{ id, version, deletionGeneration, before: value }],
                citations: sources,
                after: ["one", "two"],
                reason: "Separate steps",
              };

              return {
                ok: true,
                attemptId,
                text: JSON.stringify({ changes: [change] }),
              };
            },
          );
        }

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

                if (scenario === "selection" && turns.length === 2)
                  await openSelectionQuestion?.(route.sessionId);

                if (scenario === "selection" && turns.length === 3) {
                  expect(JSON.parse(input).ownerAnswer).toContain("First");
                  expect(
                    threadAttentionSnapshot(h.deps, undefined, true).questions,
                  ).toMatchObject([
                    { threadId: route.sessionId, state: "open" },
                  ]);
                }

                if (scenario === "selection" && turns.length === 4)
                  return new Response(
                    'data: {"type":"response.completed","response":{"status":"completed"}}\n\n',
                    { headers: { "content-type": "text/event-stream" } },
                  );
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

          if (row.id === "memory" && memory) {
            const plugin = await vi.importActual<{
              default(api: PluginApi): Promise<void>;
            }>(path("memory/server"));

            await plugin.default({
              ...memory.api,
              experimental_botSources: registration.directory,
            });
          }

          if (row.id === "automations") {
            harness.sdk.stub("threads.get", async () => source);
            harness.sdk.stub("threads.message", async () => ({
              message: {
                messageSeq: 2,
                text: full,
                threadId: source.id,
                createdAt: 1,
              },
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
              experimental_botSubmissions:
                scenario !== "selection"
                  ? core
                  : {
                      ...core,
                      async submit(input) {
                        const result = await core.submit(input);

                        if (
                          !lostSelectionReply &&
                          input.intent.destination.startsWith("side-chat/")
                        ) {
                          lostSelectionReply = true;
                          throw new Error("Lost selection acknowledgement");
                        }

                        if (
                          !lostRepairReply &&
                          input.intent.destination.startsWith("side-chat/") &&
                          input.threadId
                        ) {
                          lostRepairReply = true;
                          throw new Error("Lost repair acknowledgement");
                        }

                        return result;
                      },
                    },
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

            heartbeatSession(h.db, session.id, Date.now() + 30_000);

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
              ceiling: scenario === "upkeep" ? "schedule" : "interactive",
              backgroundLimit: scenario === "upkeep" ? 2 : 0,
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
            accountId,
            organizationId: "account-pool",
            purpose: "private-ask",
            unattended: scenario === "upkeep",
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

        async function rememberBuild(value: string) {
          const invoke = (method: string, input: unknown) =>
            memory!.harness.callRpc(method, input, ctx);

          const intent = await invoke("botMemoryDraft", {
            target,
            draft: {
              subject: "Review",
              property: "Build",
              kind: "fact",
              value,
              summary: "Private build preference",
              conditions: "",
              exception: "",
              expected: null,
              reason: "Owner reviewed",
            },
          });

          const { digest } = z
            .object({ digest: z.string() })
            .parse(await invoke("botMemoryPreview", { target, intent }));

          return invoke("botMemoryConfirm", {
            target,
            intent,
            digest,
            resolve: [],
            operationKey: randomUUID(),
          });
        }

        if (scenario === "upkeep") {
          await rememberBuild("one\ntwo");
          await memory!.harness.callRpc(
            "botLearningChange",
            {
              target,
              expected: 0,
              values: {
                remember: true,
                automatic: false,
                recall: true,
                reflection: true,
              },
            },
            ctx,
          );
          const next = new Date(Date.now() + 90000);

          const setup = {
            target: { ...target, profileId: "bot-0" },
            action: "cleanup",
            weekday: next.getUTCDay(),
            time: next.toISOString().slice(11, 16),
            timezone: "UTC",
          };

          const { proposed } = (await rpc("botUpkeep", {
            ...setup,
            command: "preview",
          })) as {
            proposed: { review: { revision: string }; next: number[] };
          };

          expect(callsToModel).toHaveLength(0);
          await rpc("botUpkeep", {
            ...setup,
            command: "enable",
            revision: proposed.review.revision,
          });
          clock.mockReturnValue(proposed.next[0]! + 10);
          heartbeatSession(h.db, session.id, Date.now() + 30000);
          const step = harness.runService("automation-sweep");

          try {
            await vi.waitFor(
              () => {
                const slot = db
                  .prepare("SELECT consumed,status FROM bot_maintenance_slots")
                  .all();

                expect(
                  slot,
                  JSON.stringify({
                    slot,
                    phases: h.db
                      .select()
                      .from(botReservations)
                      .all()
                      .map((row) => row.state.phase),
                    calls: callsToModel.length,
                  }),
                ).toEqual([{ consumed: 1, status: "staged" }]);
              },
              { timeout: 2500 },
            );
          } finally {
            step.controller.abort();
            await step.done;
          }

          expect(
            db.prepare("SELECT status FROM automation_runs").all(),
          ).toEqual([{ status: "succeeded" }]);
          const reservations = h.db.select().from(botReservations).all();
          expect(reservations).toHaveLength(1);
          expect(reservations[0]).toMatchObject({
            intent: {
              kind: "text",
              purpose: "upkeep",
              attemptId: callsToModel[0],
              route: { accountId },
            },
            state: { phase: "terminal", outcome: "completed" },
          });
          expect(callsToModel).toHaveLength(1);
          expect(
            memory!.api.storage
              .database()
              .prepare(
                "SELECT mode,status FROM bot_candidates WHERE status='pending'",
              )
              .all(),
          ).toEqual([{ mode: "reflection", status: "pending" }]);

          const knowledge = (method: string, input: Record<string, unknown>) =>
            memory!.harness.callRpc(method, { target, ...input }, ctx);

          const pending = z
            .object({ pending: z.array(z.object({ id: z.string() })) })
            .parse(await knowledge("botMemoryList", { query: {} })).pending;

          expect(pending).toHaveLength(1);

          const decide = async (intent: Record<string, unknown>) => {
            const { digest } = z
              .object({ digest: z.string() })
              .parse(await knowledge("botMemoryPreview", { intent }));

            const request = {
              intent,
              digest,
              resolve: [],
              operationKey: randomUUID(),
            };

            const receipt = await knowledge("botMemoryConfirm", request);
            expect(await knowledge("botMemoryConfirm", request)).toEqual(
              receipt,
            );

            return z.object({ changeId: z.string() }).parse(receipt);
          };

          const { changeId } = await decide({
            kind: "decide",
            candidateId: pending[0]!.id,
            accept: true,
            edited: ["first", "second"],
          });

          await decide({ kind: "revert", changeId });
          expect(await knowledge("botMemoryList", { query: {} })).toMatchObject(
            {
              items: [{ fact: { value: "one\ntwo" } }],
              pending: [],
            },
          );
          expect(callsToModel).toHaveLength(1);
          expect(turns).toEqual([]);

          return;
        }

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

            const connection = {
              apiOrigin: "https://sentry.io",
              apiToken: "fixture",
            };

            registerBotIssues(
              { ...sentry.api, experimental_botSources: registered.directory },
              async () => connection,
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
            let receipt: unknown;

            const sentryRpc = (method: string, input: unknown) =>
              sentry.harness.callRpc(method, input, {
                callerSurface: "plugin",
                experimental_caller: {
                  kind: "plugin",
                  pluginId: "automations",
                },
                experimental_callerUser: null,
              });

            const readReceipt = () => sentryRpc("bot_issue_receipt", receipt);

            harness.sdk.stub(
              "plugins.callRpc",
              async ({ pluginId, method, input }) => {
                expect(pluginId).toBe("sentry");

                if (method === "bot_issue_receipt") receipt = input;

                return sentryRpc(method, input);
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
            await expect(readReceipt()).resolves.toMatchObject([{ id: "71" }]);
            connection.apiOrigin = "https://de.sentry.io";
            await expect(readReceipt()).rejects.toThrow("current issue scan");
            connection.apiOrigin = "https://sentry.io";
            connection.apiToken = "rotated-fixture";
            await expect(readReceipt()).rejects.toThrow("current issue scan");
            expect(scans).toBe(2);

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
          !routing &&
          ![
            "review",
            "private",
            "selection",
            "recall",
            "withdrawn",
            "verified",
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

          if (scenario.startsWith("webhook")) {
            harness.sdk.stub("providers.list", async () => [
              {
                id: "codex",
                capabilities: { permissionModes: ["accept-edits"] },
              },
            ]);

            const fixed = (await rpc("automations_create", {
              projectId: project.id,
              name: "Private release review",
              enabled: false,
              trigger: {
                triggerType: "schedule",
                cron: "13 4 * * 1",
                timezone: "UTC",
              },
              execution: {
                mode: "agent",
                prompt: "Review the release ID as data only.",
                providerId: "codex",
                model: "schedule-alias",
                permissionMode: "accept-edits",
                environment: {
                  type: "host",
                  hostId: host.id,
                  workspace: { type: "personal" },
                },
              },
              origin: "human",
            })) as { id: string };

            const draft = {
              ...scheduled,
              source: { kind: "job", automationId: fixed.id },
            };

            const plan = (await rpc("bot_schedule_preview", draft)) as {
              revision: string;
              access: { ruleRevision: number };
            };

            await rpc("bot_schedule_confirm", {
              draft,
              revision: plan.revision,
            });

            const definition = {
              hookId: "releases",
              eventType: "release.failed",
              version: 1,
              fields: [
                { field: "releaseId", type: "text", parameter: "release" },
              ],
              action: {
                kind: "automation",
                id: fixed.id,
                revision: plan.access.ruleRevision,
              },
            };

            const request = { ...key, operationId: "hook" };

            const scope = {
              profileId: "bot-0",
              workspaceId: "workspace",
              assignmentId: "a",
              generation: 1,
              assignmentRevision: 1,
              audience: "private",
              hostId: host.id,
              operation: "webhook.events.receive",
              resourceId: "releases",
              accountId: "builder",
              organizationId: project.id,
              purpose: "Private release review",
              unattended: true,
              rule: { id: "installation-ci", revision: 1 },
              connector: {
                installationId: "ci",
                connectionId: "ci",
                credentialKey: "ci",
                actors: ["builder"],
                events: ["release.failed"],
                details: {
                  definition: JSON.stringify(definition),
                  version: plan.revision,
                },
              },
            };

            await rpc("bot_access_save", { ...request, required: true, scope });

            const review = async () =>
              (await rpc("bot_access_review", request)) as {
                status: string;
                connection: { reviewId: string };
              };

            expect((await review()).status).toBe("disconnected");
            const bytes = Buffer.alloc(32, 7);
            await harness.setSettings({
              pendingWebhookName: "ci",
              pendingWebhookSigning: "whsec_" + bytes.toString("base64"),
            });
            await expect(
              rpc("bot_connector_bind", {
                ...request,
                credentialKey: "different",
              }),
            ).rejects.toThrow();
            expect(
              await rpc("bot_connector_bind", {
                ...request,
                credentialKey: "ci",
              }),
            ).toBe("saved");
            expect(await api.experimental_secrets.get("webhooks/ci/1")).toBe(
              "whsec_" + bytes.toString("base64"),
            );
            const pending = await review();
            expect(pending.status).toBe("review");

            const granted = (await rpc("bot_access_allow", {
              ...request,
              reviewId: pending.connection.reviewId,
              duration: "rule",
              expiresAt: Date.now() + 3600000,
            })) as { grant: { id: string }; connection: { reviewId: string } };

            const setup = async (command: object) =>
              (await rpc("bot_connector_setup", { ...request, command })) as {
                version: string;
              };

            const state = await setup({ kind: "status" });

            const enabled = await setup({
              kind: "enable",
              version: state.version,
              reviewId: granted.connection.reviewId,
            });

            const install = {
              hookId: definition.hookId,
              grantId: granted.grant.id,
              version: 1,
              overlapUntil: null,
            };

            await rpc("bot_webhook_configure", install);

            const route = harness.registrations.httpRoutes.find(
              (r) => r.path === "/webhooks/:hookId",
            )!;

            const router = new Hono();
            router.post("/api/v1/plugins/automations/http/*", route.handler);
            const path = "/api/v1/plugins/automations/http/webhooks/releases";

            const invalid = JSON.stringify({
              releaseId: "r-17",
              command: "not input",
              hostId: "not a host",
              question: "not the prompt",
            });

            const deliver = (
              seconds: number,
              signer = bytes,
              body = JSON.stringify({ releaseId: "r-17" }),
            ) => {
              const id = "msg_release";

              const mac = createHmac("sha256", signer)
                .update(id + "." + seconds + "." + body)
                .digest("base64");

              return router.request(path, {
                method: "POST",
                body,
                headers: {
                  "content-type": "application/json",
                  "webhook-id": id,
                  "webhook-timestamp": String(seconds),
                  "webhook-signature": "v1," + mac,
                },
              });
            };

            const now = Math.floor(Date.now() / 1000);
            expect((await deliver(now, bytes, invalid)).status).toBe(400);
            expect(
              db.prepare("SELECT * FROM bot_connector_events").all(),
            ).toEqual([]);
            const accepted = await deliver(now);
            expect(accepted.status).toBe(202);
            const receipt = await accepted.text();
            expect(receipt).not.toContain("r-17");
            expect(await (await deliver(now + 1)).text()).toBe(receipt);
            expect(turns).toHaveLength(0);

            const second = Buffer.alloc(32, 8);
            await harness.setSettings({
              pendingWebhookName: "ci",
              pendingWebhookSigning: "whsec_" + second.toString("base64"),
            });
            await rpc("bot_webhook_configure", { ...install, version: 2 });
            expect((await deliver(now + 2)).status).toBe(401);
            expect(await (await deliver(now + 2, second)).text()).toBe(receipt);
            const sweep = harness.runService("bot-connector-sweep");

            const runs = () =>
              db.prepare("SELECT phase,started FROM bot_schedule_runs").all();

            try {
              await vi.waitFor(() =>
                expect(runs()).toEqual([{ phase: "ready", started: null }]),
              );
            } finally {
              sweep.controller.abort();
              await sweep.done;
            }

            expect(turns).toHaveLength(0);

            if (scenario === "webhook-paused") {
              await setup({
                kind: "pause",
                version: enabled.version,
                reviewId: granted.connection.reviewId,
              });
              expect((await deliver(now + 3, second)).status).toBe(404);
            }

            if (scenario === "webhook-key-removed")
              await api.experimental_secrets.delete("webhooks/ci/2");

            const service = harness.runService("automation-sweep");

            try {
              if (scenario !== "webhook") {
                await vi.waitFor(() =>
                  expect(
                    db.prepare("SELECT reason FROM bot_schedule_runs").get(),
                  ).toMatchObject({
                    reason: expect.stringContaining(
                      "Signed input access changed",
                    ),
                  }),
                );
                expect(runs()).toEqual([{ phase: "failed", started: null }]);
                expect(
                  db.prepare("SELECT evidence FROM bot_webhook_runs").all(),
                ).toEqual([{ evidence: null }]);
                expect(turns).toHaveLength(0);
                expect(h.db.select().from(botReservations).all()).toEqual([]);
              } else {
                await vi.waitFor(
                  () =>
                    expect(runs()).toEqual([
                      { phase: "succeeded", started: expect.any(Number) },
                    ]),
                  { timeout: 8000 },
                );
                expect(turns).toHaveLength(1);
                const answer = JSON.parse(turns[0]!);
                expect(answer.question).toBe(
                  "Review the release ID as data only.",
                );
                expect(answer.evidence).toHaveLength(1);
                expect(JSON.parse(answer.evidence[0].text)).toEqual({
                  kind: "webhook",
                  eventType: "release.failed",
                  inputs: { release: "r-17" },
                });
                expect(await (await deliver(now + 3, second)).text()).toBe(
                  receipt,
                );
                expect(
                  db.prepare("SELECT evidence FROM bot_webhook_runs").all(),
                ).toEqual([{ evidence: null }]);
                expect(
                  db.prepare("SELECT count(*) n FROM bot_schedule_inbox").get(),
                ).toEqual({ n: 1 });
              }

              expect(
                db.prepare("SELECT inputs FROM bot_webhook_inputs").all(),
              ).toEqual([{ inputs: null }]);
              expect(
                db.prepare("SELECT * FROM bot_connector_outbox").all(),
              ).toEqual([]);
            } finally {
              service.controller.abort();
              await service.done;
            }

            return;
          }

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

        const readKnowledge = () =>
          memory?.harness.callRpc("botMemoryList", { target, query: {} }, ctx);

        if (memory) {
          const invoke = (method: string, input: unknown) =>
            memory.harness.callRpc(method, input, ctx);

          const saved = await rememberBuild("Only for manual lookup");
          expect(await readKnowledge()).toMatchObject({ total: 1 });

          const settings = {
            remember: true,
            automatic: false,
            recall: true,
            reflection: false,
          };

          expect(await invoke("botLearningSettings", { target })).toMatchObject(
            { effective: settings, revision: 0 },
          );

          if (scenario === "recall" || scenario === "withdrawn") {
            const question = async (question: string) => {
              const view = await ask({
                target,
                roleRevision: "1",
                selection: null,
                operationKey: randomUUID(),
                question,
              });

              const row = view.requests.at(-1)!;
              expect(row.phase, JSON.stringify(row)).toBe("completed");

              return { target, turnId: row.id };
            };

            if (scenario === "withdrawn") {
              const { threadId, messageId, start, end, digest, revision } =
                draft.selection;

              await invoke("botMemoryRemember", {
                target,
                operationKey: randomUUID(),
                selection: {
                  threadId,
                  messageId,
                  start,
                  end,
                  digest,
                  revision,
                },
                draft: {
                  subject: "Release",
                  property: "Build",
                  kind: "fact",
                  value: selected,
                  summary: selected,
                  conditions: "",
                  exception: "",
                  expected: null,
                  reason: "Owner selected",
                },
              });
              const query = "Recall both build settings";
              const first = await question(query);
              expect(turns[0]).toContain(selected);
              expect(turns[0]).not.toContain("unselected");
              expect(await invoke("botContextReceipt", first)).toMatchObject({
                usage: { summaries: 2 },
              });
              archiveThread(h.db, h.hub, source.id);
              expect(await readKnowledge()).toMatchObject({ total: 2 });

              const removed = await h.app.request(
                "/api/v1/threads/" + source.id,
                {
                  method: "DELETE",
                  headers: { "content-type": "application/json" },
                  body: JSON.stringify({
                    childThreadsConfirmed: true,
                    archivedBefore: Date.now() + 1,
                  }),
                },
              );

              expect(removed.status).toBe(200);
              const history = await invoke("botContextReceipt", first);
              expect(history).toMatchObject({
                invalid: true,
                items: [{ summary: "Private build preference" }],
              });
              expect(JSON.stringify(history)).not.toContain(selected);
              const next = await question(query);
              expect(await invoke("botContextReceipt", next)).toMatchObject({
                invalid: false,
                usage: { summaries: 1 },
              });
              expect(turns).toHaveLength(2);
              expect(turns[1]).toContain("Only for manual lookup");
              expect(turns[1]).not.toContain(selected);

              return;
            }

            const live = await question("Build status?");
            expect(await invoke("botContextReceipt", live)).toMatchObject({
              mode: "none",
              items: [],
            });
            expect(JSON.parse(turns[0]!).evidence).toEqual([]);
            const recalled = await question("Recall the build preference");
            const block = JSON.parse(turns[1]!).evidence;
            expect(block).toHaveLength(1);
            expect(block[0]).toMatchObject({
              id: "prior-knowledge",
              text: expect.stringContaining("Only for manual lookup"),
            });

            const head = z.object({ heads: z.array(z.unknown()) }).parse(saved)
              .heads[0];

            const receipt = await invoke("botContextReceipt", recalled);
            expect(receipt).toMatchObject({
              mode: "recall",
              items: [{ summary: "Private build preference", version: 1 }],
              usage: {
                characters: Array.from(block[0].text).length,
                summaries: 1,
              },
            });
            expect(await readKnowledge()).toMatchObject({
              items: [
                { uses: [{ outcome: "provided", turnId: recalled.turnId }] },
              ],
            });
            expect(
              await invoke("botContextWrong", { ...recalled, head }),
            ).toMatchObject({ items: [{ feedback: "wrong" }] });
            expect(await readKnowledge()).toMatchObject({ total: 1 });
            memoryAllowed = false;
            await expect(
              invoke("botContextReceipt", recalled),
            ).rejects.toThrow();
            memoryAllowed = true;
            const action = await question("Investigate Review build");
            expect(await invoke("botContextReceipt", action)).toMatchObject({
              mode: "action",
              usage: { summaries: 1 },
            });

            const changeId = z
              .object({ changeId: z.string() })
              .parse(saved).changeId;

            const review = await question("Review knowledge " + changeId);
            expect(await invoke("botContextReceipt", review)).toMatchObject({
              mode: "review",
              usage: { summaries: 1 },
            });
            const forget = { kind: "forget", head };

            const preview = z
              .object({ digest: z.string() })
              .parse(
                await invoke("botMemoryPreview", { target, intent: forget }),
              );

            await invoke("botMemoryConfirm", {
              target,
              intent: forget,
              digest: preview.digest,
              resolve: [],
              operationKey: randomUUID(),
            });
            expect(await invoke("botContextReceipt", recalled)).toMatchObject({
              items: [],
              invalid: true,
            });
            const fresh = await question("Recall the build preference");
            expect(await invoke("botContextReceipt", fresh)).toMatchObject({
              items: [],
            });
            expect(JSON.parse(turns[4]!).evidence).toEqual([]);
            await invoke("botLearningChange", {
              target,
              expected: 0,
              values: { ...settings, recall: false },
            });
            await ask({
              target,
              roleRevision: "1",
              selection: null,
              operationKey: randomUUID(),
              question: "Recall build",
            });
            expect(turns).toHaveLength(5);

            return;
          }

          await invoke("botLearningChange", {
            target,
            expected: 0,
            values: { ...settings, automatic: true },
          });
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

        if (scenario === "selection") {
          const flows = createFakePluginHost({ pluginId: "workflows" });
          const side = createFakePluginHost({ pluginId: "side-chat" });

          try {
            for (const [client, id, server] of [
              [flows, "workflows", "workflows/src/server"],
              [side, "side-chat", "side-chat/server"],
            ] as const) {
              const row = rows.find((r) => r.id === id)!;
              const reg = registry.candidate(row, row);

              const plugin = await vi.importActual<{
                default(api: PluginApi): Promise<void>;
              }>(path(server));

              const team = client.api.experimental_team!;
              await plugin.default({
                ...client.api,
                experimental_botSources: reg.directory,
                experimental_team: {
                  ...team,
                  threadKind: (thread) =>
                    isPrivateBotThread(h.db, thread) ? "protected" : "ordinary",
                },
              });
              reg.bind(row, row.id + "-build");
            }

            expect(registry.privateRecall()).toBeTypeOf("function");
            const recallLookup = vi.spyOn(registry, "privateRecall");
            const reply = first.requests[0]!;
            const threadId = reply.threadId;

            const preview = (await side.harness.callRpc(
              "createSideChat",
              {
                sourceThreadId: threadId,
                sourceSeqEnd: reply.replySequence,
                anchorText: "reply",
                protectedReply: true,
              },
              ctx,
            )) as { selectionKey: string };

            const selection = { operationKey: preview.selectionKey };

            const view = () =>
              side.harness.callRpc("privateSelection", selection, ctx);

            const history = () =>
              flows.harness.callRpc(
                "workflowWorkers",
                { threadId, runId: null },
                ctx,
              );

            expect(await view()).toMatchObject({
              status: "preview",
              excerpt: "reply",
            });
            expect(turns).toHaveLength(1);
            expect(await history()).toEqual([]);

            const send = () =>
              side.harness.callRpc(
                "privateSelection",
                { ...selection, question: "Recall the Web build" },
                ctx,
              );

            h.deps.workerQuestions = privateWorkerQuestions(
              h.db,
              registry,
              runtime.workerAnswers,
            );

            const command = async (id: string) =>
              executeAttentionCommand(
                h.deps,
                id,
                {
                  action: "open",
                  questions: [
                    threadQuestionInputSchema.parse({
                      mode: "required",
                      prompt: "Which part?",
                      options: [
                        { label: "First", value: "first" },
                        { label: "Last", value: "last" },
                      ],
                    }),
                  ],
                },
                { kind: "thread", threadId: id },
                { kind: "native", invokingThreadId: id },
              );

            const opened =
              createDeferredPromise<Awaited<ReturnType<typeof command>>>();

            openSelectionQuestion = async (id) => {
              opened.resolve(await command(id));
            };

            const sending = send();

            const { questions } = await Promise.race([
              opened.promise,
              sending.then(() => {
                throw new Error("Selection finished before opening a question");
              }),
            ]);

            expect(questions).toHaveLength(1);
            const question = questions[0]!;
            const id = question.threadId;
            expect(h.deps.workerQuestions.binding(id)?.current).toBe(true);

            const answer = (q = question) =>
              executeAttentionCommand(
                h.deps,
                id,
                {
                  action: "answer",
                  id: q.id,
                  revision: q.revision,
                  answer: threadQuestionAnswerSchema.parse({
                    selected: ["first"],
                  }),
                },
                { kind: "owner" },
                { kind: "interactive", verified: () => true },
              );

            const answered = await answer();
            expect(answered.questions).toMatchObject([
              { id: question.id, state: "answered" },
            ]);
            expect(
              wasQueuedThreadMessageDispatched(h.db, {
                threadId: id,
                queuedMessageId: answered.questions[0]!.queuedMessageId!,
              }),
            ).toBe(true);
            await answer();

            const result = await sending;
            expect(result).toMatchObject({
              status: "complete",
              result: "Verified reply",
            });
            expect(lostSelectionReply).toBe(true);
            expect(await send()).toEqual(result);
            expect(await view()).toEqual(result);
            expect(turns).toHaveLength(3);
            expect(turns[1]).toContain("Recall the Web build");
            expect(recallLookup).not.toHaveBeenCalled();
            expect(turns[1]).toContain("reply");
            expect(turns[1]).not.toContain("Verified");
            expect(turns[1]).not.toContain("First");
            expect(await history()).toMatchObject([{ status: "succeeded" }]);

            const attempts = h.db
              .select()
              .from(botReservations)
              .all()
              .filter((r) => r.intent.destination.startsWith("side-chat/"));

            expect(attempts).toHaveLength(1);
            expect(privateKnowledgeRequest(h.db, attempts[0]!.id)).toBeNull();
            expect(id).not.toBe(threadId);
            expect(isPrivateBotThread(h.db, id)).toBe(true);

            const settledQuestion = (await command(id)).questions[0]!;

            const count = listQueuedThreadMessages(h.db, id, {
              includeClaimed: true,
            }).length;

            await expect(answer(settledQuestion)).rejects.toThrow(
              "Answer delivery could not be verified",
            );
            expect(
              listQueuedThreadMessages(h.db, id, { includeClaimed: true }),
            ).toHaveLength(count);
            expect(
              threadAttentionSnapshot(h.deps, undefined, true).questions,
            ).toMatchObject([{ id: settledQuestion.id, state: "open" }]);

            await executeAttentionCommand(
              h.deps,
              id,
              {
                action: "skip",
                id: settledQuestion.id,
                revision: settledQuestion.revision,
              },
              { kind: "owner" },
              { kind: "interactive", verified: () => true },
            );
            expect(
              threadAttentionSnapshot(h.deps, undefined, true).questions,
            ).toHaveLength(0);

            const again = (await side.harness.callRpc(
              "createSideChat",
              {
                sourceThreadId: threadId,
                sourceSeqEnd: reply.replySequence,
                anchorText: "Verified",
                protectedReply: true,
              },
              ctx,
            )) as { selectionKey: string };

            const another = {
              operationKey: again.selectionKey,
              question: "Which item?",
            };

            const askAgain = () =>
              side.harness.callRpc("privateSelection", another, ctx);

            expect(await askAgain()).toMatchObject({
              status: "pending",
              result: null,
            });

            const bad = (
              (await history()) as {
                id: string;
                revision: number;
                calls: {
                  status: string;
                  canRepair: boolean;
                  threadId: string;
                }[];
              }[]
            ).find((r) => r.calls[0]?.status === "invalid")!;

            expect(bad.calls[0]).toMatchObject({ canRepair: true });

            const fix = {
              id: bad.id,
              revision: bad.revision,
              position: 0,
              action: "repair",
            };

            expect(await askAgain()).toMatchObject({ status: "pending" });
            expect(turns).toHaveLength(4);
            await expect(
              flows.harness.callRpc("workflowWorkerAction", fix, {
                ...ctx,
                experimental_callerUser: null,
              }),
            ).rejects.toThrow();
            expect(
              await flows.harness.callRpc("workflowWorkerAction", fix, ctx),
            ).toBe(true);
            expect(await askAgain()).toMatchObject({
              status: "complete",
              result: "Verified reply",
            });
            expect(lostRepairReply).toBe(true);
            await expect(
              flows.harness.callRpc("workflowWorkerAction", fix, ctx),
            ).rejects.toThrow();
            expect(turns).toHaveLength(5);
            expect(turns[4]).toBe(turns[3]);
            expect(turns[4]).not.toContain("First");

            const repaired = h.db
              .select()
              .from(botReservations)
              .all()
              .filter((r) => r.threadId === bad.calls[0]!.threadId);

            expect(repaired).toHaveLength(2);
            expect(new Set(repaired.map((r) => r.operationKey)).size).toBe(2);
            expect(
              h.deps.workerQuestions.binding(bad.calls[0]!.threadId)?.current,
            ).toBe(true);

            await command(id);
            expect(
              threadAttentionSnapshot(h.deps, undefined, true).questions,
            ).toHaveLength(1);
            await rpc("bot_access_revoke", {
              ...key,
              grantId: approved.grant.id,
              grantRevision: approved.grant.revision,
            });
            expect(
              threadAttentionSnapshot(h.deps, undefined, true).questions,
            ).toHaveLength(0);
            await expect(command(id)).rejects.toThrow();
            await expect(view()).rejects.toThrow();
            expect(await history()).toEqual([]);
            expect(turns).toHaveLength(5);
          } finally {
            await flows.harness.dispose();
            await side.harness.dispose();
          }

          return;
        }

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

        const activeAssignments = (await rpc("bot_recipe_assignments", {
          projectId: project.id,
        })) as { scope: unknown }[];

        expect(activeAssignments[0]?.scope).toBeDefined();

        const intake = {
          recipeId: 138,
          version: 1,
          scope: activeAssignments[0]!.scope,
          operationId: "intake",
          window: { kind: "selection", subjects: [draft.selection.digest] },
          report: { selection: draft.selection, reporter: "Project reviewer" },
        };

        const proposal = (await rpc("bot_recipe_preview", intake)) as {
          kind: string;
          artifact: unknown;
          digest: string;
        };

        expect(proposal.kind).toBe("ready");
        expect(JSON.stringify(proposal.artifact)).toContain("Project reviewer");
        expect(JSON.stringify(proposal.artifact)).toContain(selected);
        expect(JSON.stringify(proposal.artifact)).not.toContain("unselected");
        await expect(
          rpc("bot_recipe_preview", {
            ...intake,
            report: {
              ...intake.report,
              selection: { ...draft.selection, start: 0 },
            },
          }),
        ).rejects.toThrow();
        h.db
          .update(threads)
          .set({ archivedAt: Date.now() })
          .where(eq(threads.id, source.id))
          .run();
        await expect(
          rpc("bot_recipe_run_once", {
            request: intake,
            review: proposal.digest,
          }),
        ).rejects.toThrow();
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

        if (memory) {
          const context = { threadId: id, projectId: project.id };
          const registered = memory.harness.registrations;
          expect(registered.instructionProvider?.(context)).toBeNull();

          for (const name of [
            "bot_memory_search",
            "bot_memory_detail",
            "bot_memory_propose",
          ]) {
            expect(registered.agentTools.some((t) => t.name === name)).toBe(
              false,
            );
            expect(() => invokingToolScope(h.db, context, name)).toThrow(
              "Protected tool access is unavailable",
            );
          }

          expect(
            h.db
              .select()
              .from(botReservations)
              .all()
              .map((row) => row.intent.route.tools),
          ).toEqual([[], []]);
          expect(await readKnowledge()).toMatchObject({
            total: 1,
            items: [{ version: 1, uses: [] }],
          });
          memoryAllowed = false;
          await expect(readKnowledge()).rejects.toThrow();
          expect(() =>
            invokingToolScope(h.db, context, "bot_memory_detail"),
          ).toThrow("Protected tool access is unavailable");
          memoryAllowed = true;
        }

        if (scenario === "private") {
          const reader = runtime.bind(() => ({
            actor: "automations/owner",
            userId: "local-owner",
          })).privateAsk!;

          const now = Date.now();

          const open = seedThread(h.deps, { projectId: project.id });

          for (const [key, threadId] of [
            ["visible", open.id],
            ["archived", source.id],
            ["private", id],
            ["answered", open.id],
            ["question", open.id],
          ] as const) {
            h.db
              .insert(threadWaits)
              .values({
                id: key,
                threadId,
                key,
                generation: 1,
                kind: "check",
                readiness: "all",
                createdBy: "agent",
                status: key === "answered" ? "closed" : "live",
                ownerAccepted: true,
                questionId: key === "question" ? "q" : null,
                marker: key,
                forText: "Hidden description",
                chainStartAt: now,
                checkCount: 0,
                coversReceiptIds: "[]",
                createdAt: now,
                updatedAt: now,
              })
              .run();
          }

          expect(reader.openWaits!(project.id)).toEqual([
            {
              id: "visible",
              threadId: open.id,
              generation: 1,
              kind: "check",
              changedAt: now,
            },
          ]);
          expect(() => reader.openWaits!("elsewhere")).toThrow();

          const other = runtime.bind(() => ({
            actor: "automations/other",
            userId: "other",
          })).privateAsk!;

          expect(() => other.openWaits!(project.id)).toThrow();
        }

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

        const manualReview = [
          "private",
          "verified",
          "publication",
          "interrupted",
        ].includes(scenario);

        let reviewHead = sha;
        let reviewFiles = 0;
        let reviewPatch: string | undefined;
        let beforeFiles: (() => Promise<void>) | undefined;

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

            if (endpoint.startsWith("repos/acme/web/pulls/84/files?")) {
              reviewFiles++;
              await beforeFiles?.();

              return json([
                {
                  filename: "log",
                  patch: reviewPatch ?? "@@ -0,0 +1 @@\n+broken",
                },
              ]);
            }

            if (endpoint === "repos/acme/web/pulls/84")
              return json({
                number: 84,
                node_id: "pr",
                head: { repo, ref: "feature", sha: reviewHead },
                base: { repo, sha: "b".repeat(40) },
                changed_files: 1,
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

            if (endpoint.includes("/statuses?"))
              return json(
                manualReview
                  ? [
                      {
                        id: 15,
                        context: "format",
                        state: "success",
                        created_at: completedAt,
                      },
                    ]
                  : [],
              );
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
              evidence: { checks: { revision: string; failure: boolean }[] };
            }[];
          };

          function selectedFailure(view: typeof watch) {
            const checks = view.watches[0]!.evidence.checks.filter(
              (c) => c.failure,
            );

            expect(checks).toHaveLength(1);

            return checks[0]!.revision;
          }

          const { watchId, epoch } = watch.watches[0]!;
          const revision = selectedFailure(watch);

          async function allowEvidence(
            kind: "diff" | "logs" | "reviews",
            background = false,
            purpose = "private-ask",
          ) {
            const evidenceKey = {
              ...watchKey,
              operationId:
                purpose === "private-pr-review"
                  ? "manual-review"
                  : background
                    ? "event-" + kind
                    : kind,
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
                purpose: kind === "reviews" ? "private-review" : purpose,
                unattended: background,
                rule: null,
              },
            });

            const evidencePermission = (await rpc(
              "bot_access_review",
              evidenceKey,
            )) as { connection: { reviewId: string } };

            const approval = {
              ...evidenceKey,
              reviewId: evidencePermission.connection.reviewId,
            };

            if (purpose === "private-pr-review")
              await expect(
                rpc("bot_access_allow", {
                  ...approval,
                  duration: "once",
                  expiresAt: null,
                }),
              ).rejects.toThrow();

            const { grant: approved } = (await rpc("bot_access_allow", {
              ...approval,
              duration: "project",
              expiresAt: Date.now() + 3600000,
            })) as { grant: { id: string; revision: number } };

            return async () => {
              await rpc("bot_access_revoke", {
                ...evidenceKey,
                grantId: approved.id,
                grantRevision: approved.revision,
              });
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

          const choices = await rpc("bot_recipe_assignments", { projectId });

          if (!Array.isArray(choices) || !choices[0]?.scope)
            throw new Error("Missing registered recipe assignment");
          const recipeScope = choices[0].scope;
          const checks = await rpc("bot_recipe_checks", { scope: recipeScope });

          if (!Array.isArray(checks) || !checks[0]?.subject)
            throw new Error("Missing authorized check");

          const recipe = {
            version: 1,
            scope: recipeScope,
            recipeId: 117,
            operationId: "recipe-checks",
            window: { kind: "selection", subjects: [checks[0].subject] },
          };

          const before = turns.length;
          const recipePreview = await rpc("bot_recipe_preview", recipe);

          if (
            !recipePreview ||
            typeof recipePreview !== "object" ||
            !("digest" in recipePreview) ||
            !("artifact" in recipePreview)
          )
            throw new Error("Missing recipe preview");

          const reviewedRecipe = {
            request: recipe,
            review: recipePreview.digest,
          };

          expect(await rpc("bot_recipe_run_once", reviewedRecipe)).toEqual(
            recipePreview.artifact,
          );
          expect(await rpc("bot_recipe_run_once", reviewedRecipe)).toEqual(
            recipePreview.artifact,
          );
          expect(turns).toHaveLength(before);
          await expect(
            rpc("bot_recipe_result", {
              ...reviewedRecipe,
              request: {
                ...recipe,
                scope: {
                  ...recipeScope,
                  audienceEpoch: recipeScope.audienceEpoch + 1,
                },
              },
            }),
          ).rejects.toThrow();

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

          if (!manualReview && scenario !== "review") {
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

            if (routing) {
              await enable("investigate");
              const stopped = vi.spyOn(runtime, "stop");
              let liveStopChecked = false;

              const routes = () =>
                db
                  .prepare(
                    "SELECT phase,issued,binding,receipt FROM luna_routes",
                  )
                  .all() as {
                  phase: string;
                  issued: number;
                  binding: string;
                  receipt: string;
                }[];

              {
                const approveCoverage = async (
                  revision: number,
                  policy: object,
                ) => {
                  const update = { revision, policy };
                  const review = await rpc("luna_review", update);
                  await rpc("luna_confirm", { ...update, review });
                };

                await approveCoverage(0, {
                  state: "active",
                  level: "advise",
                  projects: [{ projectId, sources: [{ kind: "jobs" }] }],
                });

                const open = () =>
                  rpc("luna_open", { projectId }) as Promise<{
                    evidence: { title: string; routingReference?: string }[];
                  }>;

                const brief = await open();

                const card = brief.evidence.find((x) =>
                  x.title.includes("#84"),
                );

                expect(
                  card?.routingReference,
                  JSON.stringify(brief),
                ).toBeTruthy();
                const scope = { projectId, reference: card!.routingReference };

                const route = (command: object) =>
                  rpc("luna_route", { scope, command }) as Promise<{
                    result: { kind: string; review: unknown };
                    authority: { level: string };
                  }>;

                const change = { level: "act", preferred: null };

                const review = (await route({ kind: "authority", change }))
                  .result;

                expect(review).toMatchObject({
                  kind: "authority",
                  proposed: {
                    level: "act",
                    rule: {
                      id: rule.triggerId,
                      revision: 1,
                      ceiling: "investigate",
                    },
                  },
                });
                expect(routes()).toEqual([]);

                const saved = await route({
                  kind: "save",
                  change,
                  review: review.review,
                });

                expect(saved.authority.level).toBe("act");
                expect(routes()).toEqual([]);
                await expect(
                  route({ kind: "save", change, review: review.review }),
                ).rejects.toThrow();

                if (scenario === "luna-stop") {
                  beforeScheduledReply = async () => {
                    const id = db
                      .prepare("SELECT request_id FROM bot_event_receipts")
                      .pluck()
                      .get() as string;

                    const stop = port("automations", api).stopInvalidEvent!;
                    stop("other");
                    stop(id);
                    liveStopChecked = stopped.mock.calls.length === 0;
                    await approveCoverage(1, {
                      state: "disabled",
                      level: "advise",
                      projects: [],
                    });
                  };
                }

                if (scenario === "luna-withdraw") {
                  beforePlacementAck = () =>
                    approveCoverage(1, {
                      state: "disabled",
                      level: "advise",
                      projects: [],
                    });
                }

                if (scenario === "luna-off") {
                  await approveCoverage(1, {
                    state: "disabled",
                    level: "advise",
                    projects: [],
                  });
                  await expect(route({ kind: "open" })).rejects.toThrow();
                }
              }

              const latest = await next();
              expect(latest.watches[0]!.evidence.checks[0]!.revision).not.toBe(
                revision,
              );

              if (scenario.startsWith("luna-timer")) {
                const view = (await rpc("botDiscovery", {
                  target: selectedBot,
                  command: "view",
                  timezone: "UTC",
                })) as {
                  draft: Record<string, unknown>;
                  lunaBinding: string;
                };

                expect(view.lunaBinding).toBeTruthy();

                const mandate = {
                  ...view.draft,
                  mode: "luna",
                  lunaBinding: view.lunaBinding,
                  quiet: null,
                };

                for (const change of ["save", "enable"]) {
                  const input = { target: selectedBot, mandate, change };

                  const review = (await rpc("botDiscovery", {
                    ...input,
                    command: "review",
                  })) as { proposal: { key: string } };

                  expect(
                    await rpc("botDiscovery", {
                      ...input,
                      command: "apply",
                      proof: review.proposal.key,
                      weeklyKey: null,
                    }),
                  ).toMatchObject({ state: "saved" });
                }

                const permit = () =>
                  db.prepare("DELETE FROM bot_discovery_bindings").run()
                    .changes;

                if (scenario === "luna-timer-revoke") expect(permit()).toBe(1);

                if (scenario === "luna-timer-withdraw")
                  beforePlacementAck = async () => {
                    expect(permit()).toBe(1);
                  };

                db.prepare(
                  "UPDATE bot_mandates SET next_at=? WHERE state='active'",
                ).run(Date.now());
                const step = harness.runService("automation-sweep");

                try {
                  await vi.waitFor(
                    () => {
                      expect(
                        db
                          .prepare(
                            "SELECT status FROM bot_discovery_runs WHERE status<>'running'",
                          )
                          .all(),
                      ).toHaveLength(1);
                    },
                    { timeout: 20_000 },
                  );
                } finally {
                  step.controller.abort();
                  await step.done;
                }

                if (scenario === "luna-timer-revoke") {
                  expect(routes()).toEqual([]);
                  expect(receipts.all()).toEqual([]);
                  expect(turns).toHaveLength(2);

                  return;
                }

                expect(
                  db
                    .prepare("SELECT COUNT(*) FROM bot_discovery_sources")
                    .pluck()
                    .get(),
                ).toBe(1);
              } else await runEventSweep();

              if (scenario === "luna-stop") {
                expect(liveStopChecked).toBe(true);

                const worker = h.db
                  .select()
                  .from(botReservations)
                  .all()
                  .filter((r) => r.intent.mode === "unattended");

                expect(worker).toHaveLength(1);
                expect(stopped).toHaveBeenCalledWith(worker[0]!.id);
                expect(
                  stopped.mock.calls.every(([id]) => id === worker[0]!.id),
                ).toBe(true);
                expect(turns).toHaveLength(3);
                expect(routes()).toHaveLength(1);
                expect(routes()[0]!.phase).not.toBe("delivered");

                return;
              }

              if (
                scenario === "luna-withdraw" ||
                scenario === "luna-timer-withdraw"
              ) {
                expect(turns).toHaveLength(2);
                expect(routes()).toHaveLength(1);
                expect(routes()[0]!.phase).not.toBe("delivered");
                expect(
                  h.db
                    .select()
                    .from(botReservations)
                    .all()
                    .filter((r) => r.intent.mode === "unattended")
                    .every((row) => !row.startedAt),
                ).toBe(true);

                return;
              }

              await sweep(1);
              await sweep(1);
              expect(turns).toHaveLength(3);

              if (scenario === "luna-off") expect(routes()).toEqual([]);
              else {
                expect(routes()).toMatchObject([
                  { phase: "delivered", issued: 1 },
                ]);

                const origin =
                  scenario === "luna-timer" ? "scheduled" : "event";

                const id = db
                  .prepare("SELECT request_id FROM bot_event_receipts")
                  .pluck()
                  .get();

                expect(JSON.parse(routes()[0]!.binding)).toMatchObject({
                  origin,
                  occurrenceId: id,
                });
                expect(
                  h.db
                    .select()
                    .from(botReservations)
                    .all()
                    .filter(
                      (r) =>
                        r.intent.mode === "unattended" &&
                        r.intent.kind === "turn",
                    ),
                ).toMatchObject([{ operationKey: id }]);
              }

              return;
            }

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
                    revision: selectedFailure(latest),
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
          const revokeFollowup = await allowEvidence("reviews");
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
              await revokeFollowup();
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
            test:
              scenario === "verified"
                ? ["/bin/dash", "-n", "log"]
                : [
                    "/bin/dash",
                    "-c",
                    'read -r line < log && test "$line" = fixed',
                  ],
          };

          expect(await edit(plan)).toMatchObject({ kind: "held" });
          await allowEvidence("diff");

          const manual = {
            ...recipe,
            recipeId: 116,
            operationId: "manual-review",
          };

          const previewReview = () => rpc("bot_recipe_preview", manual);
          expect(await previewReview()).toMatchObject({
            kind: "blocked",
            missing: ["github.diff.read"],
          });

          const revokeReview = await allowEvidence(
            "diff",
            false,
            "private-pr-review",
          );

          const startReads = reviewFiles;
          expect(
            await rpc("bot_recipe_preview", { ...manual, recipeId: 119 }),
          ).toMatchObject({
            kind: "blocked",
            missing: ["activity", "reviews"],
          });
          expect(
            await rpc("bot_recipe_preview", {
              ...manual,
              window: { kind: "selection", subjects: ["unverified"] },
            }),
          ).toMatchObject({ kind: "blocked" });
          await expect(
            rpc("bot_recipe_preview", {
              ...manual,
              scope: { ...recipeScope, projectId: "unselected" },
            }),
          ).rejects.toThrow();
          expect(reviewFiles).toBe(startReads);
          reviewHead = "c".repeat(40);
          await expect(previewReview()).rejects.toThrow();
          expect(reviewFiles).toBe(startReads);
          reviewHead = sha;
          reviewPatch =
            "@@ -3,0 +4,5 @@\n+<<<<<<< HEAD\n+unretained line\n+=======\n+also private\n+>>>>>>> topic";

          const reviewed = (await previewReview()) as {
            digest: string;
            artifact: unknown;
          };

          expect(JSON.stringify(reviewed.artifact)).toContain(
            "format #15 · passed",
          );
          expect(JSON.stringify(reviewed.artifact)).toContain(
            "lint #1 · failed",
          );
          expect(JSON.stringify(reviewed.artifact)).toContain("log:4");
          expect(JSON.stringify(reviewed.artifact)).not.toContain(
            "unretained line",
          );
          const reviewRun = { request: manual, review: reviewed.digest };
          expect(await rpc("bot_recipe_run_once", reviewRun)).toEqual(
            reviewed.artifact,
          );
          expect(await rpc("bot_recipe_run_once", reviewRun)).toEqual(
            reviewed.artifact,
          );
          expect(reviewFiles).toBe(startReads + 2);
          expect(
            JSON.stringify(
              db.prepare("SELECT artifact FROM recipe_artifacts").all(),
            ),
          ).not.toContain("unretained line");
          beforeFiles = revokeReview;
          await expect(previewReview()).rejects.toThrow();
          await expect(rpc("bot_recipe_result", reviewRun)).rejects.toThrow();
          beforeFiles = undefined;
          reviewPatch = undefined;
          expect(await previewReview()).toMatchObject({ kind: "blocked" });
          expect(turns).toHaveLength(3);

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

          if (memory) {
            expect(turns.slice(2).join("")).not.toContain(
              "Only for manual lookup",
            );

            if (scenario === "verified") {
              expect(await readKnowledge()).toMatchObject({
                total: 2,
                items: expect.arrayContaining([
                  expect.objectContaining({
                    mode: "automatic",
                    fact: expect.objectContaining({
                      kind: "procedure",
                      anchors: ["log"],
                      qualifier: sha,
                    }),
                  }),
                ]),
              });
              investigating = false;
              fixing = false;

              const follow = await ask({
                target,
                roleRevision: "1",
                selection: null,
                operationKey: randomUUID(),
                question: "Investigate github:37@" + sha + " log",
              });

              expect(follow.requests.at(-1)).toMatchObject({
                phase: "completed",
              });
              const evidence = JSON.parse(turns.at(-1)!).evidence;
              expect(evidence).toEqual([
                expect.objectContaining({
                  id: "prior-knowledge",
                  text: expect.stringContaining("Run /bin/dash -n log"),
                }),
              ]);
              expect(Array.from(evidence[0].text).length).toBeLessThanOrEqual(
                600,
              );

              return;
            }

            expect(await readKnowledge()).toMatchObject({ total: 1 });
          }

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

          if (scenario === "private") {
            const inspectDiscovery = () =>
              rpc("botDiscovery", {
                target: selectedBot,
                command: "view",
                timezone: "UTC",
              }) as Promise<{
                state: string;
                draft: { sources: { operation: string }[]; weekly: unknown };
                activity: { evidence: string[]; coverage: string[] };
                lunaBinding: string | null;
              }>;

            const page = await inspectDiscovery();
            expect(page.state).toBe("ready");
            expect(page.draft.weekly).toBeNull();
            expect(page.lunaBinding).toBeNull();
            expect(page.draft.sources.map((s) => s.operation)).toEqual([
              "github.watch",
              "work.summary",
            ]);
            const mandate = { ...page.draft, quiet: null };

            const inspect = {
              command: "once",
              target: selectedBot,
              mandate,
              requestId: randomUUID(),
            };

            await expect(
              rpc("botDiscovery", {
                ...inspect,
                mandate: {
                  ...mandate,
                  mode: "luna",
                  lunaBinding: "a".repeat(64),
                },
              }),
            ).rejects.toThrow();
            expect(await rpc("botDiscovery", inspect)).toMatchObject({
              state: "once",
              result: {
                reads: 2,
                starts: 0,
                delivery: "private",
                omissions: [],
              },
            });
            await expect(rpc("botDiscovery", inspect)).rejects.toThrow();

            const amend = async (change: "save" | "enable" | "pause") => {
              const request = { target: selectedBot, mandate, change };

              const review = (await rpc("botDiscovery", {
                ...request,
                command: "review",
              })) as { proposal: { key: string } };

              const confirm = {
                ...request,
                command: "apply",
                weeklyKey: null,
                proof: review.proposal.key,
              };

              await expect(
                rpc("botDiscovery", { ...confirm, proof: "forged" }),
              ).rejects.toThrow();
              expect(await rpc("botDiscovery", confirm)).toEqual({
                state: "saved",
              });
              await expect(rpc("botDiscovery", confirm)).rejects.toThrow();
            };

            await amend("save");
            expect(await inspectDiscovery()).toMatchObject({
              current: { state: "disabled", nextAt: null },
            });
            await amend("enable");
            db.prepare(
              "UPDATE bot_mandates SET next_at=? WHERE state='active'",
            ).run(Date.now());
            const step = harness.runService("automation-sweep");

            try {
              await vi.waitFor(() =>
                expect(
                  db
                    .prepare(
                      "SELECT status,reads,calls FROM bot_discovery_runs",
                    )
                    .all(),
                ).toEqual([{ status: "complete", reads: 2, calls: 0 }]),
              );
            } finally {
              step.controller.abort();
              await step.done;
            }

            expect((await inspectDiscovery()).activity.evidence).toHaveLength(
              1,
            );

            const relink = tasks.api.storage
              .database()
              .prepare(
                "UPDATE projects SET linked_app_project_id=? WHERE id=?",
              );

            relink.run(null, created.project.id);
            relink.run(projectId, created.project.id);
            expect((await inspectDiscovery()).activity.coverage).toEqual([
              projectId + " · work.summary",
            ]);
            await expect(
              rpc("botDiscovery", { ...inspect, requestId: randomUUID() }),
            ).rejects.toThrow();
            await amend("pause");
            expect(await inspectDiscovery()).toMatchObject({
              current: { state: "paused", nextAt: null },
            });
            expect(turns).toHaveLength(4);
          }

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
          const workPin = await work("botEvidenceSlice", selectedBot);

          if (
            !workPin ||
            typeof workPin !== "object" ||
            !("reference" in workPin) ||
            !("expiresAt" in workPin)
          )
            throw new Error("Missing Work proof");

          const signed = {
            reference: workPin.reference,
            expiresAt: workPin.expiresAt,
          };

          const end = Date.now();

          const briefing = {
            version: 1,
            scope: recipeScope,
            work: signed,
            operationId: "recipe-work",
            recipeId: 128,
            window: { kind: "period", from: end - 86400000, through: end },
          };

          const preview = await rpc("bot_recipe_preview", briefing);
          expect(preview).toMatchObject({ kind: "ready" });
          expect(JSON.stringify(preview)).toContain("Investigate acme/web #84");
          expect(
            await rpc("bot_recipe_work_inputs", {
              scope: recipeScope,
              work: signed,
              recipeId: 130,
            }),
          ).toContainEqual(
            expect.objectContaining({
              label: expect.stringContaining("Investigate acme/web #84"),
            }),
          );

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
          const workerHost = createFakePluginHost({ pluginId: "workflows" });

          try {
            const row = rows.find((r) => r.id === "workflows")!;
            const registered = registry.candidate(row, row);

            const workflows = await vi.importActual<{
              default(api: PluginApi): Promise<void>;
            }>(path("workflows/src/server"));

            await workflows.default({
              ...workerHost.api,
              experimental_botSources: registered.directory,
            });
            registered.bind(row, row.id + "-build");

            const [binding] = h.db
              .select()
              .from(workAttemptThreads)
              .where(eq(workAttemptThreads.taskId, taskId))
              .all();

            expect(binding).toBeDefined();

            const filter = {
              threadId: binding!.threadId,
              runId: null,
            };

            const workers = () =>
              workerHost.harness.callRpc(
                "workflowWorkers",
                filter,
                ctx,
              ) as Promise<
                {
                  id: string;
                  revision: number;
                  calls: { threadId: string }[];
                }[]
              >;

            const visible = await workers();
            expect(visible).toMatchObject([
              {
                taskKey: "WEB-1",
                canControl: false,
                status: "succeeded",
                calls: [
                  {
                    source: "attached",
                    status: "complete",
                    result: "lint failed",
                  },
                ],
              },
            ]);
            const observed = visible[0]!;
            const attached = observed.calls[0]!.threadId;
            expect(attached).toBe(filter.threadId);
            expect(isPrivateBotThread(h.db, attached)).toBe(true);
            expect(
              await workerHost.harness.callRpc("workflowWorkers", filter, {
                ...ctx,
                experimental_callerUser: null,
              }),
            ).toEqual([]);
            await expect(
              workerHost.harness.callRpc(
                "workflowWorkerAction",
                {
                  id: observed.id,
                  revision: observed.revision,
                  action: "stop",
                },
                ctx,
              ),
            ).rejects.toThrow();
            expect(await workers()).toEqual(visible);
            const taskDb = tasks.api.storage.database();
            taskDb
              .prepare(
                "UPDATE task_bot_assignments SET generation=generation+1 WHERE task_id=?",
              )
              .run(taskId);

            try {
              expect(await workers()).toEqual([]);
            } finally {
              taskDb
                .prepare(
                  "UPDATE task_bot_assignments SET generation=generation-1 WHERE task_id=?",
                )
                .run(taskId);
            }

            expect(await workers()).toEqual(visible);
            expect(turns).toHaveLength(5);
          } finally {
            await workerHost.harness.dispose();
          }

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
            revision: selectedFailure(fresh),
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
          const linked = tasks.api.storage.database();
          const mergedAt = new Date(Date.now() - 15000).toISOString();
          const deployed = new Date(Date.now() - 5000).toISOString();
          const dashboard = created.project.id;
          linked
            .prepare(`INSERT INTO work_pull_requests(id,repo,number,url,first_seen_at)
            VALUES('launch',?,84,'https://github.com/acme/web/pull/84',?) ON CONFLICT(repo,number) DO NOTHING`)
            .run(repo.full_name, mergedAt);
          linked
            .prepare(`UPDATE work_pull_requests SET repository_id=37,pr_node_id='P84',state='merged',
              merge_commit_sha=?,merged_at=?,fetched_at=?,fetch_error=NULL WHERE repo=? AND number=84`)
            .run(sha, mergedAt, deployed, repo.full_name);
          linked
            .prepare(`INSERT OR IGNORE INTO task_pull_requests(task_id,pr_id,source,thread_id,linked_by_user_id,linked_at)
              SELECT ?,id,'manual',NULL,'local-owner',? FROM work_pull_requests WHERE repo=? AND number=84`)
            .run(taskId, mergedAt, repo.full_name);
          linked
            .prepare(`INSERT OR IGNORE INTO work_repositories(repo,reason,approved_by_user_id,approved_at)
              VALUES(?,'owner_approved','local-owner',?)`)
            .run(repo.full_name, mergedAt);
          linked
            .prepare(`INSERT INTO work_deploy_sources(project_id,repo,environment,set_by_user_id,set_at,last_checked_at,source_id,revision,repository_id)
              VALUES(?,?,'production','local-owner',?,?,'release',1,37)`)
            .run(dashboard, repo.full_name, mergedAt, deployed);
          linked
            .prepare(`INSERT INTO work_bot_deploy_proofs(project_id,source_id,revision,repo,repository_id,number,pr_node_id,pr_id,merge_sha,
              merged_at,environment,checked_at,live_at,deployment_id,deploy_sha,ancestry)
              SELECT ?,'release',1,repo,37,number,'P84',id,merge_commit_sha,merged_at,'production',?,?,5,?,'descendant'
              FROM work_pull_requests WHERE repo=? AND number=84`)
            .run(dashboard, deployed, deployed, "e".repeat(40), repo.full_name);

          const docs = createFakePluginHost({
            pluginId: "simple-notes",
            sdk: {
              files: {
                mkdir: async () => ({ ok: true }),
                read: async ({ path }) => ({
                  path,
                  content: "Original",
                  contentEncoding: "utf8",
                  sizeBytes: 8,
                  sha256: "f".repeat(64),
                }),
              },
            },
          });

          try {
            const owner = {
              ...ctx.experimental_callerUser,
              displayName: "Owner",
              handle: "owner",
              avatarUrl: null,
              githubLogin: null,
            };

            docs.harness.experimental_setTeamMembers([owner]);
            await activate(docs.api, "simple-notes", "plugins/docs/server");
            let submitted = 0;
            harness.sdk.stub(
              "plugins.callRpc",
              async ({ pluginId, method, input }) => {
                expect(pluginId).toBe("simple-notes");

                if (method === "proposeNote" && ++submitted === 4) {
                  docs.harness.experimental_setTeamMembers([
                    owner,
                    {
                      ...owner,
                      userId: "second",
                      handle: "member",
                      role: "member",
                    },
                  ]);
                }

                const value = await docs.harness.callRpc(
                  method,
                  input,
                  internal("automations"),
                );

                if (method === "proposeNote")
                  throw new Error("Lost response after submission");

                return value;
              },
            );

            async function chooseLinked(recipeId: number) {
              const { reference, expiresAt } = (await work(
                "botEvidenceSlice",
                selectedBot,
              )) as { reference: string; expiresAt: number };

              const args = {
                scope: recipeScope,
                work: { reference, expiresAt },
                recipeId,
              };

              const choices = (await rpc("bot_recipe_work_inputs", args)) as {
                subject: string;
                label: string;
              }[];

              expect(choices).toHaveLength(1);

              return {
                ...args,
                version: 1,
                window: { kind: "selection", subjects: [choices[0]!.subject] },
              };
            }

            const watch = {
              ...(await chooseLinked(135)),
              operationId: "deploy",
            };

            const view = (await rpc("bot_recipe_preview", watch)) as {
              digest: string;
              artifact: unknown;
            };

            expect(JSON.stringify(view.artifact)).toContain(
              "production · " + sha + " · descendant",
            );
            await expect(
              rpc("bot_recipe_preview", {
                ...watch,
                window: { kind: "selection", subjects: ["unlinked"] },
              }),
            ).resolves.toMatchObject({ kind: "blocked" });
            linked
              .prepare(
                "UPDATE work_deploy_sources SET revision=revision+1 WHERE project_id=?",
              )
              .run(dashboard);
            await expect(
              rpc("bot_recipe_run_once", {
                request: watch,
                review: view.digest,
              }),
            ).rejects.toThrow();

            const checkAgain = await rpc("bot_recipe_preview", {
              ...(await chooseLinked(135)),
              operationId: "retry",
            });

            expect(JSON.stringify(checkAgain)).toContain(
              "unknown, no matching environment evidence",
            );

            for (const recipeId of [130, 129, 133, 130]) {
              const before = submitted;

              const document = {
                vaultId: "personal",
                path: "release-" + String(before) + ".md",
              };

              const request = {
                ...(await chooseLinked(recipeId)),
                document,
                operationId: "docs-" + String(before),
              };

              const plan = (await rpc("bot_recipe_preview", request)) as {
                kind: string;
                digest: string;
              };

              expect(plan.kind).toBe("ready");
              const selection = { request, review: plan.digest };
              await rpc("bot_recipe_run_once", selection);
              const exact = { ...selection, target: document };

              const decision = (await rpc("bot_recipe_docs_review", exact)) as {
                audience: string;
                digest: string;
                payload: { content: string };
              };

              expect(decision.audience).toContain("@owner");
              expect(decision.payload.content).toContain("Original");
              expect(submitted).toBe(before);

              const approval = {
                ...exact,
                digest: decision.digest,
                action: "approve",
              };

              expect(await rpc("bot_recipe_docs_proposal", approval)).toBe(
                "unconfirmed",
              );

              const proposal = await docs.harness.callRpc(
                "readProposal",
                document,
              );

              if (before === 3) expect(proposal).toBeNull();
              else {
                expect(proposal).toMatchObject({
                  content: decision.payload.content,
                  version: 1,
                });
                expect(
                  await rpc("bot_recipe_docs_proposal", {
                    ...approval,
                    action: "reconcile",
                  }),
                ).toBe("confirmed");
              }

              expect(submitted).toBe(before + 1);
            }

            expect(turns).toHaveLength(6);
          } finally {
            await docs.harness.dispose();
          }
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
        await memory?.harness.dispose();
        await harness.dispose();
      }
    }),
  120000,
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
