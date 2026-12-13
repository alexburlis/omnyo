import { createHash, randomUUID } from "node:crypto";
import { turnScope } from "@omnyo/domain";
import { eq } from "drizzle-orm";
import { expect, it, vi } from "vitest";
import { createFakePluginHost } from "@omnyo/plugin-sdk/testing";
import type { PluginApi } from "@omnyo/plugin-sdk";
import {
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

it.runIf(process.platform === "darwin")(
  "upgrades the closed gate, dispatches two private turns and redacts the result after revocation",
  () =>
    withTestHarness(async (h) => {
      const { host, session } = seedHostSession(h.deps);

      const { project } = seedProjectWithSource(h.deps, {
        hostId: host.id,
        path: "/fixture",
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

      try {
        const [automation, personal, codex] = await Promise.all([
          vi.importActual<{ default(api: PluginApi): Promise<void> }>(
            path("automations/src/server"),
          ),
          vi.importActual<HostModule>(
            path("environment-personal-workspace/host"),
          ),
          vi.importActual<HostModule>(path("provider-codex/src/host")),
        ]);

        const ids = [
          "automations",
          "provider-codex",
          "account-pool",
          "environment-personal-workspace",
        ];

        const rows = ids.map((id) => ({
          id,
          sourceKind: "builtin" as const,
          sourceBuiltinName: id,
          version: "0.1.0",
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

        const core = runtime.bind(() => ({
          actor: "automations/owner",
          userId: "local-owner",
        }));

        const turns: string[] = [];
        const dataDir = h.deps.config.dataDir;

        for (const row of rows) {
          const registration = registry.candidate(row, row);

          if (row.id === "account-pool")
            registration.directory.registerPrivatePool!({
              async review() {
                return {
                  accountIdentity: "owner",
                  label: "Owner",
                  revision: 1,
                  validUntil: Date.now() + 60000,
                  upstream: "https://fixture.invalid",
                };
              },
              async send(route, instructions, input) {
                expect(runtime.route(route.sessionId)).toEqual(route);
                expect(instructions).toBe("Review selected evidence");
                turns.push(input);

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
              command.pluginId === "provider-codex" ? codex : personal;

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
        expect(calls.slice(7)).toEqual([
          "protectedEmpty",
          "retireProtectedEmpty",
        ]);
        expect(
          h.db
            .select()
            .from(environments)
            .all()
            .every((row) => row.status === "destroyed"),
        ).toBe(true);
        await expect(
          ask({ ...draft, operationKey: randomUUID() }),
        ).rejects.toThrow();
        expect(turns).toHaveLength(2);
      } finally {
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
