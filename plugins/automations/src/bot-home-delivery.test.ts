import Database from "better-sqlite3";
import { expect, it } from "vitest";
import { randomUUID, createHash } from "node:crypto";
import {
  botHomeMigration,
  createBotHomes,
  type HomePorts,
} from "./bot-home.js";
import { createHomeDelivery } from "./bot-home-delivery.js";
import type { ExperimentalPluginRpcHandlerContext } from "@omnyo/plugin-sdk";

it.each([
  "restart before dispatch",
  "refresh during preparation",
  "lost reply",
])("preserves the original request on %s", async (scenario) => {
  const db = new Database(":memory:");

  try {
    db.exec(botHomeMigration);
    const target = { assignmentId: "a", generation: 1, projectId: "web" };

    const caller: ExperimentalPluginRpcHandlerContext & {
      experimental_humanActionContext: { ownerKey: string };
    } = {
      callerSurface: "app",
      experimental_caller: { kind: "client" },
      experimental_humanActionContext: {
        ownerInteractive: true,
        ownerAdminInteractive: false,
        sessionId: "session",
        ownerKey: "workspace",
        expiresAt: Date.now() + 60000,
      },
      experimental_callerUser: { role: "owner", userId: "owner" },
      experimental_signal: new AbortController().signal,
    };

    let sent = 0,
      lookups = 0,
      available = false;

    let original: unknown;
    let permitted = true;
    let revokeDuringPreparation = false;

    const sentInput: {
      text: string;
      threadId: string | null;
      digest: string;
    }[] = [];

    const lookedUp: unknown[] = [];

    function signal() {
      let resolve!: () => void;

      const promise = new Promise<void>((ready) => {
        resolve = ready;
      });

      return { resolve, promise };
    }

    const preparing = signal();
    const prepared = signal();

    const connect = (): HomePorts => ({
      sourceProject: async () => null,
      targets: () => [target],
      resolve: () => ({
        ownerId: "owner",
        target,
        workspaceId: "workspace",
        audience: "private",
        role: "Review",
        roleRevision: "1",
        name: "Reviewer",
        project: "Web",
        route: "Codex",
        usage: "One turn",
        hold: null,
        paused: false,
        dependencies: [],
      }),
      authorized: () => permitted,
      obligations: () => [],
      pause: () => {
        throw new Error("unexpected pause");
      },
      readSelection: () => null,
      ...createHomeDelivery(db, {
        async prepare(input, operationDigest) {
          if (scenario !== "lost reply") {
            preparing.resolve();
            await prepared.promise;
          }

          if (revokeDuringPreparation) permitted = false;

          return {
            workspaceId: "workspace",
            ...target,
            operationDigest,
            contextDigest: input.digest,
            operationKey: input.submissionId,
            attemptId: input.submissionId,
            purpose: "private-ask",
            kind: "turn",
            mode: "interactive",
            parentId: null,
            rootId: null,
            rule: null,
            roleRevision: 1,
            destination: input.homeId,
            audience: "private",
          };
        },
        core: {
          async submit({ intent, text, threadId }) {
            sent++;
            original = intent;
            sentInput.push({ text, threadId, digest: intent.operationDigest });
            throw new Error("Lost response");
          },
          async lookupReceipt(intent) {
            lookups++;
            lookedUp.push(intent);

            return {
              requestId: "req",
              threadId: "private-thread",
              queuedMessageId: "message",
              digest: "digest",
              lastContact: 4,
              state: { phase: "terminal", outcome: "completed" },
            };
          },
        },
        readResult: () =>
          available
            ? {
                placement: "No files",
                dependencies: [],
                answer: {
                  outcome: "Answer",
                  uncertainty: "unknown",
                  decision: null,
                  evidence: [],
                  files: "None",
                },
              }
            : null,
      }),
    });

    const ports = connect();

    const draft = {
      target,
      operationKey: randomUUID(),
      selection: null,
      question: "Why?",
      roleRevision: "1",
    };

    const first = createBotHomes(db, ports);
    const pending = first.handlers.bot_home_ask(draft, caller);

    if (scenario === "restart before dispatch") {
      await preparing.promise;
      const restarted = createBotHomes(db, connect());
      const replay = await restarted.handlers.bot_home_ask(draft, caller);
      prepared.resolve();
      const late = await pending;
      expect([replay, late].map((v) => v.requests[0].phase)).toEqual([
        "failed",
        "failed",
      ]);
      expect(replay.requests[0].reason).toMatch(/not submitted/);
      expect(sent).toBe(0);
      expect(lookups).toBe(0);

      return;
    }

    if (scenario === "refresh during preparation") {
      await preparing.promise;
      await first.handlers.bot_home_refresh(target, caller);
      prepared.resolve();
    }

    expect((await pending).requests[0].phase).toBe("unknown");
    expect(sent).toBe(1);
    const next = createBotHomes(db, connect());
    expect(
      (await next.handlers.bot_home_refresh(target, caller)).requests[0].phase,
    ).toBe("held");
    available = true;
    const recovered = await next.handlers.bot_home_refresh(target, caller);
    expect(recovered.requests[0]).toMatchObject({
      phase: "completed",
      answer: { outcome: "Answer" },
      threadId: "private-thread",
    });
    revokeDuringPreparation = true;

    const restricted = await next.handlers.bot_home_ask(
      { ...draft, operationKey: randomUUID() },
      caller,
    );

    expect(restricted.requests.map((r) => r.phase)).toEqual([
      "restricted",
      "restricted",
    ]);
    expect(JSON.stringify(restricted)).not.toContain("Why?");
    permitted = true;
    const restored = await next.handlers.bot_home_inspect(target, caller);
    expect(restored.requests[1].phase).toBe("failed");
    expect(sent).toBe(1);
    expect(lookups).toBe(2);
    expect(lookedUp).toEqual([original, original]);

    const text = JSON.stringify({
      role: "Review",
      question: "Why?",
      excerpt: null,
    });

    expect(sentInput).toEqual([
      {
        text,
        threadId: null,
        digest: createHash("sha256")
          .update(JSON.stringify({ text, threadId: null }))
          .digest("hex"),
      },
    ]);
  } finally {
    db.close();
  }
});
