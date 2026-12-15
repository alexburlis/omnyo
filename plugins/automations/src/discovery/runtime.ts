import type { ExperimentalPluginRpcHandlerContext as Caller } from "@omnyo/plugin-sdk";
import { requireOwner, type Page, type Window } from "./subscriptions.js";
import { z } from "zod";
import type { Db } from "../data.js";
import {
  audienceKey,
  digest,
  eligible,
  inQuietHours,
  observationSchema,
  referenceSchema,
  parseAnswer,
  sourceKey,
  stage,
  weeklySlot,
  type DiscoveryAnswer,
  type Mandate,
  type Observation,
  type Reference,
  type Source,
} from "./policy.js";
import { checkpoint, getRule, saveCheckpoint, type Rule } from "./store.js";

export type Invalidation =
  | "work:changed"
  | "tasks:changed"
  | "projects:changed";

export type Occurrence = {
  id: string;
  version: number;
  receipt: string;
  at: number;
  trigger: "timer" | "manual" | "event" | "luna" | Invalidation;
  covered?: { sourceId: string; revision: string };
};

export type Outcome =
  | "complete"
  | "partial"
  | "denied"
  | "busy"
  | "held"
  | "invalid"
  | "stale"
  | "skipped";

type Idea =
  | { kind: "observation"; item: Observation; stage: string }
  | { kind: "exploration"; answer: DiscoveryAnswer; evidence: Observation[] };

type Item = {
  key: string;
  material: string;
  refs: Reference[];
  blocking: boolean;
};

type Projection = {
  ref: Reference;
  ownerRunId: string | null;
  title: string;
  nextCheck: string;
};

export type TextRequest = {
  purpose: "exploration" | "luna";
  tools: [];
  slot: string;
  fingerprint: string;
  assignment: Source;
  reviewed: NonNullable<Mandate["weekly"]>;
  evidence: Observation[];
  manifest: string;
  deadline: number;
};

type Completion =
  | { kind: "denied" }
  | { kind: "unknown" }
  | { kind: "completed"; output: unknown };

export interface Root {
  chargeRead(source: Source): Promise<boolean>;
  read(source: Source, window: Window): Promise<Page>;
  complete(input: TextRequest, revalidate: () => boolean): Promise<Completion>;
  settle(outcome: Outcome): Promise<void>;
}

export type OnDiscoveryObservation = (
  rule: Rule,
  occurrence: Occurrence,
  observation: Observation,
  runtime: DiscoveryRuntime,
) => Promise<void>;

export interface DiscoveryRuntime {
  onObservation?: OnDiscoveryObservation;
  now(): number;
  current(rule: Rule): boolean;
  subscription(rule: Rule, source: Source): boolean;
  claim(rule: Rule, occurrence: Occurrence): { nextAt: number } | null;
  reserve(
    rule: Rule,
    occurrence: Occurrence,
    deadline: number,
  ): Promise<Root | null>;
  resolve(rule: Rule, ref: Reference): Observation | null;
  record(rule: Rule, idea: Idea): Item[];
  project(rule: Rule, item: Item): Projection | null;
  included(rule: Rule, s: Source): boolean;
  notify(
    link: { ownerId: string; mandateId: string; batch: string },
    revalidate: () => boolean,
  ): Promise<"confirmed" | "unknown">;
}

const itemSchema = z.object({
  key: z.string(),
  material: z.string(),
  refs: z.array(referenceSchema).min(1),
  blocking: z.boolean(),
});

function active(db: Db, r: Rule, api: DiscoveryRuntime) {
  const live = getRule(db, r.id);

  return (
    live?.state === "active" && live.version === r.version && api.current(r)
  );
}

function permitted(api: DiscoveryRuntime, r: Rule, s: Source) {
  return s.expiresAt > api.now() && api.subscription(r, s);
}

function resolve(api: DiscoveryRuntime, r: Rule, ref: Reference) {
  const source = r.mandate.sources.find((s) => s.id === ref.sourceId);

  if (!source || !permitted(api, r, source)) return null;
  const result = observationSchema.safeParse(api.resolve(r, { ...ref }));

  if (
    !result.success ||
    digest(result.data.ref) !== digest(referenceSchema.parse(ref))
  )
    return null;
  const age = api.now() - result.data.checkedAt;

  return age >= 0 && age <= source.freshnessMinutes * 60000
    ? result.data
    : null;
}

