import { describe, it, expect } from "vitest";
import { createFakePluginHost } from "../../../packages/plugin-sdk/src/testing/index.js";
import simpleNotes from "../../../plugins/docs/server.js";
import {
  setup,
  prepare,
} from "../../../plugins/automations/src/recipe-fixture.js";
import { createRecipes } from "../../../plugins/automations/src/recipe-service.js";
import {
  createRecipeDocs,
  recipeDocsRpc,
} from "../../../plugins/automations/src/recipe-docs.js";

describe("Private staging and separate Docs review", () => {
  it.each([129, 130, 133])(
    "keeps %i private until exact approval and reconciles a lost response",
    async (id) => {
      const { request, db, service, authority, restore } = setup(id);
      const target = { vaultId: "personal", path: "guide.md" };

      const context = {
        experimental_caller: { kind: "client" },
        callerSurface: "app",
        experimental_callerUser: {
          role: "owner",
          userId: request.scope.ownerId,
        },
        experimental_humanActionContext: {
          ownerKey: request.scope.workspaceId,
          sessionId: "session",
          expiresAt: Date.now() + 60_000,
          ownerInteractive: true,
          ownerAdminInteractive: true,
        },
        experimental_signal: new AbortController().signal,
      } as const;

      let sha = "r4";

      const docs = createFakePluginHost({
        pluginId: "simple-notes",
        sdk: {
          files: {
            mkdir: async () => ({ ok: true }),
            read: async ({ path }) => ({
              path,
              content: "Existing",
              contentEncoding: "utf8",
              sizeBytes: 8,
              sha256: sha,
            }),
          },
        },
      });

      const bots = createFakePluginHost({ pluginId: "automations" });

      try {
        await simpleNotes(docs.api);
        const calls: string[] = [];
        bots.harness.sdk.stub(
          "plugins.callRpc",
          async ({
            pluginId,
            method,
            input,
          }: {
            pluginId: string;
            method: string;
            input: unknown;
          }) => {
            expect(pluginId).toBe("simple-notes");
            calls.push(method);

            const result = await docs.harness.callRpc(method, input, {
              experimental_caller: { kind: "plugin", pluginId: "automations" },
            });

            if (method === "proposeNote") throw new Error("Lost response");

            return result;
          },
        );
        const rpc = recipeDocsRpc(bots.api.sdk.plugins);
        let audience = "Project readers";

        const policy = {
          resolve: async () => ({ audience, current: () => true }),
        };

        const handoff = createRecipeDocs(db, service, rpc, policy);
        const { digest } = await prepare(service, request);
        await service.runOnce(request, digest);
        const source = { request, review: digest };
        expect(calls).toEqual([]);
        const seeded = { ...target, path: "existing.md" };
        await docs.harness.callRpc("proposeNote", {
          ...seeded,
          content: "Prior draft",
          expectedVersion: null,
          expectedSha256: sha,
        });
        const before = docs.harness.realtimeSignals.length;
        await expect(handoff.review(source, seeded, context)).rejects.toThrow();
        expect(await rpc.readProposal(seeded)).toMatchObject({
          content: "Prior draft",
          version: 1,
        });
        const review = await handoff.review(source, target, context);
        expect(review.payload).toMatchObject({
          ...target,
          expectedSha256: sha,
          expectedVersion: null,
        });
        expect(review.payload.content).toContain("Existing");
        expect(review.payload.content).toContain(
          id === 129 ? "Empty input" : "empty file",
        );
        expect(await rpc.readProposal(target)).toBeNull();
        await expect(
          handoff.approve(source, target, "wrong", context),
        ).rejects.toThrow();
        audience = "";
        await expect(handoff.review(source, target, context)).rejects.toThrow();
        audience = "Others";
        await expect(
          handoff.approve(source, target, review.digest, context),
        ).rejects.toThrow();
        audience = review.audience;
        sha = "r5";
        await expect(
          handoff.approve(source, target, review.digest, context),
        ).rejects.toThrow();
        sha = "r4";
        await expect(
          handoff.approve(source, target, review.digest, {
            ...context,
            callerSurface: "agent",
          }),
        ).rejects.toThrow();
        expect(
          await handoff.approve(source, target, review.digest, context, true),
        ).toBe("unconfirmed");
        expect(calls).not.toContain("proposeNote");
        expect(docs.harness.realtimeSignals).toHaveLength(before);
        expect(
          await handoff.approve(source, target, review.digest, context),
        ).toBe("unconfirmed");
        const restored = restore();

        try {
          const resumed = createRecipeDocs(
            restored,
            createRecipes(restored, authority),
            rpc,
            policy,
          );

          expect(
            await resumed.approve(source, target, review.digest, context, true),
          ).toBe("confirmed");
          expect(
            await resumed.approve(source, target, review.digest, context),
          ).toBe("confirmed");
        } finally {
          restored.close();
        }

        expect(calls.filter((c) => c === "proposeNote")).toHaveLength(1);
        expect(await rpc.readProposal(target)).toMatchObject({
          content: review.payload.content,
          version: 1,
          status: "pending",
        });
        expect(
          docs.harness.realtimeSignals
            .slice(before)
            .filter((s) => s.channel === "proposal-changed"),
        ).toHaveLength(1);
        expect(await rpc.readNote(target)).toMatchObject({
          content: "Existing",
          sha256: "r4",
        });
        expect(docs.harness.sdk.callsTo("files.write")).toHaveLength(0);
      } finally {
        await bots.harness.dispose();
        await docs.harness.dispose();
      }
    },
  );
});
