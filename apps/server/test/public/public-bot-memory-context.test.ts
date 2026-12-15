import { fileURLToPath } from "node:url";

import {
  dispatchWithMemory,
  requireCurrentContext,
  type ProtectedDelivery,
  type ProtectedEnvelope,
  type MemoryBoundary,
} from "../../src/services/threads/bot-memory-context.js";

import { z } from "zod";
import { describe, expect, it, vi } from "vitest";
import { createFakePluginHost } from "@omnyo/plugin-sdk/testing";
import type { PluginApi } from "@omnyo/plugin-sdk";
import { createBotSourceRegistry } from "../../src/services/plugins/bot-source-registry.js";

const owner = {
  experimental_callerUser: { userId: "local-owner", role: "owner" as const },
  callerSurface: "app" as const,
  experimental_humanActionContext: {
    sessionId: "review",
    ownerKey: "workspace",
    ownerInteractive: true as const,
    ownerAdminInteractive: true,
    expiresAt: Date.now() + 600000,
  },
};

const load = (file: string) =>
  vi.importActual<{ default(api: PluginApi): Promise<void> }>(
    new URL("../../../../" + file + ".ts", import.meta.url).pathname,
  );

it("activates private knowledge only for this workspace and current project on both installed plugins", async () => {
  const [automations, memory] = await Promise.all([
    load("plugins/automations/src/server"),
    load("plugins/memory/server"),
  ]);

  let visible = true;

  const rows = ["automations", "memory"].map((id) => ({
    id,
    sourceKind: "builtin" as const,
    sourceBuiltinName: id,
    rootDir: "/builtin/" + id,
    version: "1.0.0",
    activeArtifactId: null,
    installedAt: 1,
    enabled: true,
    removedAt: null,
  }));

  const live = new Map<string, object>();

  const registry = createBotSourceRegistry({
    catalog: rows.map(({ id }) => ({ pluginId: id, name: id })),
    installed: (id) => rows.find((r) => r.id === id),
    active: (id) => ({ handle: live.get(id), status: "running" }),
    knowledgeCore: {
      project: (userId, id) =>
        userId === "local-owner" && id === "web" ? "Web" : null,
      protectedThread: (id) => id === "protected",
      readerOwner: () => null,
    },
    checkScope: (scope) =>
      visible &&
      scope.projectId === "web" &&
      scope.hostId === "coordinator" &&
      scope.principalId === "local-owner"
        ? "allowed"
        : "host-policy",
    activeGrantSession: (id, session) =>
      id === "local-owner" && session === "review",
  });

  const bots = createFakePluginHost({ pluginId: "automations" });
  const knowledge = createFakePluginHost({ pluginId: "memory" });
  const target = { projectId: "web", assignmentId: "a", generation: 1 };

  const destinations = () =>
    knowledge.harness.callRpc("botMemoryTargets", null, owner);

  const list = () =>
    knowledge.harness.callRpc("botMemoryList", { target, query: {} }, owner);

  try {
    const reader = registry.candidate(rows[0]!, rows[0]!);
    const issuer = registry.candidate(rows[1]!, rows[1]!);
    await memory.default({
      ...knowledge.api,
      experimental_botSources: issuer.directory,
    });
    issuer.bind(knowledge.api, "memory-build");
    live.set("memory", knowledge.api);
    await expect(destinations()).rejects.toThrow();
    await automations.default({
      ...bots.api,
      experimental_botSources: reader.directory,
    });
    expect(reader.directory.knowledge).toBeUndefined();
    reader.bind(bots.api, "automation-build");
    live.set("automations", bots.api);
    const db = bots.api.storage.database();
    db.prepare(
      "INSERT INTO bot_profiles VALUES('reviewer','workspace','active',1,1,'reviewer')",
    ).run();
    db.prepare("INSERT INTO bot_roles VALUES('reviewer',1,?)").run(
      JSON.stringify({
        name: "Reviewer",
        role: "Watch changes",
        handle: "reviewer",
        playbook: "",
        skills: [],
      }),
    );
    db.prepare(
      "INSERT INTO bot_assignments VALUES('a','reviewer','web',1,1,'active',NULL,NULL,?)",
    ).run(
      JSON.stringify({
        instructions: "",
        pinned: false,
        hostId: "mac",
        providerId: null,
        model: null,
        reasoning: null,
        ceiling: "interactive",
        backgroundLimit: 0,
      }),
    );

    expect(await destinations()).toEqual([
      { target, name: "Reviewer", project: "Web" },
    ]);

    const elsewhere = {
      ...owner,
      experimental_humanActionContext: {
        ...owner.experimental_humanActionContext,
        ownerKey: "other",
      },
    };

    expect(
      await knowledge.harness.callRpc("botMemoryTargets", null, elsewhere),
    ).toEqual([]);
    await expect(
      knowledge.harness.callRpc(
        "botMemoryList",
        { target, query: {} },
        elsewhere,
      ),
    ).rejects.toThrow();

    const draft = {
      subject: "Web",
      property: "Build",
      kind: "fact",
      value: "Use pnpm",
      summary: "Use pnpm",
      conditions: "",
      exception: "",
      expected: null,
      reason: "Owner correction",
    };

    const invoke = (method: string, input: unknown) =>
      knowledge.harness.callRpc(method, input, owner);

    const intent = await invoke("botMemoryDraft", { target, draft });

    const altered = z
      .looseObject({
        outputs: z.array(
          z.looseObject({ fact: z.looseObject({ details: z.string() }) }),
        ),
      })
      .parse(intent);

    altered.outputs[0]!.fact.details = "Unreviewed detail";
    await expect(
      invoke("botMemoryPreview", { target, intent: altered }),
    ).rejects.toThrow("Review the original fact");

    const { digest } = z
      .object({ digest: z.string() })
      .parse(await invoke("botMemoryPreview", { target, intent }));

    const commit = {
      target,
      intent,
      digest,
      resolve: [],
      operationKey: crypto.randomUUID(),
    };

    const saved = await invoke("botMemoryConfirm", commit);
    expect(await invoke("botMemoryConfirm", commit)).toEqual(saved);
    expect(await list()).toMatchObject({ total: 1 });

    const setMembership = (
      membershipGeneration: number,
      role: "owner" | "member" = "owner",
    ) =>
      knowledge.harness.experimental_setTeamMembers([
        {
          userId: "local-owner",
          membershipGeneration,
          role,
          displayName: "Owner",
          handle: "owner",
          avatarUrl: null,
          githubLogin: null,
        },
      ]);

    setMembership(0);

    const scope = {
      ...target,
      profileId: "reviewer",
      workspaceId: "workspace",
      ownerId: "local-owner",
      assignmentRevision: 1,
      roleRevision: 1,
      audienceId: "private",
      audienceEpoch: 0,
    };

    const reflection = reader.directory.maintenanceMemory!;
    const read = () => reflection.read(scope, null);

    expect(await invoke("botLearningSettings", { target })).toMatchObject({
      effective: { automatic: false, reflection: false },
      allowed: { reflection: true },
      canChange: true,
    });
    expect(() => read()).toThrow();
    await invoke("botLearningChange", {
      target,
      expected: 0,
      values: {
        remember: true,
        automatic: false,
        recall: true,
        reflection: true,
      },
    });

    expect(read()).toMatchObject({
      policy: 1,
      groups: [{ facts: [{ value: "Use pnpm" }] }],
    });
    expect(() => reflection.read({ ...scope, generation: 2 }, null)).toThrow();
    expect(() =>
      reflection.read({ ...scope, assignmentRevision: 2 }, null),
    ).toThrow();
    setMembership(0, "member");
    expect(() => read()).toThrow();
    setMembership(1);
    expect(() => read()).toThrow();
    expect(reflection.read({ ...scope, audienceEpoch: 1 }, null)?.policy).toBe(
      1,
    );

    db.prepare("UPDATE bot_assignments SET state='paused' WHERE id='a'").run();
    expect(() =>
      reflection.read({ ...scope, audienceEpoch: 1 }, null),
    ).toThrow();
    db.prepare("UPDATE bot_assignments SET state='active' WHERE id='a'").run();
    visible = false;
    expect(() =>
      reflection.read({ ...scope, audienceEpoch: 1 }, null),
    ).toThrow();
    expect(await destinations()).toEqual([]);
    await expect(list()).rejects.toThrow();
    visible = true;
    db.prepare("UPDATE bot_assignments SET state='removed' WHERE id='a'").run();
    await expect(list()).rejects.toThrow();
    db.prepare(
      "UPDATE bot_assignments SET state='active',generation=2 WHERE id='a'",
    ).run();
    expect(
      await invoke("botMemoryList", {
        target: { ...target, generation: 2 },
        query: {},
      }),
    ).toMatchObject({ total: 0 });
    live.delete("automations");
    await expect(destinations()).rejects.toThrow();
    live.set("automations", bots.api);
    live.delete("memory");
    expect(read()).toBeNull();
    await expect(destinations()).rejects.toThrow();
  } finally {
    await knowledge.harness.lifecycle.dispose();
    await bots.harness.lifecycle.dispose();
  }
});

