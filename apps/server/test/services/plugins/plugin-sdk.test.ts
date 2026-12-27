import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createConnection,
  archiveThread,
  createThread,
  getThread,
  migrate,
  noopNotifier,
  patchThreadPluginMetadata,
  upsertHost,
  upsertTeamMember,
  type DbConnection,
} from "@omnyo/db";
import { PERSONAL_PROJECT_ID } from "@omnyo/domain";
import type { Logger } from "@omnyo/config/logger-runtime";
import { createAiServiceRegistry } from "../../../src/services/ai/ai-service-registry.js";
import {
  createPluginService,
  type PluginServiceDeps,
  type PluginService,
} from "../../../src/services/plugins/plugin-service.js";
import {
  PluginContextStaleError,
  runWithPluginSdkCaller,
  type PluginApi,
} from "../../../src/services/plugins/plugin-api.js";
import {
  seedHostSession,
  seedEnvironment,
  seedPrimaryHost,
  seedProjectWithSource,
  seedThreadRuntimeState,
} from "../../helpers/seed.js";
import {
  reportQueuedCommandSuccess,
  waitForQueuedCommand,
} from "../../helpers/commands.js";
import { PluginHostArtifactRegistry } from "../../../src/services/plugins/plugin-host-artifact-registry.js";
import { startTestServer, testLogger } from "../../helpers/test-app.js";
import { installDefaultEnvironmentProviders } from "../../helpers/environment-provider.js";
import {
  defineRpcContract,
  experimental_getHttpCallerSurface,
  experimental_getHttpCallerUser,
  type ExperimentalPluginRpcHandlerContext,
} from "@omnyo/plugin-sdk";
import {
  deriveLocalSessionCookieValue,
  deriveLocalCliAuthToken,
  LOCAL_AUTH_COOKIE_NAME,
  LOCAL_AUTH_TOKEN_HEADER,
} from "@omnyo/config/local-auth";
import { z } from "zod";
import { createNoopTelemetryService } from "../../../src/services/system/telemetry.js";
import { openSecretVault } from "../../../src/services/secret-storage/index.js";
import { LOCAL_OWNER_USER_ID } from "../../../src/request-context.js";
import { registerTunnelProof } from "@omnyo/tunnel-client";
import { PLUGIN_RPC_CALLER_HEADER } from "../../../src/services/plugins/plugin-rpc-caller.js";

const logger = testLogger as unknown as Logger;

async function writePlugin(
  dir: string,
  options: {
    name: string;
    serverSource: string;
    hostSource?: string;
    multiUser?: boolean;
  },
): Promise<string> {
  const rootDir = join(dir, options.name);
  await mkdir(rootDir, { recursive: true });
  await writeFile(
    join(rootDir, "package.json"),
    JSON.stringify({
      name: options.name,
      version: "0.1.0",
      omnyo: {
        name: "SDK fixture",
        description: "Plugin SDK fixture.",
        branding: { icon: "Zap" },
        server: "./server.ts",
        ...(options.multiUser ? { multiUser: true } : {}),
        ...(options.hostSource === undefined ? {} : { host: "./host.ts" }),
      },
    }),
  );
  await writeFile(join(rootDir, "server.ts"), options.serverSource);

  if (options.hostSource !== undefined) {
    await writeFile(join(rootDir, "host.ts"), options.hostSource);
  }

  return rootDir;
}

function requireApi(service: PluginService, pluginId: string): PluginApi {
  const api = service.getApi(pluginId);

  if (!api) throw new Error(`plugin ${pluginId} is not running`);

  return api;
}

const identityHostSource = `
  const schema = { "~standard": { validate(value) { return { value }; } } };
  export default {
    experimental_apiVersion: 1,
    contract: { ping: { input: schema, output: schema } },
    handlers: { ping: (input) => input },
  };
`;

function agentConfigurationContext(
  threadId: string,
): Parameters<PluginService["resolveAgentConfiguration"]>[0]["context"] {
  return {
    thread: {
      id: threadId,
      title: null,
      parentThreadId: null,
      sourceThreadId: null,
      experimental_visibility: "visible",
    },
    project: {
      id: "project-configure",
      kind: "standard",
      name: "Configure fixture",
      gitRemoteUrl: null,
    },
    environment: {
      id: "environment-configure",
      name: null,
      path: null,
      branchName: null,
      workspaceProvisionType: null,
    },
    host: { id: "host-configure", name: "Configure host" },
    provider: {
      id: "codex",
      model: "gpt-5",
      capabilities: { supportsNativeUserQuestion: false },
    },
    origin: { kind: null, pluginId: null },
  };
}

