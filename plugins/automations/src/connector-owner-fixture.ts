import { routeFor, type LiveConnectors } from "./connector-issuers.js";
import { expect, vi } from "vitest";
import type {
  PluginApi,
  BotSourceAdapter,
  ExperimentalPluginRpcHandlerContext as Context,
} from "@omnyo/plugin-sdk";
import { createFakePluginHost } from "@omnyo/plugin-sdk/testing";
import { accessView, type AccessRequest } from "./bot-access-contract.js";
import { setupContract } from "./connector-setup-contract.js";
import { installAutomations } from "./server.js";

type Host = ReturnType<typeof createFakePluginHost>;

type Directory = NonNullable<PluginApi["experimental_botSources"]>;

export async function activeConnectorHost(
  host: Host,
  id: string,
  now = Date.now(),
  owners?: Parameters<typeof installAutomations>[2],
) {
  let active = true;
  let adapter: BotSourceAdapter | undefined;
  let generation = 0;

  const directory: Directory = {
    activeGrantSession: (p, s) => p === "owner" && s === "session",
    registerReader() {},
    register(a) {
      if (adapter) throw new Error("Duplicate source");
      adapter = a;
      generation++;
    },
    read: async () => ({ state: "held" }),
    checkScope: () => "allowed",
    inspect: (p) =>
      p === id && active && adapter
        ? {
            kind: "active",
            pluginId: id,
            registrationId: "reg" + generation,
            version: "1.0.0",
            artifact: "generation",
            publisher: "Omnyo",
            adapter,
          }
        : { kind: "missing", publisher: "Omnyo" },
  };

  await installAutomations(
    {
      ...host.api,
      experimental_botSources: directory,
      experimental_connectorReady: () => true,
    },
    undefined,
    owners,
  );
  const db = host.api.storage.database();
  db.prepare(
    "INSERT INTO bot_profiles VALUES('bot','owner-scope','active',1,1,'reviewer')",
  ).run();
  db.prepare(
    "INSERT INTO bot_assignments VALUES ('a','bot','web',1,1,'active',NULL,NULL,?)",
  ).run(
    JSON.stringify({
      instructions: "",
      pinned: false,
      hostId: "host",
      providerId: null,
      model: null,
      reasoning: null,
      ceiling: "schedule",
      backgroundLimit: 2,
    }),
  );

  const ctx: Context = {
    experimental_caller: { kind: "client" },
    callerSurface: "app",
    experimental_signal: new AbortController().signal,
    experimental_callerUser: { userId: "owner", role: "owner" },
    experimental_humanActionContext: {
      sessionId: "session",
      ownerKey: "owner-scope",
      ownerInteractive: true,
      ownerAdminInteractive: true,
      expiresAt: now + 60000,
    },
  };

  const call = (method: string, input: unknown) =>
    host.harness.callRpc(method, input, ctx);

  async function grant(
    install: Pick<
      AccessRequest["scope"],
      "connector" | "operation" | "resourceId" | "accountId" | "organizationId"
    >,
    name = "install-a",
  ) {
    const key = { operationId: name, projectId: "web", revision: 1 };
    await call("bot_access_save", {
      ...key,
      required: true,
      scope: {
        profileId: "bot",
        workspaceId: "owner-scope",
        assignmentId: "a",
        generation: 1,
        assignmentRevision: 1,
        audience: "private",
        hostId: "host",
        purpose: "Private request",
        unattended: true,
        rule: {
          id: "installation-" + install.connector!.installationId,
          revision: 1,
        },
        ...install,
      },
    });

    const review = async () =>
      accessView.parse(await call("bot_access_review", key));

    async function enable() {
      const pending = await review();
      expect(pending.status).toBe("review");

      const granted = accessView.parse(
        await call("bot_access_allow", {
          ...key,
          reviewId: pending.connection!.reviewId,
          duration: "rule",
          expiresAt: now + 60000,
        }),
      );

      expect(granted.status).toBe("ready");

      const inspect = async (command: object) =>
        setupContract.bot_connector_setup.output.parse(
          await call("bot_connector_setup", { ...key, command }),
        );

      const toggle = (kind: "pause" | "enable", version: string) =>
        inspect({ kind, version, reviewId: granted.connection!.reviewId });

      const paused = await inspect({ kind: "status" });
      expect(paused.state).toBe("paused");

      const enabled = await toggle("enable", paused.version);

      return {
        inspect: () => inspect({ kind: "status" }),
        pause: () => toggle("pause", enabled.version),
        async pauseCurrent() {
          const current = await review();
          const status = await inspect({ kind: "status" });

          return inspect({
            kind: "pause",
            version: status.version,
            reviewId: current.connection!.reviewId,
          });
        },
      };
    }

    return { key, review, enable };
  }

  async function run(name: string, condition: () => boolean) {
    const { controller, done } = host.harness.runService(name);

    try {
      await vi.waitFor(() => expect(condition()).toBe(true), {
        timeout: 2000,
        interval: 10,
      });
    } finally {
      controller.abort();
      await done;
    }
  }

  function pair(peer: Host) {
    peer.api.onDispose(() => {
      adapter = undefined;
    });

    for (const [from, to] of [
      [host, peer],
      [peer, host],
    ] as const)
      from.harness.sdk.stub(
        "plugins.callRpc",
        async ({
          pluginId,
          method,
          input,
          outputSchema,
        }: {
          pluginId: string;
          method: string;
          input: unknown;
          outputSchema: { parse(i: unknown): unknown };
        }) => {
          expect(pluginId).toBe(to.api.pluginId);

          return outputSchema.parse(
            await to.harness.callRpc(method, input, {
              experimental_caller: {
                kind: "plugin",
                pluginId: from.api.pluginId,
              },
            }),
          );
        },
      );

    return {
      ...peer.api,
      experimental_connectorReady: () => true,
      experimental_botSources: directory,
    };
  }

  const admitted = () =>
    !!db.prepare("SELECT request FROM bot_connector_private").get();

  return {
    grant,
    db,
    directory,
    ctx,
    restore: () => {
      active = true;
    },
    pair,
    run,
    call,
    dispatch: () => run("bot-connector-sweep", admitted),
    remove: () => {
      active = false;
    },
  };
}

