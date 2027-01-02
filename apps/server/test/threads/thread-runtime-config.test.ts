import { createPromptHistoryEntry } from "@omnyo/db";
import { callHostOnlineRpcForWork } from "../../src/services/hosts/online-rpc.js";
import { eq } from "drizzle-orm";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createDeferredPromise } from "@omnyo/test-helpers";
import * as workspaceAgentContext from "../../src/services/threads/workspace-agent-context.js";
import * as hostEnvironment from "../../src/services/hosts/host-environment.js";
import {
  appendStoredThreadEvent,
  noopNotifier,
  createResourceGrant,
  getEnvironment,
  getThread,
  revokeResourceGrant,
  threads,
  upsertTeamMember,
  archiveThread,
  markThreadDeleted,
  setExperiments,
  setThreadExecutionOverride,
  threadQuestions,
} from "@omnyo/db";
import {
  LEGACY_CODEX_GOAL_EXTENSION_KIND,
  threadScope,
  defaultExperiments,
  encodeClientTurnRequestIdNumber,
  normalizeProviderNativeRoots,
} from "@omnyo/domain";
import { validatePluginProviderDeclaration } from "@omnyo/plugin-sdk/internal/host-policy";
import {
  experimental_getHttpCallerUser,
  type PluginAgentConfigurationContext,
} from "@omnyo/plugin-sdk";
import { buildPluginProviderRegistration } from "../../src/services/providers/plugin-provider-registration.js";
import type { DiscoveredSkill } from "@omnyo/host-daemon-contract";
import { setPluginAgentContributions } from "../../src/services/plugins/plugin-agent-contributions.js";
import {
  clearThreadContextCatalogs,
  validateCompactToolCallDispatch,
} from "../../src/services/threads/context-catalog.js";
import { readSkillTreeManifest } from "../../src/services/skills/injected-skills.js";
import type { PluginAgentToolContribution } from "../../src/services/plugins/plugin-service.js";
import {
  resolveThreadRuntimeCommandConfig,
  truncatePluginInstructions,
} from "../../src/services/threads/thread-runtime-config.js";
import {
  buildExecutionOptions,
  buildThreadStartCommand,
  prepareTurnSubmitCommandPayload,
} from "../../src/services/threads/thread-commands.js";
import {
  seedHostSession,
  seedPrimaryHost,
  seedThread,
  seedThreadFixture,
  seedThreadRuntimeState,
} from "../helpers/seed.js";
import {
  registerHostRpcResponder,
  type HostRpcResponder,
} from "../helpers/host-rpc.js";
import {
  configuredAcpProvider,
  stubHostArtifact,
} from "../helpers/provider-registry.js";
import type { TestAppHarness } from "../helpers/test-app.js";
import { textInput } from "../helpers/prompt-input.js";
import {
  createTestDaemonHostKey,
  startTestServer,
  withTestHarness,
} from "../helpers/test-app.js";

interface WriteRuntimeSkillArgs {
  name: string;
  rootPath: string;
}

function interceptPoolModels(harness: TestAppHarness) {
  const lookup = harness.pluginService.getHttpRoute(
    "account-pool",
    "GET",
    "/v1/models",
  );

  if (lookup.outcome !== "found")
    throw new Error(`Built-in model route is unavailable (${lookup.outcome})`);

  return vi.spyOn(lookup.value, "handler").mockImplementation((context) =>
    context.json({
      principal: experimental_getHttpCallerUser(context),
      machineCredentialVisible: context.req.raw.headers.has("authorization"),
    }),
  );
}

async function writeRuntimeSkill(args: WriteRuntimeSkillArgs): Promise<string> {
  const sourceRootPath = path.join(args.rootPath, args.name);
  await mkdir(sourceRootPath, { recursive: true });
  await writeFile(
    path.join(sourceRootPath, "SKILL.md"),
    [
      "---",
      `name: ${args.name}`,
      `description: Use ${args.name} when server runtime tests run.`,
      "---",
      "",
      "# Test Skill",
      "",
    ].join("\n"),
    "utf8",
  );

  return sourceRootPath;
}

interface WriteWorkspaceAgentInstructionsArgs {
  content: string;
  workspacePath: string;
}

interface WriteDataDirAgentInstructionsArgs {
  content: string;
  dataDir: string;
}

async function writeDataDirAgentInstructions(
  args: WriteDataDirAgentInstructionsArgs,
): Promise<void> {
  await writeFile(path.join(args.dataDir, "AGENTS.md"), args.content, "utf8");
}

async function writeWorkspaceAgentInstructions(
  args: WriteWorkspaceAgentInstructionsArgs,
): Promise<void> {
  const omnyoDir = path.join(args.workspacePath, ".omnyo");
  await mkdir(omnyoDir, { recursive: true });
  await writeFile(path.join(omnyoDir, "AGENTS.md"), args.content, "utf8");
}

function registerRemoteRuntimeFileResponder(
  harness: TestAppHarness,
  args: {
    files: ReadonlyMap<string, string>;
    hostId: string;
    sessionId: string;
    sharedSkills?: DiscoveredSkill[];
  },
): HostRpcResponder {
  return registerHostRpcResponder(harness, {
    hostId: args.hostId,
    sessionId: args.sessionId,
    handle: ({ command }) => {
      if (command.type === "host.prepare_workspace_identity_v1") {
        return {
          ok: true,
          result: {
            status: "current",
            rootPath: path.posix.join(command.rootPath, ".omnyo"),
          },
        };
      }

      if (command.type === "host.device_skills")
        return { ok: true, result: { skills: [] } };

      if (command.type === "host.read_workspace_agent_context") {
        const skillsRootPath = path.posix.join(
          command.rootPath,
          ".omnyo",
          "skills",
        );

        const projectSkills = [...args.files.entries()]
          .map(([filePath, content]) => ({
            segments: path.posix
              .relative(skillsRootPath, filePath)
              .split(path.posix.sep),
            content,
          }))
          .filter(
            ({ segments }) =>
              segments.length === 2 &&
              segments[0] !== ".." &&
              segments[1] === "SKILL.md",
          )
          .map(({ segments, content }) => ({
            kind: "file" as const,
            directoryName: segments[0]!,
            content,
          }))
          .sort((left, right) =>
            left.directoryName.localeCompare(right.directoryName),
          );

        const agentInstructions =
          args.files
            .get(path.posix.join(command.rootPath, ".omnyo", "AGENTS.md"))
            ?.trim() || null;

        return {
          ok: true,
          result: {
            agentInstructions,
            projectSkills,
            projectSkillsTruncated: false,
            sharedSkills: args.sharedSkills ?? [],
          },
        };
      }

      throw new Error(`Unexpected remote runtime RPC ${command.type}`);
    },
  });
}

