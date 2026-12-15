import type { PluginApi } from "@omnyo/plugin-sdk";
import type { Db } from "../data.js";
import type { BotMaintenance } from "../bot-maintenance.js";
import { approvedModel } from "../bot-upkeep-access.js";
import { type Access, reservePrivateText } from "../bot-upkeep.js";
import { suggestionStore } from "../bot-suggestion-store.js";
import { getRule, type Rule } from "./store.js";
import {
  digest,
  nextChecks,
  sourceKey,
  type Mandate,
  type Source,
} from "./policy.js";
import type {
  DiscoveryRuntime,
  Root,
  OnDiscoveryObservation,
  Occurrence,
} from "./runtime.js";
import { guardedDiscoveryText } from "./text.js";
import { discoverySources, unavailable, type JobScope } from "./sources.js";

const day = 86400000;

export const activationMigration = `
CREATE TABLE bot_discovery_bindings(rule TEXT,version INTEGER,source TEXT,binding TEXT NOT NULL,
 PRIMARY KEY(rule,source));
CREATE TABLE bot_discovery_once(receipt TEXT PRIMARY KEY,at INTEGER NOT NULL);
CREATE TABLE bot_discovery_ideas(mandate TEXT,version INTEGER,material TEXT,summary TEXT,
 PRIMARY KEY(mandate,version,material));`;

