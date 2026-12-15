import { webhookMigration } from "./bot-webhooks.js";
import { mentionWorkerMigration } from "./github-mention-owner.js";
import { connectorEventMigration } from "./bot-connector-owner.js";
import { connectorSetupMigration } from "./connector-issuers.js";
import { webhookActionMigration } from "./webhook-owners.js";
import { afterEach, expect, it, vi } from "vitest";
import type { PluginApi } from "@omnyo/plugin-sdk";
import {
  connectorFixture,
  createFakePluginHost,
} from "./bot-connector-fixture.js";
import type {
  ConnectorOwners,
  registerConnectorRuntime,
} from "./connector-runtime.js";
import { replyView } from "./bot-connector-contract.js";
import { connectorMigration } from "./bot-connector-intake.js";
import { profileMigration } from "./bot-profile-store.js";
import { botAccessMigration } from "./bot-access-store.js";
import { installAutomations } from "./server.js";

type Runtime = ReturnType<typeof registerConnectorRuntime>;

const hosts: ReturnType<typeof createFakePluginHost>[] = [];

afterEach(async () => {
  for (const host of hosts.splice(0)) await host.harness.dispose();
});

it.each(["github", "slack"] as const)(
  "keeps a single %s outbox through replacement without opening a transport",
  async (connector) => {
    const f = connectorFixture();
    f.event.connector = connector;
    f.route.intake.operation = connector + ".events.receive";
    const expiresAt = Date.now() + 600000;
    f.current.validUntil = expiresAt;
    f.event.expiresAt = expiresAt;
    f.route.intake.expiresAt = expiresAt;
    f.target.grant.expiresAt = expiresAt;

    const context = {
      ...f.context,
      experimental_humanActionContext: {
        ...f.context.experimental_humanActionContext!,
        expiresAt,
      },
    };

    let ready = false;
    const runtimes: Runtime[] = [];
    const detach = vi.fn();

    const owner: ConnectorOwners = {
      access: f.access,
      attach(runtime) {
        runtimes.push(runtime);

        return detach;
      },
    };

    const attachReader = vi.fn();

    const activate = async (api: PluginApi) => {
      const storage = api.storage;
      await installAutomations(
        {
          ...api,
          experimental_connectorReady: () => ready,
          experimental_botSources: {
            registerReader: attachReader,
            read: async () => ({ state: "held" }),
            checkScope: () => "allowed",
            activeGrantSession: () => false,
            register: () => {
              throw new Error("No replacement registration");
            },
            inspect: () => ({ kind: "missing", publisher: "fixture" }),
          },
          storage: {
            ...storage,
            migrate(db, steps) {
              if (!steps.includes(connectorMigration))
                return storage.migrate(db, steps);
              expect(
                steps.filter((s) => s === connectorMigration),
              ).toHaveLength(1);
              expect(steps.indexOf(profileMigration)).toBeGreaterThan(-1);
              expect(steps.indexOf(botAccessMigration)).toBeGreaterThan(
                steps.indexOf(profileMigration),
              );
              expect(steps.indexOf(connectorMigration)).toBeGreaterThan(
                steps.indexOf(botAccessMigration),
              );
              storage.migrate(db, steps);
            },
          },
        },
        undefined,
        () => owner,
      );
    };

    const host = createFakePluginHost({ pluginId: "automations" });
    hosts.push(host);
    await activate(host.api);
    expect(attachReader).toHaveBeenCalledOnce();
    const before = runtimes[0]!;
    const methods = host.harness.registrations.rpcMethods;
    expect(methods.filter((m) => m === "bot_reply_read")).toHaveLength(1);
    expect(methods.includes("botConnectors.slack.transport")).toBe(false);
    expect(methods.includes("botConnectors.linear.transport")).toBe(false);
    expect(
      host.harness.registrations.httpRoutes.filter(
        (r) => r.path === "/webhooks/:hookId",
      ),
    ).toHaveLength(0);
    expect(() => before.stage(f.event)).toThrow();
    ready = true;

    if (connector === "github") {
      expect(() => before.stage(f.event)).toThrow(
        "No verified connector route.",
      );
      f.event.kind = "check";
      f.current.kinds = ["check"];
    }

    before.stage(f.event);
    const [request] = before.pending();
    expect(request).toBeTruthy();
    const next = await host.harness.reload(activate);
    hosts.splice(hosts.indexOf(host), 1, next);
    expect(detach).toHaveBeenCalledOnce();
    expect(attachReader).toHaveBeenCalledTimes(2);
    expect(await before.dispatch(request!)).toBe("held");
    expect(before.pending()).toEqual([]);
    expect(() => before.stage(f.event)).toThrow("Intake paused.");
    expect(() => before.draft(request!, "Old draft")).toThrow(
      "Reply unavailable.",
    );
    const after = runtimes[1]!;
    expect(after.pending()).toEqual([request]);
    f.revoked.add("read");
    expect(await after.dispatch(request!)).toBe("held");
    f.revoked.clear();
    expect(await after.dispatch(request!)).toBe("admitted");
    expect(await after.dispatch(request!)).toBe("admitted");
    expect(f.starts).toEqual([request]);
    expect(f.calls).toEqual([]);
    const replyId = after.draft(request!, "Private result");
    const { harness } = next;

    const read = async () =>
      replyView.parse(
        await harness.callRpc("bot_reply_read", { replyId }, context),
      );

    const draft = await read();
    await expect(
      harness.callRpc(
        "bot_reply_read",
        { replyId },
        {
          ...context,
          experimental_callerUser: { userId: "other", role: "owner" },
        },
      ),
    ).rejects.toThrow();

    if (connector === "github") {
      expect(draft.review).toBeNull();
      expect(draft.hold).toBe("private");

      return;
    }

    const digest = draft.review!.digest;

    const change = (action: string, version: number) =>
      harness.callRpc(
        "bot_reply_change",
        { action, replyId, version, digest },
        context,
      );

    await change("approve", draft.version);
    expect(f.calls).toEqual([]);
    const approved = await read();
    await change("send", approved.version);
    const held = await read();
    expect(held.delivery.phase).toBe("uncertain");
    const restored = await harness.reload(activate);
    hosts.splice(hosts.indexOf(next), 1, restored);
    expect(
      await restored.harness.callRpc("bot_reply_read", { replyId }, context),
    ).toEqual(held);
    await expect(
      restored.harness.callRpc(
        "bot_reply_change",
        {
          replyId,
          version: held.version,
          action: "send",
          digest,
        },
        context,
      ),
    ).rejects.toThrow();
    expect(f.calls).toHaveLength(1);
    expect(f.calls[0]!.intent).toMatchObject({
      destination: f.target,
      body: draft.body,
    });
  },
);

