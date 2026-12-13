import { workAssignmentCore } from "../../src/services/threads/work-assignments.js";
import { createDeferredPromise } from "@omnyo/test-helpers";
import fs from "node:fs/promises";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  replaceStoredProviderModelCatalog,
  setNativeClaudeProfilesOwnerPilot,
  createConnection,
  ensureCoordinatorStoreId,
  botReservations,
  listQueuedThreadMessages,
  threads,
  queuedThreadMessages,
} from "@omnyo/db";
import Database from "better-sqlite3";
import { createBotSourceRegistry } from "../../src/services/plugins/bot-source-registry.js";
import type { BotSubmissionApi, BotSourceDirectory } from "@omnyo/plugin-sdk";
import type {
  BotHostCommand,
  BotHostEvent,
  BotReceipt,
  BotIntent,
} from "@omnyo/domain";
import { afterEach, describe, it, expect, vi } from "vitest";
import { eq } from "drizzle-orm";
import {
  BotLedger,
  botDigest,
  type BotPolicy,
} from "../../src/services/threads/bot-ledger.js";
import { invokingToolScope } from "../../src/services/plugins/plugin-tool-calls.js";
import { continueThread } from "../../src/services/threads/thread-continue.js";
import { runQueuedMessageDispatch } from "../../src/services/threads/queued-message-dispatch.js";
import { listQueuedThreadCommands } from "../helpers/commands.js";
import {
  sendQueuedMessage,
  sendNextQueuedMessageIfPresent,
} from "../../src/services/threads/queued-messages.js";
import { closedBotSubmissions } from "../../src/services/threads/bot-guard.js";
import {
  createBotSubmissions,
  type PrepareBotGrant,
} from "../../src/services/threads/bot-submissions.js";
import {
  seedEnvironment,
  seedHostSession,
  seedProjectWithSource,
  seedSession,
} from "../helpers/seed.js";
import { availableModelFixture } from "../helpers/available-models.js";
import { createTestDb, withTestHarness } from "../helpers/test-app.js";

function intent(storeId: string, key: string): BotIntent {
  return {
    storeId,
    operationKey: key,
    workspaceId: "workspace",
    botId: "review",
    projectId: key,
    assignmentId: key,
    generation: 1,
    policyRevision: 1,
    assignmentRevision: 1,
    roleRevision: 1,
    executionRevision: 1,
    audience: "private",
    destination: "home",
    contextDigest: "context",
    operationDigest: "operation",
    purpose: "private-ask",
    kind: "turn",
    mode: "unattended",
    rule: { id: "review", revision: 1 },
    parentId: null,
    rootId: null,
    attemptId: key,
    grants: [
      {
        issuer: "automations",
        artifact: "build",
        grantId: "grant",
        revision: 1,
        connectionRevision: "c1",
        operation: "private.ask",
        resourceId: "project",
        accountId: "account",
        organizationId: "org",
      },
    ],
    route: {
      hostId: "host",
      hostIdentity: "instance-1",
      environment: "/work",
      providerId: "codex",
      launcherRevision: "1",
      profileId: null,
      accountId: "A",
      accountRevision: 1,
      allowanceId: "included",
      routeId: "route",
      model: "gpt-5-mini",
      reasoningLevel: "medium",
      permissionMode: "accept-edits",
      tools: ["read"],
      roots: ["/work"],
      destinations: [],
      credentialRefs: [],
    },
  };
}

function policy(request: BotIntent): Extract<BotPolicy, { kind: "verified" }> {
  return {
    kind: "verified",
    intentDigest: botDigest(request),
    zone: "Europe/Berlin",
    unattended: true,
    includedOnly: true,
    allowance: {
      accountIdentity: "A",
      accountId: request.route.accountId,
      accountRevision: request.route.accountRevision,
      routeId: request.route.routeId,
      allowanceId: request.route.allowanceId,
      model: request.route.model,
      upstream: "https://included.example",
      remaining: 1,
      validUntil: Number.MAX_SAFE_INTEGER,
    },
    confinement: true,
    transcriptFence: true,
    manualQueued: false,
    limits: { workspace: 1 },
  };
}

async function checkBeforeIdentity(home: string) {
  const importer = (name: string) =>
    new URL(
      "../../../../plugins/chat-importer/src/" + name + ".ts",
      import.meta.url,
    ).pathname;

  const [{ scanNativeChats, readNativeChat }, { writeSimpleCodexChat }] =
    await Promise.all([
      vi.importActual<{
        scanNativeChats(environment: unknown, input: unknown): Promise<unknown>;
        readNativeChat(environment: unknown, input: unknown): Promise<unknown>;
      }>(importer("host")),
      vi.importActual<{
        writeSimpleCodexChat(root: string, input: unknown): Promise<string>;
      }>(importer("native/testing/fixture-store")),
    ]);

  const nowMs = Date.now();
  const id = "unclaimed";

  const sourcePath = await writeSimpleCodexChat(home, {
    id,
    cwd: home,
    startAt: nowMs - 20_000,
    lastAt: nowMs,
    prompt: "Unclaimed rollout",
  });

  const opened = vi.spyOn(fs, "open");

  try {
    const environment = {
      homeDir: home,
      env: { CODEX_HOME: home },
      platform: process.platform,
    };

    await Promise.all([
      expect(
        scanNativeChats(environment, {
          days: 1,
          nowMs,
          resolvePaths: [],
          exclusions: [],
        }),
      ).resolves.toMatchObject({
        chats: [],
        dropped: [],
        roots: { codex: null },
      }),
      expect(
        readNativeChat(environment, {
          providerId: "codex",
          sourceProviderThreadId: id,
          sourcePath,
          exclusions: [],
        }),
      ).rejects.toThrow(/does not belong/),
    ]);
    expect(opened.mock.calls.map(([file]) => file)).not.toContain(sourcePath);
  } finally {
    opened.mockRestore();
  }
}

