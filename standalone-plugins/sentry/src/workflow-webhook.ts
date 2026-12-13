import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import type { PluginApi } from "@omnyo/plugin-sdk";
import { z } from "zod";
import { assertNever } from "./state-machine";

const eventSchema = z.object({
  action: z.string().min(1).max(80),
  data: z.object({
    issue: z.object({
      id: z.string().regex(/^\d+$/u),
      project: z.object({ id: z.union([z.string(), z.number()]).transform(String) }),
    }),
  }),
});

type DrainState =
  | { kind: "idle" }
  | { kind: "draining"; work: Promise<void> }
  | { kind: "drainingQueued"; work: Promise<void> };

export class WorkflowWebhook {
  private db;
  private drainState: DrainState = { kind: "idle" };

  constructor(
    private api: PluginApi,
    private secret: () => Promise<string | undefined>,
    private scan: (projectIds: string[]) => Promise<void>,
  ) {
    this.db = api.storage.database();
    this.db.exec(
      "CREATE TABLE IF NOT EXISTS workflow_webhooks(id TEXT PRIMARY KEY, digest TEXT UNIQUE NOT NULL, project_id TEXT NOT NULL, created_at INTEGER NOT NULL, processed_at INTEGER)",
    );
    this.db.exec(
      "CREATE TABLE IF NOT EXISTS workflow_request_ids(id TEXT PRIMARY KEY, digest TEXT NOT NULL)",
    );
  }

  // A signed project wake only invalidates a read. No issue identity or
  // revision comes from the inbound payload.
  projectWake(projectId: string) {
    const row = this.db
      .prepare(
        "SELECT digest FROM workflow_webhooks WHERE project_id=? ORDER BY rowid DESC LIMIT 1",
      )
      .get(projectId);

    return row ? z.object({ digest: z.string() }).parse(row).digest : null;
  }

  registerBotWake() {
    this.api.rpc.register(
      {
        bot_project_wake: {
          input: z.strictObject({ projectId: z.string().regex(/^\d+$/u) }),
          output: z.string().nullable(),
        },
      },
      {
        bot_project_wake: ({ projectId }, context) => {
          const caller = context.experimental_caller;

          if (
            caller.kind !== "plugin" ||
            caller.pluginId !== "automations" ||
            context.callerSurface !== "plugin" ||
            context.experimental_callerUser
          )
            throw new Error("Project wakes require the Automations service.");

          return this.projectWake(projectId);
        },
      },
      { experimental_discoverable: false },
    );
  }

  async receive(request: Request): Promise<Response> {
    const secret = await this.secret();

    if (!secret) return new Response("Webhook is not configured", { status: 503 });

    if (Number(request.headers.get("content-length") ?? 0) > 524288)
      return new Response("Too large", { status: 413 });
    const reader = request.body?.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;

    if (!reader) return new Response("Missing body", { status: 400 });

    while (true) {
      const chunk = await reader.read();

      if (chunk.done) break;
      size += chunk.value.byteLength;

      if (size > 524288) {
        await reader.cancel();

        return new Response("Too large", { status: 413 });
      }

      chunks.push(chunk.value);
    }

    const bytes = Buffer.concat(chunks, size);
    const signature = request.headers.get("sentry-hook-signature") ?? "";
    const expected = createHmac("sha256", secret).update(bytes).digest();

    if (
      !/^[a-f0-9]{64}$/iu.test(signature) ||
      !timingSafeEqual(expected, Buffer.from(signature, "hex"))
    )
      return new Response("Invalid signature", { status: 401 });
    const requestId = request.headers.get("request-id");

    if (!requestId || requestId.length > 200)
      return new Response("Missing request identity", { status: 400 });
    let payload: unknown;

    try {
      payload = JSON.parse(new TextDecoder().decode(bytes));
    } catch {
      return new Response("Invalid JSON", { status: 400 });
    }

    const parsed = eventSchema.safeParse(payload);

    if (!parsed.success) return new Response("Event has no issue", { status: 200 });
    const digest = createHash("sha256").update(bytes).digest("hex");

    const conflict = this.db
      .transaction(() => {
        // Two deliveries may share a body. Bind both IDs while draining the body only once.
        const existing = this.db
          .prepare(
            "SELECT digest FROM workflow_webhooks WHERE id=? UNION ALL SELECT digest FROM workflow_request_ids WHERE id=?",
          )
          .get(requestId, requestId);

        if (existing) return z.object({ digest: z.string() }).parse(existing).digest !== digest;
        this.db.prepare("INSERT INTO workflow_request_ids VALUES(?,?)").run(requestId, digest);
        this.db
          .prepare("INSERT OR IGNORE INTO workflow_webhooks VALUES(?,?,?,?,NULL)")
          .run(requestId, digest, parsed.data.data.issue.project.id, Date.now());

        return false;
      })
      .immediate();

    if (conflict) return new Response("Request identity conflict", { status: 409 });
    void this.drain().catch(() =>
      this.api.log.warn("Sentry webhook intake failed; the event remains queued"),
    );

    return new Response("Accepted", { status: 202 });
  }

  drain(): Promise<void> {
    switch (this.drainState.kind) {
      case "idle": {
        const work = this.runLoop();
        this.drainState = { kind: "draining", work };

        return work;
      }

      case "draining": {
        const { work } = this.drainState;
        this.drainState = { kind: "drainingQueued", work };

        return work;
      }

      case "drainingQueued":
        return this.drainState.work;
      default:
        return assertNever(this.drainState);
    }
  }

  private async runLoop(): Promise<void> {
    try {
      while (true) {
        await this.process();

        if (this.drainState.kind === "drainingQueued") {
          this.drainState = { kind: "draining", work: this.drainState.work };
          continue;
        }

        this.drainState = { kind: "idle" };

        return;
      }
    } catch (error) {
      this.drainState = { kind: "idle" };
      throw error;
    }
  }

  private async process() {
    const rows = z
      .array(z.object({ id: z.string(), project_id: z.string() }))
      .parse(
        this.db
          .prepare(
            "SELECT id,project_id FROM workflow_webhooks WHERE processed_at IS NULL ORDER BY created_at LIMIT 100",
          )
          .all(),
      );

    if (!rows.length) return;
    await this.scan([...new Set(rows.map((row) => row.project_id))]);
    const finish = this.db.prepare("UPDATE workflow_webhooks SET processed_at=? WHERE id=?");
    this.db.transaction(() => {
      for (const row of rows) finish.run(Date.now(), row.id);
    })();
    this.db
      .prepare("DELETE FROM workflow_webhooks WHERE processed_at IS NOT NULL AND created_at<?")
      .run(Date.now() - 7 * 86400000);
  }
}