function record(db: Db, r: Rule, api: DiscoveryRuntime, idea: Idea) {
  const items = api.record(r, idea);

  for (const item of items) {
    const value = itemSchema.parse(item);

    const urgent =
      value.blocking &&
      idea.kind === "observation" &&
      r.mandate.immediate.some((signal) => signal === idea.item.signal);

    db.prepare(`INSERT INTO bot_discovery_digest VALUES (?,?,?,?,?,'pending',NULL)
      ON CONFLICT(mandate,material) DO NOTHING`).run(
      r.id,
      r.version,
      digest([value.key, value.material]),
      JSON.stringify(value),
      Number(urgent),
    );
  }
}

function collect(
  db: Db,
  r: Rule,
  api: DiscoveryRuntime,
  state: "pending" | "confirmed" | "sending",
  batch?: string,
) {
  const rows = db
    .prepare(`SELECT material,reference,urgent,batch FROM bot_discovery_digest
    WHERE mandate=? AND version=? AND state=? AND (? IS NULL OR batch=?) ORDER BY rowid`)
    .all(r.id, r.version, state, batch ?? null, batch ?? null);

  const items = new Map<string, Projection>();
  const materials: string[] = [];

  function currentReference(ref: Reference) {
    const fact = resolve(api, r, ref);

    return fact && (fact.status === "open" || fact.status === "owned");
  }

  const projected: {
    row: { material: string; urgent: number };
    projection: Projection | null;
    item: z.infer<typeof itemSchema>;
  }[] = [];

  for (const raw of rows) {
    const row = z
      .object({
        material: z.string(),
        reference: z.string(),
        urgent: z.number(),
      })
      .parse(raw);

    const item = itemSchema.parse(JSON.parse(row.reference));

    const valid = item.refs.every(currentReference);

    const projection = valid ? api.project(r, structuredClone(item)) : null;

    projected.push({ row, projection, item });
  }

  for (const { row, projection, item } of projected) {
    const ref = referenceSchema.safeParse(projection?.ref);

    if (
      !projection ||
      !ref.success ||
      !item.refs.some((original) => digest(original) === digest(ref.data)) ||
      !item.refs.every(currentReference)
    ) {
      if (state === "pending")
        db.prepare(
          "UPDATE bot_discovery_digest SET state='withdrawn' WHERE mandate=? AND material=? AND state='pending'",
        ).run(r.id, row.material);
      continue;
    }

    if (
      state !== "confirmed" &&
      !row.urgent &&
      inQuietHours(r.mandate, api.now())
    )
      continue;
    materials.push(row.material);

    items.set(projection.ref.obligation, projection);
  }

  return { materials, items: [...items.values()].slice(0, 5) };
}

export function openDigest(
  db: Db,
  api: DiscoveryRuntime,
  id: string,
  batch: string,
  ctx: Caller,
) {
  const rule = getRule(db, id);

  if (!rule || !batch) return [];
  requireOwner(ctx, rule.mandate, api.now());

  if (!active(db, rule, api)) return [];

  const { items } = collect(db, rule, api, "confirmed", batch);
  requireOwner(ctx, rule.mandate, api.now());

  return active(db, rule, api) ? items : [];
}

export async function deliverDigest(db: Db, api: DiscoveryRuntime, r: Rule) {
  const selected = db
    .transaction(() => {
      if (!active(db, r, api)) return null;
      const { materials } = collect(db, r, api, "pending");

      if (!materials.length) return null;
      const batch = digest([r.id, r.version, materials]);

      const update = db.prepare(
        "UPDATE bot_discovery_digest SET state='sending',batch=? WHERE mandate=? AND material=? AND state='pending'",
      );

      for (const key of materials) update.run(batch, r.id, key);

      return batch;
    })
    .immediate();

  if (!selected) return "empty";

  const valid = () =>
    active(db, r, api) &&
    collect(db, r, api, "sending", selected).items.length > 0;

  let outcome: "confirmed" | "unknown" | "withdrawn" = "unknown";

  try {
    outcome = valid()
      ? await api.notify(
          { ownerId: r.mandate.ownerId, mandateId: r.id, batch: selected },
          valid,
        )
      : "withdrawn";
  } finally {
    db.prepare(
      "UPDATE bot_discovery_digest SET state=? WHERE mandate=? AND batch=? AND state='sending'",
    ).run(outcome, r.id, selected);
  }

  return outcome;
}

