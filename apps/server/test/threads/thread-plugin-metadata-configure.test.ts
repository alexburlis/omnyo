import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  createThread,
  deleteQueuedThreadMessage,
  environmentHasLiveThreads,
  updateThread,
} from "@omnyo/db";
import { LOCAL_AUTH_TOKEN_HEADER } from "@omnyo/config/local-auth";
import {
  encodeClientTurnRequestIdNumber,
  threadScope,
  turnScope,
  type JsonObject,
} from "@omnyo/domain";
import {
  buildExecutionOptions,
  buildThreadStartCommand,
  prepareTurnSubmitCommandPayload,
} from "../../src/services/threads/thread-commands.js";
import { createThreadFromRequest } from "../../src/services/threads/thread-create.js";
import { waitForQueuedCommand } from "../helpers/commands.js";
import { installDefaultEnvironmentProviders } from "../helpers/environment-provider.js";
import { textInput } from "../helpers/prompt-input.js";
import {
  seedEnvironment,
  seedHostSession,
  seedProjectWithSource,
  seedQueuedMessage,
  seedStoredEvent,
  seedThread,
  seedThreadIdentity,
  seedThreadRuntimeState,
  seedTurnStarted,
} from "../helpers/seed.js";
import {
  startTestServer,
  withTestHarness,
  type RunningTestServer,
  type TestAppHarness,
} from "../helpers/test-app.js";

const PRIVATE_MARKER = "launch-seed-private-marker";

interface ConfigureObservation {
  threadId: string;
  pluginMetadata: JsonObject;
  frozen: boolean;
}

function launchSeed(issueKey: string): JsonObject {
  return {
    issueKey,
    enableIssueTool: true,
    privateMarker: PRIVATE_MARKER,
  };
}

async function installIssueLauncher(
  harness: TestAppHarness,
  pluginsDir: string,
): Promise<() => Promise<ConfigureObservation[]>> {
  const observationsPath = join(pluginsDir, "configure-observations.jsonl");
  const rootDir = join(pluginsDir, "omnyo-plugin-issue-launcher");
  await mkdir(rootDir, { recursive: true });
  await writeFile(observationsPath, "");
  await writeFile(
    join(rootDir, "package.json"),
    JSON.stringify({
      name: "omnyo-plugin-issue-launcher",
      version: "0.1.0",
      omnyo: {
        name: "Issue launcher fixture",
        description: "Configures agents from launch metadata.",
        branding: { icon: "Zap" },
        server: "./server.ts",
      },
    }),
  );
  await writeFile(
    join(rootDir, "server.ts"),
    `
      import { appendFileSync } from "node:fs";
      export default function plugin(api: any) {
        api.agents.registerTool({
          name: "issue_lookup",
          description: "Look up the launch issue.",
          parameters: { type: "object" },
          execute: () => "unused",
        });
        api.agents.configure((context: any) => {
          const metadata = context.pluginMetadata;
          appendFileSync(
            ${JSON.stringify(observationsPath)},
            JSON.stringify({
              threadId: context.thread.id,
              pluginMetadata: metadata,
              frozen: Object.isFrozen(metadata),
            }) + "\\n",
          );
          return {
            tools: metadata.enableIssueTool === true ? ["issue_lookup"] : [],
            skills: [],
            ...(typeof metadata.issueKey === "string"
              ? { instructions: "Issue: " + metadata.issueKey }
              : {}),
          };
        });
      }
    `,
  );
  const entry = await harness.pluginService.installPath(rootDir);
  expect(entry.status).toBe("running");

  return async () =>
    (await readFile(observationsPath, "utf8"))
      .split("\n")
      .filter((line) => line.length > 0)
      .map((line): ConfigureObservation => JSON.parse(line));
}

function expectPrivateCommand(command: object, issueKey: string): void {
  const serialized = JSON.stringify(command);
  expect(serialized).toContain(`Issue: ${issueKey}`);
  expect(serialized).not.toContain(PRIVATE_MARKER);
  expect(serialized).not.toContain("pluginMetadata");
}

async function withIssueLauncher(
  run: (args: {
    server: RunningTestServer;
    readObservations: () => Promise<ConfigureObservation[]>;
  }) => Promise<void>,
): Promise<void> {
  const server = await startTestServer();
  installDefaultEnvironmentProviders();

  const pluginsDir = await mkdtemp(
    join(tmpdir(), "omnyo-thread-plugin-metadata-"),
  );

  try {
    const readObservations = await installIssueLauncher(server, pluginsDir);
    await run({ server, readObservations });
  } finally {
    await server.pluginService.stop();
    await rm(pluginsDir, { recursive: true, force: true });
    await server.close();
  }
}

