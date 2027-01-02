import type {
  PluginApi,
  MessageDispatchHookContext,
  PluginDispatchAttemptKind,
} from "@omnyo/plugin-sdk";
import {
  createFakePluginHost,
  makeHostResponse,
  makeMessageDispatchHookContext,
  makeQueueEntry,
  makeThreadResponse,
} from "@omnyo/plugin-sdk/testing";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import plugin from "./server.js";

type RunningThread = Awaited<
  ReturnType<PluginApi["sdk"]["threads"]["listRunning"]>
>[number];

type HostResponse = ReturnType<typeof makeHostResponse>;

type SdkSubscription = Parameters<PluginApi["sdk"]["subscribe"]>[0];

type HostChangedSubscription = Extract<
  SdkSubscription,
  { event: "host:changed" }
>;

function isHostChangedSubscription(
  subscription: SdkSubscription,
): subscription is HostChangedSubscription {
  return subscription.event === "host:changed";
}

function isThreadChangedSubscription(
  subscription: SdkSubscription,
): subscription is Extract<SdkSubscription, { event: "thread:changed" }> {
  return subscription.event === "thread:changed";
}

const PLUGIN_ID = "concurrency-limit";

function hostRecord(
  id: string,
  status: "connected" | "disconnected" = "connected",
  name = id,
): HostResponse {
  return makeHostResponse({ id, name, status, executionEnabled: true });
}

function teamMembers(...ids: string[]) {
  return ids.map((userId) => ({
    userId,
    role: "member" as const,
    displayName: userId,
    handle: userId,
    avatarUrl: null,
    githubLogin: null,
  }));
}

function running(overrides: Partial<RunningThread> = {}): RunningThread {
  return { id: "thr_running", hostId: "host-a", ...overrides };
}

interface GateContextOverrides {
  hostId?: string | null;
  hostName?: string;
  thread?: Partial<MessageDispatchHookContext["thread"]>;
  attempt?: PluginDispatchAttemptKind;
}

function dispatchContext(overrides: GateContextOverrides = {}) {
  const hostId = overrides.hostId === undefined ? "host-a" : overrides.hostId;

  return makeMessageDispatchHookContext({
    thread: {
      id: "thr_1",
      status: "pending",
      ...overrides.thread,
    },
    attempt: overrides.attempt ?? "start-turn",
    host:
      hostId === null
        ? null
        : { id: hostId, name: overrides.hostName ?? hostId },
  });
}

type StartMachines = Awaited<
  ReturnType<PluginApi["sdk"]["threads"]["experimental_listStartMachines"]>
>;

type MoveStartArgs = Parameters<
  PluginApi["sdk"]["threads"]["experimental_moveStart"]
>[0];

type MoveStartResult = Awaited<
  ReturnType<PluginApi["sdk"]["threads"]["experimental_moveStart"]>
>;

interface DetectedFacts {
  os: "macos" | "windows" | "linux";
  arch: string;
  tools: { xcode: boolean; nvidiaGpu: string | null; iosSimulator?: boolean };
}

interface SetupOptions {
  configuration?: Record<string, unknown>;
  capacities?: Array<{ hostId: string; availableParallelism: number }>;
  facts?: Array<{
    hostId: string;
    facts: DetectedFacts & { availableParallelism: number };
  }>;
  hosts?: HostResponse[] | (() => HostResponse[]);
  running?: RunningThread[];
  detectedParallelism?: number;
  loadAverage?: (hostId: string) => number;
  detectedFacts?: DetectedFacts | null;
  detectedByHost?: Record<string, DetectedFacts>;
  projectLookup?: (projectId: string) => void;
  projects?: Array<{
    id: string;
    name: string;
    sources?: Array<{ type: "local_path"; hostId: string; path: string }>;
  }>;
  hostsHealth?: () => Promise<{
    hosts: Array<{
      hostId: string;
      status?: "healthy" | "busy" | "unknown" | "degraded" | "unreachable";
      lastPingAt?: number | null;
      lastWorkerAt?: number | null;
      reason?: string | null;
      samples: Array<{
        cpuPercent?: number | null;
        at: number;
        memoryUsedBytes: number | null;
        memoryTotalBytes: number | null;
        memoryPressurePercent: number | null;
        memoryPressureLevel?: "normal" | "warning" | "critical" | null;
      }>;
    }>;
  }>;
  pathsExist?: (args: {
    hostId: string;
    paths: string[];
  }) => Promise<{ existence: Record<string, boolean> }>;
  startMachines?: (threadId: string) => StartMachines | Promise<StartMachines>;
  moveStart?: (
    args: MoveStartArgs,
  ) => MoveStartResult | Promise<MoveStartResult>;
  subscribe?: PluginApi["sdk"]["subscribe"];
  beforeLoad?: (api: PluginApi) => void;
}

const MAC_FACTS: DetectedFacts = {
  os: "macos",
  arch: "arm64",
  tools: { xcode: false, nvidiaGpu: null },
};

async function setup(options: SetupOptions = {}) {
  const subscribe: PluginApi["sdk"]["subscribe"] = () => () => {};

  const fake = createFakePluginHost({
    pluginId: PLUGIN_ID,
    sdk: {
      subscribe: options.subscribe ?? subscribe,
      hosts: {
        list: async () =>
          typeof options.hosts === "function"
            ? options.hosts()
            : (options.hosts ?? []),
        ...(options.hostsHealth ? { health: options.hostsHealth } : {}),
        ...(options.pathsExist ? { pathsExist: options.pathsExist } : {}),
      },
      projects: {
        get: async ({ projectId }: { projectId: string }) => {
          options.projectLookup?.(projectId);

          const project = options.projects?.find(
            (item) => item.id === projectId,
          );

          if (!project) throw new Error("Missing project");

          return project;
        },
        list: async () =>
          (options.projects ?? []).map((project) => ({
            id: project.id,
            name: project.name,
            ...(project.sources ? { sources: project.sources } : {}),
          })),
      },
      threads: {
        listRunning: async () => options.running ?? [],
        get: async ({ threadId }: { threadId: string }) =>
          makeThreadResponse({ id: threadId, projectId: "proj-a" }),
        experimental_listStartMachines: async ({
          threadId,
        }: {
          threadId: string;
        }) =>
          options.startMachines?.(threadId) ?? {
            originHostId: null,
            machines: [],
          },
        experimental_moveStart: async (args: MoveStartArgs) =>
          options.moveStart?.(args) ?? {
            kind: "refused" as const,
            code: "not_waiting" as const,
            message: "Only a waiting new chat can move.",
          },
      },
    },
    experimental_callHostRpc: (call) => {
      if (call.method === "getLoadAverage") {
        return {
          availableParallelism: options.detectedParallelism ?? 8,
          loadavg1m: options.loadAverage?.(call.hostId) ?? 0,
        };
      }

      if (call.method === "getMachineFacts") {
        if (options.detectedFacts === null) {
          throw new Error("Unknown host method getMachineFacts");
        }

        return {
          availableParallelism: options.detectedParallelism ?? 8,
          ...(options.detectedByHost?.[call.hostId] ??
            options.detectedFacts ??
            MAC_FACTS),
        };
      }

      return { availableParallelism: options.detectedParallelism ?? 8 };
    },
  });

  if (options.configuration !== undefined) {
    await fake.api.storage.kv.set("configuration", options.configuration);
  }

  if (options.capacities !== undefined) {
    await fake.api.storage.kv.set("host-capacities", options.capacities);
  }

  if (options.facts !== undefined) {
    await fake.api.storage.kv.set("machine-facts", options.facts);
  }

  options.beforeLoad?.(fake.api);
  await plugin(fake.api);
  const hook = fake.harness.registrations.hooks["message.dispatch"];

  if (hook === null) throw new Error("message.dispatch was not registered");

  return { ...fake, hook };
}

function hostChanges(): {
  emitHostChanges(
    hostId: string | undefined,
    changes: Parameters<HostChangedSubscription["callback"]>[0]["changes"],
  ): void;
  subscribe: PluginApi["sdk"]["subscribe"];
} {
  let callback: HostChangedSubscription["callback"] | null = null;

  return {
    emitHostChanges(hostId, changes) {
      callback?.({
        type: "changed",
        entity: "host",
        ...(hostId === undefined ? {} : { id: hostId }),
        changes,
      });
    },
    subscribe(subscription) {
      if (isHostChangedSubscription(subscription)) {
        callback = subscription.callback;
      }

      return () => {
        if (isHostChangedSubscription(subscription)) callback = null;
      };
    },
  };
}