type Pass = {
  db: Db;
  rule: Rule;
  api: DiscoveryRuntime;
  root: Root;
  occurrence: Occurrence;
  deadline: number;
  reads: number;
  calls: number;
};

function current(p: Pass) {
  return p.api.now() < p.deadline && active(p.db, p.rule, p.api);
}

async function sourceWindow(p: Pass, s: Source) {
  const { db, rule: r, api, root } = p;
  const key = sourceKey(r.mandate, s);
  const cp = checkpoint(db, r, key, s.cursor);

  if (cp.retryAt > api.now()) return null;
  const { trigger, covered } = p.occurrence;

  if (
    (trigger === "event" || trigger === "luna" || trigger === "manual") &&
    covered?.sourceId === s.id &&
    covered.revision === cp.after &&
    cp.coveredAt !== null &&
    !cp.pending &&
    !cp.deadlines.length
  )
    return [];

  for (let n = 0; n < s.maxReads; n++) {
    if (!current(p) || !permitted(api, r, s) || p.reads >= r.mandate.caps.reads)
      return null;

    const window = {
      after: cp.after,
      upper: cp.pending?.upper ?? String(p.occurrence.at),
      page: cp.pending?.page ?? null,
    };

    if (!(await root.chargeRead(s)) || !current(p) || !permitted(api, r, s))
      return null;
    p.reads++;
    let page: Page;

    try {
      page = await root.read(s, window);
    } catch {
      if (current(p) && permitted(api, r, s)) {
        cp.retryAt = api.now() + 60000;
        saveCheckpoint(db, r, key, cp);
      }

      return null;
    }

    if (!current(p) || !permitted(api, r, s)) return null;

    if (page.kind === "unavailable") {
      cp.retryAt = page.retryAt;
      saveCheckpoint(db, r, key, cp);

      return null;
    }

    if (
      !page.upper ||
      (cp.pending && page.upper !== cp.pending.upper) ||
      page.references.length > 100 ||
      page.references.some((ref) => ref.sourceId !== s.id)
    )
      return null;

    const refs = [
      ...(cp.pending?.refs ?? []),
      ...page.references.map((ref) => referenceSchema.parse(ref)),
    ];

    if (refs.length > 500) return null;

    if (page.next !== null) {
      if (!page.next || page.next === window.page) return null;
      cp.pending = { upper: page.upper, page: page.next, refs };
      saveCheckpoint(db, r, key, cp);
      continue;
    }

    return db
      .transaction(() => {
        const facts: Observation[] = [];

        for (const ref of refs) {
          const o = resolve(api, r, ref);

          if (!o) return null;
          facts.push(o);
        }

        const updated = new Set(facts.map((o) => o.ref.objectId));

        for (const ref of [...cp.deadlines, ...cp.owned]) {
          if (updated.has(ref.objectId)) continue;
          const live = resolve(api, r, ref);

          if (live) facts.push(live);
        }

        const deadlines = facts
          .filter(
            (o) =>
              o.signal === "deadline" &&
              o.status === "open" &&
              o.dueAt !== null &&
              o.dueAt > api.now(),
          )
          .map((o) => o.ref);

        if (deadlines.length > 500 || !current(p) || !permitted(api, r, s))
          return null;

        const owned = facts
          .filter((o) => o.status === "owned" && o.ownerRunId)
          .slice(0, 5)
          .map((o) => o.ref);

        for (const item of eligible(r.mandate, facts, api.now())) {
          const reason = stage(item, api.now());

          const evidence = digest([
            key,
            item.ref.objectId,
            item.ref.revision,
            reason,
          ]);

          if (
            reason &&
            db
              .prepare(
                "INSERT INTO bot_discovery_findings VALUES (?,?) ON CONFLICT DO NOTHING",
              )
              .run(r.id, evidence).changes
          )
            record(db, r, api, { kind: "observation", item, stage: reason });
        }

        saveCheckpoint(db, r, key, {
          after: page.upper,
          deadlines,
          owned,
          pending: null,
          retryAt: 0,
          coveredAt: api.now(),
        });

        return facts;
      })
      .immediate();
  }

  return null;
}

