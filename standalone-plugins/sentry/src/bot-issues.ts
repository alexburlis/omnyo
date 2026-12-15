import { createHash, createHmac, randomUUID } from "node:crypto";
import type { PluginApi, BotSourceScope, BotSourceCall } from "@omnyo/plugin-sdk";
import { z } from "zod";
import { SentryClient } from "./intake";

const digest = (data: BotSourceCall) =>
  createHash("sha256").update(JSON.stringify(data)).digest("hex");

const issue = z.strictObject({
  id: z.string(),
  projectId: z.string(),
  organization: z.string(),
  level: z.string(),
  lastSeen: z.string(),
  status: z.string(),
  substatus: z.string(),
});

export function registerBotIssues(
  api: PluginApi,
  settings: () => Promise<{ apiOrigin: string; apiToken: string | undefined }>,
  transport: typeof fetch,
) {
  const directory = api.experimental_botSources;

  if (!directory) return;
  const db = api.storage.database();
  db.exec(`CREATE TABLE IF NOT EXISTS sentry_bot_scans(
 operation TEXT PRIMARY KEY, binding TEXT NOT NULL, revision TEXT NOT NULL,
 receipt TEXT NOT NULL UNIQUE, issues TEXT NOT NULL)`);

  async function connection() {
    const { apiToken, apiOrigin } = await settings();

    if (!apiToken) throw new Error("Connect Sentry first.");

    return {
      client: new SentryClient(apiOrigin, apiToken, transport),
      // Bind receipts to the configured connection without serializing the token.
      revision: createHmac("sha256", apiToken)
        .update("omnyo:sentry:bot-issues:v1:")
        .update(apiOrigin)
        .digest("hex"),
    };
  }

  function valid(s: BotSourceScope) {
    return (
      s.operation === "sentry.issues.summary" &&
      s.audience === "private" &&
      s.unattended &&
      !s.rule &&
      s.accountId === s.organizationId &&
      /^[a-z0-9-]+$/u.test(s.organizationId) &&
      /^\d+$/u.test(s.resourceId)
    );
  }

  function previous(call: BotSourceCall) {
    const row = db
      .prepare<[string], { receipt: string; binding: string }>(
        "SELECT receipt,binding FROM sentry_bot_scans WHERE operation=?",
      )
      .get(call.operationKey);

    if (!row) return null;

    if (row.binding !== digest(call)) throw new Error("The scan changed.");

    return { receiptId: row.receipt };
  }

  directory.register({
    contract: "scoped-read-v1",
    async describe(s) {
      if (!valid(s)) return { kind: "denied" };
      const { client, revision } = await connection();
      const project = (await client.projects(s.organizationId)).find((p) => p.id === s.resourceId);

      if (!project) return { kind: "denied" };

      return {
        kind: "connected",
        accountId: s.accountId,
        organizationId: s.organizationId,
        connectionRevision: revision,
        accountLabel: s.organizationId,
        resourceId: s.resourceId,
        resourceLabel: project.name,
        operations: [s.operation],
        validatedAt: Date.now(),
        validUntil: Date.now() + 60000,
      };
    },
    async test(s, revision, authorize) {
      const connectionNow = await connection();

      if (!valid(s) || connectionNow.revision !== revision)
        throw new Error("Review Sentry access.");
      authorize();

      if (
        !(await connectionNow.client.projects(s.organizationId)).some((p) => p.id === s.resourceId)
      )
        throw new Error("Project unavailable.");
    },
    async read(call, authorize, recheck) {
      const { scope: s } = call;
      const { client, revision } = await connection();

      if (!valid(s) || revision !== call.connectionRevision)
        throw new Error("Review Sentry access.");
      const prior = previous(call);
      authorize();

      if (prior) return prior;

      const issues = await client.botIssues(s.organizationId, s.resourceId, () => {
        if (!recheck) throw new Error("Access unavailable.");
        recheck();
      });

      if ((await connection()).revision !== revision || !recheck)
        throw new Error("Review Sentry access.");
      recheck();
      db.prepare("INSERT OR IGNORE INTO sentry_bot_scans VALUES(?,?,?,?,?)").run(
        call.operationKey,
        digest(call),
        revision,
        randomUUID(),
        JSON.stringify(issues),
      );

      return previous(call)!;
    },
    async reconcile(call) {
      return previous(call) ?? "cancelled";
    },
    async cancel() {
      throw new Error("A completed issue scan cannot be recalled.");
    },
  });
  api.rpc.register(
    {
      bot_issue_receipt: {
        input: z.strictObject({
          operationKey: z.string(),
          receiptId: z.uuid(),
          revision: z.string(),
        }),
        output: z.array(issue),
      },
    },
    {
      async bot_issue_receipt({ operationKey, receiptId, revision }, ctx) {
        const caller = ctx.experimental_caller;

        if (
          caller.kind !== "plugin" ||
          caller.pluginId !== "automations" ||
          ctx.callerSurface !== "plugin" ||
          ctx.experimental_callerUser ||
          (await connection()).revision !== revision
        )
          throw new Error("Automations must confirm a current issue scan.");

        const row = db
          .prepare<[string, string, string], { issues: string }>(
            "SELECT issues FROM sentry_bot_scans WHERE operation=? AND receipt=? AND revision=?",
          )
          .get(operationKey, receiptId, revision);

        if (!row) throw new Error("Issue receipt unavailable.");

        return z.array(issue).parse(JSON.parse(row.issues));
      },
    },
    { experimental_discoverable: false },
  );
}
