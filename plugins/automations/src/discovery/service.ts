import type { ExperimentalPluginRpcHandlerContext as Caller } from "@omnyo/plugin-sdk";
import { z } from "zod";
import type { Db } from "../data.js";
import { requireOwner } from "./subscriptions.js";
import type { Mandate } from "./policy.js";
import { runDiscoveryOnce, type Once } from "./preview.js";
import {
  discoveryControls,
  getRule,
  type Controls,
  type Rule,
} from "./store.js";
import {
  openDigest,
  activeOwners,
  runDiscovery,
  type DiscoveryRuntime,
  type Invalidation,
  type Occurrence,
  type Outcome,
} from "./runtime.js";

interface Dependencies {
  controls: Controls;
  runtime: DiscoveryRuntime;
  once: Once;
  due(now: number, limit: number): Occurrence[];
  invalidate(signal: Invalidation): Occurrence[];
  usage(rule: Rule): { remaining: number; reset: number } | null;
  reconcile(
    id: string,
    receipt: string,
  ): Promise<{
    status: Exclude<Outcome, "busy">;
    reads: number;
    calls: number;
  } | null>;
}

const activitySchema = z.object({
  started: z.number(),
  reads: z.number(),
  calls: z.number(),
  status: z.string(),
  missing: z.string(),
});

export function createDiscoveryService(db: Db, deps: Dependencies) {
  const { runtime, controls } = deps;
  const editor = discoveryControls(db, controls);

  const execute = (occurrence: Occurrence) =>
    runDiscovery(db, runtime, occurrence);

  function detail(ctx: Caller, id: string) {
    const rule = getRule(db, id);

    if (!rule) throw new Error("Routine unavailable.");
    requireOwner(ctx, rule.mandate, runtime.now());

    if (!controls.mayManage(ctx, rule.mandate))
      throw new Error("Check access to this routine.");

    const raw = db
      .prepare(`SELECT started,reads,calls,status,missing FROM bot_discovery_runs
      WHERE mandate=? ORDER BY started DESC,rowid DESC LIMIT 1`)
      .get(id);

    const latest = raw ? activitySchema.parse(raw) : null;
    const usage = deps.usage(rule);

    const missing = new Set<string>(
      latest ? z.array(z.string()).parse(JSON.parse(latest.missing)) : [],
    );

    const coverage = rule.mandate.sources
      .filter(
        (s) =>
          missing.has(s.id) ||
          s.expiresAt <= runtime.now() ||
          !runtime.subscription(rule, s),
      )
      .map((s) => s.projectId + " · " + s.operation);

    const delivery = db
      .prepare(
        "SELECT batch FROM bot_discovery_digest WHERE mandate=? AND version=? AND state='confirmed' ORDER BY rowid DESC LIMIT 1",
      )
      .get(id, rule.version);

    const items = delivery
      ? openDigest(
          db,
          runtime,
          id,
          z.object({ batch: z.string() }).parse(delivery).batch,
          ctx,
        )
      : [];

    const held =
      !!db
        .prepare(
          "SELECT 1 FROM bot_discovery_digest WHERE mandate=? AND version=? AND state IN ('sending','unknown')",
        )
        .get(id, rule.version) || latest?.status === "held";

    return {
      rule,
      activity: {
        lastAt: latest?.started ?? null,
        reads: latest?.reads ?? 0,
        starts: latest?.calls ?? 0,
        status: latest?.status ?? "idle",
        remaining: usage?.remaining ?? null,
        reset: usage?.reset ?? null,
        evidence: items.map((item) => item.title),
        owners: activeOwners(db, rule, runtime),
        coverage,
        held,
      },
    };
  }

  async function recover() {
    const runs = db
      .prepare(
        "SELECT mandate,receipt FROM bot_discovery_runs WHERE status='running'",
      )
      .all();

    for (const row of runs) {
      const { mandate, receipt } = z
        .object({ mandate: z.string(), receipt: z.string() })
        .parse(row);

      const resolved = await deps.reconcile(mandate, receipt);

      if (resolved)
        db.prepare(
          "UPDATE bot_discovery_runs SET status=?,reads=?,calls=? WHERE mandate=? AND receipt=? AND status='running'",
        ).run(
          resolved.status,
          resolved.reads,
          resolved.calls,
          mandate,
          receipt,
        );
    }
  }

  return {
    detail,
    review: editor.review,
    apply: editor.apply,
    settleStop: editor.settle,
    once: (ctx: Caller, m: Mandate, id: string) =>
      runDiscoveryOnce(ctx, m, id, deps.once),
    open: (ctx: Caller, id: string, batch: string) =>
      openDigest(db, runtime, id, batch, ctx),
    execute,
    recover,
    async invalidate(signal: Invalidation) {
      for (const slot of deps.invalidate(signal))
        await execute({ ...slot, trigger: signal });
    },
    sweep: {
      runtime,
      due: deps.due,
      pending(_now: number, limit: number) {
        const rows = db
          .prepare(`SELECT DISTINCT d.mandate FROM bot_discovery_digest d
          JOIN bot_mandates m ON m.id=d.mandate AND m.version=d.version
          WHERE m.state='active' AND d.state='pending' LIMIT ?`)
          .all(limit);

        const rules: Rule[] = [];

        for (const row of rows) {
          const rule = getRule(
            db,
            z.object({ mandate: z.string() }).parse(row).mandate,
          );

          if (rule) rules.push(rule);
        }

        return rules;
      },
    },
  };
}