describe("configuration", () => {
  it("uses a custom settings section rather than generic setting descriptors", async () => {
    const { harness } = await setup();

    expect(harness.registrations.settingsDescriptors).toEqual({});
  });

  it("returns each host's detected automatic limit and retained offline capacity", async () => {
    const { harness } = await setup({
      hosts: [
        hostRecord("host-a", "connected", "Laptop"),
        hostRecord("host-b", "disconnected", "Studio"),
      ],
      capacities: [
        { hostId: "host-a", availableParallelism: 8 },
        { hostId: "host-b", availableParallelism: 16 },
      ],
    });

    await expect(harness.behavior.callRpc("getConfiguration")).resolves.toEqual(
      {
        globalLimit: null,
        hostOverrides: [],
        overflow: { enabled: false, origins: [], hosts: [], projectNeeds: [] },
        hosts: [
          {
            id: "host-a",
            name: "Laptop",
            status: "connected",
            availability: "available",
            executionEnabled: true,
            overflowUnavailableReason: "Waiting for recent machine health",
            availableParallelism: 8,
            automaticLimit: 8,
            effectiveLimit: 8,
            override: null,
            facts: null,
            takesOverflow: true,
            tags: [],
          },
          {
            id: "host-b",
            name: "Studio",
            status: "disconnected",
            availability: "available",
            executionEnabled: true,
            overflowUnavailableReason: "Waiting for recent machine health",
            availableParallelism: 16,
            automaticLimit: 16,
            effectiveLimit: 16,
            override: null,
            facts: null,
            takesOverflow: true,
            tags: [],
          },
        ],
        projects: [],
      },
    );
  });

  it("rejects invalid and duplicate limits at the RPC boundary", async () => {
    const { harness } = await setup();

    await expect(
      harness.behavior.callRpc("setConfiguration", {
        globalLimit: 1.5,
        hostOverrides: [],
      }),
    ).rejects.toThrow();
    await expect(
      harness.behavior.callRpc("setConfiguration", {
        globalLimit: null,
        hostOverrides: [
          { hostId: "host-a", limit: 1 },
          { hostId: "host-a", limit: 2 },
        ],
      }),
    ).rejects.toThrow(/rpc input validation failed/u);
  });

  it("persists validated configuration and rechecks waiting dispatches", async () => {
    const { api, harness } = await setup({
      hosts: [hostRecord("host-a")],
    });

    await harness.behavior.callRpc("setConfiguration", {
      globalLimit: 3,
      hostOverrides: [{ hostId: "host-a", limit: 0 }],
    });

    await expect(api.storage.kv.get("configuration")).resolves.toEqual({
      globalLimit: 3,
      hostOverrides: [{ hostId: "host-a", limit: 0 }],
      overflow: { enabled: false, origins: [], hosts: [], projectNeeds: [] },
    });
    expect(harness.recheckCount).toBe(1);
    expect(harness.realtimeSignals).toContainEqual({
      channel: "dispatch-readiness-changed",
      payload: {},
    });
  });

  it("detects connected host capacity in the background", async () => {
    const { api, harness } = await setup({
      hosts: [hostRecord("host-a")],
      detectedParallelism: 12,
    });

    const service = harness.behavior.runService("capacity-detector");

    await vi.waitFor(() => {
      expect(harness.experimental_hostRpcCalls).toHaveLength(1);
    });
    await expect(api.storage.kv.get("host-capacities")).resolves.toEqual([
      { hostId: "host-a", availableParallelism: 12 },
    ]);
    await expect(
      harness.behavior.callRpc("getConfiguration"),
    ).resolves.toMatchObject({
      hosts: [
        {
          id: "host-a",
          availableParallelism: 12,
          automaticLimit: 12,
          effectiveLimit: 12,
        },
      ],
    });

    service.controller.abort();
    await service.done;
  });

  it.each(["host-a", undefined])(
    "refreshes connected machines after a notification for %s",
    async (hostId) => {
      const changes = hostChanges();
      let status: HostResponse["status"] = "disconnected";

      const { harness } = await setup({
        hosts: () => [hostRecord("host-a", status)],
        subscribe: changes.subscribe,
      });

      const service = harness.behavior.runService("capacity-detector");
      await vi.waitFor(() => {
        expect(harness.inspection.sdk.callsTo("hosts.list")).toHaveLength(1);
      });
      expect(harness.experimental_hostRpcCalls).toHaveLength(0);

      status = "connected";
      changes.emitHostChanges(hostId, ["host-connected"]);
      await vi.waitFor(() => {
        expect(harness.experimental_hostRpcCalls).toHaveLength(1);
      });

      service.controller.abort();
      await service.done;
    },
  );

  it("ignores host messages that only report a provider model catalog change", async () => {
    const changes = hostChanges();

    const { harness } = await setup({
      hosts: [hostRecord("host-a")],
      subscribe: changes.subscribe,
    });

    const service = harness.behavior.runService("capacity-detector");
    await vi.waitFor(() => {
      expect(harness.experimental_hostRpcCalls).toHaveLength(1);
      expect(
        harness.realtimeSignals.filter(
          (signal) => signal.channel === "configuration-changed",
        ),
      ).toHaveLength(1);
    });
    const hostListCalls = harness.inspection.sdk.callsTo("hosts.list").length;

    changes.emitHostChanges("host-a", ["provider-model-catalog-changed"]);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(
      harness.realtimeSignals.filter(
        (signal) => signal.channel === "configuration-changed",
      ),
    ).toHaveLength(1);
    expect(harness.experimental_hostRpcCalls).toHaveLength(1);
    expect(harness.inspection.sdk.callsTo("hosts.list")).toHaveLength(
      hostListCalls,
    );

    changes.emitHostChanges("host-a", ["host-disconnected"]);
    expect(
      harness.realtimeSignals.filter(
        (signal) => signal.channel === "configuration-changed",
      ),
    ).toHaveLength(2);

    service.controller.abort();
    await service.done;
  });

  it("provides CLI parity for global and host overrides", async () => {
    const { harness } = await setup({
      hosts: [hostRecord("host-a", "connected", "Laptop")],
      capacities: [{ hostId: "host-a", availableParallelism: 8 }],
    });

    await expect(
      harness.behavior.runCli(["global", "3"]),
    ).resolves.toMatchObject({
      exitCode: 0,
      stdout: "3",
    });
    await expect(
      harness.behavior.runCli(["host", "host-a", "0"]),
    ).resolves.toMatchObject({
      exitCode: 0,
      stdout:
        "Laptop: 0 (8 processors, connected; machine facts unknown; takes overflow)",
    });
    await expect(
      harness.behavior.runCli(["host", "host-a", "auto"]),
    ).resolves.toMatchObject({
      exitCode: 0,
      stdout:
        "Laptop: auto, 8 (8 processors, connected; machine facts unknown; takes overflow)",
    });
    await expect(
      harness.behavior.runCli(["global", "1.5"]),
    ).resolves.toMatchObject({ exitCode: 1 });
  });

  it("documents the limit range in help and reports errors as JSON", async () => {
    const { harness } = await setup({
      hosts: [hostRecord("host-a", "connected", "Laptop")],
      capacities: [{ hostId: "host-a", availableParallelism: 8 }],
    });

    const help = (await harness.behavior.runCli(["host", "--help"])).stdout;
    expect(help).toContain("omnyo concurrency-limit host");
    expect(help).toContain("0 to 10000");

    const envelope = await harness.behavior.runCli([
      "host",
      "host-b",
      "--json",
    ]);

    expect(envelope.exitCode).toBe(1);
    expect(JSON.parse(envelope.stdout)).toEqual({
      ok: false,
      error: {
        code: "unknown_host",
        message: "Unknown host: host-b",
        hint: "Run `omnyo machine list` for the enrolled host ids.",
      },
    });
    expect(envelope.stderr).toContain("Unknown host: host-b");

    const badLimit = await harness.behavior.runCli(["host", "host-a", "many"]);
    expect(badLimit.exitCode).toBe(1);
    expect(badLimit.stderr).toContain(
      "Limit must be auto or a whole number from 0 to 10000",
    );
  });
});

describe("message.dispatch", () => {
  it("reserves distinct members' shares across concurrent dispatch and read-only readiness polls", async () => {
    const { harness, hook } = await setup({
      configuration: {
        globalLimit: 2,
        hostOverrides: [{ hostId: "host-a", limit: 2 }],
      },
    });

    harness.experimental_setTeamMembers(teamMembers("one", "two"));
    harness.experimental_setThreadOwner("first", "one");
    harness.experimental_setThreadOwner("next", "one");
    harness.experimental_setThreadOwner("teammate", "two");
    const attempt = (id: string) => dispatchContext({ thread: { id } });
    const poll = attempt("teammate");
    await harness.behavior.callRpc("getDispatchReadiness", {
      thread: { id: "teammate", status: "pending" },
      host: { id: "host-a", name: "host-a" },
    });

    const outcomes = await Promise.all([
      hook(attempt("first")),
      hook(attempt("next")),
    ]);

    expect(outcomes.map((result) => result.action).sort()).toEqual([
      "proceed",
      "wait",
    ]);
    await expect(hook(poll)).resolves.toEqual({ action: "proceed" });
  });

  it("gives a waiting teammate the next single slot when an owner's backlog is retried first", async () => {
    const { harness, hook } = await setup({
      configuration: { globalLimit: 1, hostOverrides: [] },
    });

    harness.experimental_setTeamMembers(teamMembers("one", "two"));

    for (const [id, user] of [
      ["first", "one"],
      ["next", "one"],
      ["peer", "two"],
    ] as const) {
      harness.experimental_setThreadOwner(id, user);
    }

    const attempt = (id: string) => hook(dispatchContext({ thread: { id } }));
    await expect(attempt("first")).resolves.toMatchObject({
      action: "proceed",
    });
    await expect(attempt("next")).resolves.toMatchObject({ action: "wait" });
    await expect(attempt("peer")).resolves.toMatchObject({ action: "wait" });
    await harness.behavior.emitThreadEvent("thread.idle", {
      thread: makeThreadResponse({ id: "first" }),
      lastAssistantText: null,
    });
    await expect(attempt("next")).resolves.toMatchObject({ action: "wait" });
    await expect(attempt("peer")).resolves.toMatchObject({ action: "proceed" });
  });

  it("releases the next share when a waiting teammate leaves the workspace", async () => {
    const { harness, hook } = await setup({
      configuration: { globalLimit: 1, hostOverrides: [] },
    });

    harness.experimental_setTeamMembers(teamMembers("one", "two", "three"));
    harness.experimental_setThreadOwner("first", "one");
    harness.experimental_setThreadOwner("peer", "two");
    harness.experimental_setThreadOwner("next", "one");
    const attempt = (id: string) => hook(dispatchContext({ thread: { id } }));
    await expect(attempt("first")).resolves.toMatchObject({
      action: "proceed",
    });
    await expect(attempt("peer")).resolves.toMatchObject({ action: "wait" });
    harness.experimental_setTeamMembers(teamMembers("one", "three"));
    await harness.behavior.emitThreadEvent("thread.idle", {
      thread: makeThreadResponse({ id: "first" }),
      lastAssistantText: null,
    });
    await expect(attempt("next")).resolves.toMatchObject({ action: "proceed" });
  });

  it("ignores delayed queue notifications for an already admitted message version", async () => {
    const { hook, harness } = await setup({
      configuration: { globalLimit: 1 },
    });

    const first = dispatchContext({ thread: { id: "first" } });
    const second = dispatchContext({ thread: { id: "second" } });
    const entry = makeQueueEntry({ threadId: first.thread.id, updatedAt: 20 });
    first.queuedMessages = [entry];
    await expect(hook(first)).resolves.toEqual({ action: "proceed" });

    for (const updatedAt of [19, 20]) {
      await harness.behavior.emitThreadEvent("message.queued", {
        entry: { ...entry, updatedAt },
      });
      await expect(hook(second)).resolves.toMatchObject({ action: "wait" });
    }

    await harness.behavior.emitThreadEvent("message.queued", {
      entry: { ...entry, updatedAt: 21 },
    });
    await expect(hook(second)).resolves.toEqual({ action: "proceed" });
  });

  it("counts concurrent single-user starts once through admission and active readback", async () => {
    const active: RunningThread[] = [];

    const { hook, harness } = await setup({
      configuration: {
        globalLimit: 2,
        hostOverrides: [{ hostId: "host-a", limit: 1 }],
      },
      running: active,
    });

    const first = dispatchContext({ thread: { id: "first" } });
    const second = dispatchContext({ thread: { id: "second" } });
    const results = await Promise.all([hook(first), hook(second)]);
    expect(results.map((result) => result.action)).toEqual(["proceed", "wait"]);
    await expect(hook(first)).resolves.toEqual({ action: "proceed" });
    active.push(running({ id: "first" }));
    await expect(
      hook(dispatchContext({ thread: { id: "third" }, hostId: "host-b" })),
    ).resolves.toEqual({ action: "proceed" });
    active.splice(0);
    await harness.behavior.emitThreadEvent("thread.idle", {
      thread: makeThreadResponse({ id: "first" }),
      lastAssistantText: null,
    });
    await expect(hook(second)).resolves.toEqual({ action: "proceed" });
  });

  it("uses a conservative limit of one until a host is detected", async () => {
    const { hook } = await setup({ running: [running()] });

    await expect(hook(dispatchContext())).resolves.toEqual({
      action: "wait",
      reason: "1 slot in use on host-a · Limit 1",
    });
  });

  it("uses each host's detected automatic limit", async () => {
    const { hook } = await setup({
      capacities: [{ hostId: "host-a", availableParallelism: 8 }],
      running: [
        running({ id: "a" }),
        running({ id: "b" }),
        running({ id: "c" }),
        running({ id: "d" }),
        running({ id: "e" }),
        running({ id: "f" }),
        running({ id: "g" }),
        running({ id: "h" }),
      ],
    });

    await expect(hook(dispatchContext())).resolves.toEqual({
      action: "wait",
      reason: "8 slots in use on host-a · Limit 8",
    });
  });

  it("keeps host pools separate and honors explicit overrides", async () => {
    const { hook } = await setup({
      configuration: {
        globalLimit: null,
        hostOverrides: [{ hostId: "host-a", limit: 1 }],
      },
      running: [running({ hostId: "host-a" })],
    });

    await expect(hook(dispatchContext({ hostId: "host-a" }))).resolves.toEqual({
      action: "wait",
      reason: "1 slot in use on host-a · Limit 1",
    });
    await expect(hook(dispatchContext({ hostId: "host-b" }))).resolves.toEqual({
      action: "proceed",
    });
  });

  it("applies the overall limit before a host limit", async () => {
    const { hook } = await setup({
      configuration: { globalLimit: 1, hostOverrides: [] },
      running: [running()],
    });

    await expect(hook(dispatchContext())).resolves.toEqual({
      action: "wait",
      reason: "1 slot in use on all machines · Limit 1",
    });
  });

  it("treats zero as a pause rather than as unlimited", async () => {
    const global = await setup({
      configuration: { globalLimit: 0, hostOverrides: [] },
    });

    await expect(
      global.hook(dispatchContext({ hostId: null })),
    ).resolves.toEqual({
      action: "wait",
      reason: "New turns paused on all machines · Limit set to 0",
    });

    const host = await setup({
      configuration: {
        globalLimit: null,
        hostOverrides: [{ hostId: "host-a", limit: 0 }],
      },
    });

    await expect(host.hook(dispatchContext())).resolves.toEqual({
      action: "wait",
      reason: "New turns paused on host-a · Limit set to 0",
    });
  });

  it("skips host enforcement when no host has been selected", async () => {
    const { harness, hook } = await setup({ running: [running()] });

    await expect(hook(dispatchContext({ hostId: null }))).resolves.toEqual({
      action: "proceed",
    });
    expect(harness.inspection.sdk.callsTo("threads.listRunning")).toHaveLength(
      0,
    );
  });

  it.each([
    { globalLimit: 1, hostOverrides: [] },
    { globalLimit: null, hostOverrides: [{ hostId: "host-a", limit: 1 }] },
  ])("admits standalone compaction at capacity (%j)", async (configuration) => {
    const { hook } = await setup({ configuration, running: [running()] });

    const compact: MessageDispatchHookContext["input"]["blocks"][number] = {
      type: "text",
      text: "/compact",
      mentions: [
        {
          start: 0,
          end: 8,
          resource: {
            kind: "command",
            source: "command",
            origin: "builtin",
            trigger: "/",
            name: "compact",
            label: "compact",
            argumentHint: null,
          },
        },
      ],
    };

    const context = dispatchContext({ thread: { status: "idle" } });

    await expect(
      hook({
        ...context,
        input: { blocks: [compact], text: compact.text },
      }),
    ).resolves.toEqual({ action: "proceed" });
    await expect(
      hook({
        ...dispatchContext(),
        input: { blocks: [compact], text: compact.text },
      }),
    ).resolves.toMatchObject({ action: "wait" });
    await expect(
      hook({
        ...context,
        input: { blocks: [{ ...compact, mentions: [] }], text: compact.text },
      }),
    ).resolves.toMatchObject({ action: "wait" });
    await expect(
      hook({
        ...context,
        input: {
          blocks: [{ ...compact, text: "/compact then do work" }],
          text: "/compact then do work",
        },
      }),
    ).resolves.toMatchObject({ action: "wait" });
  });

  it("does not re-admit running threads or join-turn attempts", async () => {
    const { hook } = await setup({
      configuration: { globalLimit: 0, hostOverrides: [] },
    });

    await expect(
      hook(dispatchContext({ thread: { status: "active" } })),
    ).resolves.toEqual({ action: "proceed" });
    await expect(
      hook(
        dispatchContext({
          attempt: "join-turn",
          thread: { status: "idle" },
        }),
      ),
    ).resolves.toEqual({ action: "proceed" });
  });
});

