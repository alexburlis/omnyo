import { z } from "zod";
import { expect, it, vi } from "vitest";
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
    visible = false;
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
    await expect(destinations()).rejects.toThrow();
  } finally {
    await knowledge.harness.lifecycle.dispose();
    await bots.harness.lifecycle.dispose();
  }
});