const memoryPath = fileURLToPath(
  new URL("../../../../plugins/memory/bot-memory-fixture.ts", import.meta.url),
);

const { fixture, space, permitted } = await import(memoryPath);

const turnPath = fileURLToPath(
  new URL("../../../../plugins/memory/bot-memory-turn.ts", import.meta.url),
);

const { saveSettings } = await import(turnPath);

function recordingWorker() {
  let db = fixture();
  saveSettings(db.library.db, db.access, permitted, 0, {
    ...permitted,
    reflection: false,
  });
  expect(db.learn("A")).toMatchObject([{ outcome: "saved" }]);
  const sent: ProtectedEnvelope[] = [];
  const stopped: string[] = [];
  let contextId = "original";
  let fresh = true;
  let revision = 0;
  let installed = true;
  let clean = true;
  let name = "B";
  let scopeDigest = "owner";
  let checkpoint: string | null = null;

  const owners: ProtectedDelivery = {
    resolve(): MemoryBoundary {
      const current = db.context(name, contextId);

      return {
        binding: {
          contextId,
          threadId: "private",
          requestId: name,
          turnId: name,
          scopeDigest,
        },
        memory: installed
          ? { kind: "ready", service: current }
          : { kind: "disabled" },
        isolated: true,
        nativeMemoryDisabled: true,
        requiresKnowledge: false,
        current: () => true,
        route: fresh
          ? { kind: "fresh" }
          : { kind: "resume", scopeDigest: "owner", memoryRequired: true },
      };
    },
    interrupt(binding) {
      stopped.push(binding.contextId);
    },
    clear() {
      if (!clean) return false;
      contextId = "clean" + ++revision;
      fresh = true;

      return true;
    },
    freshInputs() {
      return {
        role: "Reviewer",
        question: "Diagnose the missing input",
        evidence: [],
        space,
        ...(checkpoint
          ? {
              checkpoint: {
                objective: "test",
                revision: "one",
                result: checkpoint,
                openQuestion: null,
                nextCheck: "test",
                artifacts: [],
              },
            }
          : {}),
      };
    },
    async send(envelope) {
      sent.push(envelope);
      fresh = false;

      return {
        requestId: envelope.requestId,
        contextId: envelope.contextId,
        accepted: true,
      };
    },
  };

  return {
    owners,
    stopped,
    sent,
    data: () => db,
    resume(next: string) {
      db = fixture(db.capture());
      name = next;
      checkpoint = "old cached summary";
    },
    disable() {
      installed = false;
    },
    noClear() {
      clean = false;
    },
    switchAudience() {
      scopeDigest = "other";
      db.access.scope = { ...db.access.scope, audience: "other", epoch: 2 };
    },
  };
}