describe("capacity wake events", () => {
  it("rechecks queued work when a running thread stops occupying capacity", async () => {
    const { harness } = await setup();
    const thread = makeThreadResponse({ id: "thr_freed", status: "idle" });

    await harness.behavior.emitThreadEvent("thread.idle", {
      thread,
      lastAssistantText: null,
    });
    await harness.behavior.emitThreadEvent("thread.failed", {
      thread,
      error: null,
    });
    await harness.behavior.emitThreadEvent("thread.archived", { thread });
    await harness.behavior.emitThreadEvent("thread.deleted", { thread });

    expect(harness.recheckCount).toBe(4);
  });

  it("does not count a thread compacting automatically and rechecks when the run ends", async () => {
    const { harness, hook } = await setup({
      configuration: { globalLimit: 1, hostOverrides: [] },
      running: [running({ id: "thr_maintenance" })],
    });

    const thread = {
      ...makeThreadResponse({ id: "thr_maintenance", status: "active" }),
      experimental_maintenance: "auto-compaction" as const,
    };

    await expect(hook(dispatchContext())).resolves.toEqual({
      action: "wait",
      reason: "1 slot in use on all machines · Limit 1",
    });

    await harness.behavior.emitThreadEvent("experimental_thread.maintenance", {
      thread,
      phase: "started",
      outcome: null,
    });

    await expect(hook(dispatchContext())).resolves.toEqual({
      action: "proceed",
    });
    expect(harness.recheckCount).toBe(0);

    await harness.behavior.emitThreadEvent("experimental_thread.maintenance", {
      thread: { ...thread, status: "idle", experimental_maintenance: null },
      phase: "ended",
      outcome: "completed",
    });

    expect(harness.recheckCount).toBe(1);
    await expect(hook(dispatchContext())).resolves.toEqual({
      action: "wait",
      reason: "1 slot in use on all machines · Limit 1",
    });
  });

  it("loads on an Omnyo version without maintenance events", async () => {
    const { harness, hook } = await setup({
      configuration: { globalLimit: 1, hostOverrides: [] },
      running: [running({ id: "thr_other" })],
      beforeLoad: (api) => {
        const on = api.events.on.bind(api.events);

        vi.spyOn(api.events, "on").mockImplementation((event, handler) => {
          if (event === "experimental_thread.maintenance")
            throw new Error(
              `unknown event "${event}" — supported events: thread.idle`,
            );

          return on(event, handler);
        });
      },
    });

    await expect(hook(dispatchContext())).resolves.toEqual({
      action: "wait",
      reason: "1 slot in use on all machines · Limit 1",
    });
    await harness.behavior.emitThreadEvent("thread.idle", {
      thread: makeThreadResponse({ id: "thr_other", status: "idle" }),
      lastAssistantText: null,
    });
    expect(harness.recheckCount).toBe(1);
  });
});

describe("read-only dispatch readiness", () => {
  it("signals starting and freed capacity without rechecking policy on every status change", async () => {
    let threadChanged:
      | Extract<SdkSubscription, { event: "thread:changed" }>["callback"]
      | undefined;

    const active: RunningThread[] = [];

    const { harness } = await setup({
      configuration: { globalLimit: 1, hostOverrides: [] },
      running: active,
      subscribe(subscription) {
        if (isThreadChangedSubscription(subscription))
          threadChanged = subscription.callback;

        return () => {
          threadChanged = undefined;
        };
      },
    });

    const service = harness.behavior.runService("capacity-detector");

    try {
      await vi.waitFor(() => expect(threadChanged).toBeDefined());
      active.push(running());
      threadChanged?.({
        type: "changed",
        entity: "thread",
        id: "thr_starting",
        changes: ["status-changed"],
      });
      await expect(
        harness.behavior.callRpc("getDispatchReadiness", {
          thread: { id: "thr_idle", status: "idle" },
          host: null,
        }),
      ).resolves.toEqual({
        action: "wait",
        reason: "1 slot in use on all machines · Limit 1",
      });
      active.splice(0);
      threadChanged?.({
        type: "changed",
        entity: "thread",
        id: "thr_starting",
        changes: ["status-changed"],
      });
      await expect(
        harness.behavior.callRpc("getDispatchReadiness", {
          thread: { id: "thr_idle", status: "idle" },
          host: null,
        }),
      ).resolves.toEqual({ action: "proceed" });
      threadChanged?.({
        type: "changed",
        entity: "thread",
        id: "thr_other",
        changes: ["events-appended"],
      });
      expect(
        harness.realtimeSignals.filter(
          (signal) => signal.channel === "dispatch-readiness-changed",
        ),
      ).toHaveLength(2);
      expect(harness.recheckCount).toBe(0);
    } finally {
      service.controller.abort();
      await service.done;
    }
  });

  it.each([
    {
      name: "global capacity",
      options: {
        configuration: { globalLimit: 1, hostOverrides: [] },
        running: [running()],
      },
      expected: {
        action: "wait",
        reason: "1 slot in use on all machines · Limit 1",
      },
    },
    {
      name: "host capacity",
      options: {
        configuration: {
          globalLimit: null,
          hostOverrides: [{ hostId: "host-a", limit: 1 }],
        },
        running: [running()],
      },
      expected: { action: "wait", reason: "1 slot in use on host-a · Limit 1" },
    },
    {
      name: "available capacity",
      options: {
        configuration: {
          globalLimit: 2,
          hostOverrides: [{ hostId: "host-a", limit: 2 }],
        },
        running: [running()],
      },
      expected: { action: "proceed" },
    },
  ])(
    "shares the real dispatch decision for $name",
    async ({ options, expected }) => {
      const { harness, hook } = await setup(options);
      const context = dispatchContext();

      await expect(
        harness.behavior.callRpc("getDispatchReadiness", {
          thread: { id: context.thread.id, status: context.thread.status },
          host:
            context.host === null
              ? null
              : { id: context.host.id, name: context.host.name },
        }),
      ).resolves.toEqual(expected);
      await expect(hook(context)).resolves.toEqual(expected);
      expect(harness.recheckCount).toBe(0);
    },
  );
});