export function activeOwners(db: Db, r: Rule, api: DiscoveryRuntime) {
  const owners = new Set<string>();

  if (!active(db, r, api)) return [];

  for (const s of r.mandate.sources) {
    const cp = checkpoint(db, r, sourceKey(r.mandate, s), s.cursor);

    for (const ref of cp.owned) {
      const o = resolve(api, r, ref);

      if (o?.status === "owned" && o.ownerRunId) owners.add(o.ownerRunId);
    }
  }

  return [...owners].slice(0, 5);
}

function bounded(facts: Observation[]) {
  const result: Observation[] = [];

  for (const o of facts) {
    if (result.length >= 20 || JSON.stringify([...result, o]).length > 8000)
      break;
    result.push(o);
  }

  return result;
}

async function explore(
  p: Pass,
  assignment: Source,
  slot: string,
  facts: Observation[],
) {
  const { db, api, rule: r, root } = p;
  const m = r.mandate;
  const reviewed = m.weekly;

  if (!reviewed) return "skipped";
  const project = audienceKey(assignment);
  const sources = m.sources.filter((s) => audienceKey(s) === project);
  const evidence = bounded(eligible(m, facts, api.now()));

  if (facts.length && !evidence.length) return "skipped";

  const fingerprint = digest([
    project,
    reviewed.question,
    reviewed.recheckId,
    sources
      .map((s) => digest([s.operation, s.filter, [...s.fields].sort()]))
      .sort(),
    evidence
      .map((o) => [
        o.ref.sourceId,
        o.ref.objectId,
        o.ref.revision,
        stage(o, api.now()),
      ])
      .sort(),
  ]);

  if (
    !evidence.length &&
    db
      .prepare(
        "SELECT 1 FROM bot_discovery_exploration WHERE mandate=? AND project=? AND question=? AND disposition<>'denied'",
      )
      .get(r.id, project, digest([reviewed.question, reviewed.recheckId]))
  )
    return "skipped";

  const valid = () =>
    current(p) &&
    sources.every((s) => permitted(api, r, s)) &&
    evidence.every((o) => {
      const live = resolve(api, r, o.ref);

      return (
        live &&
        digest({ ...live, checkedAt: 0 }) === digest({ ...o, checkedAt: 0 })
      );
    });

  if (
    p.calls >= m.caps.startsPerWorkspace ||
    !valid() ||
    !api.included(r, assignment)
  )
    return "denied";

  const claim = db
    .prepare(
      `INSERT INTO bot_discovery_exploration VALUES(?,?,?,?,?,'unknown') ON CONFLICT DO NOTHING`,
    )
    .run(
      r.id,
      project,
      slot,
      fingerprint,
      digest([reviewed.question, reviewed.recheckId]),
    );

  if (!claim.changes) return "skipped";

  const update = (status: string) =>
    db
      .prepare(
        "UPDATE bot_discovery_exploration SET disposition=? WHERE mandate=? AND project=? AND slot=?",
      )
      .run(status, r.id, project, slot);

  const manifest = digest([
    r.id,
    m.workspaceId,
    m.botId,
    m.ownerId,
    m.roleRevision,
    m.mode,
    p.occurrence.receipt,
    r.version,
    reviewed,
    fingerprint,
    slot,
    sources,
    evidence,
  ]);

  const result = await root.complete(
    {
      purpose: m.mode === "luna" ? "luna" : "exploration",
      tools: [],
      slot,
      fingerprint,
      assignment,
      reviewed,
      evidence,
      manifest,
      deadline: p.deadline,
    },
    () => valid() && api.included(r, assignment),
  );

  if (result.kind === "denied") {
    update("denied");

    return "denied";
  }

  p.calls++;

  if (result.kind === "unknown") return "held";

  if (!valid()) {
    update("withdrawn");

    return "stale";
  }

  const answer = parseAnswer(result.output, evidence);

  if (!answer) {
    update("invalid");

    return "invalid";
  }

  db.transaction(() => {
    if (answer.hypothesis || answer.proposals.length)
      record(db, r, api, { kind: "exploration", answer, evidence });
    update(answer.hypothesis || answer.proposals.length ? "proposed" : "empty");
  }).immediate();

  return "complete";
}