describe("protected turn delivery with scoped SQLite knowledge", () => {
  it("rechecks the original head after equal text returns and clears provider history on forget", async () => {
    const w = recordingWorker();
    expect((await dispatchWithMemory(w.owners)).kind).toBe("sent");
    const a = w.data().library.store.list(w.data().access).items[0];
    const head = { id: a.id, version: 1, deletionGeneration: 0 };
    expect(w.sent[0]?.sources[0]?.text).toContain(head.id + "@1");
    expect(w.sent[0]?.nativeMemory).toBe(false);
    const cached = w.owners.resolve();
    requireCurrentContext(cached, w.owners.interrupt);

    const next = w.data().save({ ...a.fact, value: "different" }, head)
      .heads[0];

    w.data().save(a.fact, next);
    expect(() => requireCurrentContext(cached, w.owners.interrupt)).toThrow(
      /clean context/,
    );
    w.resume("C");
    expect(w.data().context("B", "original").receipt().items).toEqual([]);
    expect(await dispatchWithMemory(w.owners)).toMatchObject({
      kind: "sent",
      cleared: true,
    });
    expect(w.sent[1]?.resume).toBe(false);
    const actual = JSON.stringify(w.sent[1]);
    expect(actual).not.toContain("old cached summary");
    expect(actual).not.toContain(head.id + "@1");
    expect(actual.split(head.id + "@3")).toHaveLength(2);
    w.data().commit({ kind: "forget", head: { ...head, version: 3 } });
    w.resume("D");
    await dispatchWithMemory(w.owners);
    expect(w.sent).toHaveLength(3);
    expect(w.sent[2]).toMatchObject({ resume: false, sources: [] });
    expect(JSON.stringify(w.sent[2])).not.toContain("fixture");
    expect(w.data().learn("replay")).toEqual([{ outcome: "ignored" }]);
    w.data().library.db.close();
  });

  it.each(["removed", "disabled", "audience"] as const)(
    "holds when %s and the route cannot clear",
    async (reason) => {
      const w = recordingWorker();
      await dispatchWithMemory(w.owners);
      w.resume("C");

      if (reason === "disabled") w.disable();

      if (reason === "audience") w.switchAudience();

      if (reason === "removed") w.data().revoked.add("repo");
      w.noClear();
      expect(await dispatchWithMemory(w.owners)).toMatchObject({
        kind: "held",
      });
      expect(w.sent).toHaveLength(1);
      expect(w.stopped).toEqual(["original"]);
      w.data().library.db.close();
    },
  );

  it("rechecks a queued source and denies a mismatched receipt without claiming delivery", async () => {
    const w = recordingWorker();
    const resolve = w.owners.resolve;
    w.owners.resolve = () => {
      const b = resolve();

      if (b.memory.kind !== "ready") throw new Error("Missing knowledge");
      const service = b.memory.service;

      return {
        ...b,
        memory: {
          kind: "ready",
          service: {
            ...service,
            prepare(input, window) {
              const block = service.prepare(input, window);
              w.data().revoked.add("repo");

              return block;
            },
          },
        },
      };
    };

    await expect(dispatchWithMemory(w.owners)).rejects.toThrow(/clean context/);
    expect(w.sent).toHaveLength(0);
    expect(w.stopped).toEqual(["original"]);
    w.data().library.db.close();
    const lost = recordingWorker();
    lost.owners.send = async (envelope) => ({
      ...envelope,
      accepted: true,
      requestId: "unrelated",
    });
    expect(await dispatchWithMemory(lost.owners)).toMatchObject({
      kind: "held",
    });
    expect(lost.data().context("B", "original").receipt()).toMatchObject({
      items: [],
      uncertain: true,
    });
    lost.data().library.db.close();
  });
});