const actor = "owner";

afterEach(() => vi.restoreAllMocks());

describe("protected bot admission", () => {
  it("binds Automations approval to the active build, pinned role and original host through exit", () =>
    withTestHarness(async (h) => {
      const { host, session } = seedHostSession(h.deps);
      const path = "/tmp/bot-grant";

      const { project } = seedProjectWithSource(h.deps, {
        hostId: host.id,
        path,
      });

      seedEnvironment(h.deps, { hostId: host.id, path, projectId: project.id });
      const i = intent(ensureCoordinatorStoreId(h.db), "ask");
      i.projectId = project.id;
      i.mode = "interactive";
      i.rule = null;
      i.route.environment = path;
      i.route.hostId = host.id;

      const owner = {
        id: "automations",
        version: "0.1.0",
        enabled: true,
        sourceKind: "builtin" as const,
        sourceBuiltinName: "automations",
        activeArtifactId: null,
        installedAt: 1,
        removedAt: null,
        rootDir: "/bundled/automations",
      };

      const handle = {};

      const registry = createBotSourceRegistry({
        installed: () => owner,
        active: () => ({ handle, status: "running" }),
        catalog: [{ pluginId: owner.id, name: owner.id }],
        checkScope: () => "allowed",
        activeGrantSession: (p, s) => p === "local-owner" && s === "session",
      });

      const registration = registry.candidate(owner, owner);
      const directory = registration.directory;

      const automations = (name: string) =>
        new URL(
          "../../../../plugins/automations/src/" + name + ".ts",
          import.meta.url,
        ).pathname;

      type View = {
        connection: { reviewId: string };
        grant: { id: string; revision: number };
      };

      const [
        { profileMigration },
        { botAccessMigration },
        { assignmentPolicy },
        { createBotAccess },
        { prepareBotRequest },
        { createBotHost },
      ] = await Promise.all([
        vi.importActual<{ profileMigration: string }>(
          automations("bot-profile-store"),
        ),
        vi.importActual<{ botAccessMigration: string }>(
          automations("bot-access-store"),
        ),
        vi.importActual<{ assignmentPolicy(db: Database.Database): unknown }>(
          automations("bot-access-policy"),
        ),
        vi.importActual<{
          createBotAccess(input: {
            db: Database.Database;
            directory: BotSourceDirectory;
            policy: unknown;
          }): {
            verifyForExecution: PrepareBotGrant;
            handlers: {
              bot_access_save(input: unknown, ctx: unknown): unknown;
              bot_access_review(input: unknown, ctx: unknown): Promise<View>;
              bot_access_allow(input: unknown, ctx: unknown): Promise<View>;
              bot_access_revoke(input: unknown, ctx: unknown): Promise<unknown>;
            };
          };
        }>(automations("bot-access")),
        vi.importActual<{
          prepareBotRequest(
            api: { experimental_botSubmissions: BotSubmissionApi },
            review: { intent: BotIntent; text: string; threadId: null },
            key: string,
          ): {
            send(): Promise<BotReceipt>;
            inspect(): Promise<BotReceipt>;
          };
        }>(automations("bot-request")),
        vi.importActual<{
          createBotHost(
            owner: {
              root: string;
              hostId: string;
              hostIdentity: string;
              verify(c: BotHostCommand): void;
              launch(
                c: BotHostCommand,
                paths: { home: string },
              ): {
                stop(): void;
                exited: Promise<"stopped">;
              };
            },
            report: (id: string, event: BotHostEvent) => void,
          ): {
            receive(command: BotHostCommand): Promise<void>;
            stop(id: string): void;
          };
        }>(
          new URL("../../../host-daemon/src/bot-attempt.ts", import.meta.url)
            .pathname,
        ),
      ]);

      const db = new Database(":memory:");
      const root = mkdtempSync(join(tmpdir(), "bot-grant-"));

      try {
        db.exec(profileMigration + botAccessMigration);
        db.prepare(
          "INSERT INTO bot_profiles VALUES(?,?,'active',1,1,'review')",
        ).run(i.botId, i.workspaceId);
        db.prepare(
          "INSERT INTO bot_assignments VALUES(?,?,?,1,1,'active',NULL,NULL,?)",
        ).run(
          i.assignmentId,
          i.botId,
          i.projectId,
          JSON.stringify({
            instructions: "",
            pinned: false,
            hostId: host.id,
            providerId: "codex",
            model: i.route.model,
            reasoning: i.route.reasoningLevel,
            ceiling: "interactive",
            backgroundLimit: 0,
          }),
        );

        const access = createBotAccess({
          db,
          directory,
          policy: assignmentPolicy(db),
        });

        directory.registerGrantVerifier!(access.verifyForExecution);
        directory.register({
          contract: "scoped-read-v1",
          describe: async (scope) => ({
            kind: "connected",
            accountId: scope.accountId,
            organizationId: scope.organizationId,
            accountLabel: "Owner",
            connectionRevision: "c1",
            resourceId: scope.resourceId,
            resourceLabel: "Web",
            operations: ["private.ask"],
            validatedAt: Date.now(),
            validUntil: Date.now() + 60000,
          }),
          read: async () => {
            throw new Error("Unexpected read");
          },
          reconcile: async () => "unknown",
          test: async () => {
            throw new Error("Unexpected test");
          },
          cancel: async () => {
            throw new Error("Unexpected cancellation");
          },
        });
        registration.bind(handle, "build");

        const ctx = {
          experimental_caller: { kind: "client" },
          callerSurface: "app",
          experimental_signal: new AbortController().signal,
          experimental_callerUser: { role: "owner", userId: "local-owner" },
          experimental_humanActionContext: {
            sessionId: "session",
            ownerKey: i.workspaceId,
            ownerInteractive: true,
            ownerAdminInteractive: true,
            expiresAt: Date.now() + 60000,
          },
        };

        const grant = i.grants[0]!;
        const key = { projectId: i.projectId, operationId: "ask", revision: 1 };
        const rpc = access.handlers;
        await rpc.bot_access_save(
          {
            ...key,
            required: true,
            scope: {
              profileId: i.botId,
              workspaceId: i.workspaceId,
              assignmentId: i.assignmentId,
              generation: 1,
              assignmentRevision: 1,
              audience: i.audience,
              hostId: host.id,
              operation: grant.operation,
              resourceId: grant.resourceId,
              accountId: grant.accountId,
              organizationId: grant.organizationId,
              purpose: i.purpose,
              unattended: false,
              rule: null,
            },
          },
          ctx,
        );
        const before = await rpc.bot_access_review(key, ctx);

        const approved = await rpc.bot_access_allow(
          {
            ...key,
            reviewId: before.connection.reviewId,
            duration: "once",
            expiresAt: null,
          },
          ctx,
        );

        grant.grantId = approved.grant.id;

        const api = createBotSubmissions(
          h.deps,
          "local-owner",
          actor,
          policy,
          registry.prepareGrant,
        );

        const prepare = (key: string) =>
          prepareBotRequest(
            { experimental_botSubmissions: api },
            { intent: i, text: "Inspect", threadId: null },
            key,
          );

        const command = prepare("first");

        const [accepted, replayed] = await Promise.all([
          command.send(),
          command.send(),
        ]);

        expect(replayed).toEqual(accepted);
        expect(await prepare("first").inspect()).toEqual(accepted);
        const id = accepted.requestId;
        const send = vi.fn();
        owner.enabled = false;
        expect((await api.handoff(id, send)).state.phase).toBe("waiting");
        owner.enabled = true;
        db.exec("UPDATE bot_profiles SET role_revision=2");
        expect(() => api.resume(id)).toThrow(/grant/);
        db.exec("UPDATE bot_assignments SET pinned_revision=1");
        api.resume(id);
        expect(send).not.toHaveBeenCalled();
        const exit = createDeferredPromise<"stopped">();
        const started = createDeferredPromise<void>();
        const stop = vi.fn();

        const launch = vi.fn(
          (_c: BotHostCommand, _paths: { home: string }) => ({
            stop,
            exited: exit.promise,
          }),
        );

        const daemon = createBotHost(
          {
            root,
            hostId: host.id,
            hostIdentity: session.instanceId,
            launch,
            verify(c) {
              expect(api.poolRoute(c.message!.threadId)).toMatchObject({
                kind: "included",
                requestId: id,
              });
            },
          },
          (key, event) => {
            api.receive(session.id, key, event);

            if (event === "started") started.resolve();
          },
        );

        const completion = createDeferredPromise<void>();
        await api.handoff(id, (cmd) => completion.resolve(daemon.receive(cmd)));
        await Promise.race([started.promise, completion.promise]);
        expect(launch).toHaveBeenCalledOnce();
        expect((await command.inspect()).state.phase).toBe("running");
        await checkBeforeIdentity(launch.mock.calls[0]![1].home);
        api.receive(session.id, id, "answered");
        expect((await command.inspect()).state).toMatchObject({
          phase: "running",
          answeredAt: expect.any(Number),
        });
        api.pause(id, daemon.stop);
        api.pause(id, daemon.stop);
        expect(stop).toHaveBeenCalledOnce();
        expect((await command.inspect()).state.phase).toBe("stopping");
        expect(api.poolRoute(accepted.threadId!)?.kind).toBe("held");
        exit.resolve("stopped");
        await completion.promise;
        expect(api.resume(id).state).toMatchObject({
          phase: "terminal",
          outcome: "stopped",
          answeredAt: expect.any(Number),
        });
        await expect(prepare("next").send()).rejects.toThrow(/one-time/);
        expect(h.db.select().from(threads).all()).toHaveLength(1);
        await rpc.bot_access_revoke(
          { ...key, grantId: grant.grantId, grantRevision: 1 },
          ctx,
        );
        await expect(prepare("revoked").send()).rejects.toThrow(/source grant/);
      } finally {
        db.close();
        rmSync(root, { recursive: true, force: true });
      }
    }));

  it("counts included Team turns against the shared daily limit on replay and restart", async () => {
    const db = createTestDb();

    try {
      const ledger = new BotLedger(db, policy);
      const request = intent(ensureCoordinatorStoreId(db), "team");
      request.purpose = "team-ask";
      request.mode = "interactive";
      request.rule = null;
      request.audience = "team:" + botDigest("mia");
      request.destination = request.audience;
      request.grants = request.grants.map((grant) => ({
        ...grant,
        operation: "team.ask",
        resourceId: request.projectId,
      }));
      request.route = {
        ...request.route,
        environment: "team:selected",
        tools: [],
        roots: [],
      };

      const first = await ledger.reserve("mia", request);
      const reopened = new BotLedger(db, policy);
      expect(await reopened.reserve("mia", request)).toEqual(first);
      await expect(
        reopened.reserve("mia", {
          ...request,
          operationKey: "second",
          attemptId: "second",
        }),
      ).rejects.toThrow("Workspace daily limit reached");
      expect(db.select().from(botReservations).all()).toHaveLength(1);
    } finally {
      db.$client.close();
    }
  });

  it("keeps live Automations closed even with a verified caller and available allowance", async () => {
    const db = createTestDb();

    try {
      const ledger = new BotLedger(db, policy);
      const i = intent(ensureCoordinatorStoreId(db), "closed");
      const api = closedBotSubmissions(ledger, () => actor);
      const denial = { body: { code: "bot_policy_hold" } };
      await expect(
        api.submit({ text: "test", threadId: null, intent: i }),
      ).rejects.toMatchObject(denial);
      await expect(api.reserve(i)).rejects.toMatchObject(denial);
      expect(await api.lookupReceipt(i)).toBeNull();
      expect(db.select().from(threads).all()).toHaveLength(0);
      const receipt = await ledger.reserve(actor, i);
      expect(await api.lookupReceipt(i)).toEqual(receipt);
      await expect(
        closedBotSubmissions(ledger, () => "replacement").lookupReceipt(i),
      ).resolves.toBeNull();
      await expect(ledger.reserve("replacement", i)).rejects.toMatchObject(
        denial,
      );
    } finally {
      db.$client.close();
    }
  });

  it("binds protected chat, prompt and reservation once and blocks ordinary dispatch", () =>
    withTestHarness(async (h) => {
      const { host, session } = seedHostSession(h.deps);
      const path = "/tmp/bot-admission";

      const { project } = seedProjectWithSource(h.deps, {
        hostId: host.id,
        path,
      });

      seedEnvironment(h.deps, { hostId: host.id, path, projectId: project.id });
      const i = intent(ensureCoordinatorStoreId(h.db), "request");
      const text = "Inspect only";
      i.operationDigest = botDigest({ text, threadId: null });
      i.projectId = project.id;
      i.route.hostId = host.id;
      i.route.environment = path;

      let connectionRevision = "c1";
      const verified = policy(i);

      const prepare: PrepareBotGrant = (
        grantId,
        grantRevision,
        scope,
        operationKey,
      ) => {
        expect(scope).toMatchObject({
          principalId: "local-owner",
          profileId: i.botId,
          projectId: i.projectId,
          assignmentRevision: i.assignmentRevision,
          hostId: host.id,
          operation: "private.ask",
        });

        return {
          grantId,
          grantRevision,
          operationKey,
          connectionRevision,
          issuer: "automations",
          artifact: "build",
          duration: "once",
        };
      };

      const submitter = createBotSubmissions(
        h.deps,
        "local-owner",
        actor,
        () => verified,
        prepare,
      );

      const input = { text, intent: i, threadId: null };

      const foreign = "other-provider-only";
      replaceStoredProviderModelCatalog(h.db, {
        row: {
          hostId: host.id,
          providerId: "claude-code",
          scopeKey: "",
          fingerprint: "foreign",
          modelsJson: JSON.stringify([
            availableModelFixture({ model: foreign }),
          ]),
          selectedOnlyModelsJson: "[]",
          fetchedAt: Date.now(),
        },
        pruneWorkspaceRowsFetchedBefore: null,
      });

      const acp = (name: string) =>
        new URL(
          "../../../../plugins/provider-acp-next/src/" + name + ".ts",
          import.meta.url,
        ).pathname;

      type Agent = { id: string; launch: { command: string } };

      const [
        {
          KNOWN_ACP_AGENTS: known,
          RESERVED_ACP_PROVIDER_IDS: reservedProviderIds,
        },
        { resolveConfiguredAcpAgents },
      ] = await Promise.all([
        vi.importActual<{
          KNOWN_ACP_AGENTS: Agent[];
          RESERVED_ACP_PROVIDER_IDS: Set<string>;
        }>(acp("known-agents")),
        vi.importActual<{
          resolveConfiguredAcpAgents(args: unknown): { agents: Agent[] };
        }>(acp("configured-agents")),
      ]);

      const shipped = known.find((a) => a.id === "acp-antigravity")!;

      const custom = resolveConfiguredAcpAgents({
        settingValue: JSON.stringify([
          {
            id: "antigravity",
            displayName: "Custom",
            command: "/opt/agy",
            args: ["acp"],
          },
        ]),
        reservedProviderIds,
        shippedAgents: known,
      }).agents[0]!;

      expect(custom.id).toBe(shipped.id);
      expect(custom.launch.command).not.toBe(shipped.launch.command);
      const registry = h.deps.providerRegistry;
      const original = registry.get.bind(registry);
      const get = vi.spyOn(registry, "get");

      for (const agent of [shipped, custom]) {
        get.mockImplementation((id) =>
          id === agent.id
            ? {
                ...original("codex")!,
                pluginId: "provider-acp-next",
                bridgeOptions: { command: agent.launch.command },
              }
            : original(id),
        );
        await expect(
          submitter.submit({
            ...input,
            intent: { ...i, route: { ...i.route, providerId: agent.id } },
          }),
        ).rejects.toMatchObject({ body: { code: "bot_policy_hold" } });
      }

      get.mockRestore();

      const interactive = vi
        .spyOn(registry, "isInteractiveOnly")
        .mockReturnValue(true);

      await expect(submitter.submit(input)).rejects.toMatchObject({
        body: { code: "bot_policy_hold" },
      });
      interactive.mockRestore();

      for (const providerId of ["acp-antigravity", "unregistered"]) {
        await expect(
          submitter.submit({
            ...input,
            intent: { ...i, route: { ...i.route, providerId } },
          }),
        ).rejects.toMatchObject({ body: { code: "bot_policy_hold" } });
      }

      const wrong = { ...i, route: { ...i.route, model: foreign } };
      await expect(
        submitter.submit({ ...input, intent: wrong }),
      ).rejects.toThrow(/model/i);
      expect(h.db.select().from(threads).all()).toHaveLength(0);
      expect(h.db.select().from(botReservations).all()).toHaveLength(0);

      const [first, replay] = await Promise.all([
        submitter.submit(input),
        submitter.submit(input),
      ]);

      expect(first).toEqual(replay);
      expect(await submitter.lookupReceipt(i)).toEqual(first);
      const resume = { text, threadId: first.threadId };
      await expect(
        submitter.submit({
          ...resume,
          intent: {
            ...wrong,
            operationKey: "resume",
            operationDigest: botDigest(resume),
          },
        }),
      ).rejects.toThrow(/model/i);
      expect(h.db.select().from(threads).all()).toHaveLength(1);
      const queue = listQueuedThreadMessages(h.db, first.threadId!);
      expect(queue).toHaveLength(1);
      expect(queue[0]?.protectionDigest).toBe(first.digest);
      expect(JSON.parse(queue[0]!.waitingOn!)).toMatchObject({
        kind: "bot-policy",
      });
      const ledger = new BotLedger(h.db, policy);
      const sent = vi.fn();
      ledger.pause(first.requestId, vi.fn());

      const res = await h.app.request(
        "/api/v1/threads/" + first.threadId + "/send",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            input: [{ type: "text", text: "send" }],
            mode: "auto",
          }),
        },
      );

      expect(res.status).toBe(404);
      expect(await res.text()).not.toContain(first.threadId!);
      const ctx = { threadId: first.threadId!, projectId: i.projectId };
      expect(() => invokingToolScope(h.db, ctx, "read")).toThrow(/unavailable/);
      expect(await sendNextQueuedMessageIfPresent(h.deps, ctx)).toBe(false);
      const hold = { body: { code: "bot_policy_hold" } };
      await expect(
        continueThread(h.deps, ctx.threadId, { now: true }),
      ).rejects.toMatchObject(hold);

      for (const mode of ["auto", "steer"] as const) {
        await expect(
          sendQueuedMessage(h.deps, {
            threadId: ctx.threadId,
            queuedMessageId: first.queuedMessageId!,
            mode,
            claimPolicy: { kind: "explicit-send" },
          }),
        ).rejects.toMatchObject(hold);
      }

      await runQueuedMessageDispatch(h.deps, {
        kind: "restored",
        threadId: ctx.threadId,
        queuedMessageId: first.queuedMessageId!,
      });
      await runQueuedMessageDispatch(h.deps, {
        kind: "thread-ready",
        threadId: ctx.threadId,
      });
      await runQueuedMessageDispatch(h.deps, {
        kind: "failed-retry",
        now: Date.now(),
      });
      expect(listQueuedThreadCommands(h, "turn.submit", ctx.threadId)).toEqual(
        [],
      );
      expect(
        listQueuedThreadMessages(h.db, ctx.threadId)[0]?.failureReason,
      ).toBeNull();
      await submitter.handoff(first.requestId, sent);
      expect(sent).not.toHaveBeenCalled();
      expect(listQueuedThreadMessages(h.db, first.threadId!)).toHaveLength(1);
      submitter.resume(first.requestId);
      h.db
        .update(queuedThreadMessages)
        .set({ model: "changed" })
        .where(eq(queuedThreadMessages.id, first.queuedMessageId!))
        .run();
      expect(
        (await submitter.handoff(first.requestId, sent)).state,
      ).toMatchObject({
        phase: "waiting",
      });
      expect(sent).not.toHaveBeenCalled();
      await expect(
        submitter.submit({ ...input, text: "changed" }),
      ).rejects.toThrow();
      await expect(
        createBotSubmissions(
          h.deps,
          "local-owner",
          "other",
          policy,
          prepare,
        ).lookupReceipt(i),
      ).resolves.toBeNull();

      h.db
        .update(queuedThreadMessages)
        .set({ model: i.route.model })
        .where(eq(queuedThreadMessages.id, first.queuedMessageId!))
        .run();
      submitter.resume(first.requestId);
      connectionRevision = "replaced";
      expect(
        (await submitter.handoff(first.requestId, sent)).state,
      ).toMatchObject({
        phase: "waiting",
        reason: expect.stringMatching(/source grant/),
      });
      expect(sent).not.toHaveBeenCalled();
      connectionRevision = "c1";
      const core = workAssignmentCore(h.db, () => {});
      let current = true;
      core.register(() => current);
      const initial = { taskId: "work", generation: 0, transferId: "assign" };
      core.fenceGeneration(initial);
      core.activateGeneration(initial);
      core.bindAttempt({
        taskId: "work",
        generation: 1,
        attemptId: "active",
        threadId: ctx.threadId,
      });
      expect(core.canShareThread(ctx.threadId)).toBe(false);
      submitter.resume(first.requestId);
      current = false;
      expect((await submitter.handoff(first.requestId, sent)).state.phase).toBe(
        "waiting",
      );
      expect(sent).not.toHaveBeenCalled();
      current = true;
      submitter.resume(first.requestId);
      await submitter.handoff(first.requestId, sent);
      await submitter.handoff(first.requestId, sent);
      expect(sent).toHaveBeenCalledTimes(1);
      expect(sent).toHaveBeenCalledWith(
        expect.objectContaining({
          id: first.requestId,
          message: {
            threadId: ctx.threadId,
            queuedMessageId: first.queuedMessageId,
            content: expect.stringContaining(text),
          },
        }),
      );
      expect(() =>
        submitter.receive("unknown", first.requestId, "started"),
      ).toThrow(/host/);
      expect(() => submitter.cancel(first.requestId)).toThrow(/confirmation/);
      submitter.receive(session.id, first.requestId, "started");
      expect(submitter.poolRoute(ctx.threadId)).toMatchObject({
        kind: "included",
        accountId: "A",
        requestId: first.requestId,
      });
      verified.allowance.accountIdentity = "B";
      expect(submitter.poolRoute(ctx.threadId)).toMatchObject({ kind: "held" });
      verified.allowance.accountIdentity = "A";
      verified.allowance.remaining = 0;
      expect(submitter.poolRoute(ctx.threadId)).toMatchObject({ kind: "held" });
      verified.allowance.remaining = 1;
      expect(listQueuedThreadMessages(h.db, first.threadId!)).toHaveLength(0);
      const scope = invokingToolScope(h.db, ctx, "read", policy);
      expect(scope).toMatchObject({
        assignmentId: i.assignmentId,
        purpose: "private-ask",
      });
      expect(Object.isFrozen(scope)).toBe(true);
      expect(() => invokingToolScope(h.db, ctx, "shell", policy)).toThrow(
        /unavailable/,
      );
      const next = { taskId: "work", generation: 1, transferId: "take" };
      expect(core.inspect("work", 1)).toMatchObject({
        running: 1,
        uncertain: false,
      });
      core.reserve(next, () => {
        current = false;
      });
      core.fenceGeneration(next);
      core.activateGeneration(next);
      expect(submitter.poolRoute(ctx.threadId)?.kind).toBe("held");
      expect(() => invokingToolScope(h.db, ctx, "read", policy)).toThrow(
        /assignment/,
      );
      submitter.receive(session.id, first.requestId, "completed");
      expect(submitter.poolRoute(ctx.threadId)?.kind).toBe("held");
    }));

  it("rechecks the exact Linux Claude profile, account and machine before launch", () =>
    withTestHarness(
      { nativeClaudeProfilesOwnerPilotAvailable: true },
      async (h) => {
        const { host } = seedHostSession(h.deps, { platform: "linux" });
        const path = "/tmp/bot-profile";

        const { project } = seedProjectWithSource(h.deps, {
          hostId: host.id,
          path,
        });

        seedEnvironment(h.deps, {
          hostId: host.id,
          path,
          projectId: project.id,
        });
        setNativeClaudeProfilesOwnerPilot(h.db, true);
        const profileId = "00000000-0000-4000-8000-000000000001";
        const calls: string[] = [];
        let disabled = false;
        vi.spyOn(h.deps.hub, "requestHostOnlineRpc").mockImplementation(
          async ({ message }) => {
            if (
              message.command.type !== "claude-profile/manage" ||
              message.command.request.action !== "status"
            )
              throw new Error("Unexpected host call");
            calls.push(message.command.request.profileId);

            return {
              type: "host-rpc.response",
              requestId: message.requestId,
              commandType: "claude-profile/manage",
              ok: true,
              result: {
                action: "status",
                profile: {
                  id: profileId,
                  label: "Selected",
                  status: "ready",
                  loginExpiresAt: null,
                  ...(disabled && { disabledAt: "2026-01-01T00:00:00.000Z" }),
                },
              },
            };
          },
        );
        const i = intent(ensureCoordinatorStoreId(h.db), "linux");
        i.projectId = project.id;
        Object.assign(i.route, {
          providerId: "claude-code",
          profileId,
          hostId: host.id,
          environment: path,
          model: "claude-custom",
        });
        const input = { text: "Inspect", threadId: null };
        i.operationDigest = botDigest(input);
        const current = policy(i);

        const submitter = createBotSubmissions(
          h.deps,
          "local-owner",
          actor,
          () => current,
          (grantId, grantRevision, _scope, operationKey) => ({
            grantId,
            grantRevision,
            operationKey,
            issuer: "automations",
            duration: "rule",
            artifact: "build",
            connectionRevision: "c1",
          }),
        );

        const { requestId } = await submitter.submit({ ...input, intent: i });
        const send = vi.fn();
        disabled = true;
        expect((await submitter.handoff(requestId, send)).state).toMatchObject({
          phase: "waiting",
          reason: expect.stringMatching(/Claude/),
        });
        disabled = false;
        submitter.resume(requestId);
        current.allowance.accountIdentity = "replacement";
        expect((await submitter.handoff(requestId, send)).state.phase).toBe(
          "waiting",
        );
        current.allowance.accountIdentity = "A";
        submitter.resume(requestId);
        seedSession(h.deps, host.id, {
          instanceId: "replacement",
          platform: "linux",
        });
        expect((await submitter.handoff(requestId, send)).state.phase).toBe(
          "waiting",
        );
        expect(send).not.toHaveBeenCalled();
        expect(calls.length).toBeGreaterThan(1);
        expect(new Set(calls)).toEqual(new Set([profileId]));
        expect(submitter.cancel(requestId).state).toEqual({
          phase: "terminal",
          outcome: "unstarted",
        });
        await submitter.handoff(requestId, send);
        expect(send).not.toHaveBeenCalled();
      },
    ));

  it("rechecks inside the final handoff and never replays a lost reply", async () => {
    const db = createTestDb();

    try {
      const i = intent(ensureCoordinatorStoreId(db), "final");
      let checks = 0;

      const ledger = new BotLedger(db, (request) =>
        ++checks === 3
          ? { kind: "held", reason: "Grant revoked" }
          : policy(request),
      );

      const { requestId } = await ledger.reserve(actor, i);

      const send = vi.fn(() => {
        throw new Error("Transport disconnected");
      });

      expect(ledger.handoff(requestId, send).state).toEqual({
        phase: "waiting",
        reason: "Grant revoked",
      });
      expect(send).not.toHaveBeenCalled();
      ledger.resume(requestId);
      expect(() => ledger.handoff(requestId, send)).toThrow(
        "Transport disconnected",
      );
      const reopened = new BotLedger(db, policy);
      expect(reopened.handoff(requestId, send).state.phase).toBe("starting");
      expect(send).toHaveBeenCalledTimes(1);
      expect(reopened.usage(i).workspace.used).toBe(1);
      expect(reopened.status(actor, null)[0]?.lastContact).toBeNull();
    } finally {
      db.$client.close();
    }
  });

  it("holds the original request on a changed profile, provider, tools or grant", async () => {
    const db = createTestDb();

    try {
      const original = intent(ensureCoordinatorStoreId(db), "old");
      original.route.providerId = "claude-code";
      original.route.profileId = "profile";
      const current = structuredClone(original);
      const ledger = new BotLedger(db, () => policy(current));
      const a = await ledger.reserve(actor, original);
      const send = vi.fn();

      for (const patch of [
        { accountRevision: 2 },
        { hostId: "replaced" },
        { profileId: "other" },
        { tools: [] },
        { launcherRevision: "other" },
      ]) {
        Object.assign(current.route, patch);
        expect(ledger.handoff(a.requestId, send).state.phase).toBe("waiting");
        current.route = structuredClone(original.route);
        ledger.resume(a.requestId);
      }

      const grant = current.grants[0]!;
      grant.revision++;
      expect(ledger.handoff(a.requestId, send).state.phase).toBe("waiting");
      expect(send).not.toHaveBeenCalled();
      grant.revision--;
      ledger.resume(a.requestId);
      ledger.handoff(a.requestId, send);
      ledger.handoff(a.requestId, send);
      expect(send).toHaveBeenCalledTimes(1);
      const stop = vi.fn();
      ledger.pause(a.requestId, stop);
      ledger.pause(a.requestId, stop);
      expect(stop).toHaveBeenCalledTimes(1);
      expect(ledger.record(a.requestId, "started").state.phase).toBe(
        "stopping",
      );
      expect(ledger.record(a.requestId, "stopped").state).toEqual({
        phase: "terminal",
        outcome: "stopped",
      });
      expect(() => ledger.record(a.requestId, "unstarted")).not.toThrow();
      expect(ledger.usage(original).workspace.used).toBe(1);
    } finally {
      db.$client.close();
    }
  });

  it("releases only the proven non-start and retains unknown holds through midnight", async () => {
    const db = createTestDb();

    try {
      const i = intent(ensureCoordinatorStoreId(db), "a");
      let now = Date.parse("2026-03-28T22:59:59Z");
      let zone = "Europe/Berlin";

      const ledger = new BotLedger(
        db,
        (request) => ({ ...policy(request), zone }),
        () => now,
      );

      const a = await ledger.reserve(actor, i);
      const next = intent(i.storeId, "b");
      zone = "America/Toronto";
      expect(ledger.usage(next).zone).toBe("Europe/Berlin");
      ledger.handoff(a.requestId, () => {});
      now += 2000;
      await expect(ledger.reserve(actor, next)).rejects.toThrow(/workspace/i);
      ledger.record(a.requestId, "unstarted");
      const b = await ledger.reserve(actor, next);
      ledger.record(a.requestId, "unstarted");
      expect(ledger.usage(next).workspace.used).toBe(1);
      expect(b.requestId).not.toBe(a.requestId);
      expect((await ledger.reserve(actor, i)).state).toEqual({
        phase: "terminal",
        outcome: "unstarted",
      });
      await expect(
        ledger.reserve(actor, { ...next, storeId: "other" }),
      ).rejects.toThrow();
      await expect(
        ledger.reserve(actor, { ...next, purpose: "source-read" }),
      ).rejects.toThrow();
    } finally {
      db.$client.close();
    }
  });

  it.each(["assignment", "root"] as const)(
    "rejects an atomic partial debit when %s is tightest",
    async (meter) => {
      const db = createTestDb();

      try {
        const i = intent(ensureCoordinatorStoreId(db), "limited");

        const ledger = new BotLedger(db, (r) => ({
          ...policy(r),
          limits: { [meter]: 1, children: 2 },
        }));

        const first = await ledger.reserve(actor, i);
        ledger.handoff(first.requestId, vi.fn());
        ledger.record(first.requestId, "started");
        const before = ledger.usage(i);

        const child: BotIntent = {
          ...i,
          kind: "child",
          rootId: first.requestId,
          parentId: first.requestId,
          operationKey: "child",
        };

        await expect(ledger.reserve(actor, child)).rejects.toThrow(
          new RegExp(meter, "i"),
        );
        expect(ledger.usage(i)).toEqual(before);
        ledger.record(first.requestId, "failed");

        const upkeep: BotIntent = {
          ...i,
          kind: "text",
          purpose: "upkeep",
          operationKey: "maintenance",
        };

        if (meter === "assignment")
          await expect(ledger.reserve(actor, upkeep)).rejects.toThrow(
            /assignment/i,
          );
        else {
          const accepted = await ledger.reserve(actor, upkeep);
          ledger.handoff(accepted.requestId, vi.fn());
          ledger.record(accepted.requestId, "failed");
          expect(ledger.usage(i)).toMatchObject({
            upkeep: 1,
            assignment: { used: 2 },
            workspace: { used: 2 },
          });
        }
      } finally {
        db.$client.close();
      }
    },
  );

  it("charges a late confirmation to the dispatch day and keeps its open slot", async () => {
    const db = createTestDb();

    try {
      const i = intent(ensureCoordinatorStoreId(db), "a");
      let now = Date.parse("2026-03-28T22:59:59Z");
      const ledger = new BotLedger(db, policy, () => now);
      const a = await ledger.reserve(actor, i);
      ledger.handoff(a.requestId, vi.fn());
      now += 2000;
      expect(ledger.usage(i).workspace.used).toBe(1);
      ledger.record(a.requestId, "started");
      expect(ledger.usage(i).workspace.used).toBe(0);
      await expect(
        ledger.reserve(actor, { ...i, operationKey: "next" }),
      ).rejects.toThrow(/concurrent/);
      ledger.record(a.requestId, "completed");
      expect(
        (await ledger.reserve(actor, { ...i, operationKey: "next" })).state
          .phase,
      ).toBe("queued");
    } finally {
      db.$client.close();
    }
  });

  it("enforces priority, root deadline, descendant lineage and separate source caps", async () => {
    const db = createTestDb();

    try {
      const i = intent(ensureCoordinatorStoreId(db), "root");
      let now = Date.now();
      let manualQueued = true;

      const ledger = new BotLedger(
        db,
        (request) => ({
          ...policy(request),
          manualQueued,
          limits: { reads: 1, children: 1, wallMs: 1000 },
        }),
        () => now,
      );

      await expect(ledger.reserve(actor, i)).rejects.toThrow(/manual/i);
      manualQueued = false;
      const root = await ledger.reserve(actor, i);
      ledger.handoff(root.requestId, () => {});
      ledger.record(root.requestId, "started");

      const child: BotIntent = {
        ...i,
        kind: "child",
        parentId: root.requestId,
        rootId: root.requestId,
        attemptId: "child",
        operationKey: "child",
      };

      await expect(
        ledger.reserve(actor, { ...child, assignmentId: "other" }),
      ).rejects.toThrow();
      await ledger.reserve(actor, child);
      await expect(
        ledger.reserve(actor, { ...child, operationKey: "second" }),
      ).rejects.toThrow();

      const read: BotIntent = {
        ...child,
        purpose: "source-read",
        operationKey: "read",
        attemptId: "read",
        kind: "source",
      };

      await ledger.reserve(actor, read);
      await expect(
        ledger.reserve(actor, { ...read, operationKey: "extra" }),
      ).rejects.toThrow(/source/i);
      now += 1001;
      await expect(
        ledger.reserve(actor, { ...read, operationKey: "late" }),
      ).rejects.toThrow(/parent/i);
      expect(ledger.status(actor, null)[0]?.usage).toMatchObject({
        reads: 1,
        children: 1,
        assignment: { used: 2 },
      });
    } finally {
      db.$client.close();
    }
  });

  it("serializes the last shared unit across connections and retains it on restart and unknown handoff", async () => {
    const folder = mkdtempSync(join(tmpdir(), "bot-limits-"));
    const path = join(folder, "store.db");
    const seed = createTestDb();
    const store = ensureCoordinatorStoreId(seed);
    writeFileSync(path, seed.$client.serialize());
    seed.$client.close();
    const db = createConnection(path);
    const other = createConnection(path);

    try {
      const a = intent(store, "a"),
        b = intent(store, "b");

      const one = new BotLedger(db, policy),
        two = new BotLedger(other, policy);

      expect([
        one.usage(a).workspace.used,
        two.usage(b).workspace.used,
      ]).toEqual([0, 0]);

      const race = await Promise.allSettled([
        one.reserve(actor, a),
        two.reserve(actor, b),
      ]);

      expect(race.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      const [winner, loser] = race[0]?.status === "fulfilled" ? [a, b] : [b, a];
      expect(one.usage(loser).assignment.used).toBe(0);
      const accepted = await two.reserve(actor, winner);
      expect(two.handoff(accepted.requestId, () => {}).state.phase).toBe(
        "starting",
      );
      const reopened = createConnection(path);

      try {
        const recovered = new BotLedger(reopened, policy);
        expect((await recovered.reserve(actor, winner)).requestId).toBe(
          accepted.requestId,
        );
        await expect(recovered.reserve(actor, loser)).rejects.toThrow(
          /workspace/i,
        );
        const sent = vi.fn();
        recovered.handoff(accepted.requestId, sent);
        expect(sent).not.toHaveBeenCalled();
        recovered.record(accepted.requestId, "started");
        recovered.record(accepted.requestId, "started");
        recovered.record(accepted.requestId, "failed");
        expect(recovered.usage(winner).workspace.used).toBe(1);
        expect(reopened.select().from(botReservations).all()).toHaveLength(1);
      } finally {
        reopened.$client.close();
      }
    } finally {
      db.$client.close();
      other.$client.close();
      rmSync(folder, { recursive: true });
    }
  });
});