describe("plugin api.sdk bind gate", () => {
  let db: DbConnection;
  let workDir: string;
  let service: PluginService;
  let pluginHostArtifacts: PluginHostArtifactRegistry;
  const serviceInstances: PluginService[] = [];
  let appUrl: string | null;

  const sharedPorts = {
    declareSharedPorts: vi.fn(),
    validateSharedPortDeclaration: vi.fn(
      (_hostId: string, ports: readonly number[]) => [...ports],
    ),
    replaceDeclarationsForOwner: vi.fn(),
    clearDeclarationsForOwner: vi.fn(),
  };

  const ensureSharedPortTunnel = vi.fn().mockResolvedValue({
    label: "sawyer-air",
    baseDomain: "omnyo.link",
  });

  const callPluginHost = vi.fn(
    async (
      _args: Parameters<NonNullable<PluginServiceDeps["callPluginHost"]>>[0],
    ) => ({ pong: true }),
  );

  const disposePluginHost = vi.fn(async () => undefined);
  it("discovers only published methods from live implementations and removes them on disable", async () => {
    for (const id of ["usage-a", "usage-b"]) {
      const rootDir = await writePlugin(workDir, {
        name: `omnyo-plugin-${id}`,
        serverSource: `export default function plugin() {}`,
      });

      await service.installPath(rootDir);
      requireApi(service, id).rpc.register(
        defineRpcContract({
          "usage.v1.get": {
            input: z.null(),
            output: z.object({ percent: z.number() }),
            experimental_description: "Current usage",
          },
        }),
        { "usage.v1.get": () => ({ percent: 42 }) },
        {
          experimental_discoverable: true,
          experimental_description: "Usage source",
        },
      );
      requireApi(service, id).rpc.register(
        { internal: { input: z.null(), output: z.null() } },
        { internal: () => null },
      );
    }

    expect(
      service
        .discoverRpc({ method: "usage.v1.get" })
        .map((item) => item.pluginId),
    ).toEqual(["usage-a", "usage-b"]);
    expect(service.discoverRpc({ method: "internal" })).toEqual([]);
    expect(service.discoverRpc({ pluginId: "usage-a" })).toHaveLength(1);
    await service.setEnabled("usage-a", false);
    expect(service.discoverRpc({}).map((item) => item.pluginId)).toEqual([
      "usage-b",
    ]);
  });

  beforeEach(async () => {
    db = createConnection(":memory:");
    migrate(db);
    workDir = await mkdtemp(join(tmpdir(), "omnyo-plugin-sdk-test-"));
    sharedPorts.declareSharedPorts.mockClear();
    sharedPorts.validateSharedPortDeclaration.mockClear();
    sharedPorts.replaceDeclarationsForOwner.mockClear();
    sharedPorts.clearDeclarationsForOwner.mockClear();
    ensureSharedPortTunnel.mockClear();
    callPluginHost.mockClear();
    disposePluginHost.mockClear();
    appUrl = "https://omnyo.example.test";
    pluginHostArtifacts = new PluginHostArtifactRegistry();
    service = await createService(pluginHostArtifacts);
  });

  async function createService(
    artifacts: PluginHostArtifactRegistry,
    bundledPlugins: PluginServiceDeps["bundledPlugins"] = [],
  ): Promise<PluginService> {
    const instance = createPluginService({
      aiServices: createAiServiceRegistry(),
      telemetry: createNoopTelemetryService(),
      db,
      pluginHostArtifacts: artifacts,
      bundledPlugins,
      sharedPorts,
      ensureSharedPortTunnel,
      hub: {
        getDaemonSessionIdForHost: () => null,
        notifyPluginSignal: () => 0,
        notifySystem: () => {},
      },
      logger,
      dataDir: join(workDir, "data"),
      vault: await openSecretVault(join(workDir, "data")),
      appVersion: "0.9.0",
      getAppUrl: () => appUrl,
      loadTimeoutMs: 2000,
      callPluginHost,
      disposePluginHost,
    });

    serviceInstances.push(instance);

    return instance;
  }

  afterEach(async () => {
    vi.restoreAllMocks();

    for (const instance of serviceInstances.splice(0).reverse()) {
      await instance.stop();
    }

    await rm(workDir, { recursive: true, force: true });
  });

  it("preserves tool ownership and order while registrations change between configurations", async () => {
    for (const id of ["zulu", "alpha"]) {
      await service.installPath(
        await writePlugin(workDir, {
          name: `omnyo-plugin-${id}`,
          serverSource: "export default function plugin() {}",
        }),
      );
    }

    const register = (pluginId: string, name: string) =>
      requireApi(service, pluginId).agents.registerTool({
        name,
        description: name,
        parameters: { type: "object" },
        execute: () => name,
      });

    register("zulu", "shared");
    register("alpha", "shared");
    register("alpha", "search");
    register("alpha", "hidden");
    register("alpha", "read");

    const parameters = {
      type: "object",
      properties: { q: { type: "string" } },
    };

    let firstPass = true;

    requireApi(service, "alpha").agents.configure(() => {
      if (firstPass) {
        firstPass = false;
        register("zulu", "late");
      }

      return { tools: ["read", { name: "search", parameters }], skills: [] };
    });

    const resolve = () =>
      service.resolveAgentConfiguration({
        context: agentConfigurationContext("thread-tools"),
        skillIdsByPlugin: new Map(),
      });

    const first = await resolve();
    expect(first.tools).toMatchObject([
      { pluginId: "alpha", tool: { name: "search", inputSchema: parameters } },
      {
        pluginId: "alpha",
        tool: { name: "read", inputSchema: { type: "object" } },
      },
      { pluginId: "zulu", tool: { name: "shared" } },
    ]);
    expect(service.findAgentTool("search")?.record.inputSchema).toEqual({
      type: "object",
    });
    expect(service.findAgentTool("shared")?.pluginId).toBe("zulu");
    expect(service.findAgentTool("late")?.pluginId).toBe("zulu");
    expect(service.listAgentTools().map(({ tool }) => tool.name)).toEqual([
      "search",
      "hidden",
      "read",
      "shared",
      "late",
    ]);

    expect((await resolve()).tools.map(({ tool }) => tool.name)).toEqual([
      "search",
      "read",
      "shared",
      "late",
    ]);

    await service.setEnabled("zulu", false);
    expect(service.findAgentTool("shared")).toBeUndefined();
    expect((await resolve()).tools).toEqual(first.tools.slice(0, 2));
  });

  it("throws a descriptive error before bindSdk and resolves after", async () => {
    const rootDir = await writePlugin(workDir, {
      name: "omnyo-plugin-gate",
      serverSource: `export default function plugin() {}`,
    });

    await service.installPath(rootDir);
    const api = requireApi(service, "gate");

    expect(() => api.sdk).toThrow(
      /api\.sdk is not available until the server is listening/,
    );

    service.bindSdk({ baseUrl: "http://127.0.0.1:9" });
    expect(typeof api.sdk.threads.fork).toBe("function");
    expect(typeof api.sdk.threads.spawn).toBe("function");
  });

  it("allows the bundled Chat Importer to filter a verified reader's host", async () => {
    const pluginId = "omnyo--chat-importer";

    const rootDir = await writePlugin(workDir, {
      name: "omnyo-plugin-" + pluginId,
      serverSource: "export default function plugin() {}",
    });

    const current = await createService(new PluginHostArtifactRegistry(), [
      {
        name: "chat-importer",
        pluginId,
        rootDir,
        autoInstall: false,
        defaultEnabled: true,
      },
    ]);

    upsertHost(db, noopNotifier, { id: "owner-host", name: "Owner host" });
    await current.installOfficialPlugin("chat-importer");
    const api = requireApi(current, pluginId);
    expect(() => api.experimental_nativeExclusions!("owner-host")).toThrow();

    runWithPluginSdkCaller(
      {
        user: { userId: LOCAL_OWNER_USER_ID, role: "owner" },
        surface: "app",
        membershipGeneration: null,
      },
      () => {
        expect(api.experimental_nativeExclusions!("owner-host")).toEqual([]);
        expect(() => api.experimental_nativeExclusions!("other-host")).toThrow(
          /owner/,
        );
      },
    );
  });

  it("keeps a path replacement named Automations out of protected runs", async () => {
    const rootDir = await writePlugin(workDir, {
      name: "omnyo-plugin-automations",
      serverSource: "export default function plugin() {}",
    });

    await expect(service.installPath(rootDir)).rejects.toThrow(/reserved/);
    expect(service.getApi("automations")).toBeUndefined();

    const current = await createService(new PluginHostArtifactRegistry(), [
      {
        name: "automations",
        pluginId: "automations",
        rootDir,
        autoInstall: true,
        defaultEnabled: true,
      },
    ]);

    await current.start();
    const api = requireApi(current, "automations");

    const owner = {
      user: { userId: LOCAL_OWNER_USER_ID, role: "owner" as const },
      surface: "app" as const,
      membershipGeneration: null,
    };

    runWithPluginSdkCaller(owner, () => {
      expect(api.experimental_botRuns!.list(null)).toEqual([]);
      expect(api.experimental_botSubmissions).toBeDefined();
    });
    await current.setEnabled("automations", false);
    await current.setEnabled("automations", true);
    runWithPluginSdkCaller(owner, () => {
      expect(() => api.experimental_botRuns!.list(null)).toThrow(
        PluginContextStaleError,
      );
      expect(
        requireApi(current, "automations").experimental_botRuns!.list(null),
      ).toEqual([]);
    });
  });

  async function scopedApi() {
    const rootDir = await writePlugin(workDir, {
      name: "omnyo-plugin-caller-scope",
      serverSource: `export default function plugin() {}`,
      multiUser: true,
    });

    await service.installPath(rootDir);
    service.bindSdk({ baseUrl: "http://127.0.0.1:9" });

    return requireApi(service, "caller-scope");
  }

  const memberCaller = { userId: "sdk-member", role: "member" } as const;

  function memberScope() {
    upsertTeamMember(db, {
      ...memberCaller,
      membershipGeneration: 7,
      displayName: "SDK member",
      handle: "sdk-member",
    });

    return {
      user: memberCaller,
      surface: "app" as const,
      membershipGeneration: 7,
    };
  }

  it("binds implicit and explicit SDK calls across concurrent async handlers without retaining credentials", async () => {
    const api = await scopedApi();
    const member = memberScope();
    const admin = { userId: "sdk-admin", role: "admin" } as const;
    upsertTeamMember(db, {
      ...admin,
      membershipGeneration: 3,
      displayName: "SDK admin",
      handle: "sdk-admin",
    });
    const headers: Headers[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_input, init) => {
      const requestHeaders = new Headers(init?.headers);
      headers.push(requestHeaders);
      expect(init?.redirect).toBe("manual");
      expect(requestHeaders.has("x-omnyo-local-auth")).toBe(false);
      expect(requestHeaders.has("x-omnyo-gate-caller-surface")).toBe(false);
      expect(
        service.resolveRpcCaller(
          requestHeaders.get(PLUGIN_RPC_CALLER_HEADER) ?? undefined,
        ).ok,
      ).toBe(true);

      return Response.json({ ok: true });
    });

    const unregister = registerTunnelProof(
      "http://127.0.0.1:9",
      "sdk-test-proof",
    );

    try {
      await Promise.all([
        runWithPluginSdkCaller(member, async () => {
          const scoped = api.sdk.forCaller(memberCaller);
          await Promise.resolve();
          await scoped.projects.list();
          await api.sdk.projects.list();
        }),
        runWithPluginSdkCaller(
          { user: admin, surface: "cli", membershipGeneration: 3 },
          async () => {
            await Promise.resolve();
            await api.sdk.forCaller(admin).projects.list();
          },
        ),
      ]);
      expect(
        headers
          .map((h) => [
            h.get("x-omnyo-gate-user-id"),
            h.get("x-omnyo-gate-user-role"),
          ])
          .sort(),
      ).toEqual([
        ["sdk-admin", "admin"],
        ["sdk-member", "member"],
        ["sdk-member", "member"],
      ]);

      for (const h of headers)
        expect(
          service.resolveRpcCaller(h.get(PLUGIN_RPC_CALLER_HEADER) ?? undefined)
            .ok,
        ).toBe(false);
    } finally {
      unregister();
    }
  });

  it("rejects forged callers, missing callers and retained handles outside their original invocation", async () => {
    const api = await scopedApi();
    const scope = memberScope();
    expect(() => api.sdk.forCaller(memberCaller)).toThrow(
      /active authenticated caller/,
    );

    const scoped = runWithPluginSdkCaller(scope, () => {
      expect(() =>
        api.sdk.forCaller({ userId: "local-owner", role: "owner" }),
      ).toThrow(/active authenticated caller/);

      return api.sdk.forCaller(memberCaller);
    });

    await expect(scoped.projects.list()).rejects.toThrow(/active invocation/);
    await runWithPluginSdkCaller(scope, async () => {
      await expect(scoped.projects.list()).rejects.toThrow(/active invocation/);
    });
    await runWithPluginSdkCaller(
      { user: null, surface: "plugin", membershipGeneration: null },
      async () => {
        await expect(api.sdk.projects.list()).rejects.toThrow(
          /authenticated caller/,
        );
      },
    );
  });

  it("rejects a membership generation changed before the first delegated request", async () => {
    const api = await scopedApi();
    const scope = memberScope();
    await runWithPluginSdkCaller(scope, async () => {
      const sdk = api.sdk;
      upsertTeamMember(db, {
        ...memberCaller,
        membershipGeneration: 8,
        displayName: "Rejoined",
        handle: "sdk-member",
      });
      await expect(sdk.projects.list()).rejects.toThrow(
        /membership is no longer active/,
      );
    });
  });

  it("invalidates a delegated credential if membership changes before server admission", async () => {
    const api = await scopedApi();
    const scope = memberScope();

    const unregister = registerTunnelProof(
      "http://127.0.0.1:9",
      "sdk-test-proof",
    );

    vi.spyOn(globalThis, "fetch").mockImplementation(async (_input, init) => {
      const token =
        new Headers(init?.headers).get(PLUGIN_RPC_CALLER_HEADER) ?? undefined;

      expect(service.resolveRpcCaller(token).ok).toBe(true);
      upsertTeamMember(db, {
        ...memberCaller,
        membershipGeneration: 8,
        displayName: "Rejoined",
        handle: "sdk-member",
      });
      expect(service.resolveRpcCaller(token).ok).toBe(false);

      return Response.json({ ok: true });
    });

    try {
      await runWithPluginSdkCaller(scope, () => api.sdk.projects.list());
    } finally {
      unregister();
    }
  });

  it("refuses direct host RPC outside the caller's host ownership", async () => {
    const api = await scopedApi();
    await runWithPluginSdkCaller(memberScope(), async () => {
      const client = api.hosts.experimental_client({
        contract: { ping: { input: z.null(), output: z.unknown() } },
      });

      await expect(
        client.call("ping", null, { hostId: "other-owner-host" }),
      ).rejects.toThrow(/authenticated host owner/);
      expect(callPluginHost).not.toHaveBeenCalled();
    });
  });

  it("allows unattended local-owner plugin RPC SDK and host calls while keeping non-owner and delegated callers restricted", async () => {
    upsertHost(db, noopNotifier, {
      id: "owner-host",
      name: "Owner host",
    });

    const rootDir = await writePlugin(workDir, {
      name: "omnyo-plugin-caller-scope",
      serverSource: `export default function plugin() {}`,
      hostSource: identityHostSource,
      multiUser: true,
    });

    await service.installPath(rootDir);
    service.bindSdk({
      baseUrl: "http://127.0.0.1:9",
      localAuthToken: "test-local-auth-token",
    });

    const api = requireApi(service, "caller-scope");

    const hostClient = api.hosts.experimental_client({
      contract: { ping: { input: z.null(), output: z.unknown() } },
    });

    const seenSdkHeaders: Headers[] = [];

    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (input, init) => {
        const target = new URL(
          input instanceof Request ? input.url : String(input),
        );

        const requestHeaders = new Headers(init?.headers);

        if (target.pathname === "/api/v1/projects") {
          seenSdkHeaders.push(requestHeaders);

          return Response.json({ projects: [] });
        }

        const token = requestHeaders.get(PLUGIN_RPC_CALLER_HEADER) ?? undefined;
        const resolution = service.resolveRpcCaller(token);

        if (!resolution.ok) throw new Error("Expected valid delegated caller");

        const targetRoute = service.getRpcHandler(
          "caller-scope",
          "checkDelegated",
        );

        if (targetRoute.outcome !== "found")
          throw new Error("Missing checkDelegated route");

        const rpcOutcome = await service.invokeRpcHandler(
          targetRoute.owner,
          "checkDelegated",
          targetRoute.value,
          null,
          resolution.caller,
          null,
          memberCaller,
          "plugin",
        );

        return Response.json(rpcOutcome);
      });

    api.rpc.register(
      {
        probe: { input: z.null(), output: z.unknown() },
        probeHost: { input: z.null(), output: z.unknown() },
        checkDelegated: { input: z.null(), output: z.unknown() },
      },
      {
        probe: async (_input, context) => {
          await api.sdk.projects.list();

          const hostPong = await hostClient.call("ping", null, {
            hostId: "owner-host",
          });

          let forCallerError: string | null = null;

          try {
            api.sdk.forCaller({
              userId: LOCAL_OWNER_USER_ID,
              role: "owner",
            });
          } catch (error) {
            forCallerError =
              error instanceof Error ? error.message : String(error);
          }

          return {
            callerUser: context.experimental_callerUser,
            callerSurface: context.callerSurface,
            hostPong,
            forCallerError,
          };
        },
        probeHost: () =>
          hostClient.call("ping", null, { hostId: "owner-host" }),
        checkDelegated: async (_input, context) => {
          let hostError: string | null = null;

          try {
            await hostClient.call("ping", null, { hostId: "owner-host" });
          } catch (error) {
            hostError = error instanceof Error ? error.message : String(error);
          }

          return {
            callerUser: context.experimental_callerUser,
            callerSurface: context.callerSurface,
            hostError,
          };
        },
      },
    );

    const route = service.getRpcHandler("caller-scope", "probe");

    if (route.outcome !== "found") throw new Error("Missing probe route");

    const ownerResult = await runWithPluginSdkCaller(memberScope(), () =>
      service.invokeRpcHandler(
        route.owner,
        "probe",
        route.value,
        null,
        { kind: "plugin", pluginId: "state-machines" },
        null,
        { userId: LOCAL_OWNER_USER_ID, role: "owner" },
        "plugin",
      ),
    );

    expect(ownerResult).toEqual({
      ok: true,
      result: {
        callerUser: null,
        callerSurface: "plugin",
        hostPong: { pong: true },
        forCallerError: "forCaller requires the active authenticated caller",
      },
    });
    expect(callPluginHost).toHaveBeenCalledTimes(1);
    expect(seenSdkHeaders).toHaveLength(1);
    expect(seenSdkHeaders[0]?.get(LOCAL_AUTH_TOKEN_HEADER)).toBe(
      deriveLocalCliAuthToken("test-local-auth-token"),
    );
    expect(seenSdkHeaders[0]?.has("x-omnyo-gate-user-id")).toBe(false);
    expect(seenSdkHeaders[0]?.has("x-omnyo-gate-user-role")).toBe(false);

    const hostRoute = service.getRpcHandler("caller-scope", "probeHost");

    if (hostRoute.outcome !== "found")
      throw new Error("Missing probeHost route");

    callPluginHost.mockClear();

    for (const principal of [null, memberCaller]) {
      const deniedSdk = await service.invokeRpcHandler(
        route.owner,
        "probe",
        route.value,
        null,
        { kind: "plugin", pluginId: "state-machines" },
        null,
        principal,
        "plugin",
      );

      expect(deniedSdk).toMatchObject({
        ok: false,
        error: {
          code: "handler_error",
          message: expect.stringMatching(/authenticated caller/),
        },
      });

      const deniedHost = await service.invokeRpcHandler(
        hostRoute.owner,
        "probeHost",
        hostRoute.value,
        null,
        { kind: "plugin", pluginId: "state-machines" },
        null,
        principal,
        "plugin",
      );

      expect(deniedHost).toMatchObject({
        ok: false,
        error: {
          code: "handler_error",
          message: expect.stringMatching(/authenticated host owner/),
        },
      });
      expect(callPluginHost).not.toHaveBeenCalled();
    }

    const unregister = registerTunnelProof(
      "http://127.0.0.1:9",
      "sdk-test-proof",
    );

    try {
      const delegatedResult = await runWithPluginSdkCaller(memberScope(), () =>
        api.sdk.plugins.callRpc({
          pluginId: "caller-scope",
          method: "checkDelegated",
          input: null,
          outputSchema: z.unknown(),
        }),
      );

      expect(delegatedResult).toEqual({
        callerUser: memberCaller,
        callerSurface: "plugin",
        hostError: "Plugin host RPC requires the authenticated host owner",
      });
      expect(callPluginHost).not.toHaveBeenCalled();
      expect(fetchSpy).toHaveBeenCalled();
    } finally {
      unregister();
    }
  });

  it("fails closed without proof, on redirects, and for scoped subscriptions", async () => {
    const api = await scopedApi();
    const scope = memberScope();

    const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(null, {
        status: 302,
        headers: { location: "https://example.test/" },
      }),
    );

    await runWithPluginSdkCaller(scope, async () => {
      await expect(api.sdk.projects.list()).rejects.toThrow(
        /authentication is unavailable/,
      );
      expect(fetch).not.toHaveBeenCalled();
      expect(() => api.sdk.subscribe({ onMessage() {} } as never)).toThrow(
        /subscriptions are unavailable/,
      );

      const unregister = registerTunnelProof(
        "http://127.0.0.1:9",
        "sdk-test-proof",
      );

      try {
        await expect(api.sdk.projects.list()).rejects.toThrow(
          /does not follow redirects/,
        );
      } finally {
        unregister();
      }

      expect(fetch).toHaveBeenCalledTimes(1);
    });
  });

  it("rejects unsafe plugin metadata before transport serialization", async () => {
    const rootDir = await writePlugin(workDir, {
      name: "omnyo-plugin-metadata-boundary",
      serverSource: `export default function plugin() {}`,
    });

    await service.installPath(rootDir);
    service.bindSdk({ baseUrl: "http://127.0.0.1:9" });
    const api = requireApi(service, "metadata-boundary");
    const fetchSpy = vi.spyOn(globalThis, "fetch");

    const invalidValues: Array<{
      value: unknown;
      error: Record<string, unknown>;
    }> = [
      {
        value: Number.NaN,
        error: { message: "pluginMetadata must be a plain JSON object" },
      },
      { value: { missing: undefined }, error: { name: "ZodError" } },
    ];

    const operations = [
      (pluginMetadata: unknown) =>
        api.sdk.threads.spawn({
          projectId: "project-1",
          environment: { type: "project-default" },
          prompt: "invalid",
          pluginMetadata,
        } as never),
      (pluginMetadata: unknown) =>
        api.sdk.threads.fork({
          sourceThreadId: "source-1",
          pluginMetadata,
        } as never),
      (set: unknown) =>
        api.sdk.threads.updatePluginMetadata({
          threadId: "thread-1",
          set,
        } as never),
    ];

    for (const operation of operations) {
      for (const invalidValue of invalidValues) {
        await expect(operation(invalidValue.value)).rejects.toMatchObject(
          invalidValue.error,
        );
      }
    }

    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("preserves no-context spawn and fork attribution", async () => {
    const rootDir = await writePlugin(workDir, {
      name: "omnyo-plugin-metadata-attribution",
      serverSource: `export default function plugin() {}`,
    });

    await service.installPath(rootDir);
    service.bindSdk({ baseUrl: "https://omnyo.example.test" });
    const api = requireApi(service, "metadata-attribution");
    const requests: unknown[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_input, init) => {
      requests.push(JSON.parse(String(init?.body)));

      return new Response(
        JSON.stringify({
          id: "thread-1",
          projectId: "project-1",
          title: null,
          status: "pending",
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    });

    const operations = [
      (overrides: Record<string, unknown>) =>
        api.sdk.threads.spawn({
          projectId: "project-1",
          environment: { type: "project-default" },
          prompt: "compatibility",
          ...overrides,
        } as never),
      (overrides: Record<string, unknown>) =>
        api.sdk.threads.fork({
          sourceThreadId: "source-1",
          ...overrides,
        } as never),
    ];

    for (const operation of operations) {
      requests.length = 0;
      await operation({});
      expect(requests[0]).toMatchObject({
        origin: "plugin",
        originPluginId: "metadata-attribution",
      });

      await operation({
        origin: "plugin",
        originPluginId: "legacy-plugin",
      });
      expect(requests[1]).toMatchObject({
        origin: "plugin",
        originPluginId: "legacy-plugin",
      });

      await operation({ origin: "sdk" });
      expect(requests[2]).toMatchObject({ origin: "sdk" });
      expect(requests[2]).not.toHaveProperty("originPluginId");
    }
  });

  it("serves the current public app URL without the SDK bind gate", async () => {
    const rootDir = await writePlugin(workDir, {
      name: "omnyo-plugin-app-url",
      serverSource: `export default function plugin() {}`,
    });

    await service.installPath(rootDir);
    const api = requireApi(service, "app-url");

    expect(api.server.experimental_appUrl).toBe("https://omnyo.example.test");
    appUrl = null;
    expect(api.server.experimental_appUrl).toBeNull();
  });

  it("delivers shared-port declarations through the server control plane", async () => {
    const rootDir = await writePlugin(workDir, {
      name: "omnyo-plugin-shares",
      serverSource: `export default function plugin() {}`,
    });

    await service.installPath(rootDir);
    const api = requireApi(service, "shares");

    await expect(api.hosts.ensureSharedPortTunnel("host-1")).resolves.toEqual({
      label: "sawyer-air",
      baseDomain: "omnyo.link",
    });
    api.hosts.declareSharedPorts("host-1", [8080, 3000]);

    expect(ensureSharedPortTunnel).toHaveBeenCalledWith("host-1");

    expect(sharedPorts.declareSharedPorts).toHaveBeenCalledWith({
      ownerId: "shares",
      hostId: "host-1",
      ports: [8080, 3000],
    });

    await service.stop();
    expect(sharedPorts.clearDeclarationsForOwner).toHaveBeenCalledWith(
      "shares",
    );
  });

  it("binds typed host calls and ignores worker exits from stale generations", async () => {
    const rootDir = await writePlugin(workDir, {
      name: "omnyo-plugin-host-client",
      serverSource: `export default function plugin() {}`,
      hostSource: `
        const schema = { "~standard": { validate(value) { return { value }; } } };
        export default {
          experimental_apiVersion: 1,
          contract: { ping: { input: schema, output: schema } },
          experimental_signals: { changed: { payload: schema } },
          handlers: { ping: (input) => input },
        };
      `,
    });

    await service.installPath(rootDir);
    const api = requireApi(service, "host-client");

    const contract = defineRpcContract({
      ping: {
        input: z.object({ value: z.string() }).strict(),
        output: z.object({ pong: z.boolean() }).strict(),
      },
    });

    const experimental_signals = {
      changed: {
        payload: z.object({ sequence: z.number().int() }).strict(),
      },
    };

    const client = api.hosts.experimental_client({
      contract,
      experimental_signals,
    });

    await expect(
      client.call("ping", { value: "hello" }, { hostId: "host-1" }),
    ).resolves.toEqual({ pong: true });
    expect(callPluginHost).toHaveBeenCalledWith(
      expect.objectContaining({
        pluginId: "host-client",
        method: "ping",
        input: { value: "hello" },
        hostId: "host-1",
        artifact: expect.objectContaining({
          digest: expect.stringMatching(/^[a-f0-9]{64}$/u),
          byteLength: expect.any(Number),
          generation: expect.any(String),
        }),
      }),
    );

    const workerExitHandler = vi.fn();
    const signalHandler = vi.fn();
    client.experimental_onWorkerExit(workerExitHandler);
    client.experimental_onSignal("changed", signalHandler);
    const artifact = callPluginHost.mock.calls[0]?.[0].artifact;

    if (artifact === undefined) throw new Error("missing host artifact call");
    const servedArtifact = pluginHostArtifacts.get("host-client");

    if (servedArtifact === undefined)
      throw new Error("missing served artifact");
    expect(servedArtifact.digest).toBe(artifact.digest);
    expect(servedArtifact.byteLength).toBe(artifact.byteLength);
    expect(
      createHash("sha256")
        .update(await readFile(servedArtifact.path))
        .digest("hex"),
    ).toBe(artifact.digest);
    service.handleHostWorkerExit({
      authenticatedHostId: "host-1",
      pluginId: "host-client",
      generation: "stale-generation",
    });
    service.handleHostSignal({
      authenticatedHostId: "host-1",
      pluginId: "host-client",
      generation: "stale-generation",
      signal: "changed",
      payload: { sequence: 1 },
    });
    service.handleHostSignal({
      authenticatedHostId: "host-1",
      pluginId: "host-client",
      generation: artifact.generation,
      signal: "changed",
      payload: { sequence: 2 },
    });
    service.handleHostWorkerExit({
      authenticatedHostId: "host-1",
      pluginId: "host-client",
      generation: artifact.generation,
    });
    await vi.waitFor(() => expect(workerExitHandler).toHaveBeenCalledOnce());
    expect(workerExitHandler).toHaveBeenCalledWith({ hostId: "host-1" });
    await vi.waitFor(() => expect(signalHandler).toHaveBeenCalledOnce());
    expect(signalHandler).toHaveBeenCalledWith({
      hostId: "host-1",
      payload: { sequence: 2 },
    });
    expect(service.listHostArtifactGenerations()).toEqual([
      { pluginId: "host-client", generation: artifact.generation },
    ]);
  });

  it("preserves accepted host identity when a fresh service loads unchanged artifact bytes", async () => {
    const rootDir = await writePlugin(workDir, {
      name: "omnyo-plugin-host-identity",
      serverSource: "export default function plugin() {}",
      hostSource: identityHostSource,
    });

    expect((await service.installPath(rootDir)).status).toBe("running");
    const before = pluginHostArtifacts.get("host-identity");
    expect(before).toBeDefined();

    const restartedArtifacts = new PluginHostArtifactRegistry();
    const restarted = await createService(restartedArtifacts);
    await restarted.start();

    expect(restartedArtifacts.get("host-identity")).toMatchObject({
      digest: before?.digest,
      byteLength: before?.byteLength,
      generation: before?.generation,
    });
    expect(restarted.listHostArtifactGenerations()).toEqual(
      service.listHostArtifactGenerations(),
    );
    expect(disposePluginHost).not.toHaveBeenCalled();
  });

  it("rotates explicit reload and changed-content identities but keeps a rejected reload's prior identity", async () => {
    const rootDir = await writePlugin(workDir, {
      name: "omnyo-plugin-host-identity",
      serverSource: "export default function plugin() {}",
      hostSource: identityHostSource,
    });

    await service.installPath(rootDir);
    const first = pluginHostArtifacts.get("host-identity");
    expect(first).toBeDefined();
    expect((await service.reload("host-identity")).ok).toBe(true);
    const reloaded = pluginHostArtifacts.get("host-identity");
    expect(reloaded?.digest).toBe(first?.digest);
    expect(reloaded?.generation).not.toBe(first?.generation);
    expect(disposePluginHost).not.toHaveBeenCalledWith({
      pluginId: "host-identity",
      generation: first?.generation,
    });

    await writeFile(
      join(rootDir, "server.ts"),
      'export default function plugin() { throw new Error("candidate rejected"); }',
    );
    expect((await service.reload("host-identity")).ok).toBe(false);
    expect(pluginHostArtifacts.get("host-identity")).toEqual(reloaded);
    const afterRejectedArtifacts = new PluginHostArtifactRegistry();
    await writeFile(
      join(rootDir, "server.ts"),
      "export default function plugin() {}",
    );
    await (await createService(afterRejectedArtifacts)).start();
    expect(afterRejectedArtifacts.get("host-identity")?.generation).toBe(
      reloaded?.generation,
    );

    await writeFile(
      join(rootDir, "host.ts"),
      identityHostSource.replace(
        "(input) => input",
        "(input) => ({ changed: input })",
      ),
    );
    const changedArtifacts = new PluginHostArtifactRegistry();
    await (await createService(changedArtifacts)).start();
    expect(changedArtifacts.get("host-identity")?.digest).not.toBe(
      reloaded?.digest,
    );
    expect(changedArtifacts.get("host-identity")?.generation).not.toBe(
      reloaded?.generation,
    );
  });

  it("allocates a fresh identity after a failed initial load publishes an authoritative omission", async () => {
    const rootDir = await writePlugin(workDir, {
      name: "omnyo-plugin-host-identity",
      serverSource: "export default function plugin() {}",
      hostSource: identityHostSource,
    });

    await service.installPath(rootDir);
    const before = pluginHostArtifacts.get("host-identity");
    expect(before).toBeDefined();
    await writeFile(
      join(rootDir, "server.ts"),
      'export default function plugin() { throw new Error("startup rejected"); }',
    );
    const restartedArtifacts = new PluginHostArtifactRegistry();
    const restarted = await createService(restartedArtifacts);
    await restarted.start();
    expect(
      restarted.list().find((entry) => entry.id === "host-identity"),
    ).toMatchObject({
      status: "error",
      statusDetail: expect.stringContaining("startup rejected"),
    });
    expect(restarted.listHostArtifactGenerations()).toEqual([]);

    await writeFile(
      join(rootDir, "server.ts"),
      "export default function plugin() {}",
    );
    expect((await restarted.reload("host-identity")).ok).toBe(true);
    expect(restartedArtifacts.get("host-identity")?.digest).toBe(
      before?.digest,
    );
    expect(restartedArtifacts.get("host-identity")?.generation).not.toBe(
      before?.generation,
    );
  });

  it.each(["disable", "remove", "stop", "hold", "safe-mode"])(
    "revokes persisted host identity on %s even when the service has no loaded instance",
    async (operation) => {
      const rootDir = await writePlugin(workDir, {
        name: "omnyo-plugin-host-identity",
        serverSource: "export default function plugin() {}",
        hostSource: identityHostSource,
      });

      const installed = await service.installPath(rootDir);
      const before = pluginHostArtifacts.get("host-identity");
      expect(before).toBeDefined();
      const restartedArtifacts = new PluginHostArtifactRegistry();
      const restarted = await createService(restartedArtifacts);

      if (operation === "disable") {
        await restarted.setEnabled("host-identity", false);
        await restarted.setEnabled("host-identity", true);
      } else if (operation === "remove") {
        expect(await restarted.remove("host-identity")).toBe(true);
        await restarted.installPath(rootDir);
      } else if (operation === "stop") {
        await restarted.stop();
        await restarted.start();
      } else if (operation === "hold") {
        await restarted.start({
          hold: {
            sources: [installed.source],
            detail: "Held by test owner",
            isActive: async () => true,
          },
        });
        expect(restarted.listHostArtifactGenerations()).toEqual([]);
        await restarted.start();
      } else {
        await restarted.setSafeMode(true);
        expect(restarted.listHostArtifactGenerations()).toEqual([]);
        await restarted.setSafeMode(false);
      }

      expect(restartedArtifacts.get("host-identity")?.digest).toBe(
        before?.digest,
      );
      expect(restartedArtifacts.get("host-identity")?.generation).toBeDefined();
      expect(restartedArtifacts.get("host-identity")?.generation).not.toBe(
        before?.generation,
      );
    },
  );

  it("revokes identity when an accepted plugin no longer declares a host entry", async () => {
    const options = {
      name: "omnyo-plugin-host-identity",
      serverSource: "export default function plugin() {}",
    };

    const rootDir = await writePlugin(workDir, {
      ...options,
      hostSource: identityHostSource,
    });

    await service.installPath(rootDir);
    const before = pluginHostArtifacts.get("host-identity");
    expect(before).toBeDefined();
    await writePlugin(workDir, options);
    expect((await service.reload("host-identity")).ok).toBe(true);
    expect(service.listHostArtifactGenerations()).toEqual([]);
    await writePlugin(workDir, { ...options, hostSource: identityHostSource });
    const restartedArtifacts = new PluginHostArtifactRegistry();
    await (await createService(restartedArtifacts)).start();
    expect(restartedArtifacts.get("host-identity")?.digest).toBe(
      before?.digest,
    );
    expect(restartedArtifacts.get("host-identity")?.generation).not.toBe(
      before?.generation,
    );
  });

  it("rejects host calls during candidate factory registration", async () => {
    const rootDir = await writePlugin(workDir, {
      name: "omnyo-plugin-eager-host-client",
      serverSource: `
        import { defineRpcContract, experimental_getHttpCallerSurface, experimental_getHttpCallerUser, type ExperimentalPluginRpcHandlerContext } from "@omnyo/plugin-sdk";
import { deriveLocalSessionCookieValue, deriveLocalCliAuthToken, LOCAL_AUTH_COOKIE_NAME } from "@omnyo/config/local-auth";
        const schema = { "~standard": { validate(value: unknown) { return { value }; } } };
        const contract = defineRpcContract({ ping: { input: schema, output: schema } });
        export default async function plugin(api: any) {
          await api.hosts.experimental_client({ contract }).call(
            "ping",
            {},
            { hostId: "host-1" },
          );
        }
      `,
      hostSource: `
        const schema = { "~standard": { validate(value) { return { value }; } } };
        export default {
          experimental_apiVersion: 1,
          contract: { ping: { input: schema, output: schema } },
          handlers: { ping: (input) => input },
        };
      `,
    });

    const entry = await service.installPath(rootDir);
    expect(entry.status).toBe("error");
    expect(entry.statusDetail).toContain(
      "host plugin calls are unavailable during factory registration",
    );
    expect(callPluginHost).not.toHaveBeenCalled();
  });

  it("does not publish candidate host declarations when reload fails", async () => {
    const rootDir = await writePlugin(workDir, {
      name: "omnyo-plugin-atomic-shares",
      serverSource: `
        export default function plugin(api: any) {
          api.hosts.declareSharedPorts("host-1", [3000]);
        }
      `,
    });

    await service.installPath(rootDir);
    const previousApi = requireApi(service, "atomic-shares");
    expect(sharedPorts.replaceDeclarationsForOwner).toHaveBeenCalledWith(
      "atomic-shares",
      [{ hostId: "host-1", ports: [3000] }],
    );
    sharedPorts.replaceDeclarationsForOwner.mockClear();

    await writeFile(
      join(rootDir, "server.ts"),
      `
        export default function plugin(api: any) {
          api.hosts.declareSharedPorts("host-1", [4000]);
          throw new Error("candidate failed");
        }
      `,
    );
    await service.reload("atomic-shares");

    expect(service.getApi("atomic-shares")).toBe(previousApi);
    expect(sharedPorts.replaceDeclarationsForOwner).not.toHaveBeenCalled();
  });
});

describe("plugin api.sdk against a running server", () => {
  it("keeps the authenticated member on nested plugin RPC and private core reads", async () => {
    const server = await startTestServer();
    const workDir = await mkdtemp(join(tmpdir(), "omnyo-plugin-scoped-live-"));

    try {
      server.pluginService.bindSdk({ baseUrl: server.baseUrl });
      const { host } = seedHostSession(server.deps, { id: "sdk-private-host" });

      const { project } = seedProjectWithSource(server.deps, {
        hostId: host.id,
      });

      const member = { userId: "sdk-live-member", role: "member" } as const;
      upsertTeamMember(server.db, {
        ...member,
        membershipGeneration: 4,
        displayName: "SDK member",
        handle: "sdk-live-member",
      });
      await server.pluginService.installPath(
        await writePlugin(workDir, {
          name: "omnyo-plugin-scoped-live",
          serverSource: `export default function plugin() {}`,
          multiUser: true,
        }),
      );
      const api = requireApi(server.pluginService, "scoped-live");
      api.rpc.register(
        {
          identity: { input: z.null(), output: z.unknown() },
          nested: { input: z.null(), output: z.unknown() },
          private: { input: z.null(), output: z.unknown() },
        },
        {
          identity: (_input, context) => ({
            user: context.experimental_callerUser,
            surface: context.callerSurface,
          }),
          nested: (_input, context) => {
            if (!context.experimental_callerUser) throw new Error("No caller");

            return api.sdk
              .forCaller(context.experimental_callerUser)
              .plugins.callRpc({
                pluginId: "scoped-live",
                method: "identity",
                input: null,
                outputSchema: z.unknown(),
              });
          },
          private: () => api.sdk.projects.get({ projectId: project.id }),
        },
      );

      async function invoke(method: string) {
        const route = server.pluginService.getRpcHandler("scoped-live", method);

        if (route.outcome !== "found") throw new Error("Missing handler");

        return server.pluginService.invokeRpcHandler(
          route.owner,
          method,
          route.value,
          null,
          { kind: "client" },
          null,
          member,
          "app",
        );
      }

      expect(await invoke("nested")).toEqual({
        ok: true,
        result: { user: member, surface: "plugin" },
      });
      expect(await invoke("private")).toEqual({
        ok: false,
        error: {
          code: "handler_error",
          message: "HTTP 404: Project not found",
        },
      });
      await expect(
        api.sdk.projects.get({ projectId: project.id }),
      ).resolves.toMatchObject({ id: project.id });
      await expect(
        api.sdk.plugins.callRpc({
          pluginId: "scoped-live",
          method: "identity",
          input: null,
          outputSchema: z.unknown(),
        }),
      ).resolves.toEqual({ user: null, surface: "plugin" });
    } finally {
      await server.pluginService.stop();
      await rm(workDir, { recursive: true, force: true });
      await server.close();
    }
  });

  it("returns the server-side Standard Schema output after the host JSON wire", async () => {
    const server = await startTestServer();

    const workDir = await mkdtemp(
      join(tmpdir(), "omnyo-plugin-host-transform-"),
    );

    try {
      const { host } = seedHostSession(server.deps, {
        id: "host-plugin-transform",
      });

      const rootDir = await writePlugin(workDir, {
        name: "omnyo-plugin-host-transform",
        serverSource: `export default function plugin() {}`,
        hostSource: `
          const schema = { "~standard": { validate(value) { return { value }; } } };
          export default {
            experimental_apiVersion: 1,
            contract: { parseDate: { input: schema, output: schema } },
            handlers: { parseDate: (input) => input },
          };
        `,
      });

      await server.pluginService.installPath(rootDir);
      const inputDate = z.string().transform((value) => new Date(value));
      const outputDate = z.string().transform((value) => new Date(value));

      const contract = defineRpcContract({
        parseDate: {
          input: z.object({ when: inputDate }).strict(),
          output: outputDate,
        },
      });

      const client = requireApi(
        server.pluginService,
        "host-transform",
      ).hosts.experimental_client({ contract });

      const iso = "2026-08-16T12:34:56.000Z";

      const resultPromise = client.call(
        "parseDate",
        { when: iso },
        { hostId: host.id },
      );

      const command = await waitForQueuedCommand(
        server,
        ({ command }) =>
          command.type === "plugin.host.call" &&
          command.pluginId === "host-transform" &&
          command.method === "parseDate",
      );

      expect(command.command).toMatchObject({
        input: { when: iso },
        timeoutMs: 30_000,
      });
      expect(command.command).not.toHaveProperty("deadlineUnixMs");
      await reportQueuedCommandSuccess(server, command, { output: iso });

      await expect(resultPromise).resolves.toEqual(new Date(iso));
    } finally {
      await server.pluginService.stop();
      await rm(workDir, { recursive: true, force: true });
      await server.close();
    }
  });

  it("covers live plugin metadata routes, namespace validation, and lifecycle guards", async () => {
    const server = await startTestServer();

    const workDir = await mkdtemp(
      join(tmpdir(), "omnyo-plugin-metadata-live-"),
    );

    try {
      const { host } = seedHostSession(server.deps);
      seedPrimaryHost(server.deps, host.id);

      const { project } = seedProjectWithSource(server.deps, {
        hostId: host.id,
      });

      const environment = seedEnvironment(server.deps, {
        hostId: host.id,
        projectId: project.id,
      });

      server.pluginService.bindSdk({ baseUrl: server.baseUrl });

      const rootDir = await writePlugin(workDir, {
        name: "omnyo-plugin-meta-owner",
        serverSource: `export default function plugin() {}`,
      });

      await server.pluginService.installPath(rootDir);
      const api = requireApi(server.pluginService, "meta-owner");

      const thread = createThread(server.db, server.deps.hub, {
        projectId: project.id,
        environmentId: environment.id,
        providerId: "codex",
        status: "idle",
        originPluginId: "meta-owner",
      });

      await expect(
        api.sdk.threads.getPluginMetadata({ threadId: thread.id }),
      ).resolves.toEqual({});
      await expect(
        api.sdk.threads.updatePluginMetadata({
          threadId: thread.id,
          set: { a: 1, nested: { old: true } },
        }),
      ).resolves.toEqual({ a: 1, nested: { old: true } });
      await expect(
        api.sdk.threads.getPluginMetadata({
          threadId: thread.id,
          pluginId: "cross",
        }),
      ).resolves.toEqual({});
      await expect(
        api.sdk.threads.updatePluginMetadata({
          threadId: thread.id,
          pluginId: "cross",
          set: { b: 2 },
        }),
      ).resolves.toEqual({ b: 2 });
      await expect(
        api.sdk.threads.getPluginMetadata({ threadId: thread.id }),
      ).resolves.toEqual({ a: 1, nested: { old: true } });
      await expect(
        api.sdk.threads.experimental_listPluginMetadata({
          threadIds: [thread.id],
        }),
      ).resolves.toEqual({
        threads: [
          { threadId: thread.id, metadata: { a: 1, nested: { old: true } } },
        ],
      });
      await expect(
        api.sdk.threads.experimental_listPluginMetadata({
          threadIds: [thread.id],
          pluginId: "cross",
        }),
      ).resolves.toEqual({
        threads: [{ threadId: thread.id, metadata: { b: 2 } }],
      });
      await expect(
        api.sdk.threads.getPluginMetadata({
          threadId: thread.id,
          pluginId: "cross",
        }),
      ).resolves.toEqual({ b: 2 });
      await expect(
        api.sdk.threads.updatePluginMetadata({
          threadId: thread.id,
          set: { nested: { next: true } },
          remove: ["a"],
        }),
      ).resolves.toEqual({ nested: { next: true } });
      await expect(
        api.sdk.threads.updatePluginMetadata({
          threadId: thread.id,
          set: { nullable: null },
        }),
      ).resolves.toEqual({ nested: { next: true }, nullable: null });
      await expect(
        api.sdk.threads.updatePluginMetadata({ threadId: thread.id }),
      ).resolves.toEqual({ nested: { next: true }, nullable: null });
      await expect(
        api.sdk.threads.updatePluginMetadata({
          threadId: thread.id,
          remove: ["nested", "nullable"],
        }),
      ).resolves.toEqual({});
      await expect(
        api.sdk.threads.updatePluginMetadata({
          threadId: thread.id,
          set: { toJSON: "data", nested: { toJSON: 1 } },
        }),
      ).resolves.toEqual({ toJSON: "data", nested: { toJSON: 1 } });
      await expect(
        api.sdk.threads.getPluginMetadata({ threadId: thread.id }),
      ).resolves.toEqual({ toJSON: "data", nested: { toJSON: 1 } });
      await expect(
        api.sdk.threads.updatePluginMetadata({
          threadId: thread.id,
          remove: ["toJSON", "nested"],
        }),
      ).resolves.toEqual({});
      await expect(
        api.sdk.threads.updatePluginMetadata({
          threadId: thread.id,
          set: { x: 1 },
          remove: ["x"],
        }),
      ).rejects.toMatchObject({
        name: "OmnyoHttpError",
        status: 400,
        code: "invalid_request",
        message: expect.stringContaining("set and remove overlap"),
      });

      for (const status of ["active", "stopping"] as const) {
        const candidate = createThread(server.db, server.deps.hub, {
          projectId: project.id,
          environmentId: environment.id,
          providerId: "codex",
          status,
          originPluginId: "meta-owner",
        });

        await expect(
          api.sdk.threads.updatePluginMetadata({
            threadId: candidate.id,
            set: { status },
          }),
        ).resolves.toEqual({ status });
      }

      const archived = createThread(server.db, server.deps.hub, {
        projectId: project.id,
        environmentId: environment.id,
        providerId: "codex",
        status: "idle",
        originPluginId: "meta-owner",
      });

      archiveThread(server.db, server.deps.hub, archived.id);
      await expect(
        api.sdk.threads.updatePluginMetadata({
          threadId: archived.id,
          set: { status: "archived" },
        }),
      ).resolves.toEqual({ status: "archived" });
    } finally {
      await server.pluginService.stop();
      await rm(workDir, { recursive: true, force: true });
      await server.close();
    }
  });

  it("fans out frozen metadata without restarting an active turn", async () => {
    const server = await startTestServer();

    const workDir = await mkdtemp(
      join(tmpdir(), "omnyo-plugin-metadata-configure-"),
    );

    const observationGlobal = globalThis as typeof globalThis & {
      __omnyoMetadataSeen?: Record<string, unknown>[];
    };

    const takeObservations = () => {
      const observations = observationGlobal.__omnyoMetadataSeen ?? [];
      delete observationGlobal.__omnyoMetadataSeen;

      return observations;
    };

    try {
      const { host } = seedHostSession(server.deps);

      const { project } = seedProjectWithSource(server.deps, {
        hostId: host.id,
      });

      const environment = seedEnvironment(server.deps, {
        hostId: host.id,
        projectId: project.id,
      });

      server.pluginService.bindSdk({ baseUrl: server.baseUrl });

      const thread = createThread(server.db, server.deps.hub, {
        projectId: project.id,
        environmentId: environment.id,
        providerId: "codex",
        status: "active",
      });

      const context = agentConfigurationContext(thread.id);

      const make = (name: string) =>
        writePlugin(workDir, {
          name: `omnyo-plugin-${name}`,
          serverSource: `
            function deepFrozen(value) {
              return value === null || typeof value !== "object" || (Object.isFrozen(value) && Object.values(value).every(deepFrozen));
            }
            export default function plugin(api) {
              api.agents.configure((context) => {
                globalThis.__omnyoMetadataSeen = globalThis.__omnyoMetadataSeen || [];
                globalThis.__omnyoMetadataSeen.push({ plugin: "${name}", metadata: context.pluginMetadata, deepFrozen: deepFrozen(context.pluginMetadata) });
                return { tools: [], skills: [] };
              });
            }
          `,
        });

      await server.pluginService.installPath(await make("alpha"));
      await server.pluginService.installPath(await make("beta"));
      await server.pluginService.installPath(await make("gamma"));
      await server.pluginService.installPath(
        await writePlugin(workDir, {
          name: "omnyo-plugin-delta",
          serverSource: `export default function plugin() {}`,
        }),
      );

      const alphaMetadata = {
        alpha: {
          own: true,
          levels: { deeper: { items: [{ leaf: "value" }, ["nested"]] } },
        },
      };

      patchThreadPluginMetadata(server.db, {
        threadId: thread.id,
        pluginId: "alpha",
        set: alphaMetadata,
        remove: [],
      });
      patchThreadPluginMetadata(server.db, {
        threadId: thread.id,
        pluginId: "beta",
        set: { beta: { own: true } },
        remove: [],
      });

      const result = await server.pluginService.resolveAgentConfiguration({
        context,
        skillIdsByPlugin: new Map(),
      });

      expect(result.tools).toEqual([]);
      const seen = takeObservations();
      expect(seen).toEqual([
        { plugin: "alpha", metadata: alphaMetadata, deepFrozen: true },
        {
          plugin: "beta",
          metadata: { beta: { own: true } },
          deepFrozen: true,
        },
        { plugin: "gamma", metadata: {}, deepFrozen: true },
      ]);
      const activeTurnSnapshot = seen[0]?.metadata;

      const alphaApi = requireApi(server.pluginService, "alpha");
      await expect(
        alphaApi.sdk.threads.updatePluginMetadata({
          threadId: thread.id,
          set: { alpha: { own: false }, updated: true },
        }),
      ).resolves.toEqual({ alpha: { own: false }, updated: true });
      expect(observationGlobal.__omnyoMetadataSeen).toBeUndefined();
      expect(getThread(server.db, thread.id)?.status).toBe("active");
      expect(activeTurnSnapshot).toEqual(alphaMetadata);

      await server.pluginService.resolveAgentConfiguration({
        context,
        skillIdsByPlugin: new Map(),
      });
      expect(takeObservations()).toEqual(
        expect.arrayContaining([
          {
            plugin: "alpha",
            metadata: { alpha: { own: false }, updated: true },
            deepFrozen: true,
          },
        ]),
      );

      const secretMarker = "sk-live-SECRET-token-value";

      const writeCorruptRow = server.db.$client.prepare(
        "INSERT INTO thread_plugin_metadata (thread_id, plugin_id, metadata_json) VALUES (?, ?, ?) ON CONFLICT (thread_id, plugin_id) DO UPDATE SET metadata_json = excluded.metadata_json",
      );

      for (const pluginId of ["alpha", "delta", "not-loaded"]) {
        writeCorruptRow.run(thread.id, pluginId, secretMarker);
      }

      const warn = vi.spyOn(server.deps.logger, "warn");

      try {
        const afterCorruption =
          await server.pluginService.resolveAgentConfiguration({
            context,
            skillIdsByPlugin: new Map(),
          });

        expect(afterCorruption).toEqual(result);
        expect(takeObservations()).toEqual([
          { plugin: "alpha", metadata: {}, deepFrozen: true },
          {
            plugin: "beta",
            metadata: { beta: { own: true } },
            deepFrozen: true,
          },
          { plugin: "gamma", metadata: {}, deepFrozen: true },
        ]);
        expect(warn.mock.calls).toEqual([
          [
            `Ignoring corrupt plugin metadata for thread ${thread.id}, plugin alpha`,
          ],
        ]);
        expect(JSON.stringify(warn.mock.calls)).not.toContain("sk-live");
      } finally {
        warn.mockRestore();
      }

      await expect(
        alphaApi.sdk.threads.getPluginMetadata({ threadId: thread.id }),
      ).resolves.toEqual({});
      await expect(
        alphaApi.sdk.threads.updatePluginMetadata({
          threadId: thread.id,
          set: { repaired: true },
        }),
      ).resolves.toEqual({ repaired: true });
    } finally {
      delete observationGlobal.__omnyoMetadataSeen;
      await server.pluginService.stop();
      await rm(workDir, { recursive: true, force: true });
      await server.close();
    }
  });

  it("defers a configure provider registered during a pass to the next pass with its stored metadata", async () => {
    const server = await startTestServer();

    const workDir = await mkdtemp(
      join(tmpdir(), "omnyo-plugin-metadata-late-configure-"),
    );

    const lateGlobal = globalThis as typeof globalThis & {
      __omnyoLateConfigureSeen?: unknown[];
      __omnyoRegisterLateConfigure?: () => void;
    };

    try {
      const { host } = seedHostSession(server.deps);

      const { project } = seedProjectWithSource(server.deps, {
        hostId: host.id,
      });

      const environment = seedEnvironment(server.deps, {
        hostId: host.id,
        projectId: project.id,
      });

      const thread = createThread(server.db, server.deps.hub, {
        projectId: project.id,
        environmentId: environment.id,
        providerId: "codex",
        status: "idle",
      });

      await server.pluginService.installPath(
        await writePlugin(workDir, {
          name: "omnyo-plugin-aaa-trigger",
          serverSource: `
            export default function plugin(api) {
              api.agents.configure(() => {
                Promise.resolve().then(() => globalThis.__omnyoRegisterLateConfigure?.());
                return { tools: [], skills: [] };
              });
            }
          `,
        }),
      );
      await server.pluginService.installPath(
        await writePlugin(workDir, {
          name: "omnyo-plugin-bbb-late",
          serverSource: `
            export default function plugin(api) {
              globalThis.__omnyoRegisterLateConfigure = () => {
                delete globalThis.__omnyoRegisterLateConfigure;
                api.agents.configure((context) => {
                  globalThis.__omnyoLateConfigureSeen = globalThis.__omnyoLateConfigureSeen || [];
                  globalThis.__omnyoLateConfigureSeen.push(context.pluginMetadata);
                  return { tools: [], skills: [] };
                });
              };
            }
          `,
        }),
      );
      patchThreadPluginMetadata(server.db, {
        threadId: thread.id,
        pluginId: "bbb-late",
        set: { own: true },
        remove: [],
      });
      const context = agentConfigurationContext(thread.id);

      await server.pluginService.resolveAgentConfiguration({
        context,
        skillIdsByPlugin: new Map(),
      });
      expect(lateGlobal.__omnyoRegisterLateConfigure).toBeUndefined();
      expect(lateGlobal.__omnyoLateConfigureSeen).toBeUndefined();

      await server.pluginService.resolveAgentConfiguration({
        context,
        skillIdsByPlugin: new Map(),
      });
      expect(lateGlobal.__omnyoLateConfigureSeen).toEqual([{ own: true }]);
    } finally {
      delete lateGlobal.__omnyoLateConfigureSeen;
      delete lateGlobal.__omnyoRegisterLateConfigure;
      await server.pluginService.stop();
      await rm(workDir, { recursive: true, force: true });
      await server.close();
    }
  });

  it("tells rpc handlers which plugin called them and treats every other caller as a client", async () => {
    const server = await startTestServer();
    const workDir = await mkdtemp(join(tmpdir(), "omnyo-plugin-rpc-caller-"));

    try {
      server.pluginService.bindSdk({ baseUrl: server.baseUrl });

      for (const name of ["callee", "caller"]) {
        const rootDir = await writePlugin(workDir, {
          name: `omnyo-plugin-${name}`,
          serverSource: `export default function plugin() {}`,
        });

        expect((await server.pluginService.installPath(rootDir)).status).toBe(
          "running",
        );
      }

      const callerSchema = z.union([
        z.object({ kind: z.literal("plugin"), pluginId: z.string() }),
        z.object({ kind: z.literal("client") }),
      ]);

      const whoami = vi.fn(
        (_input: null, context: ExperimentalPluginRpcHandlerContext) =>
          context.experimental_caller,
      );

      requireApi(server.pluginService, "callee").rpc.register(
        defineRpcContract({
          whoami: { input: z.null(), output: callerSchema },
        }),
        { whoami },
      );
      const callerSdk = requireApi(server.pluginService, "caller").sdk;

      const callWhoami = () =>
        callerSdk.plugins.callRpc({
          pluginId: "callee",
          method: "whoami",
          input: null,
          outputSchema: callerSchema,
        });

      await expect(callWhoami()).resolves.toEqual({
        kind: "plugin",
        pluginId: "caller",
      });
      expect(whoami.mock.lastCall?.[1].callerSurface).toBe("plugin");
      const cookie = `${LOCAL_AUTH_COOKIE_NAME}=${deriveLocalSessionCookieValue(server.localAuthToken)}`;
      requireApi(server.pluginService, "callee").http.route(
        "GET",
        "/caller",
        (context) =>
          context.json({
            callerSurface: experimental_getHttpCallerSurface(context),
            user: experimental_getHttpCallerUser(context),
          }),
        { auth: "local" },
      );
      requireApi(server.pluginService, "callee").cli.register({
        name: "callee",
        summary: "Caller fixture",
        run: (_argv, context) => ({
          exitCode: 0,
          stdout: JSON.stringify(context),
        }),
      });

      const cases: Array<{
        headers: Record<string, string>;
        surface: "app" | "cli" | "agent" | "plugin";
      }> = [
        {
          headers: {
            "x-omnyo-local-token": deriveLocalCliAuthToken(
              server.localAuthToken,
            ),
            "x-omnyo-app-surface": "desktop",
          },
          surface: "cli",
        },
        { headers: { cookie }, surface: "app" },
        {
          headers: { cookie, "x-omnyo-caller-thread-id": "agent-thread" },
          surface: "agent",
        },
        {
          headers: { cookie, "x-omnyo-local-token": server.localAuthToken },
          surface: "cli",
        },
        {
          headers: {
            "x-omnyo-gate-auth": "session",
            "x-omnyo-gate-user-id": "relay-owner",
            "x-omnyo-gate-user-role": "owner",
            "x-omnyo-tunnel-proof": server.tunnelProofToken,
            "x-omnyo-gate-caller-surface": "app",
          },
          surface: "app",
        },
        {
          headers: {
            "x-omnyo-gate-auth": "session",
            "x-omnyo-gate-user-id": "relay-owner",
            "x-omnyo-gate-user-role": "owner",
            "x-omnyo-tunnel-proof": server.tunnelProofToken,
            "x-omnyo-gate-caller-surface": "cli",
            "x-omnyo-app-surface": "desktop",
          },
          surface: "cli",
        },
      ];

      for (const { headers, surface } of cases) {
        const rpc = await fetch(
          `${server.baseUrl}/api/v1/plugins/callee/rpc/whoami`,
          {
            method: "POST",
            headers: { ...headers, "content-type": "application/json" },
            body: "null",
          },
        );

        expect(rpc.status).toBe(200);
        expect(whoami.mock.lastCall?.[1].callerSurface).toBe(surface);

        const http = await fetch(
          `${server.baseUrl}/api/v1/plugins/callee/http/caller`,
          { headers },
        );

        expect(http.status).toBe(200);
        expect(await http.json()).toMatchObject({
          callerSurface: surface,
          user: { userId: "local-owner", role: "owner" },
        });

        const cli = await fetch(`${server.baseUrl}/api/v1/plugins/callee/cli`, {
          method: "POST",
          headers: { ...headers, "content-type": "application/json" },
          body: JSON.stringify({
            argv: [],
            callerSurface: "app",
            experimental_callerUser: { userId: "spoof", role: "owner" },
          }),
        });

        expect(cli.status).toBe(200);
        expect(JSON.parse((await cli.json()).stdout)).toMatchObject({
          callerSurface: surface === "app" ? "cli" : surface,
          experimental_callerUser: { userId: "local-owner", role: "owner" },
        });
      }

      const cli = await fetch(
        `${server.baseUrl}/api/v1/plugins/callee/rpc/whoami`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-omnyo-local-token": server.localAuthToken,
          },
          body: "null",
        },
      );

      expect(await cli.json()).toEqual({
        ok: true,
        result: { kind: "client" },
      });

      const callsBeforeSpoof = whoami.mock.calls.length;

      const spoofed = await fetch(
        `${server.baseUrl}/api/v1/plugins/callee/rpc/whoami`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-omnyo-local-token": server.localAuthToken,
            "x-omnyo-plugin-caller": "not-a-real-token",
          },
          body: "null",
        },
      );

      expect(spoofed.status).toBe(403);
      expect(whoami.mock.calls.length).toBe(callsBeforeSpoof);

      await server.pluginService.reload("caller");
      expect(callWhoami).toThrow(PluginContextStaleError);
      await expect(
        requireApi(server.pluginService, "caller").sdk.plugins.callRpc({
          pluginId: "callee",
          method: "whoami",
          input: null,
          outputSchema: callerSchema,
        }),
      ).resolves.toEqual({ kind: "plugin", pluginId: "caller" });
      expect(whoami.mock.calls.length).toBe(callsBeforeSpoof + 1);
    } finally {
      await server.pluginService.stop();
      await rm(workDir, { recursive: true, force: true });
      await server.close();
    }
  });

  it("keeps hidden plugin threads attributed and directly operable by id", async () => {
    const server = await startTestServer();
    const workDir = await mkdtemp(join(tmpdir(), "omnyo-plugin-sdk-live-"));

    try {
      const { host } = seedHostSession(server.deps);
      seedPrimaryHost(server.deps, host.id);

      const { project } = seedProjectWithSource(server.deps, {
        hostId: host.id,
        path: "/tmp/plugin-sdk-live-source",
      });

      const environment = seedEnvironment(server.deps, {
        hostId: host.id,
        projectId: project.id,
        path: "/tmp/plugin-sdk-live-source",
      });

      installDefaultEnvironmentProviders();
      server.pluginService.bindSdk({ baseUrl: server.baseUrl });

      const rootDir = await writePlugin(workDir, {
        name: "omnyo-plugin-spawner",
        serverSource: `export default function plugin() {}`,
      });

      const entry = await server.pluginService.installPath(rootDir);
      expect(entry.status).toBe("running");
      const api = requireApi(server.pluginService, "spawner");

      const projects = await api.sdk.projects.list();
      expect(projects.map((p) => p.id)).toContain(project.id);
      expect(projects.map((p) => p.id)).not.toContain(PERSONAL_PROJECT_ID);

      const projectsWithoutPersonal = await api.sdk.projects.list({
        includePersonal: false,
      });

      expect(projectsWithoutPersonal.map((p) => p.id)).toEqual([project.id]);

      const projectsWithPersonal = await api.sdk.projects.list({
        includePersonal: true,
      });

      expect(projectsWithPersonal.map((p) => p.id)).toEqual([
        PERSONAL_PROJECT_ID,
        project.id,
      ]);
      expect(
        await api.sdk.projects.get({ projectId: PERSONAL_PROJECT_ID }),
      ).toEqual(projectsWithPersonal[0]);

      const projectsWithThreadsAndPersonal = await api.sdk.projects.list({
        include: "threads",
        includePersonal: true,
      });

      expect(projectsWithThreadsAndPersonal.map((p) => p.id)).toEqual([
        PERSONAL_PROJECT_ID,
        project.id,
      ]);
      expect(projectsWithThreadsAndPersonal).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ id: PERSONAL_PROJECT_ID, threads: [] }),
          expect.objectContaining({ id: project.id, threads: [] }),
        ]),
      );

      const launchMarker = "plugin-metadata-private-marker";

      const thread = await api.sdk.threads.spawn({
        projectId: project.id,
        prompt: "spawned from a plugin",
        environment: {
          type: "host",
          hostId: host.id,
          workspace: { type: "unmanaged", path: "/tmp/plugin-sdk-live-source" },
        },
        origin: "sdk",
        originPluginId: "forged-plugin",
        pluginMetadata: {
          marker: launchMarker,
          nested: { attempt: 1 },
        },
        visibility: "hidden",
      });

      expect(thread.originPluginId).toBe("spawner");
      expect(thread.visibility).toBe("hidden");
      expect(thread).not.toHaveProperty("pluginMetadata");
      expect(getThread(server.db, thread.id)).toMatchObject({
        originPluginId: "spawner",
        visibility: "hidden",
      });
      await expect(
        api.sdk.threads.getPluginMetadata({ threadId: thread.id }),
      ).resolves.toEqual({ marker: launchMarker, nested: { attempt: 1 } });
      const pluginThread = await api.sdk.threads.get({ threadId: thread.id });
      expect(pluginThread).toMatchObject({
        id: thread.id,
        visibility: "hidden",
      });
      expect(JSON.stringify(pluginThread)).not.toContain(launchMarker);
      await expect(
        api.sdk.threads.wait({
          threadId: thread.id,
          status: "starting",
          timeoutMs: 100,
        }),
      ).resolves.toMatchObject({ matched: true, threadId: thread.id });
      await expect(
        api.sdk.threads.list({ projectId: project.id }),
      ).resolves.not.toContainEqual(expect.objectContaining({ id: thread.id }));

      const allThreads = await api.sdk.threads.list({
        projectId: project.id,
        includeHidden: true,
      });

      expect(allThreads).toContainEqual(
        expect.objectContaining({ id: thread.id }),
      );
      expect(JSON.stringify(allThreads)).not.toContain(launchMarker);

      const operable = createThread(server.db, server.deps.hub, {
        environmentId: environment.id,
        originPluginId: "spawner",
        pluginMetadata: {
          pluginId: "spawner",
          metadata: { marker: "source-plugin-metadata" },
        },
        projectId: project.id,
        providerId: "codex",
        status: "idle",
        visibility: "hidden",
      });

      seedThreadRuntimeState(server.deps, {
        environmentId: environment.id,
        inputText: "Initial turn",
        providerThreadId: "provider-hidden-plugin-thread",
        threadId: operable.id,
      });
      api.rpc.register(
        {
          spawn: { input: z.null(), output: z.string() },
          delegate: { input: z.null(), output: z.string() },
        },
        {
          spawn: async () => {
            const child = await api.sdk.threads.spawn({
              projectId: project.id,
              prompt: "spawned through a nested agent RPC",
              environment: { type: "reuse", environmentId: environment.id },
            });

            return child.id;
          },
          delegate: () =>
            api.sdk.plugins.callRpc({
              pluginId: "spawner",
              method: "spawn",
              input: null,
              outputSchema: z.string(),
            }),
        },
      );

      const delegated = await fetch(
        `${server.baseUrl}/api/v1/plugins/spawner/rpc/delegate`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            [LOCAL_AUTH_TOKEN_HEADER]: deriveLocalCliAuthToken(
              server.localAuthToken,
            ),
            "x-omnyo-caller-thread-id": operable.id,
          },
          body: "null",
        },
      );

      const response = z
        .object({ ok: z.literal(true), result: z.string() })
        .parse(await delegated.json());

      expect(getThread(server.db, response.result)).toMatchObject({
        originPluginId: "spawner",
        parentThreadId: operable.id,
        launchedByThreadId: operable.id,
      });

      const forkMarker = "plugin-fork-context-private-marker";

      const fork = await api.sdk.threads.fork({
        sourceThreadId: operable.id,
        origin: "sdk",
        originPluginId: "forged-plugin",
        pluginMetadata: { marker: forkMarker, nested: { attempt: 2 } },
      });

      expect(fork).toMatchObject({
        parentThreadId: null,
        originKind: "fork",
        originPluginId: "spawner",
        sourceThreadId: operable.id,
      });
      expect(fork).not.toHaveProperty("pluginMetadata");
      await expect(
        api.sdk.threads.getPluginMetadata({ threadId: fork.id }),
      ).resolves.toEqual({ marker: forkMarker, nested: { attempt: 2 } });

      const forkWithoutContext = await api.sdk.threads.fork({
        sourceThreadId: operable.id,
      });

      await expect(
        api.sdk.threads.getPluginMetadata({ threadId: forkWithoutContext.id }),
      ).resolves.toEqual({});
      await expect(
        api.sdk.threads.wait({
          threadId: operable.id,
          status: "idle",
          timeoutMs: 100,
        }),
      ).resolves.toMatchObject({ matched: true });
      await expect(
        api.sdk.threads.send({
          threadId: operable.id,
          mode: "auto",
          input: [{ type: "text", text: "Continue", mentions: [] }],
        }),
      ).resolves.toEqual({ ok: true, delivery: "sent" });
      const stopPromise = api.sdk.threads.stop({ threadId: operable.id });

      const stop = await waitForQueuedCommand(
        server,
        ({ command }) =>
          command.type === "thread.stop" && command.threadId === operable.id,
      );

      await reportQueuedCommandSuccess(server, stop, {
        providerCheckpointId: null,
      });
      await expect(stopPromise).resolves.toEqual({ ok: true });
    } finally {
      await server.pluginService.stop();
      await rm(workDir, { recursive: true, force: true });
      await server.close();
    }
  });

  it("enforces local-binary upload headers, plugin token local auth, and targeted realtime audiences", async () => {
    const server = await startTestServer();
    const workDir = await mkdtemp(join(tmpdir(), "omnyo-plugin-auth-aud-"));

    try {
      server.pluginService.bindSdk({ baseUrl: server.baseUrl });

      const rootDir = await writePlugin(workDir, {
        name: "omnyo-plugin-binary-auth",
        serverSource: `export default function plugin() {}`,
      });

      expect((await server.pluginService.installPath(rootDir)).status).toBe(
        "running",
      );

      const api = requireApi(server.pluginService, "binary-auth");
      api.http.route("POST", "/upload", (context) => context.text("uploaded"), {
        auth: "local-binary",
      });

      const missingUploadHeader = await fetch(
        `${server.baseUrl}/api/v1/plugins/binary-auth/http/upload`,
        {
          method: "POST",
          headers: { "x-omnyo-local-token": server.localAuthToken },
          body: new Uint8Array([1, 2, 3]),
        },
      );

      expect(missingUploadHeader.status).toBe(403);

      const withUploadHeader = await fetch(
        `${server.baseUrl}/api/v1/plugins/binary-auth/http/upload`,
        {
          method: "POST",
          headers: {
            "x-omnyo-upload": "1",
            "x-omnyo-local-token": server.localAuthToken,
          },
          body: new Uint8Array([1, 2, 3]),
        },
      );

      expect(withUploadHeader.status).toBe(200);
      expect(await withUploadHeader.text()).toBe("uploaded");

      const tokenOk = await fetch(
        `${server.baseUrl}/api/v1/plugins/binary-auth/token`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-omnyo-local-token": server.localAuthToken,
          },
          body: "{}",
        },
      );

      expect(tokenOk.status).toBe(200);
      expect(await tokenOk.json()).toMatchObject({
        ok: true,
        token: expect.any(String),
      });

      const tokenCrossOrigin = await fetch(
        `${server.baseUrl}/api/v1/plugins/binary-auth/token`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-omnyo-local-token": server.localAuthToken,
            origin: "https://evil.example",
          },
          body: "{}",
        },
      );

      expect(tokenCrossOrigin.status).toBe(403);

      const ownerMessages: string[] = [];
      const memberMessages: string[] = [];

      const ownerSocket = {
        readyState: 1,
        send: (data: string) => ownerMessages.push(data),
      } as unknown as Parameters<typeof server.deps.hub.registerClient>[0];

      const memberSocket = {
        readyState: 1,
        send: (data: string) => memberMessages.push(data),
      } as unknown as Parameters<typeof server.deps.hub.registerClient>[0];

      server.deps.hub.registerClient(ownerSocket, {
        userId: LOCAL_OWNER_USER_ID,
        role: "owner",
      });
      server.deps.hub.registerClient(memberSocket, {
        userId: "member-1",
        role: "member",
      });

      server.deps.hub.notifyPluginSignal(
        "binary-auth",
        "ping",
        { n: 1 },
        { kind: "users", userIds: [] },
      );
      expect(ownerMessages).toHaveLength(0);
      expect(memberMessages).toHaveLength(0);

      server.deps.hub.notifyPluginSignal(
        "binary-auth",
        "ping",
        { n: 2 },
        { kind: "owner" },
      );
      expect(ownerMessages).toHaveLength(1);
      expect(memberMessages).toHaveLength(0);

      server.deps.hub.notifyPluginSignal(
        "binary-auth",
        "ping",
        { n: 3 },
        { kind: "users", userIds: ["member-1"] },
      );
      expect(ownerMessages).toHaveLength(1);
      expect(memberMessages).toHaveLength(1);

      expect(server.deps.hub.getOnlineUserIds()).toEqual(
        expect.arrayContaining([LOCAL_OWNER_USER_ID, "member-1"]),
      );
    } finally {
      await server.pluginService.stop();
      await rm(workDir, { recursive: true, force: true });
      await server.close();
    }
  });

  it("allows unattended background plugin RPCs and isolates plugin factories while keeping delegated member calls scoped", async () => {
    const server = await startTestServer();

    const workDir = await mkdtemp(
      join(tmpdir(), "omnyo-plugin-bg-rpc-scoping-"),
    );

    try {
      const { host } = seedHostSession(server.deps);
      seedPrimaryHost(server.deps, host.id);

      const { project } = seedProjectWithSource(server.deps, {
        hostId: host.id,
        path: "/tmp/plugin-sdk-bg-rpc-source",
      });

      const environment = seedEnvironment(server.deps, {
        hostId: host.id,
        projectId: project.id,
        path: "/tmp/plugin-sdk-bg-rpc-source",
      });

      const ownerThread = createThread(server.db, server.deps.hub, {
        projectId: project.id,
        environmentId: environment.id,
        providerId: "codex",
        status: "idle",
      });

      upsertTeamMember(server.db, {
        userId: "sdk-member",
        role: "member",
        membershipGeneration: 7,
        displayName: "SDK member",
        handle: "sdk-member",
      });

      const memberThread = createThread(server.db, server.deps.hub, {
        projectId: project.id,
        environmentId: environment.id,
        ownerUserId: "sdk-member",
        providerId: "codex",
        status: "idle",
      });

      server.pluginService.bindSdk({ baseUrl: server.baseUrl });

      for (const spec of [
        { name: "bg-caller", multiUser: false },
        { name: "multi-caller", multiUser: true },
        { name: "worker", multiUser: false },
        { name: "shared", multiUser: true },
      ]) {
        const rootDir = await writePlugin(workDir, {
          name: `omnyo-plugin-${spec.name}`,
          multiUser: spec.multiUser,
          serverSource: `export default function plugin() {}`,
        });

        expect((await server.pluginService.installPath(rootDir)).status).toBe(
          "running",
        );
      }

      const factoryProbeDir = await writePlugin(workDir, {
        name: "omnyo-plugin-factory-probe",
        serverSource: `
          export default async function plugin(api) {
            await api.sdk.projects.list();
          }
        `,
      });

      const factoryEntry = await runWithPluginSdkCaller(
        { user: null, surface: "plugin", membershipGeneration: null },
        () => server.pluginService.installPath(factoryProbeDir),
      );

      expect(factoryEntry.status).toBe("running");

      const readThreadResultSchema = z.object({
        id: z.string(),
        caller: z.unknown(),
        callerUser: z.unknown(),
      });

      const readThreadContract = defineRpcContract({
        readThread: {
          input: z.object({ threadId: z.string() }),
          output: readThreadResultSchema,
        },
      });

      for (const targetId of ["worker", "shared"] as const) {
        const targetApi = requireApi(server.pluginService, targetId);
        targetApi.rpc.register(readThreadContract, {
          readThread: async ({ threadId }, context) => {
            const thread = await targetApi.sdk.threads.get({ threadId });

            return {
              id: thread.id,
              caller: context.experimental_caller,
              callerUser: context.experimental_callerUser,
            };
          },
        });
      }

      const bgCallerApi = requireApi(server.pluginService, "bg-caller");

      await expect(
        bgCallerApi.sdk.plugins.callRpc({
          pluginId: "worker",
          method: "readThread",
          input: { threadId: ownerThread.id },
          outputSchema: readThreadResultSchema,
        }),
      ).resolves.toEqual({
        id: ownerThread.id,
        caller: { kind: "plugin", pluginId: "bg-caller" },
        callerUser: null,
      });

      await expect(
        bgCallerApi.sdk.plugins.callRpc({
          pluginId: "shared",
          method: "readThread",
          input: { threadId: ownerThread.id },
          outputSchema: readThreadResultSchema,
        }),
      ).resolves.toEqual({
        id: ownerThread.id,
        caller: { kind: "plugin", pluginId: "bg-caller" },
        callerUser: null,
      });

      const multiCallerApi = requireApi(server.pluginService, "multi-caller");
      const memberCaller = { userId: "sdk-member", role: "member" } as const;

      await runWithPluginSdkCaller(
        {
          user: memberCaller,
          surface: "app",
          membershipGeneration: 7,
        },
        async () => {
          await expect(
            multiCallerApi.sdk.plugins.callRpc({
              pluginId: "shared",
              method: "readThread",
              input: { threadId: memberThread.id },
              outputSchema: readThreadResultSchema,
            }),
          ).resolves.toEqual({
            id: memberThread.id,
            caller: { kind: "plugin", pluginId: "multi-caller" },
            callerUser: memberCaller,
          });

          await expect(
            multiCallerApi.sdk.plugins.callRpc({
              pluginId: "shared",
              method: "readThread",
              input: { threadId: ownerThread.id },
              outputSchema: readThreadResultSchema,
            }),
          ).rejects.toThrow(/Thread not found/);

          await expect(
            multiCallerApi.sdk.plugins.callRpc({
              pluginId: "worker",
              method: "readThread",
              input: { threadId: memberThread.id },
              outputSchema: readThreadResultSchema,
            }),
          ).rejects.toThrow(/HTTP 403:/);
        },
      );
    } finally {
      await server.pluginService.stop();
      await rm(workDir, { recursive: true, force: true });
      await server.close();
    }
  });
});