export function discoveryEngine(
  api: PluginApi,
  db: Db,
  access: Access,
  maintenance: BotMaintenance,
  hook?: OnDiscoveryObservation,
  jobScope?: JobScope,
) {
  const core = api.experimental_botSubmissions?.scheduled;
  const source = discoverySources(api, db, access, jobScope);
  const ledger = suggestionStore(db);
  const running = new Map<string, AbortController>();
  const now = () => Date.now();

  function active(rule: Rule) {
    const latest = getRule(db, rule.id);

    if (
      latest?.state !== "active" ||
      latest.version !== rule.version ||
      digest(latest.mandate) !== digest(rule.mandate)
    )
      return false;

    try {
      return rule.mandate.sources.every((s) => !!source.scope(rule.mandate, s));
    } catch {
      return false;
    }
  }

  function bound(rule: Rule, s: Source) {
    return (
      active(rule) &&
      !!db
        .prepare(
          "SELECT 1 FROM bot_discovery_bindings WHERE rule=? AND version=? AND source=? AND binding=?",
        )
        .get(rule.id, rule.version, s.id, sourceKey(rule.mandate, s)) &&
      source.authorized(rule.mandate, s)
    );
  }

  function turn(m: Mandate, s: Source) {
    if (!core || !source.authorized(m, s)) return unavailable();
    const e = source.scope(m, s);
    const grant = approvedModel(db, access, core, m.ownerId, e);

    if (
      m.weekly &&
      (m.weekly.account.accountId !== grant.model.accountId ||
        m.weekly.model !== grant.model.model ||
        m.weekly.hostId !== grant.hostId)
    )
      return unavailable();

    return { e, grant, prepare: grant.core.upkeep ?? unavailable() };
  }

  function included(m: Mandate) {
    try {
      return !!m.weekly && m.sources.every((s) => !!turn(m, s));
    } catch {
      return false;
    }
  }

  async function weekly(m: Mandate) {
    const s = m.sources[0];

    if (!s) return null;

    try {
      const { grant } = turn(m, s);
      const account = await maintenance.text.pin(grant.model.accountId);

      if (turn(m, s).grant.model.accountId !== account.accountId) return null;

      return {
        account,
        model: grant.model.model,
        hostId: grant.hostId,
        weekday: 1,
        question: m.questions[0]!,
        recheckId: null,
        calls: 1 as const,
      };
    } catch {
      return null;
    }
  }

  const manual = () =>
    !!db
      .prepare(
        "SELECT 1 FROM automation_runs WHERE trigger='manual' AND status='running'",
      )
      .get();

  function root(
    m: Mandate,
    receipt: string,
    deadline: number,
    rule?: Rule,
  ): Root | null {
    const key = rule?.id ?? receipt;

    if (
      manual() ||
      running.has(key) ||
      running.size >= m.caps.activePerWorkspace
    )
      return null;
    const control = new AbortController();
    running.set(key, control);

    const open = () =>
      now() < deadline && !control.signal.aborted && (!rule || active(rule));

    let reads = 0;
    let charged: string | undefined;

    const authorized = (s: Source) =>
      open() && !manual() && (rule ? bound(rule, s) : source.authorized(m, s));

    return {
      async chargeRead(s) {
        if (!authorized(s) || reads >= m.caps.reads || charged) return false;

        if (
          rule &&
          !db
            .prepare(
              "UPDATE bot_discovery_runs SET reads=reads+1 WHERE mandate=? AND receipt=? AND status='running'",
            )
            .run(rule.id, receipt).changes
        )
          return false;
        charged = s.id;
        reads++;

        return true;
      },
      async read(s) {
        if (charged !== s.id || !authorized(s)) return unavailable();
        charged = undefined;

        return source.page(m, s, () => authorized(s));
      },
      async complete(request, valid) {
        if (!rule || !valid() || !authorized(request.assignment))
          return { kind: "denied" };
        const { e, grant, prepare } = turn(m, request.assignment);
        let held: Awaited<ReturnType<typeof reservePrivateText>> | undefined;

        const current = () =>
          authorized(request.assignment) &&
          valid() &&
          digest(turn(m, request.assignment).grant.grants) ===
            digest(grant.grants);

        const complete = guardedDiscoveryText(maintenance.text, {
          signal: control.signal,
          now,
          async check(r, phase) {
            if (!current()) return false;

            if (!held) {
              if (
                phase !== "prepare" ||
                digest(await maintenance.text.pin(grant.model.accountId)) !==
                  digest(r.reviewed.account) ||
                !current()
              )
                return false;
              held = await reservePrivateText(
                prepare,
                e,
                grant,
                rule.id,
                rule.version,
                r.purpose,
                "discovery-" + r.manifest,
                m.timezone,
                r.manifest,
                r.fingerprint,
                current,
              );
            }

            if (!held.current()) return false;

            if (phase !== "handoff") return true;

            if (!held.admit()) return false;

            return !!db
              .prepare(
                "UPDATE bot_discovery_runs SET calls=calls+1 WHERE mandate=? AND receipt=? AND status='running'",
              )
              .run(rule.id, receipt).changes;
          },
        });

        let usage: "unused" | "consumed" | "unresolved" = "unresolved";

        try {
          const result = await complete(request, current);
          usage =
            result.kind === "denied"
              ? "unused"
              : result.kind === "completed"
                ? "consumed"
                : "unresolved";

          return result;
        } finally {
          held?.settle(usage);
        }
      },
      async settle() {
        running.delete(key);
      },
    };
  }

  const runtime: DiscoveryRuntime = {
    now,
    current: active,
    subscription: bound,
    onObservation: hook,
    claim(rule, occurrence) {
      if (!active(rule) || manual()) return null;
      const m = rule.mandate;

      const blocked = db
        .prepare(
          "SELECT 1 FROM bot_discovery_runs WHERE status='running' AND mandate<>? AND mandate IN (SELECT rule FROM bot_discovery_bindings WHERE source IN (SELECT source FROM bot_discovery_bindings WHERE rule=?))",
        )
        .get(rule.id, rule.id);

      if (blocked) return null;

      if (
        occurrence.trigger === "timer" &&
        occurrence.receipt !== digest([rule.id, rule.version, rule.nextAt])
      )
        return null;

      return { nextAt: nextChecks(m, now())[0]! };
    },
    async reserve(rule, occurrence, deadline) {
      return active(rule)
        ? root(rule.mandate, occurrence.receipt, deadline, rule)
        : null;
    },
    resolve(rule, ref) {
      const s = rule.mandate.sources.find((s) => s.id === ref.sourceId);

      return s && bound(rule, s)
        ? (source.find(rule.mandate, ref)?.item ?? null)
        : null;
    },
    record(rule, idea) {
      if (!active(rule)) return [];

      if (idea.kind === "observation") {
        const row = source.find(rule.mandate, idea.item.ref);

        if (!row || row.item.status !== "open") return [];
        const stored = ledger.observe(row.key, row.material, now());

        return stored
          ? [
              {
                key: row.key,
                material: row.material,
                refs: [idea.item.ref],
                blocking: row.item.signal === "failure",
              },
            ]
          : [];
      }

      return [idea.answer.hypothesis, ...idea.answer.proposals].flatMap(
        (entry) => {
          if (!entry) return [];

          const refs = idea.evidence
            .filter((o) => entry.references.includes(o.ref.token))
            .map((o) => o.ref);

          if (
            !refs.length ||
            !refs.every((ref) => runtime.resolve(rule, ref)?.status === "open")
          )
            return [];
          const material = digest([refs, entry]);
          db.prepare(
            "INSERT OR IGNORE INTO bot_discovery_ideas VALUES(?,?,?,?)",
          ).run(rule.id, rule.version, material, JSON.stringify(entry));

          return [
            { key: digest([rule.id, refs]), material, refs, blocking: false },
          ];
        },
      );
    },
    project(rule, item) {
      const ref = item.refs[0];

      if (!ref) return null;
      const live = runtime.resolve(rule, ref);

      if (!live || live.status !== "open") return null;

      const row = db
        .prepare<[string, number, string], { summary: string }>(
          "SELECT summary FROM bot_discovery_ideas WHERE mandate=? AND version=? AND material=?",
        )
        .get(rule.id, rule.version, item.material);

      const idea = row
        ? (JSON.parse(row.summary) as {
            observed: string;
            inference: string;
            uncertainty: string;
            benefit: string;
            nextCheck: string;
          })
        : null;

      return {
        ref,
        ownerRunId: live.ownerRunId,
        title: idea
          ? [
              idea.observed,
              "Hypothesis · " + idea.inference,
              idea.uncertainty,
              idea.benefit,
              idea.nextCheck,
            ].join(" · ")
          : live.fact,
        nextCheck: idea?.nextCheck ?? "Review current evidence",
      };
    },
    included(rule, s) {
      return bound(rule, s) && included(rule.mandate);
    },
    async notify(link, revalidate) {
      if (!revalidate()) return "unknown";
      api.realtime.publish(
        "bot-discovery-changed",
        {},
        { userIds: [link.ownerId] },
      );

      return revalidate() ? "confirmed" : "unknown";
    },
  };

  function bind(rule: Rule) {
    const { mandate: m } = rule;
    db.prepare("DELETE FROM bot_discovery_bindings WHERE rule=?").run(rule.id);
    db.prepare("DELETE FROM bot_discovery_ideas WHERE mandate=?").run(rule.id);

    if (rule.state !== "active") return;

    for (const s of m.sources) {
      if (!source.authorized(m, s)) return unavailable();
      db.prepare("INSERT INTO bot_discovery_bindings VALUES(?,?,?,?)").run(
        rule.id,
        rule.version,
        s.id,
        sourceKey(m, s),
      );
    }
  }

  function due(at: number, limit: number): Occurrence[] {
    const rows = db
      .prepare<[number, number], { id: string }>(
        "SELECT id FROM bot_mandates WHERE state='active' AND next_at<=? ORDER BY next_at,id LIMIT ?",
      )
      .all(at, limit);

    return rows.flatMap(({ id }) => {
      const r = getRule(db, id);

      if (!r?.nextAt) return [];

      if (at - r.nextAt > 60000) {
        db.prepare(
          "UPDATE bot_mandates SET next_at=? WHERE id=? AND version=? AND next_at=?",
        ).run(nextChecks(r.mandate, at)[0], id, r.version, r.nextAt);

        return [];
      }

      return [
        {
          id,
          version: r.version,
          receipt: digest([id, r.version, r.nextAt]),
          at: r.nextAt,
          trigger: "timer" as const,
        },
      ];
    });
  }

  return {
    source,
    weekly,
    now,
    bind,
    runtime,
    due,
    included,
    async stop(id: string) {
      running.get(id)?.abort();

      return "stopped" as const;
    },
    once(m: Mandate, id: string, deadline: number) {
      const receipt = digest([m.workspaceId, m.ownerId, id]);
      db.prepare("DELETE FROM bot_discovery_once WHERE at<?").run(now() - day);

      if (
        !db
          .prepare("INSERT OR IGNORE INTO bot_discovery_once VALUES(?,?)")
          .run(receipt, now()).changes
      )
        return null;

      return root(m, receipt, deadline);
    },
  };
}