it.each([0, 1, 2, 3, 4, 5, 6, 7])(
  "keeps a single outbox and the other issuers live through replacement, mask %i",
  async (mask) => {
    const f = connectorFixture();
    f.event.connector = "github";
    f.route.intake.operation = "github.events.receive";
    const expiresAt = Date.now() + 600000;
    f.current.validUntil = expiresAt;
    f.event.expiresAt = expiresAt;
    f.route.intake.expiresAt = expiresAt;
    let ready = false;
    const runtimes: Runtime[] = [];
    const detach = vi.fn();

    const owner: ConnectorOwners = {
      access: f.access,
      attach(runtime) {
        runtimes.push(runtime);

        return detach;
      },
    };

    const directory = { inspect: () => ({ kind: "missing" }) };

    if (mask & 1)
      owner.slack = {
        directory,
        transport: () => null,
        reserveSlackRequest: vi.fn(),
      };

    if (mask & 2)
      owner.linear = {
        directory,
        installations: () => [],
        reserveLinearRequest: vi.fn(),
      };

    if (mask & 4)
      owner.webhooks = {
        reviewed: () => null,
        canInspect: () => false,
        reserveAction: vi.fn(),
      };
    const attachReader = vi.fn();

    const activate = async (api: PluginApi) => {
      const storage = api.storage;
      await installAutomations(
        {
          ...api,
          experimental_connectorReady: () => ready,
          experimental_botSources: {
            registerReader: attachReader,
            read: async () => ({ state: "held" }),
            checkScope: () => "allowed",
            activeGrantSession: () => false,
            register: () => {
              throw new Error("No replacement registration");
            },
            inspect: () => ({ kind: "missing", publisher: "fixture" }),
          },
          storage: {
            ...storage,
            migrate(db, steps) {
              if (!steps.includes(connectorMigration))
                return storage.migrate(db, steps);
              expect(
                steps.filter((s) => s === connectorMigration),
              ).toHaveLength(1);
              expect(steps.indexOf(profileMigration)).toBeGreaterThan(-1);
              expect(steps.indexOf(botAccessMigration)).toBeGreaterThan(
                steps.indexOf(profileMigration),
              );
              expect(steps.indexOf(connectorMigration)).toBeGreaterThan(
                steps.indexOf(botAccessMigration),
              );
              const first = steps.indexOf(connectorMigration);
              expect(steps.slice(first, first + 7)).toEqual([
                connectorMigration,
                connectorEventMigration,
                connectorSetupMigration,
                mentionWorkerMigration,
                expect.stringContaining(
                  "CREATE TABLE bot_investigation_publications",
                ),
                webhookMigration,
                webhookActionMigration,
              ]);
              expect(steps.filter((s) => s === webhookMigration)).toHaveLength(
                1,
              );
              storage.migrate(db, steps);
            },
          },
        },
        undefined,
        () => owner,
      );
    };

    const host = createFakePluginHost({ pluginId: "automations" });
    hosts.push(host);
    await activate(host.api);
    expect(attachReader).toHaveBeenCalledOnce();
    const before = runtimes[0]!;
    const methods = host.harness.registrations.rpcMethods;
    expect(methods.filter((m) => m === "bot_reply_read")).toHaveLength(1);
    expect(methods.includes("botConnectors.slack.transport")).toBe(
      Boolean(mask & 1),
    );
    expect(methods.includes("botConnectors.linear.transport")).toBe(
      Boolean(mask & 2),
    );
    expect(
      host.harness.registrations.httpRoutes.filter(
        (r) => r.path === "/webhooks/:hookId",
      ),
    ).toHaveLength(mask & 4 ? 1 : 0);
    expect(() => before.stage(f.event)).toThrow();
    ready = true;

    expect(() => before.stage(f.event)).toThrow("No verified connector route.");
    f.event.kind = "check";
    f.current.kinds = ["check"];
    before.stage(f.event);
    const [request] = before.pending();
    expect(request).toBeTruthy();
    const next = await host.harness.reload(activate);
    hosts.splice(hosts.indexOf(host), 1, next);
    expect(detach).toHaveBeenCalledOnce();
    expect(attachReader).toHaveBeenCalledTimes(2);
    expect(await before.dispatch(request!)).toBe("held");
    const after = runtimes[1]!;
    expect(after.pending()).toEqual([request]);
    f.revoked.add("read");
    expect(await after.dispatch(request!)).toBe("held");
    f.revoked.clear();
    expect(await after.dispatch(request!)).toBe("admitted");
    expect(await after.dispatch(request!)).toBe("admitted");
    expect(f.starts).toEqual([request]);
    expect(f.calls).toEqual([]);
  },
);