describe("thread plugin metadata in agent configuration", () => {
  it("releases only a consumed turn's owned workspace and retains its history across a retry", async () => {
    await withIssueLauncher(async ({ server }) => {
      const { host } = seedHostSession(server.deps, {
        id: "judge-release-host",
      });

      const path = "/example/judge-release";

      const { project } = seedProjectWithSource(server.deps, {
        hostId: host.id,
        path,
      });

      const environment = seedEnvironment(server.deps, {
        hostId: host.id,
        projectId: project.id,
        path,
      });

      const thread = seedThread(server.deps, {
        projectId: project.id,
        environmentId: environment.id,
        visibility: "hidden",
        originPluginId: "issue-launcher",
      });

      server.pluginService.bindSdk({ baseUrl: server.baseUrl });
      const sdk = server.pluginService.getApi("issue-launcher")!.sdk;

      const args = {
        threadId: thread.id,
        environmentId: environment.id,
        turnRequestSequence: 10,
      };

      const outputArgs = {
        threadId: thread.id,
        experimental_includeTurnRequestSequence: true,
      };

      const verdict = "MET";
      const scope = turnScope("judge-turn");
      const providerThreadId = "provider-judge";
      const requestId = encodeClientTurnRequestIdNumber({ value: 9 });

      const seed = (
        event: Omit<Parameters<typeof seedStoredEvent>[1], "threadId">,
      ) =>
        seedStoredEvent(server.deps, {
          ...event,
          environmentId: environment.id,
          providerThreadId,
          threadId: thread.id,
        });

      seedThreadRuntimeState(server.deps, {
        sequenceStart: 9,
        initialSpawn: true,
        environmentId: environment.id,
        threadId: thread.id,
        providerThreadId,
      });
      seed({ type: "turn/started", sequence: 11, scope, data: {} });
      seed({
        type: "turn/input/accepted",
        sequence: 12,
        scope,
        data: { clientRequestId: requestId },
      });
      seed({
        type: "item/completed",
        sequence: 13,
        scope,
        itemKind: "agentMessage",
        itemId: "verdict",
        data: { item: { id: "verdict", type: "agentMessage", text: verdict } },
      });
      expect(await sdk.threads.output(outputArgs)).toEqual({
        output: verdict,
        turnRequestSequence: null,
      });
      expect(await sdk.threads.experimental_releaseWorkspace(args)).toBe(
        "stale",
      );
      seed({
        type: "turn/completed",
        sequence: 14,
        scope,
        data: { status: "completed" },
      });
      const prepare = vi.spyOn(server.db.$client, "prepare");

      try {
        expect(await sdk.threads.output(outputArgs)).toEqual({
          output: verdict,
          turnRequestSequence: 10,
        });

        const [bindingQuery] =
          prepare.mock.calls.find(([query]) =>
            /^select count\(\*\) from "events"/iu.test(query),
          ) ?? [];

        expect(bindingQuery).toContain("INDEXED BY events_thread_sequence_idx");

        const plan = server.db.$client
          .prepare(`EXPLAIN QUERY PLAN ${bindingQuery}`)
          .all(thread.id, environment.id, 11, 12, 14, 13);

        expect(JSON.stringify(plan)).toContain(
          "events_thread_sequence_idx (thread_id=? AND sequence=?)",
        );
      } finally {
        prepare.mockRestore();
      }

      const moved = seedEnvironment(server.deps, {
        hostId: host.id,
        projectId: project.id,
        path: path + "-moved",
      });

      const moveCompletion = server.db.$client.prepare(
        "UPDATE events SET environment_id = ? WHERE thread_id = ? AND sequence = ?",
      );

      expect(moveCompletion.run(moved.id, thread.id, 14).changes).toBe(1);
      expect(await sdk.threads.output(outputArgs)).toEqual({
        output: verdict,
        turnRequestSequence: null,
      });
      expect(await sdk.threads.experimental_releaseWorkspace(args)).toBe(
        "stale",
      );
      expect(moveCompletion.run(environment.id, thread.id, 14).changes).toBe(1);

      updateThread(server.db, server.hub, thread.id, {
        environmentId: moved.id,
      });
      expect(await sdk.threads.output(outputArgs)).toEqual({
        output: verdict,
        turnRequestSequence: null,
      });
      expect(
        await sdk.threads.experimental_releaseWorkspace({
          ...args,
          environmentId: moved.id,
        }),
      ).toBe("stale");
      expect(environmentHasLiveThreads(server.deps.db, moved.id)).toBe(true);
      updateThread(server.db, server.hub, thread.id, {
        environmentId: environment.id,
      });
      expect(
        await sdk.threads.experimental_releaseWorkspace({
          ...args,
          environmentId: "other",
        }),
      ).toBe("stale");

      const spoof = await fetch(
        server.baseUrl + "/api/v1/threads/" + thread.id + "/release-workspace",
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            [LOCAL_AUTH_TOKEN_HEADER]: server.localAuthToken,
            "x-omnyo-caller-plugin": "issue-launcher",
          },
          body: JSON.stringify({
            environmentId: environment.id,
            turnRequestSequence: 10,
          }),
        },
      );

      expect(spoof.status).toBe(403);
      expect(environmentHasLiveThreads(server.deps.db, environment.id)).toBe(
        true,
      );
      expect(await sdk.threads.experimental_releaseWorkspace(args)).toBe(
        "released",
      );
      expect(await sdk.threads.experimental_releaseWorkspace(args)).toBe(
        "already-released",
      );
      expect(environmentHasLiveThreads(server.deps.db, environment.id)).toBe(
        false,
      );
      expect(await sdk.threads.output({ threadId: thread.id })).toEqual({
        output: verdict,
      });
      expect(
        (await sdk.threads.get({ threadId: thread.id })).environmentId,
      ).toBe(environment.id);

      const queued = seedQueuedMessage(server.deps, {
        threadId: thread.id,
        content: textInput("review again"),
      });

      expect(await sdk.threads.experimental_releaseWorkspace(args)).toBe(
        "busy",
      );
      expect(environmentHasLiveThreads(server.deps.db, environment.id)).toBe(
        true,
      );
      seed({
        type: "client/turn/requested",
        sequence: 20,
        scope: threadScope(),
        data: { requestId: encodeClientTurnRequestIdNumber({ value: 20 }) },
      });
      expect(await sdk.threads.output(outputArgs)).toEqual({
        output: verdict,
        turnRequestSequence: null,
      });
      expect(await sdk.threads.experimental_releaseWorkspace(args)).toBe(
        "stale",
      );
      deleteQueuedThreadMessage(server.db, server.hub, queued.id);
      const reusedScope = turnScope("reused-judge");
      const secondRequest = encodeClientTurnRequestIdNumber({ value: 20 });
      seed({
        type: "turn/started",
        sequence: 21,
        scope: reusedScope,
        data: {},
      });
      seed({
        type: "turn/input/accepted",
        sequence: 22,
        scope: reusedScope,
        data: { clientRequestId: secondRequest },
      });
      seed({
        type: "item/completed",
        sequence: 23,
        scope: reusedScope,
        itemKind: "agentMessage",
        itemId: "second-verdict",
        data: {
          item: {
            id: "second-verdict",
            type: "agentMessage",
            text: "unrelated MET",
          },
        },
      });
      seed({
        type: "turn/completed",
        sequence: 24,
        scope: reusedScope,
        data: { status: "completed" },
      });
      expect(await sdk.threads.output(outputArgs)).toEqual({
        output: "unrelated MET",
        turnRequestSequence: null,
      });
      expect(
        await sdk.threads.experimental_releaseWorkspace({
          ...args,
          turnRequestSequence: 20,
        }),
      ).toBe("stale");
      expect(environmentHasLiveThreads(server.deps.db, environment.id)).toBe(
        true,
      );

      const other = seedThread(server.deps, {
        projectId: project.id,
        environmentId: environment.id,
        originPluginId: "other-plugin",
        visibility: "hidden",
      });

      await expect(
        sdk.threads.experimental_releaseWorkspace({
          ...args,
          threadId: other.id,
        }),
      ).rejects.toThrow();
    });
  });
  it("configures the first thread.start from the creation seed without serializing it", async () => {
    await withIssueLauncher(async ({ server, readObservations }) => {
      const { host } = seedHostSession(server.deps, {
        id: "host-plugin-metadata-configure",
      });

      const { project } = seedProjectWithSource(server.deps, {
        hostId: host.id,
      });

      const environment = seedEnvironment(server.deps, {
        hostId: host.id,
        projectId: project.id,
        path: join(server.config.dataDir, "plugin-metadata-workspace"),
      });

      const seed = launchSeed("OMNYO-42");

      const thread = createThread(server.db, server.hub, {
        projectId: project.id,
        environmentId: environment.id,
        providerId: "codex",
        originPluginId: "issue-launcher",
        pluginMetadata: { pluginId: "issue-launcher", metadata: seed },
      });

      const execution = await buildExecutionOptions(
        server.deps,
        { model: "gpt-5" },
        { threadId: thread.id },
      );

      const startCommand = await buildThreadStartCommand(server.deps, {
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

      expect(await readObservations()).toEqual([
        { threadId: thread.id, pluginMetadata: seed, frozen: true },
      ]);
      expect(startCommand.dynamicTools.map((tool) => tool.name)).toContain(
        "issue_lookup",
      );
      expectPrivateCommand(startCommand, "OMNYO-42");

      seedThreadRuntimeState(server.deps, {
        environmentId: environment.id,
        providerThreadId: "provider-plugin-metadata-configure",
        threadId: thread.id,
      });

      const submitCommand = await prepareTurnSubmitCommandPayload(server.deps, {
        environment,
        execution,
        permissionEscalation: "ask",
        input: textInput("continue"),
        target: { mode: "start" },
        thread,
      });

      expect(
        submitCommand.resumeContext.dynamicTools.map((tool) => tool.name),
      ).toContain("issue_lookup");
      expectPrivateCommand(submitCommand, "OMNYO-42");
    });
  });

  it("seeds threads spawned and forked through the plugin SDK before their first queued thread.start", async () => {
    await withIssueLauncher(async ({ server, readObservations }) => {
      const workspacePath = "/tmp/plugin-metadata-spawn-project";

      const { host } = seedHostSession(server.deps, {
        id: "host-plugin-metadata-spawn",
      });

      const { project } = seedProjectWithSource(server.deps, {
        hostId: host.id,
        path: workspacePath,
      });

      const environment = seedEnvironment(server.deps, {
        hostId: host.id,
        projectId: project.id,
        path: workspacePath,
      });

      server.pluginService.bindSdk({ baseUrl: server.baseUrl });
      const api = server.pluginService.getApi("issue-launcher");

      if (!api) throw new Error("issue-launcher is not running");

      const spawnSeed = launchSeed("OMNYO-42");

      const spawned = await api.sdk.threads.spawn({
        environment: {
          type: "host",
          hostId: host.id,
          workspace: { type: "unmanaged", path: workspacePath },
        },
        pluginMetadata: spawnSeed,
        projectId: project.id,
        prompt: "Investigate the issue",
        providerId: "codex",
      });

      const spawnStart = await waitForQueuedCommand(
        server,
        ({ command }) =>
          command.type === "thread.start" && command.threadId === spawned.id,
      );

      const source = seedThread(server.deps, {
        projectId: project.id,
        environmentId: environment.id,
      });

      seedThreadIdentity(server.deps, {
        threadId: source.id,
        environmentId: environment.id,
        providerThreadId: "provider-plugin-metadata-fork-source",
      });
      seedTurnStarted(server.deps, {
        threadId: source.id,
        turnId: "turn-plugin-metadata-fork-source",
        providerThreadId: "provider-plugin-metadata-fork-source",
      });
      const forkSeed = launchSeed("OMNYO-43");

      const fork = await api.sdk.threads.fork({
        input: textInput("Continue the issue"),
        pluginMetadata: forkSeed,
        sourceThreadId: source.id,
      });

      const forkStart = await waitForQueuedCommand(
        server,
        ({ command }) =>
          command.type === "thread.start" && command.threadId === fork.id,
      );

      const observations = await readObservations();
      expect(
        observations.find((entry) => entry.threadId === spawned.id),
      ).toEqual({
        threadId: spawned.id,
        pluginMetadata: spawnSeed,
        frozen: true,
      });
      expect(observations.find((entry) => entry.threadId === fork.id)).toEqual({
        threadId: fork.id,
        pluginMetadata: forkSeed,
        frozen: true,
      });

      for (const [queued, issueKey] of [
        [spawnStart, "OMNYO-42"],
        [forkStart, "OMNYO-43"],
      ] as const) {
        if (queued.command.type !== "thread.start") {
          throw new Error("Expected a thread.start command");
        }

        expect(queued.command.dynamicTools.map((tool) => tool.name)).toContain(
          "issue_lookup",
        );
        expectPrivateCommand(queued.command, issueKey);
      }
    });
  });

  it("rejects pluginMetadata without a plugin origin before creating a thread", async () => {
    await withTestHarness(async (harness) => {
      const workspacePath = "/tmp/plugin-metadata-orphan-project";

      const { host } = seedHostSession(harness.deps, {
        id: "host-plugin-metadata-orphan",
      });

      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
        path: workspacePath,
      });

      seedEnvironment(harness.deps, {
        hostId: host.id,
        projectId: project.id,
        path: workspacePath,
      });

      await expect(
        createThreadFromRequest(harness.deps, {
          environment: {
            type: "host",
            hostId: host.id,
            workspace: { type: "unmanaged", path: workspacePath },
          },
          input: textInput("Orphaned launch"),
          origin: "sdk",
          pluginMetadata: launchSeed("OMNYO-44"),
          projectId: project.id,
          providerId: "codex",
          startedOnBehalfOf: null,
        }),
      ).rejects.toMatchObject({
        status: 400,
        body: {
          code: "invalid_request",
          message: 'pluginMetadata requires origin "plugin"',
        },
      });
      expect(
        harness.db.$client
          .prepare("SELECT COUNT(*) AS count FROM threads WHERE project_id = ?")
          .get(project.id),
      ).toEqual({ count: 0 });
      expect(
        harness.db.$client
          .prepare("SELECT COUNT(*) AS count FROM thread_plugin_metadata")
          .get(),
      ).toEqual({ count: 0 });
    });
  });
});