it("runs the generated fixture check only for the matching package and abstains on live status", async () => {
  const worker = recordingWorker();
  const generated = new Map<string, string>();

  const check = (name: string) =>
    generated.get(name + "/fixture.json") === '{"status":"ready"}';

  expect(check("web")).toBe(false);
  const original = worker.owners.send;
  worker.owners.send = async (envelope) => {
    const ref = envelope.sources.find((s) => s.id === "prior-knowledge");

    if (ref) {
      const row = JSON.parse(ref.text.split("\n")[1]!);

      if (
        row.value === "Generate fixture 🧪 before testing" &&
        row.when === "web tests" &&
        row.except === "CI generates it"
      )
        generated.set(row.anchors[0], JSON.stringify({ status: "ready" }));
    }

    return original(envelope);
  };

  worker.data().task.operation = "live";
  expect((await dispatchWithMemory(worker.owners)).kind).toBe("sent");
  expect(worker.sent[0]?.sources).toEqual([]);
  expect(check("web")).toBe(false);
  worker.resume("next");
  worker.data().task.resources[0].anchors = ["cli/fixture.json"];
  await dispatchWithMemory(worker.owners);
  expect(generated.size).toBe(0);
  worker.resume("web");
  await dispatchWithMemory(worker.owners);
  expect(check("web")).toBe(true);
  expect(check("cli")).toBe(false);
  expect(worker.sent).toHaveLength(3);
  worker.data().library.db.close();
});
