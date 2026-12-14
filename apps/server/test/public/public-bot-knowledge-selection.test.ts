import { createHash, randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import { archiveThread, getThread, isPrivateBotThread } from "@omnyo/db";
import { turnScope } from "@omnyo/domain";
import { createFakePluginHost } from "@omnyo/plugin-sdk/testing";
import type { PluginApi } from "@omnyo/plugin-sdk";
import { createBotSourceRegistry } from "../../src/services/plugins/bot-source-registry.js";
import { knowledgeSelection } from "../../src/services/threads/knowledge-selection.js";
import {
  seedHostSession,
  seedProjectWithSource,
  seedThread,
  seedTurnStarted,
  seedEvent,
} from "../helpers/seed.js";
import { withTestHarness } from "../helpers/test-app.js";

const sha = (s: string) => createHash("sha256").update(s).digest("hex");

const context = {
  experimental_callerUser: { userId: "local-owner", role: "owner" as const },
  callerSurface: "app" as const,
  experimental_humanActionContext: {
    sessionId: "owner",
    ownerKey: "workspace",
    ownerInteractive: true as const,
    ownerAdminInteractive: true,
    expiresAt: Date.now() + 60000,
  },
};

it("checks a selected span again on save and withdraws its fact after archive retention deletes the chat", () =>
  withTestHarness(async (h) => {
    const { host } = seedHostSession(h.deps);
    const { project } = seedProjectWithSource(h.deps, { hostId: host.id });

    const source = seedThread(h.deps, {
      projectId: project.id,
      status: "idle",
    });

    const literal = "Use pnpm";
    const full = "Private prefix. " + literal + ". Private suffix.";
    seedTurnStarted(h.deps, {
      threadId: source.id,
      turnId: "turn",
      sequence: 1,
    });
    seedEvent(h.deps, {
      threadId: source.id,
      providerThreadId: "provider-turn",
      sequence: 2,
      type: "item/completed",
      scope: turnScope("turn"),
      data: { item: { type: "agentMessage", id: "m1", text: full } },
    });
    const target = { projectId: project.id, assignmentId: "a", generation: 1 };
    const memory = createFakePluginHost({ pluginId: "memory" });

    const rows = ["memory", "automations"].map((id) => ({
      id,
      sourceKind: "builtin" as const,
      sourceBuiltinName: id,
      rootDir: "/builtin/" + id,
      version: "0.2.0",
      activeArtifactId: null,
      installedAt: 1,
      enabled: true,
      removedAt: null,
    }));

    let visible = true;

    const registry = createBotSourceRegistry({
      installed: (id) => rows.find((r) => r.id === id),
      active: (id) => ({
        handle: rows.find((r) => r.id === id),
        status: "running",
      }),
      catalog: rows.map(({ id }) => ({ pluginId: id, name: id })),
      checkScope: () => "allowed",
      activeGrantSession: () => true,
      knowledgeCore: {
        protectedThread: (id) => isPrivateBotThread(h.db, id),
        readerOwner: () => null,
        project: (_, id) =>
          visible && project.id === id ? project.name : null,
        selection: (actor, id, pick) =>
          knowledgeSelection(h.db, actor, id, pick),
      },
    });

    try {
      const issuer = registry.candidate(rows[0]!, rows[0]!);
      const reader = registry.candidate(rows[1]!, rows[1]!);
      reader.directory.registerReader(
        () => {
          throw new Error("No other source permitted.");
        },
        undefined,
        (workspace) =>
          workspace === "workspace"
            ? [
                {
                  ...target,
                  profileId: "reviewer",
                  active: true,
                  profileRevision: 1,
                  assignmentRevision: 1,
                  name: "Reviewer",
                },
              ]
            : [],
      );
      reader.bind(rows[1]!, "automation-build");

      const plugin = await vi.importActual<{
        default(api: PluginApi): Promise<void>;
      }>(
        new URL("../../../../plugins/memory/server.ts", import.meta.url)
          .pathname,
      );

      await plugin.default({
        ...memory.api,
        experimental_botSources: issuer.directory,
      });
      issuer.bind(rows[0]!, "memory-build");
      const start = full.indexOf(literal);

      const selection = {
        threadId: source.id,
        messageId: "2",
        start,
        end: start + literal.length,
        digest: sha(literal),
        revision: sha(full),
      };

      const draft = {
        subject: "Web",
        property: "Build",
        kind: "fact",
        value: literal,
        summary: literal,
        conditions: "",
        exception: "",
        expected: null,
        reason: "Owner selected",
      };

      const invoke = (method: string, input: unknown) =>
        memory.harness.callRpc(method, input, context);

      const request = { target, selection, draft, operationKey: randomUUID() };
      const list = () => invoke("botMemoryList", { target, query: {} });
      expect(await invoke("botMemorySelection", { target, selection })).toEqual(
        { literal },
      );
      await expect(
        invoke("botMemoryRemember", {
          ...request,
          selection: { ...selection, start: start - 1 },
        }),
      ).rejects.toThrow();

      for (const invalid of [
        { revision: sha("Edited prefix. " + literal + ". Private suffix.") },
        { digest: sha("Use yarn") },
        { messageId: "02" },
      ]) {
        const pick = { ...selection, ...invalid };
        await expect(
          invoke("botMemorySelection", { target, selection: pick }),
        ).rejects.toThrow();
        await expect(
          invoke("botMemoryRemember", { ...request, selection: pick }),
        ).rejects.toThrow();
      }

      expect(await list()).toMatchObject({ total: 0 });
      await expect(
        invoke("botMemoryRemember", {
          ...request,
          draft: { ...draft, value: "Other" },
        }),
      ).rejects.toThrow();
      visible = false;
      await expect(invoke("botMemoryRemember", request)).rejects.toThrow();
      visible = true;

      const policy = {
        remember: false,
        automatic: false,
        recall: true,
        reflection: false,
      };

      await invoke("botLearningChange", {
        target,
        expected: 0,
        values: policy,
      });
      await expect(
        invoke("botMemorySelection", { target, selection }),
      ).rejects.toThrow(/Remember/);
      await expect(invoke("botMemoryRemember", request)).rejects.toThrow(
        /Remember/,
      );
      await invoke("botLearningChange", {
        target,
        expected: 1,
        values: { ...policy, remember: true },
      });
      const saved = await invoke("botMemoryRemember", request);
      expect(await invoke("botMemoryRemember", request)).toEqual(saved);
      expect(await list()).toMatchObject({ total: 1 });
      expect(JSON.stringify(await list())).not.toContain("Private prefix");

      const child = seedThread(h.deps, {
        projectId: project.id,
        lifecycleOwnerThreadId: source.id,
      });

      archiveThread(h.db, h.hub, source.id);
      expect(await list()).toMatchObject({ total: 1 });

      const remove = (before: number) =>
        h.app.request("/api/v1/threads/" + source.id, {
          method: "DELETE",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            childThreadsConfirmed: true,
            archivedBefore: before,
          }),
        });

      const pin = h.db.$client.prepare(
        "UPDATE threads SET pinned_at=? WHERE id=?",
      );

      pin.run(Date.now(), child.id);
      const held = await remove(Date.now() + 1);
      expect(held.status).toBe(409);
      expect(await held.text()).toContain("retention_changed");
      expect(await list()).toMatchObject({ total: 1 });
      pin.run(null, child.id);
      expect((await remove(1)).status).toBe(409);
      expect(await list()).toMatchObject({ total: 1 });
      expect((await remove(Date.now() + 1)).status).toBe(200);
      const removed = getThread(h.db, source.id);

      if (removed) expect(removed.deletedAt).toEqual(expect.any(Number));
      expect(await list()).toMatchObject({ total: 0 });
      expect(
        JSON.stringify(await invoke("botMemoryHistory", { target, query: {} })),
      ).not.toContain(literal);
      await expect(invoke("botMemoryRemember", request)).rejects.toThrow();
      await expect(
        invoke("botMemoryRemember", { ...request, operationKey: randomUUID() }),
      ).rejects.toThrow();
      await expect(
        invoke("botMemorySelection", { target, selection }),
      ).rejects.toThrow();
    } finally {
      await memory.harness.lifecycle.dispose();
    }
  }));