export async function runDiscovery(
  db: Db,
  api: DiscoveryRuntime,
  occurrence: Occurrence,
): Promise<Outcome> {
  const rule = getRule(db, occurrence.id);

  if (
    !rule ||
    rule.version !== occurrence.version ||
    !active(db, rule, api) ||
    occurrence.at < rule.changedAt ||
    occurrence.at > api.now()
  )
    return "stale";

  const status = db
    .transaction(() => {
      if (!active(db, rule, api)) return "stale";

      if (
        db
          .prepare(
            "SELECT 1 FROM bot_discovery_runs WHERE mandate=? AND status='running'",
          )
          .get(rule.id)
      )
        return "busy";

      if (
        db
          .prepare(
            "SELECT 1 FROM bot_discovery_runs WHERE mandate=? AND receipt=?",
          )
          .get(rule.id, occurrence.receipt)
      )
        return "skipped";

      if (occurrence.trigger === "timer" && occurrence.at !== rule.nextAt)
        return "stale";
      const claim = api.claim(rule, occurrence);

      if (!claim) return "denied";

      if (occurrence.trigger === "timer")
        db.prepare(
          "UPDATE bot_mandates SET next_at=? WHERE id=? AND version=?",
        ).run(claim.nextAt, rule.id, rule.version);
      db.prepare(
        "INSERT INTO bot_discovery_runs(mandate,version,receipt,started,status) VALUES (?,?,?,?,'running')",
      ).run(rule.id, rule.version, occurrence.receipt, api.now());

      return "running";
    })
    .immediate();

  if (status !== "running") return status;
  const deadline = api.now() + rule.mandate.caps.minutes * 60000;
  let root: Root | null = null;
  let pass: Pass | undefined;
  let outcome: Outcome = "held";
  const missing: string[] = [];

  try {
    root = await api.reserve(rule, occurrence, deadline);

    if (!root) {
      outcome = "denied";

      return outcome;
    }

    pass = { db, rule, api, root, occurrence, deadline, reads: 0, calls: 0 };

    const groups = new Map<
      string,
      { assignment: Source; facts: Observation[]; complete: boolean }
    >();

    for (const s of rule.mandate.sources) {
      const key = audienceKey(s);

      const group = groups.get(key) ?? {
        assignment: s,
        facts: [],
        complete: true,
      };

      const facts = await sourceWindow(pass, s);

      if (!facts) {
        group.complete = false;
        missing.push(s.id);
      } else group.facts.push(...facts);
      groups.set(key, group);

      if (
        facts &&
        api.onObservation &&
        rule.mandate.mode === "luna" &&
        s.operation === "github.watch"
      ) {
        for (const candidate of eligible(rule.mandate, facts, api.now())) {
          if (!current(pass) || !permitted(api, rule, s)) break;
          const live = resolve(api, rule, candidate.ref);

          if (live && eligible(rule.mandate, [live], api.now()).length)
            await api.onObservation(rule, occurrence, live, api);
        }
      }
    }

    if (!current(pass)) {
      outcome = "stale";

      return outcome;
    }

    const slot =
      occurrence.trigger === "timer"
        ? weeklySlot(rule.mandate, occurrence.at)
        : null;

    outcome = "complete";

    for (const group of groups.values()) {
      if (!group.complete) {
        if (outcome === "complete") outcome = "partial";
      } else if (slot) {
        const result = await explore(pass, group.assignment, slot, group.facts);

        if (result !== "complete" && result !== "skipped") outcome = result;

        if (result === "held") break;
      }
    }

    if (current(pass) && (await deliverDigest(db, api, rule)) === "unknown")
      outcome = "held";

    return outcome;
  } catch (error) {
    outcome = "held";
    throw error;
  } finally {
    await root?.settle(outcome);
    db.prepare(
      "UPDATE bot_discovery_runs SET status=?,reads=?,calls=?,missing=? WHERE mandate=? AND receipt=? AND status='running'",
    ).run(
      outcome,
      pass?.reads ?? 0,
      pass?.calls ?? 0,
      JSON.stringify(missing),
      rule.id,
      occurrence.receipt,
    );
  }
}
