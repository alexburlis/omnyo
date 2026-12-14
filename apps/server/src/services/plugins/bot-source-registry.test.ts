import type { BotSourceReader } from "@omnyo/plugin-sdk";
import { expect, it, vi } from "vitest";
import { createBotSourceRegistry } from "./bot-source-registry.js";

function installation(id: string) {
  return {
    id,
    sourceKind: "builtin" as const,
    sourceBuiltinName: id,
    rootDir: "/bundled/" + id,
    activeArtifactId: null,
    version: "1.0.0",
    enabled: true,
    removedAt: null,
    installedAt: 1,
  };
}

it("resolves only the current verified builtin, including during same-version activation", () => {
  const owner = installation("automations"),
    provider = installation("workspace-github");

  const live = new Map<string, object>();

  const catalog = [owner, provider].map((row) => ({
    name: row.id,
    pluginId: row.id,
  }));

  const registry = createBotSourceRegistry({
    catalog,
    checkScope: () => "allowed",
    activeGrantSession: () => true,
    installed: (id) => (id === owner.id ? owner : provider),
    active: (id) => ({ handle: live.get(id), status: "running" }),
  });

  const automation = registry.candidate(owner, owner);
  const review = () => automation.directory.inspect(provider.id, "0.2.3");

  const activate = (row: typeof provider, digest: string) => {
    const candidate = registry.candidate(row, row);
    const handle = {};
    candidate.bind(handle, digest);

    return { handle, ...candidate };
  };

  expect(review().kind).toBe("host-unavailable");
  const handle = {};
  automation.bind(handle, "automations");
  live.set(owner.id, handle);
  const a = activate(provider, "a");
  expect(automation.verifiedBuild()).toBe("automations");
  expect(a.verifiedBuild()).toBeNull();
  expect(automation.directory.activeGrantSession("owner", "session")).toBe(
    true,
  );
  expect(a.directory.activeGrantSession("owner", "session")).toBe(false);
  expect(review().kind).toBe("unavailable");
  live.set(provider.id, a.handle);
  expect(review()).toMatchObject({
    kind: "active",
    artifact: "a",
    adapter: null,
  });
  expect(a.directory.inspect(provider.id, "0.2.3").kind).toBe("untrusted");
  const b = activate(provider, "b");
  expect(review()).toMatchObject({ artifact: "a" });
  live.set(provider.id, b.handle);
  expect(a.verifiedBuild()).toBeNull();
  expect(b.verifiedBuild()).toBe("b");
  expect(review()).toMatchObject({ artifact: "b" });
  expect(automation.directory.inspect(provider.id, "1.1.0").kind).toBe(
    "incompatible",
  );
  provider.enabled = false;
  expect(review().kind).toBe("disabled");
  provider.enabled = true;
  provider.sourceBuiltinName = "different";
  expect(review().kind).toBe("untrusted");
  live.set(owner.id, activate(owner, "automations").handle);
  expect(review().kind).toBe("host-unavailable");
});

it("passes an immutable read only between the live registered issuer and Automations", async () => {
  const owner = installation("automations"),
    provider = installation("memory");

  const live = new Map<string, object>();

  const registry = createBotSourceRegistry({
    catalog: [owner, provider].map((row) => ({
      name: row.id,
      pluginId: row.id,
    })),
    installed: (id) => (id === owner.id ? owner : provider),
    active: (id) => ({ handle: live.get(id), status: "running" }),
    activeGrantSession: () => true,
    checkScope: () => "allowed",
  });

  const reader = vi.fn<BotSourceReader>(async () => ({
    state: "completed",
    receiptId: "one",
  }));

  const admission = registry.candidate(owner, owner);
  admission.directory.registerReader(reader);
  const source = registry.candidate(provider, provider);
  source.directory.register({
    contract: "scoped-read-v1",
    describe: async () => ({ kind: "denied" }),
    test: async () => {},
    read: async () => {
      throw new Error("Unexpected read");
    },
    cancel: async () => {},
    reconcile: async () => "unknown",
  });

  const input = {
    operationKey: "a",
    grantId: "g",
    grantRevision: 1,
    scope: {
      principalId: "owner",
      workspaceId: "workspace",
      profileId: "p",
      assignmentId: "a",
      generation: 1,
      assignmentRevision: 1,
      projectId: "web",
      hostId: "coordinator",
      audience: "private",
      rule: null,
      operation: "memory.read",
      purpose: "Review",
      accountId: "workspace",
      organizationId: "web",
      resourceId: "record",
      unattended: false,
    },
  };

  admission.bind(admission, "owner");
  source.bind(source, "issuer");
  live.set(owner.id, admission);
  await expect(source.directory.read(input)).rejects.toThrow();
  live.set(provider.id, source);
  expect(await source.directory.read(input)).toEqual({
    state: "completed",
    receiptId: "one",
  });
  expect(reader).toHaveBeenCalledWith("memory", input);
  expect(reader.mock.calls[0]?.[1]).not.toBe(input);
  const replacement = registry.candidate(provider, provider);
  replacement.bind(replacement, "issuer");
  live.set(provider.id, replacement);
  await expect(source.directory.read(input)).rejects.toThrow();
  expect(reader).toHaveBeenCalledOnce();
});

it.each(["omnyo--slack-bot", "omnyo--linear-bot", "tasks"])(
  "pins the active Automations identity for %s without exposing adapters",
  (id) => {
    const owner = installation("automations");

    const peer = {
      ...installation(id),
      sourceBuiltinName: id.replace(/^omnyo--/u, ""),
    };

    const other = installation("workspace-github");
    const rows = [owner, peer, other];
    const live = new Map<string, object>();

    const registry = createBotSourceRegistry({
      catalog: rows.map((row) => ({
        name: row.sourceBuiltinName,
        pluginId: row.id,
      })),
      installed: (id) => rows.find((row) => row.id === id),
      active: (id) => ({ handle: live.get(id), status: "running" }),
      activeGrantSession: () => true,
      checkScope: () => "allowed",
    });

    function activate(row: typeof owner) {
      const candidate = registry.candidate(row, row);
      const handle = {};
      candidate.bind(handle, row.id);
      live.set(row.id, handle);

      return candidate.directory;
    }

    const source = activate(peer);
    const current = () => source.inspect(owner.id, "0.1.0");
    expect(current().kind).toBe("unavailable");
    const automation = activate(owner);
    automation.register({
      contract: "scoped-read-v1",
      describe: async () => ({ kind: "denied" }),
      test: async () => {},
      read: async () => {
        throw new Error("Unexpected read");
      },
      cancel: async () => {},
      reconcile: async () => "unknown",
    });
    const value = current();
    expect(value).toMatchObject({
      kind: "active",
      pluginId: owner.id,
      adapter: null,
    });
    expect(automation.inspect(owner.id, "0.1.0")).toMatchObject({
      adapter: { contract: "scoped-read-v1" },
    });
    expect(activate(other).inspect(owner.id, "0.1.0").kind).toBe("untrusted");
    expect(source.inspect(other.id, "0.1.0").kind).toBe("untrusted");
    activate(owner);
    const replacement = current();
    expect(replacement.kind).toBe("active");

    if (value.kind === "active" && replacement.kind === "active")
      expect(replacement.registrationId).not.toBe(value.registrationId);
    owner.enabled = false;
    expect(current().kind).toBe("disabled");
    owner.enabled = true;
    activate(peer);
    expect(current().kind).toBe("host-unavailable");
  },
);