export async function reviewedInbox(host: Host) {
  const now = Date.now();
  let member = true;
  const id = "omnyo--slack-bot";

  const adapter: BotSourceAdapter = {
    contract: "scoped-read-v1",
    async describe(scope) {
      return {
        kind: "connected",
        accountId: scope.accountId,
        organizationId: scope.organizationId,
        resourceId: scope.resourceId,
        accountLabel: "Bot",
        resourceLabel: "Builds",
        connectionRevision: "r1",
        operations: [scope.operation],
        validatedAt: now,
        validUntil: now + 60000,
      };
    },
    async read() {
      throw new Error("No ordinary reads.");
    },
    async test() {
      throw new Error("No tests.");
    },
    async cancel() {
      throw new Error("No pending read.");
    },
    async reconcile() {
      return "unknown";
    },
  };

  let registry: LiveConnectors | undefined;

  const fixture = await activeConnectorHost(host, id, now, (access, live) => {
    registry = live;
    live.register("slack", (b, e) =>
      !member
        ? null
        : {
            status: "ready",
            validUntil: now + 60000,
            route: routeFor(b, e.actorId),
            installationId: e.installationId,
            connectionId: e.connectionId,
            workspaceId: e.workspaceId,
            conversation: e.conversation,
            objectRevision: e.revision,
            actors: b.config.actors,
            kinds: b.config.events,
            execution: "read-only",
            destination: null,
          },
    );

    return { access };
  });

  const live = registry!;
  fixture.directory.register(adapter);

  const { key } = await fixture.grant({
    operation: "slack.events.receive",
    resourceId: "D1",
    accountId: "U1",
    organizationId: "T1",
    connector: {
      installationId: "app-T1",
      connectionId: "inbox",
      credentialKey: "configured",
      actors: ["U2"],
      events: ["dm"],
      details: {},
    },
  });

  return {
    ...fixture,
    key,
    now,
    live,
    membership: (current: boolean) => {
      member = current;
    },
  };
}
