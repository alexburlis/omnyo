import { z } from "zod";
import type {
  ExperimentalPluginRpcHandlerContext as Caller,
  PluginApi,
} from "@omnyo/plugin-sdk";
import type { Db } from "../data.js";
import {
  referenceSchema,
  sourceSchema,
  sourceKey,
  type Subject,
  type Source,
} from "./policy.js";

export function requireOwner(
  caller: Caller,
  subject: Pick<Subject, "workspaceId" | "ownerId">,
  now: number,
) {
  const human:
    | (NonNullable<Caller["experimental_humanActionContext"]> & {
        ownerKey?: string;
      })
    | null
    | undefined = caller.experimental_humanActionContext;

  if (
    caller.callerSurface !== "app" ||
    caller.experimental_caller.kind !== "client" ||
    caller.experimental_signal.aborted ||
    !human?.ownerAdminInteractive ||
    !human.ownerInteractive ||
    !human.sessionId ||
    !human.ownerKey ||
    human.ownerKey !== subject.workspaceId ||
    caller.experimental_callerUser?.role !== "owner" ||
    !(human.expiresAt > now) ||
    caller.experimental_callerUser?.userId !== subject.ownerId
  )
    throw new Error("Review discovery as the signed-in owner.");
}

export const subscriptionMigration = `
  CREATE TABLE IF NOT EXISTS bot_discovery_subscriptions (
    id TEXT PRIMARY KEY, binding TEXT NOT NULL, revoked_at INTEGER
  );
  CREATE TABLE IF NOT EXISTS bot_discovery_cursors (
    subscription TEXT NOT NULL, after_cursor TEXT NOT NULL, upper_bound TEXT NOT NULL, page TEXT NOT NULL,
    PRIMARY KEY(subscription,after_cursor,upper_bound,page)
  );
`;

export type Window = { after: string; upper: string; page: string | null };

const pageSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("unavailable"),
    retryAt: z.int().nonnegative(),
  }),
  z.strictObject({
    kind: z.literal("page"),
    upper: z.string().min(1).max(256),
    next: z.string().min(1).max(256).nullable(),
    references: z.array(referenceSchema).max(100),
  }),
]);

export type Page = z.infer<typeof pageSchema>;

export function subscriptionReader(
  api: Pick<PluginApi, "sdk">,
  subject: Subject,
) {
  const { workspaceId, botId, ownerId, roleRevision } = subject;

  return async (source: Source, window: Window): Promise<Page> => {
    if (
      source.operation !== "github.watch" &&
      source.operation !== "work.summary"
    )
      throw new Error("This source requires an issuer with background access.");

    const page = await api.sdk.plugins.callRpc({
      pluginId:
        source.operation === "github.watch" ? "workspace-github" : "tasks",
      method: "bot_discovery_page",
      input: {
        subject: { workspaceId, botId, ownerId, roleRevision },
        source,
        window,
      },
      outputSchema: pageSchema,
    });

    return pageSchema.parse(page);
  };
}

export interface DiscoveryIssuer {
  operation: Source["operation"];
  authorized(m: Subject, s: Source): boolean;
  page(
    m: Subject,
    s: Source,
    window: Window,
    signal: AbortSignal,
  ): Promise<Page>;
}

export function discoverySubscriptions(
  db: Db,
  issuer: DiscoveryIssuer,
  clock: () => number,
) {
  function valid(m: Subject, s: Source) {
    return (
      issuer.operation === s.operation &&
      s.expiresAt > clock() &&
      issuer.authorized(m, s)
    );
  }

  function verify(ctx: Caller, m: Subject, s: Source) {
    if (
      ctx.callerSurface !== "plugin" ||
      ctx.experimental_caller.kind !== "plugin" ||
      ctx.experimental_caller.pluginId !== "automations" ||
      ctx.experimental_callerUser != null ||
      ctx.experimental_signal.aborted
    )
      return false;

    return (
      !!db
        .prepare(
          "SELECT 1 FROM bot_discovery_subscriptions WHERE id=? AND binding=? AND revoked_at IS NULL",
        )
        .get(s.id, sourceKey(m, s)) && valid(m, s)
    );
  }

  function remember(id: string, after: string, upper = "", page = "") {
    db.prepare(
      "INSERT INTO bot_discovery_cursors VALUES(?,?,?,?) ON CONFLICT DO NOTHING",
    ).run(id, after, upper, page);
  }

  return {
    subscribe(ctx: Caller, m: Subject, source: Source) {
      requireOwner(ctx, m, clock());
      const s = sourceSchema.parse(source);

      if (!valid(m, s))
        throw new Error("This source cannot supply the reviewed fields.");
      db.transaction(() => {
        db.prepare(
          "INSERT INTO bot_discovery_subscriptions(id,binding) VALUES (?,?)",
        ).run(s.id, sourceKey(m, s));
        remember(s.id, s.cursor);
      }).immediate();
    },
    revoke(ctx: Caller, m: Subject, s: Source) {
      requireOwner(ctx, m, clock());
      db.prepare(
        "UPDATE bot_discovery_subscriptions SET revoked_at=? WHERE id=? AND binding=? AND revoked_at IS NULL",
      ).run(clock(), s.id, sourceKey(m, s));
    },
    verify,
    async read(ctx: Caller, m: Subject, s: Source, window: Window) {
      if (!verify(ctx, m, s)) throw new Error("Subscription unavailable.");

      if (
        !window.upper ||
        window.page === "" ||
        !db
          .prepare(
            "SELECT 1 FROM bot_discovery_cursors WHERE subscription=? AND after_cursor=? AND upper_bound=? AND page=?",
          )
          .get(
            s.id,
            window.after,
            window.page === null ? "" : window.upper,
            window.page ?? "",
          )
      )
        throw new Error(
          "The requested source window is outside the subscription.",
        );

      const result = pageSchema.parse(
        await issuer.page(m, s, window, ctx.experimental_signal),
      );

      return db
        .transaction(() => {
          if (!verify(ctx, m, s)) throw new Error("Subscription withdrawn.");

          if (result.kind === "page") {
            if (
              (window.page !== null && window.upper !== result.upper) ||
              result.references.some((ref) => ref.sourceId !== s.id)
            )
              throw new Error("The source window changed.");

            if (result.next === null) remember(s.id, result.upper);
            else remember(s.id, window.after, result.upper, result.next);
          }

          return result;
        })
        .immediate();
    },
  };
}