it("upgrades the shared inbox without replacing staged requests or approved reply text", async () => {
  const clean = createFakePluginHost({ pluginId: "automations" });
  const previous = createFakePluginHost({ pluginId: "automations" });
  hosts.push(clean, previous);
  let history: string[] = [];
  await installAutomations({
    ...clean.api,
    storage: {
      ...clean.api.storage,
      migrate(db, steps) {
        if (steps.includes(connectorMigration)) history = [...steps];
        clean.api.storage.migrate(db, steps);
      },
    },
  });
  const prefix = history.indexOf(mentionWorkerMigration);
  expect(prefix).toBeGreaterThan(history.indexOf(connectorMigration));
  const f = connectorFixture();
  const storage = previous.api.storage;
  const db = storage.database();
  storage.migrate(db, history.slice(0, prefix));
  const original = f.open(db);
  const replyId = original.seed();
  const proposal = await original.read(replyId);
  await original.change({
    action: "approve",
    replyId,
    version: proposal.version,
    digest: proposal.review!.digest,
  });
  const reviewed = await original.read(replyId);
  const next = { ...f.event, eventId: "new-delivery", objectId: "new-message" };
  original.stage(next);
  const staged = original.pending();
  expect(staged).toHaveLength(1);
  db.close();

  const upgrade = async (api: PluginApi) => {
    await installAutomations(api);
  };

  const replaced = await previous.harness.reload(upgrade);
  hosts.splice(hosts.indexOf(previous), 1, replaced);
  const upgraded = replaced.api.storage.database();
  const current = f.open(upgraded);
  current.stage(next);
  expect(current.pending()).toEqual(staged);
  expect(await current.read(replyId)).toEqual(reviewed);
  expect(f.calls).toEqual([]);
  expect(f.starts).toHaveLength(1);

  const ledger = (db: typeof upgraded) =>
    db
      .prepare("SELECT id, statement_hash FROM _plugin_migrations ORDER BY id")
      .all();

  expect(ledger(upgraded)).toEqual(ledger(clean.api.storage.database()));
  expect(upgraded.pragma("foreign_key_check")).toEqual([]);
});