describe("overflow", () => {
  const laptop = hostRecord("host-a", "connected", "Laptop");
  const air = hostRecord("host-b", "connected", "Air");
  const studio = hostRecord("host-c", "connected", "Studio");

  const capacities = ["host-a", "host-b", "host-c"].map((hostId) => ({
    hostId,
    availableParallelism: 8,
  }));

  function factsFor(hostId: string, facts: DetectedFacts = MAC_FACTS) {
    return { hostId, facts: { availableParallelism: 8, ...facts } };
  }

  const macFacts = ["host-a", "host-b", "host-c"].map((hostId) =>
    factsFor(hostId),
  );

  function listing(...machines: Array<{ hostId: string; name: string }>) {
    return (): StartMachines => ({
      originHostId: "host-a",
      machines: machines.map((machine) => ({
        hostId: machine.hostId,
        name: machine.name,
        eligible: true,
        environmentProviderId: "git-worktree",
        reason: null,
      })),
    });
  }

  function recordMoves(result: "moved" | "refused" = "moved") {
    const moves: MoveStartArgs[] = [];

    return {
      moves,
      moveStart(args: MoveStartArgs): MoveStartResult {
        moves.push(args);

        return result === "moved"
          ? {
              kind: "moved",
              threadId: args.threadId,
              fromHostId: args.expectedHostId,
              toHostId: args.hostId,
              environmentProviderId: "git-worktree",
            }
          : {
              kind: "refused",
              code: "agent_not_ready",
              message: "This chat's agent isn't ready on that machine.",
            };
      },
    };
  }

  function overflowConfiguration(
    overrides: Record<string, unknown> = {},
  ): Record<string, unknown> {
    return {
      globalLimit: null,
      hostOverrides: [
        { hostId: "host-a", limit: 1 },
        { hostId: "host-c", limit: 2 },
      ],
      overflow: { enabled: true, hosts: [], projectNeeds: [] },
      ...overrides,
    };
  }

  async function queueWaitingChat(
    harness: Awaited<ReturnType<typeof setup>>["harness"],
    threadId = "thr_1",
    text = "Refactor the app",
  ): Promise<void> {
    await harness.behavior.emitThreadEvent("message.queued", {
      entry: makeQueueEntry({
        threadId,
        content: [{ type: "text", text, mentions: [] }],
        waitingOn: {
          kind: "plugin",
          pluginId: PLUGIN_ID,
          reason: "1 slot in use on Laptop · Limit 1",
        },
      }),
    });
  }

  async function settle(): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }

  const grant = {
    hostId: "host-a",
    enabled: true,
    destinationHostIds: ["host-b"],
  };

  const explicit = {
    enabled: true,
    hosts: [],
    projectNeeds: [],
    origins: [grant],
  };

  function health(hostId: string, busy = false, age = 0) {
    const at = Date.now() - age;

    return {
      hostId,
      status: busy ? ("busy" as const) : ("healthy" as const),
      lastWorkerAt: at,
      lastPingAt: at,
      reason: busy ? "Sustained CPU saturation" : null,
      samples: [
        {
          at,
          cpuPercent: busy ? 99 : 25,
          memoryTotalBytes: 100,
          memoryUsedBytes: 30,
          memoryPressurePercent: 30,
        },
      ],
    };
  }

  function pending(
    text: string,
    threadId = "thr_1",
    placement: "movable" | "pinned" | "moved" = "movable",
  ) {
    return makeMessageDispatchHookContext({
      thread: { id: threadId, status: "pending" },
      project: { id: "proj-a" },
      host: placement === "moved" ? air : laptop,
      input: { text },
      experimental_startPlacement: placement,
    });
  }

  async function nativeSetup(options: SetupOptions = {}) {
    const recorder = recordMoves();

    const fake = await setup({
      configuration: overflowConfiguration({ overflow: explicit }),
      hosts: [laptop, air, studio],
      capacities,
      facts: macFacts,
      startMachines: listing(
        { hostId: "host-b", name: "Air" },
        { hostId: "host-c", name: "Studio" },
      ),
      moveStart: recorder.moveStart,
      hostsHealth: async () => ({
        hosts: [health("host-a", true), health("host-b"), health("host-c")],
      }),
      ...options,
    });

    const detector = fake.harness.behavior.runService("capacity-detector");

    const stop = async () => {
      detector.controller.abort();
      await detector.done;
    };

    return { ...fake, ...recorder, stop };
  }

  it("explains a load pause by default and rechecks as capacity recovers", async () => {
    vi.useFakeTimers();
    let load = 12;

    const { hook, harness, stop } = await nativeSetup({
      configuration: undefined,
      running: Array.from({ length: 5 }, (_, i) => running({ id: String(i) })),
      hostsHealth: async () => ({ hosts: [health(laptop.id)] }),
      loadAverage: () => load,
    });

    try {
      await vi.advanceTimersByTimeAsync(0);

      const context = dispatchContext({
        hostName: "Laptop",
        thread: { status: "idle" },
      });

      const held = {
        action: "wait",
        reason: "High load on Laptop · Retrying automatically",
      };

      await expect(hook(context)).resolves.toEqual(held);
      await expect(
        harness.behavior.callRpc("getDispatchReadiness", {
          thread: { id: context.thread.id, status: "idle" },
          host: { id: laptop.id, name: "Laptop" },
        }),
      ).resolves.toEqual(held);
      await expect(
        hook(dispatchContext({ thread: { status: "active" } })),
      ).resolves.toEqual({ action: "proceed" });

      const before = harness.recheckCount;
      load = 8;
      await vi.advanceTimersByTimeAsync(5_000);
      expect(harness.recheckCount).toBeGreaterThan(before);
      await expect(hook(context)).resolves.toEqual({
        action: "wait",
        reason: "High load on Laptop · Limit reduced to 4 · 5 slots in use",
      });

      load = 3;
      await vi.advanceTimersByTimeAsync(5_000);
      await expect(hook(context)).resolves.toEqual({ action: "proceed" });
    } finally {
      await stop();
      vi.useRealTimers();
    }
  });

  it("explains overload and moves an eligible chat to a trusted machine", async () => {
    const { hook, harness, moves, stop } = await nativeSetup({
      hostsHealth: async () => ({ hosts: [health(laptop.id), health(air.id)] }),
      loadAverage: (id) => (id === laptop.id ? 12 : 1),
    });

    try {
      await vi.waitFor(async () => {
        await expect(hook(pending("Refactor the app"))).resolves.toEqual({
          action: "wait",
          reason: "High load on Laptop · Waiting for an eligible machine",
        });
      });
      await queueWaitingChat(harness);
      await vi.waitFor(() =>
        expect(moves[0]).toMatchObject({
          hostId: air.id,
          note: expect.stringContaining("High load"),
        }),
      );
      await expect(
        hook(pending("Refactor the app", "pin", "pinned")),
      ).resolves.toEqual({
        action: "wait",
        reason: "High load on Laptop · Retrying automatically",
      });
    } finally {
      await stop();
    }
  });

  it("rechecks a shared checkout when load falls below the single-turn threshold", async () => {
    vi.useFakeTimers();
    let load = 7;

    const { hook, harness, stop } = await nativeSetup({
      configuration: undefined,
      hostsHealth: async () => ({ hosts: [health(laptop.id)] }),
      loadAverage: () => load,
    });

    const check = (id: string) =>
      hook(
        makeMessageDispatchHookContext({
          thread: { id, status: "idle" },
          host: laptop,
          environment: {
            environmentProviderId: "project-checkout",
            hostId: laptop.id,
            path: "/repo",
            isWorktree: false,
          },
        }),
      );

    try {
      await vi.advanceTimersByTimeAsync(0);
      await expect(check("one")).resolves.toEqual({ action: "proceed" });
      await expect(check("two")).resolves.toEqual({
        action: "wait",
        reason: "High load on Laptop · One turn at a time in this checkout",
      });
      const before = harness.recheckCount;
      load = 3;
      await vi.advanceTimersByTimeAsync(2_500);
      await harness.behavior.callRpc("getConfiguration", null);
      await vi.advanceTimersByTimeAsync(2_500);
      expect(harness.recheckCount).toBeGreaterThan(before);
      await expect(check("two")).resolves.toEqual({ action: "proceed" });
    } finally {
      await stop();
      vi.useRealTimers();
    }
  });

  it("keeps origin choices when toggled, rejects invalid grants and preserves legacy settings", async () => {
    const { harness, api } = await setup({
      hosts: [laptop, air],
      configuration: overflowConfiguration(),
    });

    const cli = harness.behavior.runCli;
    await expect(cli(["overflow", "off"])).resolves.toMatchObject({
      exitCode: 0,
    });
    expect(await api.storage.kv.get("configuration")).toEqual(
      overflowConfiguration({
        overflow: { enabled: false, hosts: [], projectNeeds: [] },
      }),
    );
    await expect(
      cli([
        "origin",
        "host-a",
        "on",
        "--destinations",
        "host-b",
        "--local-edits",
        "on",
        "--existing-chats",
        "automatic",
      ]),
    ).resolves.toMatchObject({ exitCode: 0 });
    await expect(cli(["origin", "host-a", "off"])).resolves.toMatchObject({
      exitCode: 0,
    });
    await expect(cli(["origin", "host-a", "on"])).resolves.toMatchObject({
      exitCode: 0,
    });
    await expect(cli(["overflow", "on"])).resolves.toMatchObject({
      exitCode: 0,
    });

    const expected = {
      ...grant,
      includeLocalEdits: true,
      existingChats: "automatic",
    };

    await expect(
      cli(["origin", "host-a", "--existing-chats", "everything"]),
    ).resolves.toMatchObject({ exitCode: 1 });
    expect(await api.storage.kv.get("configuration")).toEqual(
      overflowConfiguration({ overflow: { ...explicit, origins: [expected] } }),
    );
    await expect(
      cli(["origin", "host-a", "--destinations", "host-a"]),
    ).resolves.toMatchObject({ exitCode: 1 });
    await expect(
      cli(["origin", "host-a", "--destinations", "unknown"]),
    ).resolves.toMatchObject({ exitCode: 1 });
    await expect(
      harness.behavior.callRpc(
        "setConfiguration",
        overflowConfiguration({
          overflow: { ...explicit, origins: [grant, grant] },
        }),
      ),
    ).rejects.toThrow();
    await expect(
      harness.behavior.callRpc("setConfiguration", overflowConfiguration()),
    ).resolves.toMatchObject({ overflow: { origins: [expected] } });
    await expect(
      cli(["origin", "host-a", "--destinations", ""]),
    ).resolves.toMatchObject({ exitCode: 0 });
    expect(await api.storage.kv.get("configuration")).toMatchObject({
      overflow: { origins: [{ ...expected, destinationHostIds: [] }] },
    });
  });

  it("saves a reversible preference independently from grants and project requirements", async () => {
    const { harness, api, stop } = await nativeSetup({
      projects: [{ id: "proj-a", name: "One" }],
    });

    try {
      const cli = harness.behavior.runCli;
      expect((await cli(["locality", "proj-a"])).stdout).toBe("Off");
      expect((await cli(["locality", "unknown", "on"])).exitCode).toBe(1);
      expect((await cli(["locality", "proj-a", "on"])).stdout).toBe("On");
      expect((await cli(["locality", "proj-a", "on"])).stdout).toBe("On");
      expect(await api.storage.kv.get("configuration")).toMatchObject({
        overflow: { ...explicit, preferProjectSources: ["proj-a"] },
      });
      expect((await cli(["locality", "proj-a", "off"])).stdout).toBe("Off");
      expect(await api.storage.kv.get("configuration")).toEqual(
        overflowConfiguration({ overflow: explicit }),
      );
    } finally {
      await stop();
    }
  });

  it.each(["default", "preferred", "missing", "busy", "other"] as const)(
    "uses the coordinator registry only on opted-in overflow (%s)",
    async (scenario) => {
      const projectLookup = vi.fn(() => {
        if (scenario === "missing") throw new Error("unavailable");
      });

      const { hook, harness, stop, moves } = await nativeSetup({
        projects: [
          {
            id: "proj-a",
            name: "One",
            sources: [
              { type: "local_path", path: "/project", hostId: studio.id },
            ],
          },
        ],
        projectLookup,
        configuration: overflowConfiguration({
          overflow: {
            ...explicit,
            origins: [{ ...grant, destinationHostIds: [air.id, studio.id] }],
            preferProjectSources:
              scenario === "default"
                ? []
                : [scenario === "other" ? "proj-b" : "proj-a"],
          },
        }),
        hostsHealth: async () => ({
          hosts: [
            health(laptop.id, true),
            health(air.id),
            health(studio.id, scenario === "busy"),
          ],
        }),
      });

      try {
        await vi.waitFor(async () =>
          expect(await hook(pending("Review project"))).toMatchObject({
            action: "wait",
          }),
        );
        expect(projectLookup).not.toHaveBeenCalled();
        await queueWaitingChat(harness);
        await vi.waitFor(() =>
          expect(moves[0]?.hostId).toBe(
            scenario === "preferred" ? studio.id : air.id,
          ),
        );
        expect(projectLookup).toHaveBeenCalledTimes(
          scenario === "default" || scenario === "other" ? 0 : 1,
        );
      } finally {
        await stop();
      }
    },
  );

  it("queues a browser handoff through a timeout and retries on the recovered origin", async () => {
    vi.useFakeTimers();
    let degraded = true;

    const { hook, harness, moves, stop } = await nativeSetup({
      configuration: overflowConfiguration({
        overflow: {
          ...explicit,
          origins: [{ ...grant, existingChats: "automatic" }],
        },
      }),
      hostsHealth: async () => ({
        hosts: [
          degraded
            ? {
                ...health(laptop.id),
                status: "degraded",
                reason: "Recent command timeout",
              }
            : health(laptop.id),
          health(air.id),
        ],
      }),
    });

    try {
      const text = "logged in in omnyo browser https://example.test/console";

      const follow = makeMessageDispatchHookContext({
        thread: { id: "thr_1", status: "idle" },
        project: { id: "proj-a" },
        host: laptop,
        input: { text },
        experimental_startPlacement: "movable",
      });

      await vi.advanceTimersByTimeAsync(0);
      await hook.experimental_placeStart!({ ...composerStart(), text });
      expect(moves).toEqual([]);
      const held = await hook(follow);
      await queueWaitingChat(harness, follow.thread.id, text);
      await vi.advanceTimersByTimeAsync(5_000);
      expect(moves).toEqual([]);
      expect(held).toMatchObject({
        action: "wait",
        reason: expect.stringContaining("Retrying automatically"),
      });

      const before = harness.recheckCount;
      degraded = false;
      await vi.advanceTimersByTimeAsync(5_000);
      expect(harness.recheckCount).toBeGreaterThan(before);
      await expect(hook(follow)).resolves.toEqual({ action: "proceed" });
      expect(moves).toEqual([]);
    } finally {
      await stop();
      vi.useRealTimers();
    }
  });

  it("checks pressure for an eligible follow-up and admits it on a healthy destination", async () => {
    const { hook, harness, moves, stop } = await nativeSetup({
      configuration: overflowConfiguration({
        overflow: {
          ...explicit,
          origins: [{ ...grant, existingChats: "automatic" }],
        },
      }),
    });

    try {
      const follow = (placement: "movable" | "moved") =>
        makeMessageDispatchHookContext({
          thread: { id: "thr_1", status: "idle" },
          project: { id: "proj-a" },
          host: placement === "moved" ? air : laptop,
          input: { text: "Continue the review" },
          experimental_startPlacement: placement,
        });

      await expect(hook(follow("movable"))).resolves.toMatchObject({
        action: "wait",
      });
      await queueWaitingChat(harness, "thr_1", "Continue the review");
      await vi.waitFor(() => expect(moves).toHaveLength(1));
      await expect(hook(follow("moved"))).resolves.toEqual({
        action: "proceed",
      });
    } finally {
      await stop();
    }
  });

  const twoDestinations = {
    ...explicit,
    origins: [
      {
        ...grant,
        destinationHostIds: ["host-b", "host-c"],
        existingChats: "automatic",
      },
    ],
  };

  it.each(["expired", "held", "late"] as const)(
    "reconsiders a follow-up when its destination offer is %s and the coordinator reports the origin again",
    async (scenario) => {
      vi.useFakeTimers();
      const recorder = recordMoves();
      let release!: () => void;

      const response = new Promise<void>((resolve) => {
        release = resolve;
      });

      let busy = false;

      const { hook, harness, stop } = await nativeSetup({
        configuration: overflowConfiguration({
          globalLimit: 1,
          overflow: twoDestinations,
        }),
        moveStart: async (args) => {
          const result = recorder.moveStart(args);

          if (scenario === "late" && recorder.moves.length === 1)
            await response;

          return result;
        },
        hostsHealth: async () => ({
          hosts: [
            health("host-a", true),
            health("host-b", busy),
            health("host-c"),
          ],
        }),
      });

      try {
        const follow = (placement: "movable" | "moved") =>
          makeMessageDispatchHookContext({
            thread: { id: "thr_1", status: "idle" },
            project: { id: "proj-a" },
            host: placement === "moved" ? air : laptop,
            input: { text: "Continue the review" },
            experimental_startPlacement: placement,
          });

        await vi.advanceTimersByTimeAsync(0);
        await expect(hook(follow("movable"))).resolves.toMatchObject({
          action: "wait",
        });
        await queueWaitingChat(harness);
        await vi.advanceTimersByTimeAsync(0);
        expect(recorder.moves.map((move) => move.hostId)).toEqual(["host-b"]);
        busy = true;
        await vi.advanceTimersByTimeAsync(
          scenario === "expired" ? 31_000 : 3_000,
        );

        if (scenario === "held")
          await expect(hook(follow("moved"))).resolves.toMatchObject({
            action: "wait",
          });

        await queueWaitingChat(harness);
        await vi.advanceTimersByTimeAsync(0);
        expect(recorder.moves).toHaveLength(1);
        await expect(hook(follow("movable"))).resolves.toMatchObject({
          action: "wait",
        });
        release();
        await vi.advanceTimersByTimeAsync(5_000);
        expect(recorder.moves.map((move) => move.hostId)).toEqual([
          "host-b",
          "host-c",
        ]);
      } finally {
        release();
        await stop();
        vi.useRealTimers();
      }
    },
  );

  it.each(["refused", "full", "unknown", "changed"] as const)(
    "checks another trusted machine only on a definite destination refusal with spare capacity (%s)",
    async (scenario) => {
      vi.useFakeTimers();
      const recorder = recordMoves("refused");
      const fallback = recordMoves();
      const active: RunningThread[] = [];

      const { harness, stop } = await nativeSetup({
        configuration: overflowConfiguration({ overflow: twoDestinations }),
        running: active,
        moveStart(args) {
          if (args.hostId === "host-c") return fallback.moveStart(args);
          const refusal = recorder.moveStart(args);

          if (scenario === "unknown")
            throw new Error("Move result unavailable");

          if (scenario === "changed")
            return {
              kind: "refused",
              code: "machine_changed",
              message: "Already moved",
            };

          if (scenario === "full")
            active.push(
              running({ id: "first", hostId: "host-c" }),
              running({ id: "second", hostId: "host-c" }),
            );

          return refusal;
        },
      });

      try {
        await vi.advanceTimersByTimeAsync(0);
        await queueWaitingChat(harness);
        await vi.advanceTimersByTimeAsync(0);
        expect(recorder.moves.map((move) => move.hostId)).toEqual(["host-b"]);
        expect(fallback.moves.map((move) => move.hostId)).toEqual(
          scenario === "refused" ? ["host-c"] : [],
        );
      } finally {
        await stop();
        vi.useRealTimers();
      }
    },
  );

  it.each([null, 2])(
    "can overflow a full host share while enforcing the global share (limit %s)",
    async (globalLimit) => {
      vi.useFakeTimers();

      const { hook, harness, moves, stop } = await nativeSetup({
        configuration: overflowConfiguration({
          hostOverrides: [{ hostId: "host-a", limit: 2 }],
          globalLimit,
          overflow: explicit,
        }),
        running: [running()],
        hostsHealth: async () => ({
          hosts: [health("host-a"), health("host-b")],
        }),
      });

      try {
        harness.experimental_setTeamMembers(teamMembers("one", "two"));
        harness.experimental_setThreadOwner("thr_running", "one");
        harness.experimental_setThreadOwner("thr_1", "one");
        await vi.advanceTimersByTimeAsync(0);
        await expect(hook(pending("Refactor the app"))).resolves.toMatchObject({
          action: "wait",
          reason: "Waiting for your share of concurrent runs",
        });
        await queueWaitingChat(harness);
        await vi.advanceTimersByTimeAsync(0);
        expect(moves.map((move) => move.hostId)).toEqual(
          globalLimit === null ? ["host-b"] : [],
        );
      } finally {
        await stop();
        vi.useRealTimers();
      }
    },
  );

  it("recovers from a transient machine facts failure even if capacity-only discovery worked", async () => {
    vi.useFakeTimers();
    const recorder = recordMoves();

    const options: SetupOptions = {
      configuration: overflowConfiguration({ overflow: explicit }),
      hosts: [laptop, air],
      running: [running()],
      detectedFacts: null,
      startMachines: listing({ hostId: "host-b", name: "Air" }),
      moveStart: recorder.moveStart,
      hostsHealth: async () => ({
        hosts: [health("host-a"), health("host-b")],
      }),
    };

    const { harness } = await setup(options);
    const detector = harness.behavior.runService("capacity-detector");

    try {
      await vi.advanceTimersByTimeAsync(0);
      await queueWaitingChat(harness);
      await vi.advanceTimersByTimeAsync(0);
      expect(recorder.moves).toHaveLength(0);
      options.detectedFacts = MAC_FACTS;
      await vi.advanceTimersByTimeAsync(5_000);
      expect(recorder.moves.map((move) => move.hostId)).toEqual(["host-b"]);
    } finally {
      detector.controller.abort();
      await detector.done;
      vi.useRealTimers();
    }
  });

  function composerStart(threadId = "thr_1") {
    return {
      threadId,
      projectId: "proj-a",
      hostId: "host-a",
      text: "Refactor the app",
      checkoutPath: null,
      isCurrent: () => true,
    };
  }

  it.each(["degraded", "unreachable", "stale", "missing"] as const)(
    "keeps legacy overflow off a connected machine with %s health",
    async (problem) => {
      const { hook, moves, stop } = await nativeSetup({
        configuration: overflowConfiguration(),
        running: [running()],
        startMachines: listing({ hostId: air.id, name: air.name }),
        hostsHealth: async () => ({
          hosts:
            problem === "missing"
              ? [health(laptop.id)]
              : [
                  health(laptop.id),
                  {
                    ...health(air.id, false, problem === "stale" ? 15_000 : 0),
                    status: problem === "stale" ? "healthy" : problem,
                  },
                ],
        }),
      });

      try {
        await hook.experimental_placeStart!(composerStart());
        expect(moves).toEqual([]);
      } finally {
        await stop();
      }
    },
  );

  it("waits for a pending health refresh before choosing a destination", async () => {
    vi.useFakeTimers();
    let checking = false;
    let release!: () => void;

    const response = new Promise<void>((resolve) => {
      release = resolve;
    });

    const { hook, moves, stop } = await nativeSetup({
      running: [running()],
      hostsHealth: async () => {
        if (checking) await response;

        return {
          hosts: [
            health(laptop.id),
            { ...health(air.id), status: checking ? "unreachable" : "healthy" },
          ],
        };
      },
    });

    try {
      await vi.advanceTimersByTimeAsync(2_000);
      checking = true;
      const placing = hook.experimental_placeStart!(composerStart());
      await vi.advanceTimersByTimeAsync(0);
      release();
      await placing;
      expect(moves).toEqual([]);
    } finally {
      release();
      await stop();
      vi.useRealTimers();
    }
  });

  it.each(["reserved", "admitted"])(
    "frees the %s destination and waits on the original machine after a pinned return",
    async (stage) => {
      vi.useFakeTimers();
      const active = [running()];

      const { hook, harness, moves, stop } = await nativeSetup({
        configuration: overflowConfiguration({
          overflow: explicit,
          hostOverrides: [laptop, air].map(({ id }) => ({
            hostId: id,
            limit: 1,
          })),
        }),
        running: active,
        hostsHealth: async () => ({
          hosts: [health(laptop.id), health(air.id)],
        }),
      });

      try {
        await vi.advanceTimersByTimeAsync(0);
        const start = composerStart();
        await hook.experimental_placeStart!(start);
        expect(moves.map((move) => move.hostId)).toEqual([air.id]);

        if (stage === "admitted")
          await expect(
            hook(pending(start.text, start.threadId, "moved")),
          ).resolves.toEqual({
            action: "proceed",
          });

        const pinned = pending(start.text, start.threadId, "pinned");
        await expect(hook(pinned)).resolves.toEqual({
          action: "wait",
          reason: "1 slot in use on Laptop · Limit 1",
        });
        await expect(
          hook(dispatchContext({ hostId: air.id, thread: { id: "another" } })),
        ).resolves.toEqual({ action: "proceed" });
        await harness.behavior.emitThreadEvent("message.cancelled", {
          entry: makeQueueEntry({ threadId: "another" }),
        });
        await queueWaitingChat(harness);
        await vi.advanceTimersByTimeAsync(5_000);
        expect(moves).toHaveLength(1);
        active.length = 0;
        await expect(hook(pinned)).resolves.toEqual({ action: "proceed" });
      } finally {
        await stop();
        vi.useRealTimers();
      }
    },
  );

  it.each(["free", "full", "busy", "legacy", "global"])(
    "checks a %s origin before any hold or reservation",
    async (scenario) => {
      const global = scenario === "global";
      const move = scenario !== "free" && !global;

      const { hook, harness, moves, stop } = await nativeSetup({
        configuration: overflowConfiguration({
          ...(scenario === "legacy" ? {} : { overflow: explicit }),
          globalLimit: global ? 1 : null,
        }),
        running: scenario === "free" || scenario === "busy" ? [] : [running()],
        startMachines: listing({ hostId: "host-b", name: "Air" }),
        hostsHealth: async () => ({
          hosts: [health("host-a", scenario === "busy"), health("host-b")],
        }),
      });

      try {
        const start = composerStart();
        await hook.experimental_placeStart!(start);
        expect(moves.map((move) => move.hostId)).toEqual(
          move ? ["host-b"] : [],
        );
        expect(
          harness.inspection.sdk.callsTo(
            "threads.experimental_listStartMachines",
          ),
        ).toHaveLength(move ? 1 : 0);
        await expect(
          hook(pending(start.text, start.threadId, move ? "moved" : "movable")),
        ).resolves.toMatchObject({ action: global ? "wait" : "proceed" });
      } finally {
        await stop();
      }
    },
  );

  it("reserves the last destination slot across simultaneous composer starts", async () => {
    const { hook, moves, stop } = await nativeSetup({
      configuration: overflowConfiguration({
        overflow: explicit,
        hostOverrides: [{ hostId: "host-b", limit: 1 }],
      }),
    });

    try {
      await Promise.all(
        ["first", "second"].map((id) =>
          hook.experimental_placeStart!(composerStart(id)),
        ),
      );
      expect(moves).toHaveLength(1);
      expect(moves[0]?.hostId).toBe("host-b");
    } finally {
      await stop();
    }
  });

  it("drops a destination probe after the coordinator stops waiting", async () => {
    const controller = new AbortController();

    const { hook, moves, stop } = await nativeSetup({
      startMachines: () => {
        controller.abort();

        return listing({ hostId: "host-b", name: "Air" })();
      },
    });

    try {
      await hook.experimental_placeStart!({
        ...composerStart(),
        isCurrent: () => !controller.signal.aborted,
      });
      expect(controller.signal.aborted).toBe(true);
      expect(moves).toHaveLength(0);
    } finally {
      await stop();
    }
  });

  it("holds a busy origin with free slots and moves only once to the approved receiver", async () => {
    const { hook, harness, moves, stop } = await nativeSetup();

    try {
      const text = "Refactor the iOS app";
      await expect(hook(pending(text))).resolves.toMatchObject({
        action: "wait",
        reason: expect.stringContaining("CPU"),
      });
      await queueWaitingChat(harness, "thr_1", text);
      await vi.waitFor(() => expect(moves).toHaveLength(1));
      expect(moves[0]).toMatchObject({
        hostId: "host-b",
        note: expect.stringContaining("CPU"),
      });
      await queueWaitingChat(harness);
      await expect(hook(pending(text, "thr_1", "moved"))).resolves.toEqual({
        action: "proceed",
      });
      expect(moves).toHaveLength(1);
      expect(harness.inspection.sdk.callsTo("hosts.pathsExist")).toHaveLength(
        0,
      );
    } finally {
      await stop();
    }
  });

  it("holds explicit Windows execution even when the origin has room and no load", async () => {
    const { hook, harness, moves, stop } = await nativeSetup({
      detectedByHost: {
        "host-b": { ...MAC_FACTS, os: "windows", arch: "x64" },
      },
      hostsHealth: async () => ({
        hosts: [health("host-a"), health("host-b")],
      }),
    });

    try {
      const text = "Run these tests on Windows";
      await expect(hook(pending(text))).resolves.toMatchObject({
        action: "wait",
        reason: expect.stringContaining("windows"),
      });
      await queueWaitingChat(harness, "thr_1", text);
      await vi.waitFor(() => expect(moves[0]?.hostId).toBe("host-b"));
      await expect(hook(pending(text, "thr_1", "moved"))).resolves.toEqual({
        action: "proceed",
      });
      await expect(
        hook(pending("Refactor the iOS app", "local")),
      ).resolves.toEqual({ action: "proceed" });
    } finally {
      await stop();
    }
  });

  it("scopes checkout slots to the chosen machine during overflow", async () => {
    const { hook, stop } = await nativeSetup({
      configuration: overflowConfiguration({
        overflow: explicit,
        hostOverrides: [],
      }),
      hostsHealth: async () => ({
        hosts: [health("host-a"), health("host-b")],
      }),
    });

    const check = (id: string, placement: "movable" | "pinned" | "moved") =>
      hook(
        makeMessageDispatchHookContext({
          ...pending("Refactor the app", id, placement),
          environment: {
            environmentProviderId: "project-checkout",
            hostId: placement === "moved" ? air.id : laptop.id,
            path: "/repo",
            isWorktree: false,
          },
        }),
      );

    try {
      await expect(check("one", "pinned")).resolves.toMatchObject({
        action: "proceed",
      });
      await expect(check("two", "pinned")).resolves.toMatchObject({
        action: "proceed",
      });
      await expect(check("three", "pinned")).resolves.toMatchObject({
        action: "wait",
        reason: "2 slots in use on this checkout · Limit 2",
      });
      await expect(check("four", "movable")).resolves.toMatchObject({
        action: "wait",
        reason: "Waiting for an eligible machine",
      });
      await expect(check("four", "moved")).resolves.toMatchObject({
        action: "proceed",
      });
    } finally {
      await stop();
    }
  });

  it.each([
    { limit: "host", placements: ["movable", "movable"] },
    { limit: "host", placements: ["movable", "pinned"] },
    { limit: "host", placements: ["moved", "moved"] },
    { limit: "global", placements: ["movable", "moved"] },
    { limit: "global", placements: ["moved", "pinned"] },
  ] as const)(
    "admits one start at the last $limit slot for $placements",
    async ({ limit, placements }) => {
      vi.useFakeTimers();

      const { hook, stop } = await nativeSetup({
        configuration: overflowConfiguration({
          overflow: explicit,
          globalLimit: limit === "global" ? 1 : null,
          hostOverrides: [
            { hostId: "host-a", limit: 1 },
            { hostId: "host-b", limit: 1 },
          ],
        }),
        hostsHealth: async () => ({
          hosts: [health("host-a"), health("host-b")],
        }),
      });

      try {
        await vi.advanceTimersByTimeAsync(0);

        const starts = placements.map((placement, i) =>
          pending("Refactor the app", "start-" + i, placement),
        );

        const results = await Promise.all(starts.map((start) => hook(start)));
        expect(results.map((result) => result.action).sort()).toEqual([
          "proceed",
          "wait",
        ]);

        const winner = results.findIndex(
          (result) => result.action === "proceed",
        );

        await expect(hook(starts[winner]!)).resolves.toEqual({
          action: "proceed",
        });
        await expect(hook(starts[1 - winner]!)).resolves.toMatchObject({
          action: "wait",
        });
      } finally {
        await stop();
        vi.useRealTimers();
      }
    },
  );

  it("only moves the automatic chat when a destination frees up before the pinned machine", async () => {
    vi.useFakeTimers();

    const active = [
      running({ id: "local" }),
      running({ id: "remote", hostId: "host-b" }),
    ];

    const { hook, harness, moves, stop } = await nativeSetup({
      configuration: overflowConfiguration({
        overflow: explicit,
        hostOverrides: [
          { hostId: "host-a", limit: 1 },
          { hostId: "host-b", limit: 1 },
        ],
      }),
      running: active,
      hostsHealth: async () => ({
        hosts: [health("host-a"), health("host-b")],
      }),
    });

    try {
      const pinned = pending("Keep this local", "pinned-chat", "pinned");
      const auto = pending("Refactor the app", "auto-chat");
      await expect(hook(pinned)).resolves.toEqual({
        action: "wait",
        reason: "1 slot in use on Laptop · Limit 1",
      });
      await expect(hook(auto)).resolves.toEqual({
        action: "wait",
        reason: "Waiting for an eligible machine",
      });
      await queueWaitingChat(harness, pinned.thread.id, pinned.input.text);
      await queueWaitingChat(harness, auto.thread.id, auto.input.text);
      await vi.advanceTimersByTimeAsync(0);
      expect(moves).toHaveLength(0);

      async function freeNext() {
        const entry = active.pop()!;
        await harness.behavior.emitThreadEvent("thread.idle", {
          thread: makeThreadResponse({ id: entry.id, status: "idle" }),
          lastAssistantText: null,
        });
        await vi.advanceTimersByTimeAsync(0);
      }

      await freeNext();
      expect(moves).toMatchObject([
        { threadId: auto.thread.id, hostId: "host-b" },
      ]);
      await expect(hook(pinned)).resolves.toMatchObject({ action: "wait" });
      await freeNext();
      await expect(hook(pinned)).resolves.toEqual({ action: "proceed" });
      expect(moves).toHaveLength(1);
    } finally {
      await stop();
      vi.useRealTimers();
    }
  });

  it("reports movable capacity across destinations, but names a pinned machine", async () => {
    const { hook, stop } = await nativeSetup({
      running: [running()],
      hostsHealth: async () => ({
        hosts: [health("host-a"), health("host-b")],
      }),
    });

    try {
      await expect(hook(pending("Refactor the app"))).resolves.toMatchObject({
        action: "wait",
        reason: "Waiting for an eligible machine",
      });
      await expect(
        hook(pending("Refactor the app", "pin", "pinned")),
      ).resolves.toMatchObject({
        action: "wait",
        reason: "1 slot in use on Laptop · Limit 1",
      });
    } finally {
      await stop();
    }
  });

  it("honors pins and explicit local hardware requests under load", async () => {
    const { hook, harness, moves, stop } = await nativeSetup({
      running: [running()],
    });

    try {
      await expect(
        hook(pending("Run on Windows", "pin", "pinned")),
      ).resolves.toMatchObject({
        action: "wait",
        reason: "1 slot in use on Laptop · Limit 1",
      });
      await queueWaitingChat(harness, "pin");
      await expect(
        hook(pending("Install on my iPhone", "phone")),
      ).resolves.toMatchObject({ action: "wait" });
      await queueWaitingChat(harness, "phone", "Install on my iPhone");
      expect(
        harness.inspection.sdk.callsTo(
          "threads.experimental_listStartMachines",
        ),
      ).toHaveLength(0);
      expect(moves).toHaveLength(0);
    } finally {
      await stop();
    }
  });

  it.each([
    "stale",
    "missing worker",
    "offline",
    "away",
    "disabled",
    "degraded",
    "unconfirmed capabilities",
    "missing CPU",
    "missing memory",
  ] as const)("rejects a receiver with %s evidence", async (problem) => {
    const target = health("host-b", false, problem === "stale" ? 15_000 : 0);

    const { hook, harness, moves, stop } = await nativeSetup({
      detectedFacts: problem === "unconfirmed capabilities" ? null : MAC_FACTS,
      hosts: [
        laptop,
        {
          ...air,
          status: problem === "offline" ? "disconnected" : "connected",
          availability: problem === "away" ? "away" : "available",
          executionEnabled: problem !== "disabled",
        },
      ],
      hostsHealth: async () => ({
        hosts: [
          health("host-a", true),
          {
            ...target,
            status: problem === "degraded" ? "degraded" : "healthy",
            lastWorkerAt: problem === "missing worker" ? null : Date.now(),
            samples: target.samples.map((sample) => ({
              ...sample,
              cpuPercent: problem === "missing CPU" ? null : 25,
              ...(problem === "missing memory"
                ? {
                    memoryUsedBytes: null,
                    memoryTotalBytes: null,
                    memoryPressurePercent: null,
                  }
                : {}),
            })),
          },
        ],
      }),
    });

    try {
      await expect(hook(pending("Refactor source"))).resolves.toMatchObject({
        action: "wait",
      });
      await queueWaitingChat(harness);
      await vi.waitFor(() =>
        expect(
          harness.logEntries.some((entry) =>
            entry.message.startsWith("No machine"),
          ),
        ).toBe(true),
      );
      expect(moves).toHaveLength(0);
    } finally {
      await stop();
    }
  });

  it("reserves the last free slot across simultaneous moves and local dispatch", async () => {
    let release!: () => void;

    const acquired = new Promise<void>((resolve) => {
      release = resolve;
    });

    const recorder = recordMoves();

    const { harness, hook, stop } = await nativeSetup({
      configuration: overflowConfiguration({
        overflow: explicit,
        hostOverrides: [{ hostId: "host-b", limit: 1 }],
      }),
      moveStart: async (args) => {
        const result = recorder.moveStart(args);
        await acquired;

        return result;
      },
    });

    try {
      await Promise.all([
        queueWaitingChat(harness, "left"),
        queueWaitingChat(harness, "right"),
      ]);
      await vi.waitFor(() => expect(recorder.moves).toHaveLength(1));
      await expect(
        hook(dispatchContext({ hostId: "host-b", thread: { id: "third" } })),
      ).resolves.toMatchObject({ action: "wait" });
      expect(recorder.moves).toHaveLength(1);
    } finally {
      release();
      await stop();
    }
  });

  it.each(["cancel", "disable", "revoke"] as const)(
    "rechecks before committing an in-flight selection after %s",
    async (action) => {
      let complete!: (result: StartMachines) => void;

      const probe = new Promise<StartMachines>((resolve) => {
        complete = resolve;
      });

      const { harness, moves, stop } = await nativeSetup({
        startMachines: () => probe,
      });

      try {
        await queueWaitingChat(harness);
        expect(
          harness.inspection.sdk.callsTo(
            "threads.experimental_listStartMachines",
          ),
        ).toHaveLength(1);

        if (action === "cancel")
          await harness.behavior.emitThreadEvent("message.cancelled", {
            entry: makeQueueEntry({ threadId: "thr_1" }),
          });
        else
          await harness.behavior.callRpc(
            "setConfiguration",
            overflowConfiguration({
              overflow: {
                ...explicit,
                enabled: action !== "disable",
                origins: action === "revoke" ? [] : [grant],
              },
            }),
          );
        complete(listing({ hostId: "host-b", name: "Air" })());
        await settle();
        expect(moves).toHaveLength(0);
      } finally {
        await stop();
      }
    },
  );

  it("resumes a restored queue within one health cycle without another message.queued", async () => {
    vi.useFakeTimers();
    let recovered = false;

    const { hook, harness, moves, stop } = await nativeSetup({
      hostsHealth: async () => ({
        hosts: [health("host-a", true), health("host-b", !recovered)],
      }),
    });

    try {
      const context = pending("Refactor the app");
      context.queuedMessages = [
        makeQueueEntry({ threadId: context.thread.id }),
      ];
      await expect(hook(context)).resolves.toMatchObject({ action: "wait" });
      await vi.advanceTimersByTimeAsync(10_000);
      expect(moves).toHaveLength(0);
      const count = harness.recheckCount;
      recovered = true;
      await vi.advanceTimersByTimeAsync(10_000);
      expect(moves).toHaveLength(1);
      expect(harness.recheckCount).toBeGreaterThan(count);
    } finally {
      await stop();
      vi.useRealTimers();
    }
  });

  it("does not falsely mark healthy receivers stale between poll intervals", async () => {
    vi.useFakeTimers();

    const { hook, harness, moves, stop } = await nativeSetup({
      hostsHealth: async () => ({
        hosts: [health("host-a", true), health("host-b", false, 8_000)],
      }),
    });

    try {
      await vi.advanceTimersByTimeAsync(0);
      await expect(
        harness.behavior.callRpc("getConfiguration", null),
      ).resolves.toMatchObject({
        hosts: expect.arrayContaining([
          expect.objectContaining({
            id: "host-b",
            overflowUnavailableReason: null,
          }),
        ]),
      });

      await vi.advanceTimersByTimeAsync(4_500);
      await expect(
        harness.behavior.callRpc("getConfiguration", null),
      ).resolves.toMatchObject({
        hosts: expect.arrayContaining([
          expect.objectContaining({
            id: "host-b",
            overflowUnavailableReason: null,
          }),
        ]),
      });

      await vi.advanceTimersByTimeAsync(4_500);
      await expect(
        harness.behavior.callRpc("getConfiguration", null),
      ).resolves.toMatchObject({
        hosts: expect.arrayContaining([
          expect.objectContaining({
            id: "host-b",
            overflowUnavailableReason: null,
          }),
        ]),
      });

      const text = "Refactor the app";
      await expect(hook(pending(text))).resolves.toMatchObject({
        action: "wait",
      });
      await queueWaitingChat(harness, "thr_1", text);
      await vi.advanceTimersByTimeAsync(0);
      expect(moves).toHaveLength(1);
      expect(moves[0]?.hostId).toBe("host-b");
    } finally {
      await stop();
      vi.useRealTimers();
    }
  });

  it("coalesces concurrent health refreshes within TTL and still rejects genuinely stale receivers", async () => {
    vi.useFakeTimers();
    let sampleAge = 0;
    let healthCalls = 0;

    const { harness, stop } = await nativeSetup({
      hostsHealth: async () => {
        healthCalls += 1;

        return {
          hosts: [health("host-a", true), health("host-b", false, sampleAge)],
        };
      },
    });

    try {
      await vi.waitFor(() => expect(healthCalls).toBe(1));
      await vi.advanceTimersByTimeAsync(2_000);

      const before = healthCalls;
      await Promise.all([
        harness.behavior.callRpc("getConfiguration", null),
        harness.behavior.callRpc("getConfiguration", null),
      ]);
      expect(healthCalls).toBe(before + 1);

      await vi.advanceTimersByTimeAsync(1_000);
      await harness.behavior.callRpc("getConfiguration", null);
      expect(healthCalls).toBe(before + 1);

      sampleAge = 15_000;
      await vi.advanceTimersByTimeAsync(1_000);
      await expect(
        harness.behavior.callRpc("getConfiguration", null),
      ).resolves.toMatchObject({
        hosts: expect.arrayContaining([
          expect.objectContaining({
            id: "host-b",
            overflowUnavailableReason: "Waiting for recent machine health",
          }),
        ]),
      });
      expect(healthCalls).toBe(before + 2);
    } finally {
      await stop();
      vi.useRealTimers();
    }
  });

  async function legacySetup(options: SetupOptions) {
    const fake = await nativeSetup({
      detectedByHost: Object.fromEntries(
        (options.facts ?? []).map(({ hostId, facts }) => [hostId, facts]),
      ),
      hostsHealth: async () => ({
        hosts: [health(laptop.id), health(air.id), health(studio.id)],
      }),
      ...options,
    });

    onTestFinished(fake.stop);

    return fake;
  }

  it("moves a waiting chat from a full machine to the free machine with the most slots", async () => {
    const recorder = recordMoves();

    const { harness } = await legacySetup({
      configuration: overflowConfiguration(),
      capacities,
      facts: macFacts,
      hosts: [laptop, air, studio],
      running: [running({ hostId: "host-a" })],
      startMachines: listing(
        { hostId: "host-b", name: "Air" },
        { hostId: "host-c", name: "Studio" },
      ),
      moveStart: recorder.moveStart,
    });

    await queueWaitingChat(harness);

    await vi.waitFor(() => expect(recorder.moves).toHaveLength(1));
    expect(recorder.moves[0]).toEqual({
      threadId: "thr_1",
      hostId: "host-b",
      expectedHostId: "host-a",
      note: "Started on Air because Laptop was full.",
    });
  });

  it.each([
    {
      name: "overflow is off",
      configuration: overflowConfiguration({
        overflow: { enabled: false, hosts: [], projectNeeds: [] },
      }),
      running: [running({ hostId: "host-a" })],
    },
    {
      name: "its own machine still has room",
      configuration: overflowConfiguration({ hostOverrides: [] }),
      running: [running({ hostId: "host-a" })],
    },
    {
      name: "the overall limit holds every machine",
      configuration: overflowConfiguration({ globalLimit: 1 }),
      running: [running({ hostId: "host-a" })],
    },
  ])("leaves a waiting chat alone when $name", async (scenario) => {
    const recorder = recordMoves();

    const { harness } = await legacySetup({
      configuration: scenario.configuration,
      capacities,
      facts: macFacts,
      hosts: [laptop, air, studio],
      running: scenario.running,
      startMachines: listing({ hostId: "host-b", name: "Air" }),
      moveStart: recorder.moveStart,
    });

    await queueWaitingChat(harness);
    await settle();

    expect(recorder.moves).toEqual([]);
  });

  it("keeps a chat on its machine's operating system unless the project declares needs", async () => {
    const windowsAir = [
      factsFor("host-a"),
      factsFor("host-b", { ...MAC_FACTS, os: "windows", arch: "x64" }),
    ];

    const sameOs = recordMoves();

    const first = await legacySetup({
      configuration: overflowConfiguration(),
      capacities,
      facts: windowsAir,
      hosts: [laptop, air],
      running: [running({ hostId: "host-a" })],
      startMachines: listing({ hostId: "host-b", name: "Air" }),
      moveStart: sameOs.moveStart,
    });

    await queueWaitingChat(first.harness);
    await settle();
    expect(sameOs.moves).toEqual([]);

    const anyOs = recordMoves();

    const second = await legacySetup({
      configuration: overflowConfiguration({
        overflow: {
          enabled: true,
          hosts: [],
          projectNeeds: [{ projectId: "proj-a", needs: [] }],
        },
      }),
      capacities,
      facts: windowsAir,
      hosts: [laptop, air],
      running: [running({ hostId: "host-a" })],
      startMachines: listing({ hostId: "host-b", name: "Air" }),
      moveStart: anyOs.moveStart,
    });

    await queueWaitingChat(second.harness);
    await vi.waitFor(() => expect(anyOs.moves).toHaveLength(1));
  });

  it("skips machines that do not take overflow or lack a declared need", async () => {
    const recorder = recordMoves();

    const { harness } = await legacySetup({
      configuration: overflowConfiguration({
        overflow: {
          enabled: true,
          hosts: [{ hostId: "host-b", takesOverflow: false, tags: [] }],
          projectNeeds: [
            {
              projectId: "proj-a",
              needs: [{ kind: "tool", tool: "xcode" }],
            },
          ],
        },
      }),
      capacities,
      facts: [
        factsFor("host-a"),
        factsFor("host-b", {
          ...MAC_FACTS,
          tools: { xcode: true, nvidiaGpu: null },
        }),
        factsFor("host-c", {
          ...MAC_FACTS,
          tools: { xcode: true, nvidiaGpu: null },
        }),
      ],
      hosts: [laptop, air, studio],
      running: [running({ hostId: "host-a" })],
      startMachines: listing(
        { hostId: "host-b", name: "Air" },
        { hostId: "host-c", name: "Studio" },
      ),
      moveStart: recorder.moveStart,
    });

    await queueWaitingChat(harness);

    await vi.waitFor(() => expect(recorder.moves).toHaveLength(1));
    expect(recorder.moves[0]?.hostId).toBe("host-c");
  });

  it("keeps a chat home when its first message clearly needs Xcode or a release", async () => {
    const recorder = recordMoves();

    const { harness } = await legacySetup({
      configuration: overflowConfiguration(),
      capacities,
      facts: macFacts,
      hosts: [laptop, air],
      running: [running({ hostId: "host-a" })],
      startMachines: listing({ hostId: "host-b", name: "Air" }),
      moveStart: recorder.moveStart,
    });

    for (let attempt = 0; attempt < 2; attempt += 1) {
      await harness.behavior.emitThreadEvent("message.queued", {
        entry: makeQueueEntry({
          threadId: "thr_1",
          content: [
            {
              type: "text",
              text: "Run the iOS tests in Xcode, then ship it",
              mentions: [],
            },
          ],
          waitingOn: {
            kind: "plugin",
            pluginId: PLUGIN_ID,
            reason: "1 slot in use on Laptop · Limit 1",
          },
        }),
      });
      await settle();
    }

    expect(recorder.moves).toEqual([]);
    expect(
      harness.logEntries.filter((entry) =>
        entry.message.startsWith("Keeping waiting thread thr_1"),
      ),
    ).toEqual([
      {
        level: "info",
        message:
          'Keeping waiting thread thr_1 on its machine: its first message mentions "iOS".',
      },
    ]);
  });

  it.each(["Fix the relationship view", "Tidy the shipment table"])(
    "still moves a chat whose message only contains a held word inside another word: %s",
    async (text) => {
      const recorder = recordMoves();

      const { harness } = await legacySetup({
        configuration: overflowConfiguration(),
        capacities,
        facts: macFacts,
        hosts: [laptop, air],
        running: [running({ hostId: "host-a" })],
        startMachines: listing({ hostId: "host-b", name: "Air" }),
        moveStart: recorder.moveStart,
      });

      await harness.behavior.emitThreadEvent("message.queued", {
        entry: makeQueueEntry({
          threadId: "thr_1",
          content: [{ type: "text", text, mentions: [] }],
          waitingOn: {
            kind: "plugin",
            pluginId: PLUGIN_ID,
            reason: "1 slot in use on Laptop · Limit 1",
          },
        }),
      });

      await vi.waitFor(() => expect(recorder.moves).toHaveLength(1));
    },
  );

  it("says once why no machine can take a waiting chat", async () => {
    const recorder = recordMoves();

    const { harness } = await legacySetup({
      configuration: overflowConfiguration(),
      capacities,
      facts: macFacts,
      hosts: [laptop, air],
      running: [running({ hostId: "host-a" })],
      startMachines: () => ({
        originHostId: "host-a",
        machines: [
          {
            hostId: "host-b",
            name: "Air",
            eligible: false,
            environmentProviderId: null,
            reason: "This chat is pinned to its machine.",
          },
        ],
      }),
      moveStart: recorder.moveStart,
    });

    await queueWaitingChat(harness);
    await settle();
    await queueWaitingChat(harness);
    await settle();

    expect(recorder.moves).toEqual([]);
    expect(
      harness.logEntries.filter((entry) =>
        entry.message.startsWith("No machine can take waiting thread thr_1"),
      ),
    ).toEqual([
      {
        level: "info",
        message:
          "No machine can take waiting thread thr_1 yet. Air: This chat is pinned to its machine.",
      },
    ]);
  });

  it("waits out a cooldown after a refused move instead of retrying at once", async () => {
    const recorder = recordMoves("refused");

    const { harness } = await legacySetup({
      configuration: overflowConfiguration(),
      capacities,
      facts: macFacts,
      hosts: [laptop, air],
      running: [running({ hostId: "host-a" })],
      startMachines: listing({ hostId: "host-b", name: "Air" }),
      moveStart: recorder.moveStart,
    });

    await queueWaitingChat(harness);
    await vi.waitFor(() => expect(recorder.moves).toHaveLength(1));
    await queueWaitingChat(harness);
    await settle();

    expect(recorder.moves).toHaveLength(1);
  });

  it("detects machine facts and keeps capacity from an older host entry", async () => {
    const detected = await setup({
      hosts: [laptop],
      detectedFacts: { ...MAC_FACTS, tools: { xcode: true, nvidiaGpu: null } },
    });

    const service = detected.harness.behavior.runService("capacity-detector");

    await vi.waitFor(() =>
      expect(
        detected.harness.behavior.callRpc("getConfiguration"),
      ).resolves.toMatchObject({
        hosts: [
          {
            facts: {
              availableParallelism: 8,
              ...MAC_FACTS,
              tools: { xcode: true, nvidiaGpu: null },
            },
          },
        ],
      }),
    );
    service.controller.abort();
    await service.done;

    const older = await setup({ hosts: [laptop], detectedFacts: null });
    const olderService = older.harness.behavior.runService("capacity-detector");

    await vi.waitFor(() =>
      expect(
        older.harness.behavior.callRpc("getConfiguration"),
      ).resolves.toMatchObject({
        hosts: [{ availableParallelism: 8, facts: null }],
      }),
    );
    olderService.controller.abort();
    await olderService.done;
  });

  it.each(["host", "needs"])(
    "rejects oversized %s lists without changing the saved limits",
    async (command) => {
      const options = {
        hosts: [laptop],
        projects: [{ id: "proj-a", name: "App" }],
      };

      const { harness, api } = await setup({
        ...options,
        configuration: { globalLimit: 2, hostOverrides: [] },
      });

      const run = (length: number) => {
        const tags = Array.from({ length }, (_, i) => `tag-${i}`);

        return harness.behavior.runCli(
          command === "host"
            ? ["host", "host-a", "--tags", tags.join(",")]
            : ["needs", "proj-a", tags.map((tag) => `tag:${tag}`).join(",")],
        );
      };

      expect((await run(20)).exitCode).toBe(0);

      const saved =
        await api.storage.kv.get<Record<string, unknown>>("configuration");

      if (!saved) throw new Error("Expected persisted limits");
      const checks = harness.recheckCount;
      const signals = harness.realtimeSignals.length;
      expect((await run(21)).exitCode).not.toBe(0);
      expect(harness.recheckCount).toBe(checks);
      expect(harness.realtimeSignals).toHaveLength(signals);
      expect(await api.storage.kv.get("configuration")).toEqual(saved);
      const restarted = await setup({ ...options, configuration: saved });
      expect(
        await restarted.harness.behavior.callRpc("getConfiguration"),
      ).toMatchObject({ globalLimit: 2 });
    },
  );
  it("provides CLI parity for overflow, host overflow and project needs", async () => {
    const { harness } = await setup({
      hosts: [laptop],
      capacities: [{ hostId: "host-a", availableParallelism: 8 }],
      projects: [{ id: "proj-a", name: "App" }],
    });

    await expect(
      harness.behavior.runCli(["overflow", "on"]),
    ).resolves.toMatchObject({
      exitCode: 0,
      stdout: "On",
    });
    await expect(
      harness.behavior.runCli([
        "host",
        "host-a",
        "--overflow",
        "off",
        "--tags",
        "dia",
      ]),
    ).resolves.toMatchObject({
      exitCode: 0,
      stdout:
        "Laptop: auto, 8 (8 processors, connected; machine facts unknown; no overflow, tags dia)",
    });
    await expect(
      harness.behavior.runCli(["needs", "proj-a", "macos,xcode,tag:dia"]),
    ).resolves.toMatchObject({
      exitCode: 0,
      stdout: "App: macos, xcode, tag:dia",
    });
    await expect(
      harness.behavior.runCli(["needs", "proj-a", "any-os"]),
    ).resolves.toMatchObject({
      exitCode: 0,
      stdout: "App: any machine",
    });
    await expect(
      harness.behavior.runCli(["needs", "proj-a", "auto"]),
    ).resolves.toMatchObject({
      exitCode: 0,
      stdout: "App: automatic",
    });
    await expect(
      harness.behavior.runCli(["needs", "proj-a", "quantum"]),
    ).resolves.toMatchObject({ exitCode: 1 });
  });

  it("throttles warning/critical hosts and skips pressured overflow candidates", async () => {
    const recorder = recordMoves();
    const now = Date.now();

    const { harness, hook } = await setup({
      configuration: overflowConfiguration({
        hostOverrides: [
          { hostId: "host-a", limit: 4 },
          { hostId: "host-b", limit: 4 },
          { hostId: "host-c", limit: 4 },
        ],
      }),
      capacities,
      facts: macFacts,
      hosts: [laptop, air, studio],
      running: [],
      startMachines: listing(
        { hostId: "host-b", name: "Air" },
        { hostId: "host-c", name: "Studio" },
      ),
      moveStart: recorder.moveStart,
      hostsHealth: async () => ({
        hosts: [
          {
            ...health("host-a"),
            samples: [
              {
                at: now,
                cpuPercent: 25,
                memoryUsedBytes: 90,
                memoryTotalBytes: 100,
                memoryPressurePercent: 90,
                memoryPressureLevel: "critical",
              },
            ],
          },
          {
            ...health("host-b"),
            samples: [
              {
                at: now,
                cpuPercent: 25,
                memoryUsedBytes: 80,
                memoryTotalBytes: 100,
                memoryPressurePercent: 80,
                memoryPressureLevel: "warning",
              },
            ],
          },
          {
            ...health("host-c"),
            samples: [
              {
                at: now,
                cpuPercent: 25,
                memoryUsedBytes: 30,
                memoryTotalBytes: 100,
                memoryPressurePercent: 30,
                memoryPressureLevel: "normal",
              },
            ],
          },
        ],
      }),
    });

    const detector = harness.behavior.runService("capacity-detector");

    try {
      await vi.waitFor(async () => {
        const decision = await hook(dispatchContext({ hostId: "host-a" }));
        expect(decision).toEqual({
          action: "wait",
          reason: "High memory pressure on host-a · Retrying automatically",
        });
      });

      const view = await harness.behavior.callRpc("getConfiguration", null);

      const hostsById = new Map(
        (
          view as { hosts: Array<{ id: string; effectiveLimit: number }> }
        ).hosts.map((host) => [host.id, host.effectiveLimit]),
      );

      expect(hostsById.get("host-a")).toBe(0);
      expect(hostsById.get("host-b")).toBe(2);
      expect(hostsById.get("host-c")).toBe(4);

      await queueWaitingChat(harness);
      await vi.waitFor(() => expect(recorder.moves).toHaveLength(1));
      expect(recorder.moves[0]?.hostId).toBe("host-c");
    } finally {
      detector.controller.abort();
      await detector.done;
    }
  });

  it("allows cross-OS overflow only when OS-locking markers are verified absent", async () => {
    const allowed = recordMoves();
    const blocked = recordMoves();

    const windowsAir = [
      factsFor("host-a"),
      factsFor("host-b", {
        os: "windows",
        arch: "x64",
        tools: { xcode: false, nvidiaGpu: null },
      }),
    ];

    const clean = await legacySetup({
      configuration: overflowConfiguration(),
      capacities,
      facts: windowsAir,
      hosts: [laptop, air],
      projects: [
        {
          id: "proj-a",
          name: "Web",
          sources: [{ type: "local_path", hostId: "host-a", path: "/repo" }],
        },
      ],
      running: [running({ hostId: "host-a" })],
      startMachines: listing({ hostId: "host-b", name: "Air" }),
      moveStart: allowed.moveStart,
      pathsExist: async ({ paths }) => ({
        existence: Object.fromEntries(paths.map((p) => [p, false])),
      }),
    });

    await queueWaitingChat(clean.harness);
    await vi.waitFor(() => expect(allowed.moves).toHaveLength(1));

    const apple = await legacySetup({
      configuration: overflowConfiguration(),
      capacities,
      facts: windowsAir,
      hosts: [laptop, air],
      projects: [
        {
          id: "proj-a",
          name: "iOS",
          sources: [
            { type: "local_path", hostId: "host-a", path: "/ios-repo" },
          ],
        },
      ],
      running: [running({ hostId: "host-a" })],
      startMachines: listing({ hostId: "host-b", name: "Air" }),
      moveStart: blocked.moveStart,
      pathsExist: async ({ paths }) => ({
        existence: Object.fromEntries(
          paths.map((p) => [p, p.endsWith("/Podfile")]),
        ),
      }),
    });

    await queueWaitingChat(apple.harness);
    await settle();
    expect(blocked.moves).toHaveLength(0);
  });
});