describe("thread runtime config", () => {
  it("keeps the source private and binds every shared command to its live session and actor", async () => {
    const harness = await startTestServer();

    try {
      harness.pluginService.bindSdk({ baseUrl: harness.baseUrl });
      const { host, session, environment, thread } = seedThreadFixture(harness);

      const actor = "test-member";
      const db = harness.deps.db;
      upsertTeamMember(db, {
        userId: actor,
        role: "member",
        handle: "peer",
        displayName: "Peer",
        membershipGeneration: 1,
      });
      db.update(threads)
        .set({ ownerUserId: actor })
        .where(eq(threads.id, thread.id))
        .run();

      const grant = (kind: "host" | "environment", id: string) =>
        createResourceGrant(db, {
          resourceKind: kind,
          resourceId: id,
          grantedByUserId: "local-owner",
          subjectType: "user",
          subjectId: actor,
          membershipGeneration: 1,
          permission: "use",
        });

      grant("host", host.id);
      const sourceGrant = grant("environment", environment.id);

      const workspacePath = path.join(
        harness.deps.config.dataDir,
        "fixture-workspace",
      );

      const responder = registerHostRpcResponder(harness, {
        hostId: host.id,
        sessionId: session.id,
        handle: ({ command }) => {
          if (command.type !== "shared.run.prepare")
            throw new Error("Unexpected personal workspace command");
          expect(command.sourceWorkspacePath).toBe(environment.path);
          expect(command.executionContext).toMatchObject({
            actorUserId: actor,
            threadId: thread.id,
            sourceEnvironmentId: environment.id,
            sessionId: session.id,
          });

          return {
            ok: true,
            result: {
              workspacePath,
              runId: command.executionContext.runId,
              expiresAt: command.executionContext.expiresAt,
            },
          };
        },
      });

      harness.deps.hub.recordDaemonSeatbeltVerification(session.id);
      const request = { environment, thread, model: "fixture" };

      try {
        const initial = await resolveThreadRuntimeCommandConfig(
          harness.deps,
          request,
        );

        expect(initial).toMatchObject({
          workspacePath,
          executionContext: { actorUserId: actor, sessionId: session.id },
          dynamicTools: [],
          injectedSkillSources: [],
        });
        expect(initial.threadStoragePath).toBeUndefined();
        expect(getEnvironment(db, environment.id)?.path).toBe(environment.path);
        const currentId = getThread(db, thread.id)?.environmentId;
        expect(currentId).toBe(initial.environmentId);
        expect(currentId).not.toBe(environment.id);
        const current = currentId && getEnvironment(db, currentId);

        if (!current) throw new Error("Missing scoped workspace");

        const resumed = await resolveThreadRuntimeCommandConfig(harness.deps, {
          ...request,
          environment: current,
        });

        expect(resumed.executionContext?.runId).toBe(
          initial.executionContext?.runId,
        );
        expect(resumed.environmentId).toBe(current.id);

        const turn = {
          environment: current,
          thread,
          permissionEscalation: "ask",
          input: textInput("fixture"),
          execution: {
            model: "fixture",
            reasoningLevel: "medium",
            permissionMode: "accept-edits",
            serviceTier: "default",
            source: "client/turn/requested",
          },
        } as const;

        const start = await buildThreadStartCommand(harness.deps, {
          ...turn,
          projectId: thread.projectId,
          providerId: thread.providerId,
          requestId: encodeClientTurnRequestIdNumber({ value: 1 }),
          syncGeneratedTitle: false,
          fork: null,
        });

        const submit = await prepareTurnSubmitCommandPayload(harness.deps, {
          ...turn,
          providerThreadId: "fixture-session",
          target: { mode: "start" },
        });

        expect(start.environmentId).toBe(current.id);
        expect(start.executionContext?.runId).toBe(
          initial.executionContext?.runId,
        );
        expect(submit.environmentId).toBe(current.id);
        expect(submit.resumeContext?.executionContext?.runId).toBe(
          start.executionContext?.runId,
        );

        if (!start.executionContext) throw new Error("Missing ready run");

        await expect(
          callHostOnlineRpcForWork(harness.deps, {
            hostId: host.id,
            expectedSessionId: session.id,
            timeoutMs: 1000,
            command: {
              ...start,
              executionContext: {
                ...start.executionContext,
                runId: "other-run",
              },
            },
          }),
        ).rejects.toThrow("no longer matches");
        await harness.pluginService.setEnabled("account-pool", true);

        const poolPath = "/api/v1/plugins/account-pool/http/v1/models";

        const runHeaders = {
          authorization: `Bearer ${createTestDaemonHostKey({ hostId: host.id })}`,
          "x-omnyo-caller-thread-id": thread.id,
          "x-omnyo-run-principal-id": actor,
          "x-omnyo-run-id": start.executionContext.runId,
        };

        const unauthenticatedPool = await harness.rawApp.request(poolPath, {
          headers: runHeaders,
        });

        expect(unauthenticatedPool.status).toBe(401);
        const modelsHandler = interceptPoolModels(harness);

        const models = await harness.rawApp.request(poolPath, {
          headers: runHeaders,
        });

        expect(models.status).toBe(200);
        expect(await models.json()).toMatchObject({
          principal: { userId: actor, role: "member" },
          machineCredentialVisible: false,
        });

        for (const overrides of [
          { authorization: "" },
          { "x-omnyo-run-principal-id": "local-owner" },
          { "x-omnyo-caller-thread-id": "other-thread" },
          { "x-omnyo-run-id": "other-run" },
          { upgrade: "websocket" },
        ] satisfies Record<string, string>[]) {
          const headers = new Headers(runHeaders);

          for (const [key, value] of Object.entries(overrides))
            headers.set(key, value);
          expect(
            (await harness.rawApp.request(poolPath, { headers })).status,
          ).toBe(403);
        }

        expect(
          (
            await harness.rawApp.request(
              "/api/v1/plugins/account-pool/rpc/listAccounts",
              { method: "POST", headers: runHeaders },
            )
          ).status,
        ).toBe(403);
        revokeResourceGrant(db, {
          id: sourceGrant.id,
          membershipGeneration: 1,
        });
        expect(
          (await harness.rawApp.request(poolPath, { headers: runHeaders }))
            .status,
        ).toBe(403);
        await expect(
          resolveThreadRuntimeCommandConfig(harness.deps, {
            ...request,
            environment: current,
          }),
        ).rejects.toThrow("source environment");
        await expect(
          callHostOnlineRpcForWork(harness.deps, {
            hostId: host.id,
            expectedSessionId: session.id,
            timeoutMs: 1000,
            command: start,
          }),
        ).rejects.toThrow("source environment");
        expect(modelsHandler).toHaveBeenCalledTimes(1);
        expect(responder.requests).toHaveLength(4);
      } finally {
        responder.unregister();
      }
    } finally {
      await harness.close();
    }
  });

  it("prepares the environment concurrently and admits workspace identity before reading instructions", async () => {
    await withTestHarness(async (harness) => {
      const { host, session, environment, thread } = seedThreadFixture(
        harness,
        {
          session: { id: "host-runtime-parallel" },
          environment: { path: "/tmp/runtime-parallel" },
        },
      );

      const preparationStarted = createDeferredPromise<void>();
      const preparation = createDeferredPromise<void>();
      const workspaceStarted = createDeferredPromise<void>();
      const gate = createDeferredPromise<void>();

      const responder = registerHostRpcResponder(harness, {
        hostId: host.id,
        sessionId: session.id,
        handle: async ({ command }) => {
          if (command.type === "host.prepare_workspace_identity_v1") {
            preparationStarted.resolve();
            await preparation.promise;

            return {
              ok: true,
              result: {
                status: "current",
                rootPath: "/tmp/runtime-parallel/.omnyo",
              },
            };
          }

          if (command.type === "host.device_skills")
            return { ok: true, result: { skills: [] } };

          if (command.type === "host.read_workspace_agent_context")
            return {
              ok: true,
              result: {
                agentInstructions: null,
                projectSkills: [],
                projectSkillsTruncated: false,
                sharedSkills: [],
              },
            };
          throw new Error("Unexpected workspace preparation fixture RPC");
        },
      });

      const readWorkspace = workspaceAgentContext.readWorkspaceAgentContext;

      const workspace = vi
        .spyOn(workspaceAgentContext, "readWorkspaceAgentContext")
        .mockImplementation(async (...args) => {
          workspaceStarted.resolve();
          await gate.promise;

          return readWorkspace(...args);
        });

      const env = vi.spyOn(hostEnvironment, "resolveHostEnvironment");

      const pending = resolveThreadRuntimeCommandConfig(harness.deps, {
        environment,
        thread,
        model: "gpt-5",
      });

      try {
        await vi.waitFor(() => expect(env).toHaveBeenCalled());
        await preparationStarted.promise;
        expect(workspace).not.toHaveBeenCalled();
        preparation.resolve();
        await workspaceStarted.promise;
        expect(env).toHaveBeenCalled();
      } finally {
        preparation.resolve();
        gate.resolve();
        await pending;
        workspace.mockRestore();
        env.mockRestore();
        responder.unregister();
      }

      const commandTypes = responder.requests.map(
        ({ command }) => command.type,
      );

      expect(commandTypes).toHaveLength(3);
      expect(commandTypes).toEqual(
        expect.arrayContaining([
          "host.prepare_workspace_identity_v1",
          "host.read_workspace_agent_context",
          "host.device_skills",
        ]),
      );
      expect(
        commandTypes.indexOf("host.prepare_workspace_identity_v1"),
      ).toBeLessThan(commandTypes.indexOf("host.read_workspace_agent_context"));
    });
  });

  it("carries a configured ACP agent's launch spec on thread start and turn submit", async () => {
    await withTestHarness(
      {
        extraProviders: [
          await configuredAcpProvider({
            id: "custom",
            displayName: "Custom ACP",
            command: "custom-agent",
            args: ["serve"],
            env: { CUSTOM_AGENT_TOKEN: "token" },
            cwd: "/agent-home",
            modelCli: {
              listArgs: ["models", "list"],
              selectFlag: "--model",
              primaryModels: ["model-a"],
            },
          }),
        ],
      },
      async (harness) => {
        const { project, environment, thread } = seedThreadFixture(harness, {
          session: { id: "host-runtime-custom-acp" },
          environment: { path: "/tmp/custom-acp" },
          thread: { providerId: "acp-custom" },
        });

        seedThreadRuntimeState(harness.deps, {
          environmentId: environment.id,
          providerThreadId: "provider-custom",
          threadId: thread.id,
        });

        const execution = {
          model: "model-a",
          permissionMode: "accept-edits",
          reasoningLevel: "medium",
          serviceTier: "default",
          source: "client/turn/requested",
        } as const;

        const expectedSpec = {
          displayName: "Custom ACP",
          command: "custom-agent",
          args: ["serve"],
          env: { CUSTOM_AGENT_TOKEN: "token" },
          cwd: "/agent-home",
          modelCli: {
            listArgs: ["models", "list"],
            selectFlag: "--model",
            primaryModels: ["model-a"],
          },
        };

        const startCommand = await buildThreadStartCommand(harness.deps, {
          environment,
          execution,
          fork: null,
          permissionEscalation: "ask",
          input: textInput("hello"),
          projectId: project.id,
          providerId: "acp-custom",
          requestId: encodeClientTurnRequestIdNumber({ value: 101 }),
          syncGeneratedTitle: false,
          thread,
        });

        expect(startCommand.bridgeLaunch.providerOptions).toMatchObject({
          acpLaunchSpec: expectedSpec,
        });
        expect(startCommand.dynamicTools).toEqual([
          expect.objectContaining({
            name: "update_environment_directory",
          }),
        ]);
        expect(startCommand.instructions).toContain(
          "update_environment_directory",
        );

        const submitCommand = await prepareTurnSubmitCommandPayload(
          harness.deps,
          {
            environment,
            execution,
            permissionEscalation: "ask",
            input: textInput("continue"),
            target: { mode: "start" },
            thread,
          },
        );

        expect(submitCommand.bridgeLaunch.providerOptions).toMatchObject({
          acpLaunchSpec: expectedSpec,
        });
        expect(
          submitCommand.resumeContext.bridgeLaunch.providerOptions,
        ).toMatchObject({ acpLaunchSpec: expectedSpec });
        expect(submitCommand.resumeContext.dynamicTools).toEqual([
          expect.objectContaining({
            name: "update_environment_directory",
          }),
        ]);
        expect(submitCommand.resumeContext.instructions).toContain(
          "update_environment_directory",
        );
      },
    );
  });

  it.each([
    {
      expectedSpec: {
        displayName: "opencode",
        command: "opencode",
        args: ["acp"],
        env: {},
      },
      providerId: "acp-opencode",
      requestedModel: "opencode/default",
    },
    {
      expectedSpec: {
        displayName: "Grok Build",
        command: "grok",
        args: ["agent", "stdio"],
        env: {},
        permissionCli: {
          full: ["--always-approve"],
          insertAfterArgs: 1,
        },
      },
      providerId: "acp-grok",
      requestedModel: "grok-4.5",
    },
    {
      expectedSpec: {
        displayName: "Hermes Agent",
        command: "hermes",
        args: ["acp"],
        env: {},
        nativeReasoning: {
          configId: "reasoning_effort",
          supportedLevels: ["none", "low", "medium", "high", "xhigh", "max"],
          defaultLevel: "medium",
        },
      },
      providerId: "acp-hermes-agent",
      requestedModel: "acp-default",
    },
  ])(
    "carries plugin-declared ACP launch specs for $providerId in bridge options",
    async ({ expectedSpec, providerId, requestedModel }) => {
      await withTestHarness(async (harness) => {
        const { project, environment, thread } = seedThreadFixture(harness, {
          session: { id: `host-runtime-known-${providerId}` },
          environment: { path: "/tmp/known-acp" },
          thread: { providerId },
        });

        seedThreadRuntimeState(harness.deps, {
          environmentId: environment.id,
          providerThreadId: `provider-${providerId}`,
          threadId: thread.id,
        });

        const execution = {
          model: requestedModel,
          permissionMode: "accept-edits",
          reasoningLevel: "medium",
          serviceTier: "default",
          source: "client/turn/requested",
        } as const;

        const startCommand = await buildThreadStartCommand(harness.deps, {
          environment,
          execution,
          fork: null,
          permissionEscalation: "ask",
          input: textInput("hello"),
          projectId: project.id,
          providerId,
          requestId: encodeClientTurnRequestIdNumber({ value: 102 }),
          syncGeneratedTitle: false,
          thread,
        });

        expect(startCommand.bridgeLaunch.providerOptions).toMatchObject({
          acpLaunchSpec: expectedSpec,
        });
        expect(startCommand.dynamicTools).toEqual([
          expect.objectContaining({
            name: "update_environment_directory",
          }),
        ]);
        expect(startCommand.instructions).toContain(
          "update_environment_directory",
        );

        const submitCommand = await prepareTurnSubmitCommandPayload(
          harness.deps,
          {
            environment,
            execution,
            permissionEscalation: "ask",
            input: textInput("continue"),
            target: { mode: "start" },
            thread,
          },
        );

        expect(submitCommand.bridgeLaunch.providerOptions).toMatchObject({
          acpLaunchSpec: expectedSpec,
        });
        expect(
          submitCommand.resumeContext.bridgeLaunch.providerOptions,
        ).toMatchObject({ acpLaunchSpec: expectedSpec });
        expect(submitCommand.resumeContext.dynamicTools).toEqual([
          expect.objectContaining({
            name: "update_environment_directory",
          }),
        ]);
        expect(submitCommand.resumeContext.instructions).toContain(
          "update_environment_directory",
        );
      });
    },
  );

  it.each([
    {
      childProviderId: "codex",
      expectedPermissionMode: "auto",
      parentProviderId: null,
      name: "defaults root-thread execution permission mode to auto",
      requestedModel: "gpt-5",
    },
    {
      childProviderId: "codex",
      expectedPermissionMode: "auto",
      parentProviderId: "codex",
      name: "defaults child execution permission mode to auto without parent history or project defaults",
      requestedModel: "gpt-5",
    },
    {
      childProviderId: "pi",
      expectedPermissionMode: "full",
      parentProviderId: "pi",
      name: "defaults Pi child execution permission mode to full",
      requestedModel: "openai-codex/gpt-5.4",
    },
  ])(
    "$name",
    async ({
      childProviderId,
      expectedPermissionMode,
      parentProviderId,
      requestedModel,
    }) => {
      await withTestHarness(async (harness) => {
        const {
          project,
          environment,
          thread: parentSeed,
        } = seedThreadFixture(harness, {
          session: {
            id: `host-runtime-${childProviderId}-${parentProviderId ?? "root"}`,
          },
          thread: { providerId: parentProviderId ?? childProviderId },
        });

        const thread =
          parentProviderId === null
            ? parentSeed
            : seedThread(harness.deps, {
                projectId: project.id,
                environmentId: environment.id,
                parentThreadId: parentSeed.id,
                providerId: childProviderId,
              });

        const execution = await buildExecutionOptions(
          harness.deps,
          { model: requestedModel },
          { threadId: thread.id },
        );

        expect(execution.permissionMode).toBe(expectedPermissionMode);
      });
    },
  );

  it("uses project permission defaults for child threads without parent execution history", async () => {
    await withTestHarness(async (harness) => {
      const {
        project,
        environment,
        thread: parentThread,
      } = seedThreadFixture(harness, {
        session: {
          id: "host-runtime-managed-child-project-default-permission-mode",
        },
      });

      const childThread = seedThread(harness.deps, {
        projectId: project.id,
        environmentId: environment.id,
        parentThreadId: parentThread.id,
        providerId: "codex",
      });

      const execution = await buildExecutionOptions(
        harness.deps,
        { model: "gpt-5" },
        {
          threadId: childThread.id,
          projectDefaults: {
            providerId: "codex",
            model: "gpt-5",
            reasoningLevel: "medium",
            permissionMode: "accept-edits",
            serviceTier: "default",
          },
        },
      );

      expect(execution.permissionMode).toBe("accept-edits");
    });
  });

  it("inherits live parent execution permission before project defaults", async () => {
    await withTestHarness(async (harness) => {
      const {
        project,
        environment,
        thread: parentThread,
      } = seedThreadFixture(harness, {
        session: {
          id: "host-runtime-child-parent-execution-permission-mode",
        },
      });

      seedThreadRuntimeState(harness.deps, {
        threadId: parentThread.id,
        environmentId: environment.id,
        providerThreadId: "provider-parent-permission-mode",
        permissionMode: "accept-edits",
      });

      const childThread = seedThread(harness.deps, {
        projectId: project.id,
        environmentId: environment.id,
        parentThreadId: parentThread.id,
        providerId: "codex",
      });

      const execution = await buildExecutionOptions(
        harness.deps,
        { model: "gpt-5" },
        {
          threadId: childThread.id,
          projectDefaults: {
            providerId: "codex",
            model: "gpt-5",
            reasoningLevel: "medium",
            permissionMode: "accept-edits",
            serviceTier: "default",
          },
        },
      );

      expect(execution.permissionMode).toBe("accept-edits");
    });
  });

  it.each([
    { providerId: "pi", model: "openai/codex-mini", modeSource: "default" },
    { providerId: "pi", model: "openai/codex-mini", modeSource: "requested" },
    { providerId: "pi", model: "openai/codex-mini", modeSource: "recorded" },
    { providerId: "codex", model: "gpt-5", modeSource: "requested" },
    { providerId: "codex", model: "gpt-5", modeSource: "recorded" },
  ])(
    "allows $providerId full mode from $modeSource under an auto parent",
    async ({ providerId, model, modeSource }) => {
      await withTestHarness(async (harness) => {
        const {
          project,
          environment,
          thread: parentThread,
        } = seedThreadFixture(harness, {
          session: { id: "host-runtime-child-full-mode" },
        });

        seedThreadRuntimeState(harness.deps, {
          threadId: parentThread.id,
          environmentId: environment.id,
          providerThreadId: "provider-parent-auto",
          permissionMode: "auto",
        });

        const childThread = seedThread(harness.deps, {
          projectId: project.id,
          environmentId: environment.id,
          parentThreadId: parentThread.id,
          providerId,
        });

        if (modeSource === "recorded") {
          seedThreadRuntimeState(harness.deps, {
            threadId: childThread.id,
            environmentId: environment.id,
            providerThreadId: "provider-child-full",
            permissionMode: "full",
          });
        }

        const execution = await buildExecutionOptions(
          harness.deps,
          {
            model,
            ...(modeSource === "requested" ? { permissionMode: "full" } : {}),
          },
          { threadId: childThread.id },
        );

        expect(execution.permissionMode).toBe("full");
      });
    },
  );

  it("treats ghost parent references as root-thread execution defaults", async () => {
    await withTestHarness(async (harness) => {
      const {
        project,
        environment,
        thread: deletedParent,
      } = seedThreadFixture(harness, {
        session: { id: "host-runtime-deleted-parent-permission-mode" },
      });

      markThreadDeleted(harness.db, harness.hub, {
        threadId: deletedParent.id,
      });

      const childThread = seedThread(harness.deps, {
        projectId: project.id,
        environmentId: environment.id,
        parentThreadId: deletedParent.id,
        providerId: "codex",
      });

      const execution = await buildExecutionOptions(
        harness.deps,
        { model: "gpt-5" },
        {
          threadId: childThread.id,
          projectDefaults: {
            providerId: "codex",
            model: "gpt-5",
            reasoningLevel: "medium",
            permissionMode: "accept-edits",
            serviceTier: "default",
          },
        },
      );

      expect(execution.permissionMode).toBe("accept-edits");
    });
  });

  it("honors requested Accept Edits permission mode when the provider supports it", async () => {
    await withTestHarness(async (harness) => {
      const { thread } = seedThreadFixture(harness, {
        session: { id: "host-runtime-permission-mode-workspace-write" },
      });

      const execution = await buildExecutionOptions(
        harness.deps,
        { model: "gpt-5", permissionMode: "accept-edits" },
        { threadId: thread.id },
      );

      expect(execution.permissionMode).toBe("accept-edits");
    });
  });

  it("rejects permission modes unsupported by the provider", async () => {
    await withTestHarness(async (harness) => {
      const { thread } = seedThreadFixture(harness, {
        session: { id: "host-runtime-permission-mode-unsupported" },
        thread: { providerId: "pi" },
      });

      await expect(
        buildExecutionOptions(
          harness.deps,
          { model: "openai/codex-mini", permissionMode: "accept-edits" },
          { threadId: thread.id },
        ),
      ).rejects.toThrow("Provider pi only supports full permission mode.");
    });
  });

  it.each(["none", "max"] as const)(
    "accepts %s reasoning for Pi sessions",
    async (reasoningLevel) => {
      await withTestHarness(async (harness) => {
        const { thread } = seedThreadFixture(harness, {
          session: { id: `host-runtime-pi-${reasoningLevel}-reasoning` },
          thread: { providerId: "pi" },
        });

        const execution = await buildExecutionOptions(
          harness.deps,
          {
            model: "openai-codex/gpt-5.6-luna",
            permissionMode: "full",
            reasoningLevel,
          },
          { threadId: thread.id },
        );

        expect(execution.reasoningLevel).toBe(reasoningLevel);
      });
    },
  );

  it("rejects reasoning levels unsupported by the provider", async () => {
    await withTestHarness(async (harness) => {
      const { thread } = seedThreadFixture(harness, {
        session: { id: "host-runtime-reasoning-level-unsupported" },
        thread: { providerId: "codex" },
      });

      await expect(
        buildExecutionOptions(
          harness.deps,
          { model: "gpt-5.4", reasoningLevel: "ultracode" },
          { threadId: thread.id },
        ),
      ).rejects.toThrow(
        "Provider codex does not support ultracode reasoning level. Supported reasoning levels: none, low, medium, high, xhigh, max, ultra.",
      );
    });
  });

  it("serializes injected skill sources into new thread start commands", async () => {
    await withTestHarness(async (harness) => {
      const registration = harness.deps.providerRegistry.get("codex");

      if (registration === null) throw new Error("Codex fixture is missing");

      harness.deps.pluginHostArtifacts.set(
        registration.pluginId,
        stubHostArtifact(registration.pluginId),
      );

      const sourceRootPath = await writeRuntimeSkill({
        name: "release-notes",
        rootPath: path.join(harness.config.dataDir, "skills"),
      });

      await writeRuntimeSkill({
        name: "omnyo-cli",
        rootPath: harness.config.builtinSkillsRootPath,
      });

      const workspacePath = path.join(
        harness.config.dataDir,
        "runtime-skill-workspace",
      );

      const projectSourceRootPath = await writeRuntimeSkill({
        name: "project-helper",
        rootPath: path.join(workspacePath, ".omnyo", "skills"),
      });

      const { project, environment, thread } = seedThreadFixture(harness, {
        session: { id: "host-runtime-injected-skills" },
        environment: { path: workspacePath },
        thread: { providerId: "codex" },
      });

      const execution = await buildExecutionOptions(
        harness.deps,
        { model: "gpt-5" },
        { threadId: thread.id },
      );

      const command = await buildThreadStartCommand(harness.deps, {
        environment,
        execution,
        fork: null,
        permissionEscalation: "ask",
        input: textInput("hello"),
        projectId: project.id,
        providerId: "codex",
        requestId: encodeClientTurnRequestIdNumber({ value: 1 }),
        syncGeneratedTitle: false,
        thread,
      });

      expect(command.injectedSkillSources).toEqual([
        {
          kind: "workspace-path",
          sourceType: "project",
          name: "project-helper",
          description: "Use project-helper when server runtime tests run.",
          sourceRootPath: projectSourceRootPath,
          skillFilePath: path.join(projectSourceRootPath, "SKILL.md"),
        },
        {
          kind: "tree",
          sourceType: "data-dir",
          name: "release-notes",
          description: "Use release-notes when server runtime tests run.",
          treeHash: readSkillTreeManifest(sourceRootPath).treeHash,
          entryPath: "SKILL.md",
        },
      ]);
    });
  });

  it("carries each provider's plugin-derived options and nothing provider-named on the shared contract", async () => {
    await withTestHarness(async (harness) => {
      const { project, environment } = seedThreadFixture(harness, {
        session: { id: "host-provider-options" },
      });

      async function build(providerId: "codex" | "claude-code" | "pi") {
        const thread = seedThread(harness.deps, {
          projectId: project.id,
          environmentId: environment.id,
          providerId,
        });

        const execution = await buildExecutionOptions(
          harness.deps,
          {
            model:
              providerId === "codex"
                ? "gpt-5"
                : providerId === "pi"
                  ? "pi-model"
                  : "claude-sonnet-4-6",
          },
          { threadId: thread.id },
        );

        return buildThreadStartCommand(harness.deps, {
          environment,
          execution,
          fork: null,
          permissionEscalation: "ask",
          input: textInput("hello"),
          projectId: project.id,
          providerId,
          requestId: encodeClientTurnRequestIdNumber({ value: 1 }),
          syncGeneratedTitle: false,
          thread,
        });
      }

      const codex = await build("codex");
      expect(codex.options.providerOptions).toEqual({
        memoryEnabled: true,
        providerSubagentsEnabled: true,
      });
      expect(codex.options.promptMode).toBeUndefined();
      expect(codex.options).not.toHaveProperty("memoryEnabled");
      expect(codex.options).not.toHaveProperty("workflowsEnabled");

      const claudeCode = await build("claude-code");
      expect(claudeCode.options.providerOptions).toEqual({
        allowModelFallback: false,
        chromeEnabled: false,
        codeModeEnabled: false,
        disable1MContext: false,
        fullAccessApprovalsEnabled: false,
        memoryEnabled: true,
        providerSubagentsEnabled: true,
        sandboxEnabled: true,
        workflowsEnabled: true,
      });

      const pi = await build("pi");
      expect(pi.options.providerOptions).toEqual({});
    });
  });

  it("runs the owning plugin's options hook with the command context", async () => {
    await withTestHarness(async (harness) => {
      const pluginId = "provider-hooked";

      const registration = buildPluginProviderRegistration({
        iconHash: null,
        available: true,
        pluginId,
        declaration: validatePluginProviderDeclaration({
          id: "hooked",
          displayName: "Hooked",
          maintenance: { health: false, usage: false, installation: false },
          capabilities: {
            supportsServiceTier: false,
            supportsNativeUserQuestion: false,
            fork: "none",
            supportsManualCompaction: false,
            supportsThreadArchive: false,
            supportsThreadRename: false,
            permissionModes: ["accept-edits", "auto", "full"],
            reasoningLevels: ["medium"],
          },
          composerActions: ["plan"],
          deriveProviderOptions: (context) => ({
            seen: {
              threadId: context.threadId,
              projectId: context.projectId,
              model: context.model,
              permissionMode: context.permissionMode,
              promptMode: context.promptMode ?? null,
            },
            verbose: context.settings.verbose === true,
          }),
        }),
        readSettings: () => ({ verbose: true }),
      });

      harness.deps.providerRegistry.register({
        ...registration,
        pluginId,
        iconNames: new Set<string>(),
      });
      harness.deps.pluginHostArtifacts.set(
        pluginId,
        stubHostArtifact(pluginId),
      );

      const { project, environment, thread } = seedThreadFixture(harness, {
        session: { id: "host-provider-hook" },
        thread: { providerId: "hooked" },
      });

      const command = await buildThreadStartCommand(harness.deps, {
        environment,
        execution: {
          model: "hook-model",
          permissionMode: "auto",
          reasoningLevel: "medium",
          serviceTier: "default",
          source: "client/turn/requested",
        },
        fork: null,
        permissionEscalation: "ask",
        input: textInput("hello"),
        projectId: project.id,
        providerId: "hooked",
        requestId: encodeClientTurnRequestIdNumber({ value: 1 }),
        syncGeneratedTitle: false,
        thread,
      });

      expect(command.options.providerOptions).toEqual({
        seen: {
          threadId: thread.id,
          projectId: project.id,
          model: "hook-model",
          permissionMode: "auto",
          promptMode: null,
        },
        verbose: true,
      });
    });
  });

  it("enters plan mode when the prompt starts from the provider's declared plan command", async () => {
    await withTestHarness(async (harness) => {
      const { project, environment, thread } = seedThreadFixture(harness, {
        session: { id: "host-runtime-claude-plan" },
        thread: { providerId: "claude-code" },
      });

      const input = [
        {
          type: "text" as const,
          text: "/plan inspect the failing test",
          mentions: [
            {
              start: 0,
              end: 5,
              resource: {
                kind: "command" as const,
                trigger: "/" as const,
                name: "plan",
                source: "command" as const,
                origin: "user" as const,
                label: "plan",
                argumentHint: null,
              },
            },
          ],
        },
      ];

      const command = await buildThreadStartCommand(harness.deps, {
        environment,
        execution: {
          model: "claude-sonnet-4-6",
          permissionMode: "accept-edits",
          reasoningLevel: "medium",
          serviceTier: "default",
          source: "client/turn/requested",
        },
        fork: null,
        permissionEscalation: "ask",
        input,
        projectId: project.id,
        providerId: "claude-code",
        requestId: encodeClientTurnRequestIdNumber({ value: 1 }),
        syncGeneratedTitle: false,
        thread,
      });

      expect(command.input).toEqual(input);
      expect(command.options.promptMode).toBe("plan");
      expect(command.options.providerOptions).toMatchObject({
        claudeCodePermissionMode: "plan",
      });

      const piThread = seedThread(harness.deps, {
        projectId: project.id,
        environmentId: environment.id,
        providerId: "pi",
      });

      const piCommand = await buildThreadStartCommand(harness.deps, {
        environment,
        execution: {
          model: "pi-model",
          permissionMode: "full",
          reasoningLevel: "medium",
          serviceTier: "default",
          source: "client/turn/requested",
        },
        fork: null,
        permissionEscalation: "ask",
        input,
        projectId: project.id,
        providerId: "pi",
        requestId: encodeClientTurnRequestIdNumber({ value: 2 }),
        syncGeneratedTitle: false,
        thread: piThread,
      });

      expect(piCommand.options.promptMode).toBeUndefined();
    });
  });

  it("consumes the sticky thread execution override across turns without a request value", async () => {
    await withTestHarness(async (harness) => {
      const { thread } = seedThreadFixture(harness, {
        session: { id: "host-runtime-execution-override" },
        thread: { providerId: "claude-code" },
      });

      setThreadExecutionOverride(harness.db, {
        threadId: thread.id,
        modelOverride: "claude-opus-4-8",
        reasoningLevelOverride: "high",
      });

      const execution = await buildExecutionOptions(
        harness.deps,
        {},
        { threadId: thread.id },
      );

      expect(execution.model).toBe("claude-opus-4-8");
      expect(execution.reasoningLevel).toBe("high");

      const oneOff = await buildExecutionOptions(
        harness.deps,
        { model: "claude-sonnet-4-6", reasoningLevel: "low" },
        { threadId: thread.id },
      );

      expect(oneOff.model).toBe("claude-sonnet-4-6");
      expect(oneOff.reasoningLevel).toBe("low");
    });
  });

  it.each(["codex", "claude-code", "acp-antigravity"])(
    "preserves portable received context on fresh and resumed %s sessions without personal instructions",
    async (providerId) => {
      await withTestHarness(async (harness) => {
        const { project, environment, thread } = seedThreadFixture(harness, {
          session: { id: `host-context-${providerId}` },
          environment: { path: `/tmp/synthetic-context-${providerId}` },
          thread: { providerId },
        });

        seedThreadRuntimeState(harness.deps, {
          environmentId: environment.id,
          providerThreadId: "synthetic-resumed-session",
          threadId: thread.id,
        });

        const execution = {
          model: "synthetic-model",
          permissionMode: "accept-edits",
          reasoningLevel: "medium",
          serviceTier: "default",
          source: "client/turn/requested",
        } as const;

        const start = await buildThreadStartCommand(harness.deps, {
          environment,
          execution,
          fork: null,
          permissionEscalation: "ask",
          input: textInput("Complete the synthetic scoped request"),
          projectId: project.id,
          providerId,
          requestId: encodeClientTurnRequestIdNumber({ value: 101 }),
          syncGeneratedTitle: false,
          thread,
        });

        const resume = await prepareTurnSubmitCommandPayload(harness.deps, {
          environment,
          execution,
          permissionEscalation: "ask",
          input: textInput("Continue the same synthetic request"),
          target: { mode: "start" },
          thread,
        });

        expect(start.instructions).toContain(
          "Omnyo owns native questions and callback dependencies",
        );
        expect(start.instructions).toContain(
          "Use omnyo question list --self --json to inspect questions.",
        );
        expect(start.instructions).not.toContain("This chat reports to");

        expect(start.instructions).toContain(
          "A wait does not start work or schedule a reply",
        );
        expect(start.instructions).toContain("omnyo callback wait --self");
        expect(start.instructions).toContain("terminal-exit:<terminal-id>");
        expect(start.instructions).toContain(
          "Never relaunch to recover a wait",
        );

        expect(start.instructions).not.toContain(
          "The following user instructions come from",
        );
        expect(start.instructions).not.toContain(
          "The following instructions come from the Omnyo plugin",
        );
        expect(start.instructions).toBe(resume.resumeContext.instructions);
        expect(start.dynamicTools).toEqual(resume.resumeContext.dynamicTools);
        expect(start.instructionMode).toBe(
          resume.resumeContext.instructionMode,
        );
        expect(start.input).toEqual(
          textInput("Complete the synthetic scoped request"),
        );
        expect(resume.input).toEqual(
          textInput("Continue the same synthetic request"),
        );
      });
    },
  );

  it("keeps a thread's instructions byte-identical when a question opens between turns", async () => {
    await withTestHarness(async (harness) => {
      const { environment, thread } = seedThreadFixture(harness, {
        session: { id: "host-stable-instructions" },
        environment: { path: "/tmp/synthetic-stable-instructions" },
        thread: { providerId: "claude-code" },
      });

      seedThreadRuntimeState(harness.deps, {
        environmentId: environment.id,
        providerThreadId: "synthetic-stable-session",
        threadId: thread.id,
      });

      const submit = () =>
        prepareTurnSubmitCommandPayload(harness.deps, {
          environment,
          execution: {
            model: "synthetic-model",
            permissionMode: "accept-edits",
            reasoningLevel: "medium",
            serviceTier: "default",
            source: "client/turn/requested",
          },
          permissionEscalation: "ask",
          input: textInput("Continue the synthetic request"),
          target: { mode: "start" },
          thread,
        });

      const before = await submit();
      const now = Date.now();

      harness.db
        .insert(threadQuestions)
        .values({
          id: "synthetic-open-question",
          threadId: thread.id,
          revision: 1,
          question: JSON.stringify({
            mode: "required",
            prompt: "Which synthetic region should the change use?",
          }),
          mode: "required",
          state: "open",
          createdAt: now,
          updatedAt: now,
        })
        .run();

      const after = await submit();

      expect(after.resumeContext.instructions).not.toContain(
        "synthetic-open-question",
      );
      expect(after.resumeContext.instructions).toBe(
        before.resumeContext.instructions,
      );
    });
  });

  it("tells a child chat that its parent chat answers its questions", async () => {
    await withTestHarness(async (harness) => {
      const {
        project,
        environment,
        thread: parent,
      } = seedThreadFixture(harness, {
        session: { id: "host-child-question-instructions" },
        environment: { path: "/tmp/synthetic-child-question-instructions" },
      });

      const child = seedThread(harness.deps, {
        projectId: project.id,
        environmentId: environment.id,
        parentThreadId: parent.id,
      });

      const start = await buildThreadStartCommand(harness.deps, {
        environment,
        execution: {
          model: "synthetic-model",
          permissionMode: "accept-edits",
          reasoningLevel: "medium",
          serviceTier: "default",
          source: "client/turn/requested",
        },
        fork: null,
        permissionEscalation: "ask",
        input: textInput("Check the layout"),
        projectId: project.id,
        providerId: "codex",
        requestId: encodeClientTurnRequestIdNumber({ value: 102 }),
        syncGeneratedTitle: false,
        thread: child,
      });

      expect(start.instructions).toContain(
        `This chat reports to ${parent.id}, the chat that started or parents it. That chat answers its questions; the owner never sees them.`,
      );
      expect(start.instructions).toContain(
        "Keep secrets and approvals in their dedicated controls.",
      );
      expect(start.instructions).toContain(
        "A wait does not start work or schedule a reply",
      );
      expect(start.instructions).not.toContain(
        "Omnyo owns native questions and callback dependencies",
      );
      expect(start.instructions).not.toContain(
        "require the appropriate input UI",
      );
    });
  });

  it.each([
    { launcher: "live", reportsToLauncher: true },
    { launcher: "archived", reportsToLauncher: false },
  ] as const)(
    "routes questions of a chat another chat launched to that $launcher launcher",
    async ({ launcher, reportsToLauncher }) => {
      await withTestHarness(async (harness) => {
        const {
          project,
          environment,
          thread: launchingThread,
        } = seedThreadFixture(harness, {
          session: { id: `host-launched-question-${launcher}` },
          environment: { path: `/tmp/synthetic-launched-question-${launcher}` },
        });

        const launched = seedThread(harness.deps, {
          projectId: project.id,
          environmentId: environment.id,
          launchedByThreadId: launchingThread.id,
        });

        if (launcher === "archived")
          archiveThread(harness.deps.db, harness.deps.hub, launchingThread.id);

        const start = await buildThreadStartCommand(harness.deps, {
          environment,
          execution: {
            model: "synthetic-model",
            permissionMode: "accept-edits",
            reasoningLevel: "medium",
            serviceTier: "default",
            source: "client/turn/requested",
          },
          fork: null,
          permissionEscalation: "ask",
          input: textInput("Run the study"),
          projectId: project.id,
          providerId: "codex",
          requestId: encodeClientTurnRequestIdNumber({ value: 103 }),
          syncGeneratedTitle: false,
          thread: launched,
        });

        expect(
          start.instructions.includes(
            `This chat reports to ${launchingThread.id}`,
          ),
        ).toBe(reportsToLauncher);
        expect(
          start.instructions.includes(
            "Omnyo owns native questions and callback dependencies",
          ),
        ).toBe(!reportsToLauncher);
      });
    },
  );

  it("reads registered schemas once per compact catalog with plugin tools", async () => {
    await withTestHarness(async (harness) => {
      const { thread, environment } = seedThreadFixture(harness, {
        environment: {
          path: "/tmp/runtime-plugin-schemas",
          environmentProviderId: "project-checkout",
        },
        thread: { providerId: "codex" },
      });

      const registered = Array.from({ length: 33 }, (_, index) => ({
        pluginId: "demo",
        instructions: null,
        tool: {
          name: `demo_${index}`,
          description: "Demo",
          inputSchema: { type: "object", title: `Tool ${index}` },
        },
      }));

      const effective = { type: "object", required: ["count"] };

      const selected = registered.slice(0, 32).map(({ tool, ...entry }) => ({
        ...entry,
        tool: { ...tool, inputSchema: effective },
      }));

      const listAgentTools = vi.fn(() => registered);
      const findAgentTool = vi.fn(() => undefined);

      setPluginAgentContributions({
        listSkillRootContributions: () => [],
        listAgentTools,
        listInstructionContributions: () => [],
        findAgentTool,
        invokeAgentTool: async () => ({ success: false, contentItems: [] }),
        resolveMention: async () => ({ ok: false, error: "unused" }),
        resolveAgentConfiguration: async () => ({
          tools: selected,
          selectedSkillIdsByPlugin: new Map(),
          dynamicInstructions: [],
        }),
      });

      const resolve = () =>
        resolveThreadRuntimeCommandConfig(harness.deps, {
          thread,
          environment,
          model: "test-model",
          contextMode: "compact",
        });

      try {
        const first = await resolve();
        expect(listAgentTools).toHaveBeenCalledTimes(1);
        expect(findAgentTool).not.toHaveBeenCalled();
        expect(first.dynamicTools).not.toContainEqual(
          expect.objectContaining({ name: "demo_32" }),
        );

        const call = {
          threadId: thread.id,
          catalogRevision: first.catalogRevision,
          toolName: "demo_31",
          currentRegisteredSchema: registered[31]!.tool.inputSchema,
        };

        expect(
          validateCompactToolCallDispatch({ ...call, arguments: {} }),
        ).toMatchObject({ ok: false, reason: "invalid-arguments" });
        expect(
          validateCompactToolCallDispatch({ ...call, arguments: { count: 1 } }),
        ).toEqual({ ok: true });

        registered[31]!.tool.inputSchema = { type: "object", title: "Updated" };
        const second = await resolve();
        expect(second.catalogRevision).not.toBe(first.catalogRevision);
        expect(listAgentTools).toHaveBeenCalledTimes(2);

        selected.length = 0;
        await resolve();
        expect(listAgentTools).toHaveBeenCalledTimes(2);
      } finally {
        clearThreadContextCatalogs(thread.id);
        setPluginAgentContributions(undefined);
      }
    });
  });

  it("resolves the workspace, storage path, and environment directory dynamic tool", async () => {
    await withTestHarness(async (harness) => {
      const { host, environment, thread } = seedThreadFixture(harness, {
        session: { id: "host-runtime" },
        environment: {
          path: "/tmp/runtime-project-root",
          environmentProviderId: "project-checkout",
        },
      });

      const pluginContexts: Array<
        Omit<PluginAgentConfigurationContext, "pluginMetadata">
      > = [];

      setPluginAgentContributions({
        listSkillRootContributions: () => [],
        listAgentTools: () => [],
        listInstructionContributions: () => [],
        findAgentTool: () => undefined,
        invokeAgentTool: async () => ({
          success: false,
          contentItems: [{ type: "inputText", text: "unused" }],
        }),
        resolveMention: async () => ({ ok: false, error: "unused" }),
        resolveAgentConfiguration: async (args) => {
          pluginContexts.push(args.context);

          return {
            tools: [],
            selectedSkillIdsByPlugin: new Map(),
            dynamicInstructions: [],
          };
        },
      });

      const runtimeConfig = await resolveThreadRuntimeCommandConfig(
        harness.deps,
        {
          thread,
          model: "test-model",
          environment: {
            hostId: environment.hostId,
            id: environment.id,
            path: environment.path,
            status: environment.status,
          },
        },
      );

      setPluginAgentContributions(undefined);

      expect(runtimeConfig.workspacePath).toBe("/tmp/runtime-project-root");
      expect(runtimeConfig.threadStoragePath).toBe(
        `/tmp/omnyo-host-data/${host.id}/thread-storage/${thread.id}`,
      );
      expect(runtimeConfig.dynamicTools).toEqual([
        expect.objectContaining({
          name: "update_environment_directory",
          inputSchema: expect.objectContaining({
            required: ["path"],
          }),
        }),
        expect.objectContaining({
          name: "parallel_tasks",
          description: expect.stringContaining("Keep the main work here"),
        }),
      ]);
      expect(runtimeConfig.instructions).not.toContain(
        "You are working inside Omnyo, an agentic IDE",
      );
      expect(runtimeConfig.instructions).not.toContain("omnyo status");
      expect(runtimeConfig.instructions).not.toContain("omnyo guide");
      expect(runtimeConfig.instructions).not.toContain("Markdown links");
      expect(runtimeConfig.instructions).toContain(
        "update_environment_directory",
      );
      expect(pluginContexts[0]?.environment.workspaceProvisionType).toBe(
        "unmanaged",
      );
    });
  });

  it("reads workspace .omnyo/AGENTS.md from a non-primary host", async () => {
    await withTestHarness(async (harness) => {
      const workspacePath = "/remote/runtime-agents-workspace";

      const { host: primary } = seedHostSession(harness.deps, {
        id: "host-runtime-agents-primary",
      });

      seedPrimaryHost(harness.deps, primary.id);
      setExperiments(harness.db, { ...defaultExperiments });

      const { host, session, environment, thread } = seedThreadFixture(
        harness,
        {
          session: { id: "host-runtime-agents-remote" },
          environment: { path: workspacePath },
        },
      );

      const agentInstructionsPath = path.posix.join(
        workspacePath,
        ".omnyo",
        "AGENTS.md",
      );

      const responder = registerRemoteRuntimeFileResponder(harness, {
        hostId: host.id,
        sessionId: session.id,
        files: new Map([
          [
            agentInstructionsPath,
            "\n# Remote Rules\n\nRead me from the remote daemon.\n",
          ],
        ]),
      });

      const runtimeConfig = await resolveThreadRuntimeCommandConfig(
        harness.deps,
        {
          thread,
          environment,
          model: "test-model",
        },
      );

      expect(runtimeConfig.instructions).toContain(
        "# Remote Rules\n\nRead me from the remote daemon.",
      );
      expect(responder.requests.map(({ command }) => command)).toEqual(
        expect.arrayContaining([
          {
            type: "host.prepare_workspace_identity_v1",
            rootPath: workspacePath,
          },
          expect.objectContaining({
            type: "host.read_workspace_agent_context",
            rootPath: workspacePath,
          }),
          { type: "host.device_skills" },
        ]),
      );
      expect(responder.requests).toHaveLength(3);
    });
  });

  it("treats a missing remote workspace .omnyo/AGENTS.md as null", async () => {
    await withTestHarness(async (harness) => {
      const workspacePath = "/remote/runtime-missing-agents-workspace";

      const { host: primary } = seedHostSession(harness.deps, {
        id: "host-runtime-missing-agents-primary",
      });

      seedPrimaryHost(harness.deps, primary.id);
      setExperiments(harness.db, { ...defaultExperiments });

      const { host, session, environment, thread } = seedThreadFixture(
        harness,
        {
          session: { id: "host-runtime-missing-agents-remote" },
          environment: { path: workspacePath },
        },
      );

      registerRemoteRuntimeFileResponder(harness, {
        hostId: host.id,
        sessionId: session.id,
        files: new Map(),
      });

      const runtimeConfig = await resolveThreadRuntimeCommandConfig(
        harness.deps,
        { thread, environment, model: "test-model" },
      );

      expect(runtimeConfig.instructions).not.toContain(
        "The following workspace instructions come from .omnyo/AGENTS.md:",
      );
    });
  });

  it("enumerates project skills through a non-primary host", async () => {
    await withTestHarness(async (harness) => {
      const workspacePath = "/remote/runtime-skills-workspace";

      const { host: primary } = seedHostSession(harness.deps, {
        id: "host-runtime-skills-primary",
      });

      seedPrimaryHost(harness.deps, primary.id);
      setExperiments(harness.db, { ...defaultExperiments });

      const { host, session, environment, thread } = seedThreadFixture(
        harness,
        {
          session: { id: "host-runtime-skills-remote" },
          environment: { path: workspacePath },
        },
      );

      const skillRootPath = path.posix.join(
        workspacePath,
        ".omnyo",
        "skills",
        "remote-review",
      );

      const skillFilePath = path.posix.join(skillRootPath, "SKILL.md");

      const responder = registerRemoteRuntimeFileResponder(harness, {
        hostId: host.id,
        sessionId: session.id,
        files: new Map([
          [
            skillFilePath,
            [
              "---",
              "name: remote-review",
              "description: Review code on the remote host.",
              "---",
              "",
              "# Remote Review",
            ].join("\n"),
          ],
        ]),
      });

      const runtimeConfig = await resolveThreadRuntimeCommandConfig(
        harness.deps,
        { thread, environment, model: "test-model" },
      );

      expect(runtimeConfig.injectedSkillSources).toContainEqual({
        kind: "workspace-path",
        sourceType: "project",
        name: "remote-review",
        description: "Review code on the remote host.",
        sourceRootPath: skillRootPath,
        skillFilePath,
      });
      expect(responder.requests.map(({ command }) => command)).toEqual(
        expect.arrayContaining([
          {
            type: "host.prepare_workspace_identity_v1",
            rootPath: workspacePath,
          },
          expect.objectContaining({
            type: "host.read_workspace_agent_context",
            rootPath: workspacePath,
          }),
          { type: "host.device_skills" },
        ]),
      );
      expect(responder.requests).toHaveLength(3);
    });
  });

  it("injects shared host skills into thread runtime configuration", async () => {
    await withTestHarness(
      {
        sharedSkillRoots: {
          user: [".agents/skills"],
          project: [".agents/skills"],
        },
      },
      async (harness) => {
        const workspacePath = "/remote/runtime-shared-skills";

        const { host, session, environment, thread } = seedThreadFixture(
          harness,
          {
            session: { id: "host-runtime-shared-skills" },
            environment: { path: workspacePath },
            thread: { providerId: "claude-code" },
          },
        );

        const skillFilePath = path.posix.join(
          workspacePath,
          ".agents",
          "skills",
          "portable-review",
          "SKILL.md",
        );

        const responder = registerRemoteRuntimeFileResponder(harness, {
          hostId: host.id,
          sessionId: session.id,
          files: new Map(),
          sharedSkills: [
            {
              id: `skill_${"b".repeat(64)}`,
              name: "portable-review",
              description: "Review code from one shared source.",
              filePath: skillFilePath,
              rootKind: "shared-project",
              linked: false,
            },
          ],
        });

        const runtimeConfig = await resolveThreadRuntimeCommandConfig(
          harness.deps,
          { thread, environment, model: "test-model" },
        );

        expect(runtimeConfig.injectedSkillSources).toContainEqual({
          kind: "host-path",
          sourceType: "shared-project",
          name: "portable-review",
          description: "Review code from one shared source.",
          sourceRootPath: path.posix.dirname(skillFilePath),
          skillFilePath,
        });
        expect(responder.requests.map(({ command }) => command)).toEqual(
          expect.arrayContaining([
            {
              type: "host.prepare_workspace_identity_v1",
              rootPath: workspacePath,
            },
            expect.objectContaining({
              type: "host.read_workspace_agent_context",
              includeAgentInstructions: true,
              projectSkillRead: {
                limit: 1_000,
                maxFileBytes: 10 * 1024 * 1024,
                maxContentBytes: 32 * 1024 * 1024,
                excludeNames: expect.arrayContaining(["venv", "node_modules"]),
              },
              rootPath: workspacePath,
              sharedSkillRoots: normalizeProviderNativeRoots({
                user: [".agents/skills"],
                project: [".agents/skills"],
              }),
            }),
            { type: "host.device_skills" },
          ]),
        );
        expect(responder.requests).toHaveLength(3);
      },
    );
  });

  it("appends data-dir AGENTS.md instructions before workspace instructions", async () => {
    await withTestHarness(async (harness) => {
      const workspacePath = path.join(
        harness.config.dataDir,
        "data-dir-agents-md-workspace",
      );

      const { environment, thread } = seedThreadFixture(harness, {
        session: { id: "host-runtime-data-dir-agents-md" },
        environment: { path: workspacePath },
        thread: { providerId: "codex" },
      });

      await writeDataDirAgentInstructions({
        content: "# User Rules\n\nPrefer concise progress updates.\n",
        dataDir: harness.config.dataDir,
      });
      await writeWorkspaceAgentInstructions({
        content:
          "# Project Rules\n\nAlways run the smoke test before pushing.\n",
        workspacePath,
      });

      const runtimeConfig = await resolveThreadRuntimeCommandConfig(
        harness.deps,
        {
          thread,
          model: "test-model",
          environment: {
            hostId: environment.hostId,
            id: environment.id,
            path: environment.path,
            status: environment.status,
          },
        },
      );

      expect(runtimeConfig.instructionMode).toBe("append");

      const userSource =
        "The following user instructions come from <dataDir>/AGENTS.md:";

      const workspaceSource =
        "The following workspace instructions come from .omnyo/AGENTS.md:";

      expect(runtimeConfig.instructions).toContain(userSource);
      expect(runtimeConfig.instructions).toContain(
        "Prefer concise progress updates.",
      );
      expect(runtimeConfig.instructions).toContain(workspaceSource);
      expect(runtimeConfig.instructions).toContain(
        "Always run the smoke test before pushing.",
      );
      expect(runtimeConfig.instructions.indexOf(userSource)).toBeLessThan(
        runtimeConfig.instructions.indexOf(workspaceSource),
      );
    });
  });

  describe("plugin contributeInstructions assembly", () => {
    afterEach(() => {
      setPluginAgentContributions(undefined);
    });

    function stubContributions(args: {
      tools?: PluginAgentToolContribution[];
      instructions?: Array<{
        pluginId: string;
        provider: (ctx: {
          threadId: string;
          projectId: string;
        }) => string | null;
      }>;
    }): void {
      setPluginAgentContributions({
        listSkillRootContributions: () => [],
        listAgentTools: () => args.tools ?? [],
        listInstructionContributions: () => args.instructions ?? [],
        findAgentTool: () => undefined,
        invokeAgentTool: async () => ({
          success: false,
          contentItems: [{ type: "inputText", text: "unused" }],
        }),
        resolveMention: async () => ({
          ok: false,
          error: "unused in runtime-config tests",
        }),
      });
    }

    it("appends attributed plugin instructions after tool snippets and before data-dir instructions", async () => {
      await withTestHarness(async (harness) => {
        const workspacePath = path.join(
          harness.config.dataDir,
          "plugin-instr-workspace",
        );

        const { project, environment, thread } = seedThreadFixture(harness, {
          session: { id: "host-runtime-plugin-instr" },
          environment: { path: workspacePath },
          thread: { providerId: "codex" },
        });

        await writeDataDirAgentInstructions({
          content: "# User Rules\n\nPrefer concise progress updates.\n",
          dataDir: harness.config.dataDir,
        });

        stubContributions({
          tools: [
            {
              pluginId: "tooldemo",
              tool: {
                name: "demo_lookup",
                description: "Look up demo data",
                inputSchema: { type: "object" },
              },
              instructions: "Call demo_lookup before guessing.",
            },
          ],
          instructions: [
            {
              pluginId: "connect",
              provider: ({ threadId, projectId }) =>
                `Remote session for ${threadId} in ${projectId}`,
            },
          ],
        });

        const runtimeConfig = await resolveThreadRuntimeCommandConfig(
          harness.deps,
          {
            thread,
            model: "test-model",
            environment: {
              hostId: environment.hostId,
              id: environment.id,
              path: environment.path,
              status: environment.status,
            },
          },
        );

        const toolHeader =
          'The following instructions come from the Omnyo plugin "tooldemo" for its tool "demo_lookup":';

        const pluginHeader =
          'The following instructions come from the Omnyo plugin "connect":';

        const dataDirHeader =
          "The following user instructions come from <dataDir>/AGENTS.md:";

        const instructions = runtimeConfig.instructions;
        expect(instructions).toContain(toolHeader);
        expect(instructions).toContain("Call demo_lookup before guessing.");
        expect(instructions).toContain(pluginHeader);
        expect(instructions).toContain(
          `Remote session for ${thread.id} in ${project.id}`,
        );
        expect(instructions).toContain(dataDirHeader);
        expect(instructions.indexOf(toolHeader)).toBeLessThan(
          instructions.indexOf(pluginHeader),
        );
        expect(instructions.indexOf(pluginHeader)).toBeLessThan(
          instructions.indexOf(dataDirHeader),
        );
      });
    });

    it("skips null/empty providers, truncates long text, and isolates throws", async () => {
      await withTestHarness(async (harness) => {
        const { environment, thread } = seedThreadFixture(harness, {
          session: { id: "host-runtime-plugin-instr-edge" },
          environment: { path: "/tmp/runtime-plugin-instr-edge" },
        });

        const globalInstructions = "g".repeat(15_700);
        const longBody = "x".repeat(40_000);
        stubContributions({
          instructions: [
            {
              pluginId: "nuller",
              provider: () => null,
            },
            {
              pluginId: "blank",
              provider: () => "   \n\t  ",
            },
            {
              pluginId: "boom",
              provider: () => {
                throw new Error("provider boom");
              },
            },
            {
              pluginId: "global",
              provider: () => globalInstructions,
            },
            {
              pluginId: "verbose",
              provider: () => longBody,
            },
            {
              pluginId: "ok",
              provider: () => "still contributes",
            },
          ],
        });

        const runtimeConfig = await resolveThreadRuntimeCommandConfig(
          harness.deps,
          {
            thread,
            model: "test-model",
            environment: {
              hostId: environment.hostId,
              id: environment.id,
              path: environment.path,
              status: environment.status,
            },
          },
        );

        const instructions = runtimeConfig.instructions;
        expect(instructions).not.toContain(
          'The following instructions come from the Omnyo plugin "nuller":',
        );
        expect(instructions).not.toContain(
          'The following instructions come from the Omnyo plugin "blank":',
        );
        expect(instructions).not.toContain(
          'The following instructions come from the Omnyo plugin "boom":',
        );
        expect(instructions).toContain(
          'The following instructions come from the Omnyo plugin "verbose":',
        );
        expect(instructions).toContain(
          'The following instructions come from the Omnyo plugin "ok":',
        );
        expect(instructions).toContain("still contributes");
        expect(instructions).not.toContain(longBody);
        expect(instructions).toContain(globalInstructions);

        expect(instructions).toContain(
          truncatePluginInstructions(longBody).text,
        );
      });
    });
  });

  describe("context measurement manifest invariants", () => {
    afterEach(() => {
      setPluginAgentContributions(undefined);
    });

    it("keeps zero plugin tools, skills, and plugin instructions when no plugins contribute", async () => {
      await withTestHarness(async (harness) => {
        const workspacePath = path.join(
          harness.config.dataDir,
          "manifest-empty-workspace",
        );

        const { environment, thread } = seedThreadFixture(harness, {
          session: { id: "host-manifest-empty" },
          environment: { path: workspacePath },
          thread: { providerId: "codex", title: "Existing thread" },
        });

        const runtimeConfig = await resolveThreadRuntimeCommandConfig(
          harness.deps,
          {
            thread,
            model: "test-model",
            environment: {
              hostId: environment.hostId,
              id: environment.id,
              path: environment.path,
              status: environment.status,
            },
          },
        );

        expect(runtimeConfig.injectedSkillSources).toEqual([]);
        expect(runtimeConfig.instructions).not.toContain(
          "The following instructions come from the Omnyo plugin",
        );
        expect(runtimeConfig.instructions).not.toContain(
          "The following user instructions come from <dataDir>/AGENTS.md:",
        );
        expect(runtimeConfig.instructions).not.toContain(
          "The following workspace instructions come from .omnyo/AGENTS.md:",
        );
      });
    });

    it("routes child questions to the parent thread and omits root-only wording", async () => {
      await withTestHarness(async (harness) => {
        const workspacePath = path.join(
          harness.config.dataDir,
          "manifest-child-workspace",
        );

        const {
          project,
          environment,
          thread: parent,
        } = seedThreadFixture(harness, {
          session: { id: "host-manifest-child" },
          environment: { path: workspacePath },
          thread: { providerId: "codex" },
        });

        const child = seedThread(harness.deps, {
          projectId: project.id,
          environmentId: environment.id,
          providerId: "codex",
          parentThreadId: parent.id,
        });

        const runtimeConfig = await resolveThreadRuntimeCommandConfig(
          harness.deps,
          {
            thread: child,
            model: "test-model",
            environment: {
              hostId: environment.hostId,
              id: environment.id,
              path: environment.path,
              status: environment.status,
            },
          },
        );

        expect(runtimeConfig.instructions).toContain(
          `This chat reports to ${parent.id}`,
        );
        expect(runtimeConfig.instructions).not.toContain(
          "Omnyo owns native questions and callback dependencies.",
        );
      });
    });

    it("returns the exact minimal context for restricted shared runs", async () => {
      const harness = await startTestServer();

      try {
        harness.pluginService.bindSdk({ baseUrl: harness.baseUrl });

        const { host, session, environment, thread } =
          seedThreadFixture(harness);

        const actor = "manifest-restricted-member";
        upsertTeamMember(harness.deps.db, {
          userId: actor,
          role: "member",
          handle: "restricted-peer",
          displayName: "Restricted Peer",
          membershipGeneration: 1,
        });
        harness.deps.db
          .update(threads)
          .set({ ownerUserId: actor })
          .where(eq(threads.id, thread.id))
          .run();
        createResourceGrant(harness.deps.db, {
          resourceKind: "host",
          resourceId: host.id,
          grantedByUserId: "local-owner",
          subjectType: "user",
          subjectId: actor,
          membershipGeneration: 1,
          permission: "use",
        });
        createResourceGrant(harness.deps.db, {
          resourceKind: "environment",
          resourceId: environment.id,
          grantedByUserId: "local-owner",
          subjectType: "user",
          subjectId: actor,
          membershipGeneration: 1,
          permission: "use",
        });

        const sharedWorkspace = path.join(
          harness.deps.config.dataDir,
          "manifest-restricted-ws",
        );

        const responder = registerHostRpcResponder(harness, {
          hostId: host.id,
          sessionId: session.id,
          handle: ({ command }) => {
            if (command.type !== "shared.run.prepare") {
              throw new Error(`Unexpected command: ${command.type}`);
            }

            return {
              ok: true,
              result: {
                workspacePath: sharedWorkspace,
                runId: command.executionContext.runId,
                expiresAt: command.executionContext.expiresAt,
              },
            };
          },
        });

        try {
          harness.deps.hub.recordDaemonSeatbeltVerification(session.id);

          const runtimeConfig = await resolveThreadRuntimeCommandConfig(
            harness.deps,
            {
              thread,
              model: "test-model",
              environment,
            },
          );

          expect(runtimeConfig.dynamicTools).toEqual([]);
          expect(runtimeConfig.injectedSkillSources).toEqual([]);
          expect(runtimeConfig.instructions).toBe(
            "Work in the assigned shared workspace.",
          );
        } finally {
          responder.unregister();
        }
      } finally {
        await harness.close();
      }
    });

    it("preserves explicit project skills with relative assets and distinguishes resumed threads", async () => {
      await withTestHarness(async (harness) => {
        const workspacePath = path.join(
          harness.config.dataDir,
          "manifest-explicit-skill-workspace",
        );

        const skillDir = path.join(
          workspacePath,
          ".omnyo",
          "skills",
          "asset-skill",
        );

        await mkdir(path.join(skillDir, "references"), { recursive: true });
        await writeFile(
          path.join(skillDir, "references", "guide.md"),
          "# Relative asset\n",
          "utf8",
        );

        const skillContent = [
          "---",
          "name: asset-skill",
          "description: Skill with a relative reference asset.",
          "---",
          "",
          "# Asset Skill",
          "",
          "See references/guide.md.",
          "",
        ].join("\n");

        await writeFile(path.join(skillDir, "SKILL.md"), skillContent, "utf8");

        const { host, session, environment, thread } = seedThreadFixture(
          harness,
          {
            session: { id: "host-manifest-explicit-skill" },
            environment: { path: workspacePath },
            thread: { providerId: "codex", title: "Resumed task" },
          },
        );

        const responder = registerRemoteRuntimeFileResponder(harness, {
          hostId: host.id,
          sessionId: session.id,
          files: new Map([[path.join(skillDir, "SKILL.md"), skillContent]]),
        });

        try {
          const runtimeConfig = await resolveThreadRuntimeCommandConfig(
            harness.deps,
            {
              thread,
              model: "test-model",
              environment,
            },
          );

          expect(runtimeConfig.injectedSkillSources).toContainEqual(
            expect.objectContaining({
              kind: "workspace-path",
              sourceType: "project",
              name: "asset-skill",
              skillFilePath: path.join(skillDir, "SKILL.md"),
            }),
          );

          const resolveGoal = (
            text: string,
            contextMode: "legacy" | "compact" = "compact",
          ) =>
            resolveThreadRuntimeCommandConfig(harness.deps, {
              thread,
              model: "test-model",
              environment,
              contextMode,
              input: [{ type: "text", text, mentions: [] }],
            });

          const skill = 'explicitly referenced skill "asset-skill"';
          expect(
            (await resolveGoal("/goal Use /asset-skill", "legacy"))
              .instructions,
          ).toContain(skill);

          const recordGoal = (status: "active" | "paused" | null) =>
            appendStoredThreadEvent(harness.deps.db, noopNotifier, {
              threadId: thread.id,
              scope: threadScope(),
              type: "thread/extensionState/updated",
              data: {
                providerThreadId: "provider-goal",
                kind: LEGACY_CODEX_GOAL_EXTENSION_KIND,
                payload: status
                  ? {
                      objective: "Use /asset-skill",
                      status,
                      tokensUsed: 0,
                      tokenBudget: null,
                      timeUsedSeconds: 0,
                    }
                  : null,
              },
            });

          expect(
            (await resolveGoal("/goal Read /asset-skill/examples"))
              .instructions,
          ).not.toContain(skill);
          recordGoal("active");
          expect((await resolveGoal("Continue")).instructions).toContain(skill);
          expect(
            (await resolveGoal("/goal New objective")).instructions,
          ).not.toContain(skill);
          recordGoal("paused");
          expect((await resolveGoal("Continue")).instructions).not.toContain(
            skill,
          );
          expect((await resolveGoal("/goal resume")).instructions).toContain(
            skill,
          );

          createPromptHistoryEntry(harness.deps.db, {
            projectId: thread.projectId,
            threadId: thread.id,
            scope: "thread",
            requestSequence: 0,
            input: [
              {
                type: "text",
                text: "/goal Use /asset-skill",
                mentions: [
                  {
                    start: 10,
                    end: 22,
                    resource: {
                      kind: "command",
                      trigger: "/",
                      name: "asset-skill",
                      label: "asset-skill",
                      source: "skill",
                      origin: "user",
                      argumentHint: null,
                      skillSelection: {
                        version: 1,
                        id: "1".repeat(64),
                        revision: "2".repeat(64),
                        label: "Disconnected Mac",
                      },
                    },
                  },
                ],
              },
            ],
          });
          await expect(resolveGoal("/goal resume")).rejects.toThrow(
            "changed or is unavailable",
          );
          recordGoal(null);
          expect((await resolveGoal("Continue")).instructions).not.toContain(
            skill,
          );
          expect(getThread(harness.deps.db, thread.id)?.title).toBe(
            "Resumed task",
          );
        } finally {
          responder.unregister();
        }
      });
    });
  });
});
