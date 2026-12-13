import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import {
  type Intent,
  type Query,
  type Learning,
  type Receipt,
  type Revision,
  type MemoryPage,
  type Head,
  intentSchema,
  learningSchema,
  querySchema,
} from "./bot-memory-contract.js";
import {
  capacity,
  dependency,
  hash,
  head,
  Knowledge,
  normalize,
  requireMemory,
  stale,
  type MemoryAccess,
  type Version,
} from "./bot-memory-data.js";
import {
  next,
  pending,
  rejected,
  reviewDraft,
  plan,
  type Effect,
} from "./bot-memory-plan.js";

export type { MemoryAccess };

export { botMemoryMigration } from "./bot-memory-migration.js";

function owner(access: MemoryAccess) {
  requireMemory(
    (access.authority === "owner" || access.authority === "admin") &&
      access.scope.audienceKind === "owner",
  );
}

const auditBytes = 4096;

const memberBytes = 8192;

function cost(items: Effect[]) {
  return (
    auditBytes +
    items.reduce(
      (sum, e) =>
        sum +
        memberBytes +
        (e.content ? 0 : 2 * Buffer.byteLength(JSON.stringify(e.fact))),
      0,
    )
  );
}

function extendReservations(k: Knowledge, items: Effect[]) {
  const anchors = new Set<string>();

  for (const item of items) {
    if (item.current) anchors.add(item.id);

    for (const link of item.fact.links)
      if (dependency(link)) anchors.add(link.id);
  }

  if (!anchors.size) return 0;

  const roots = k.db
    .prepare<{ scope: string; anchors: string }, { id: string }>(`
    WITH affected(id) AS (SELECT value FROM json_each(@anchors))
    SELECT r.id FROM bot_open_reserves r WHERE r.scope=@scope AND r.id IN (
      SELECT change_id FROM bot_fact_versions WHERE scope=@scope AND id IN affected
      UNION SELECT change_id FROM bot_inverse_extensions WHERE scope=@scope AND id IN affected
    )`)
    .all({ scope: k.scope, anchors: JSON.stringify([...anchors]) });

  const read = k.db.prepare<[string, string, string], { bytes: number }>(
    "SELECT bytes FROM bot_inverse_extensions WHERE scope=? AND change_id=? AND id=?",
  );

  const extend = k.db
    .prepare(`INSERT INTO bot_inverse_extensions VALUES(?,?,?,?)
    ON CONFLICT(scope,change_id,id) DO UPDATE SET bytes=excluded.bytes`);

  let added = 0;

  for (const root of roots) {
    const original = new Map(k.members(root.id).map((v) => [v.id, v]));

    for (const item of items) {
      const member = original.get(item.id);
      let extra = member ? 0 : memberBytes;

      if (member && member.version > 1 && !item.content) {
        const prior = k.version(member.id, member.version - 1);
        extra = 2 * Buffer.byteLength(JSON.stringify([prior.fact, item.fact]));
      }

      if (!extra) continue;
      const before = read.get(k.scope, root.id, item.id)?.bytes ?? 0;

      if (extra <= before) continue;
      extend.run(k.scope, root.id, item.id, extra);
      added += extra - before;
    }
  }

  return added;
}

function admit(
  k: Knowledge,
  bytes: number,
  reserve: number,
  release: number,
  kind: "ordinary" | "correction" | "restriction",
) {
  const b = k.budget();
  requireMemory(b.reserved >= release);

  if (kind !== "restriction" && bytes + reserve > release) {
    const limit = kind === "correction" ? b.limit : Math.floor(0.9 * b.limit);
    requireMemory(
      b.used + b.reserved + bytes + reserve - release <= limit,
      capacity,
    );
  }

  k.db
    .prepare(
      "UPDATE bot_assignments SET used=used+?,reserved=reserved+? WHERE assignment=?",
    )
    .run(bytes, reserve - release, k.assignment);
}

function append(
  k: Knowledge,
  e: Effect,
  change: string,
  effects: Map<string, Effect>,
) {
  const { db, scope } = k;
  const { id, version, deletionGeneration } = next(e);

  if (e.current) {
    requireMemory(
      db
        .prepare(`UPDATE bot_facts SET version=?, deletion_generation=?, status=?
      WHERE scope=? AND id=? AND version=? AND deletion_generation=?`)
        .run(
          version,
          deletionGeneration,
          e.status,
          scope,
          id,
          e.current.version,
          e.current.deletionGeneration,
        ).changes === 1,
      stale,
    );
  } else
    db.prepare("INSERT INTO bot_facts VALUES (?,?,?,?,?)").run(
      scope,
      id,
      version,
      deletionGeneration,
      e.status,
    );
  const { evidence, links, ...body } = e.fact;
  db.prepare("INSERT INTO bot_fact_versions VALUES (?,?,?,?,?,?,?,?,?)").run(
    scope,
    id,
    version,
    deletionGeneration,
    e.current?.version ?? null,
    e.status,
    change,
    e.content ?? version,
    e.content ? null : JSON.stringify(body),
  );

  if (!e.content) {
    const insert = db.prepare(
      "INSERT INTO bot_evidence VALUES (?,?,?,?,?,?,?,?,?,?)",
    );

    evidence.forEach((s, i) =>
      insert.run(
        scope,
        id,
        version,
        i,
        s.issuer,
        s.object,
        s.revision,
        s.proof,
        s.authorization,
        s.digest,
      ),
    );
  }

  const link = db.prepare("INSERT INTO bot_edges VALUES (?,?,?,?,?,?,?)");
  links.forEach((l, i) => {
    const rebound =
      dependency(l) && (e.status === "active" || e.status === "consumed")
        ? effects.get(l.id)
        : undefined;

    link.run(
      scope,
      id,
      version,
      i,
      l.id,
      rebound ? next(rebound).version : l.version,
      l.relation,
    );
  });
}

function receipt(k: Knowledge, key: string, digest?: string): Receipt | null {
  const row = k.db
    .prepare<
      [string, string],
      { id: string; action: string; actor: string; digest: string }
    >(
      "SELECT id,action,actor,digest FROM bot_changes WHERE scope=? AND operation_key=?",
    )
    .get(k.scope, key);

  if (!row) return null;
  requireMemory(
    row.actor === k.actor && (!digest || digest === row.digest),
    stale,
  );
  const members = k.members(row.id);
  requireMemory(members.every((m) => k.visible(m, false)));

  return { changeId: row.id, action: row.action, heads: members.map(head) };
}

function dropDraft(k: Knowledge, id?: string) {
  const prior = k.db
    .prepare<[string, string], { id: string; bytes: number }>(
      "SELECT id,bytes FROM bot_candidates WHERE scope=? AND actor=? AND status='draft'",
    )
    .get(k.scope, k.actor);

  if (!prior || (id && prior.id !== id)) return false;
  k.db
    .prepare(
      "DELETE FROM bot_candidates WHERE scope=? AND id=? AND status='draft'",
    )
    .run(k.scope, prior.id);
  admit(k, -prior.bytes, 0, 0, "restriction");

  return true;
}

function apply(
  k: Knowledge,
  key: string,
  intent: Intent,
  review: string,
  resolve: string[],
  literal = false,
) {
  const digest = hash([intent, literal ? "selection" : review, resolve]);
  const replay = receipt(k, key, digest);

  if (replay) return { receipt: replay, created: false };
  const { db, scope } = k;

  const { preview, effects, blocks, inverse, reason, mode, action } = plan(
    k,
    intent,
  );

  requireMemory(literal || review === preview.digest, stale);
  const items = [...effects.values()];
  requireMemory(
    items.every((e) => !e.conflict || resolve.includes(e.id)),
    "Resolve overlapping changes first.",
  );

  if (k.access.authority === "automatic") {
    requireMemory(
      intent.kind === "learn" &&
        intent.operation === "save" &&
        items.length === 1 &&
        !items[0]?.current,
      "Review this change first.",
    );
  }

  if (intent.kind === "learn" && k.access.authority !== "automatic") {
    const draft = reviewDraft(k);

    if (draft && hash(draft.learning) === hash(intent)) dropDraft(k, draft.id);
  }

  const bytes = cost(items);

  const release = inverse
    ? (db
        .prepare<[string, string], { reserve: number }>(
          "SELECT reserve FROM bot_open_reserves WHERE scope=? AND id=?",
        )
        .get(scope, inverse)?.reserve ?? 0)
    : 0;

  const reserve =
    (inverse && release > 0) || !items.length
      ? 0
      : auditBytes + items.length * memberBytes;

  const restriction =
    action === "forget" || action === "reject" || action === "decline";

  const correction =
    items.every((e) => e.current) && action === "save" && mode === "explicit";

  admit(
    k,
    bytes,
    reserve + (reserve && !restriction ? extendReservations(k, items) : 0),
    release,
    restriction ? "restriction" : correction ? "correction" : "ordinary",
  );
  const change = randomUUID();
  db.prepare("INSERT INTO bot_changes VALUES (?,?,?,?,?,?,?,?,?,?,?,?)").run(
    scope,
    change,
    key,
    digest,
    mode,
    action,
    k.actor,
    reason,
    k.now,
    inverse,
    bytes,
    reserve,
  );

  for (const block of blocks)
    db.prepare("INSERT OR IGNORE INTO bot_suppression VALUES (?,?,?)").run(
      scope,
      k.marker(block),
      change,
    );

  for (const item of items) append(k, item, change, effects);

  if (intent.kind === "decide") {
    requireMemory(
      db
        .prepare(
          "UPDATE bot_candidates SET status=?,decision=? WHERE scope=? AND id=? AND status='pending'",
        )
        .run(
          intent.accept ? "accepted" : "rejected",
          change,
          scope,
          intent.candidateId,
        ).changes === 1,
      stale,
    );
  }

  if (action === "reopen") {
    requireMemory(
      db
        .prepare(
          "UPDATE bot_candidates SET status='pending',decision=? WHERE scope=? AND decision=? AND status='rejected'",
        )
        .run(change, scope, inverse).changes === 1,
      stale,
    );
  }

  const live = new Knowledge(db, k.access);

  for (const e of items) {
    const v = live.version(e.id, next(e).version);

    if (v.status === "active") requireMemory(live.visible(v, true), stale);
    live.index(v);
  }

  const eligible = new Set(pending(live).map((c) => c.id));

  for (const { id } of db
    .prepare<[string], { id: string }>(
      "SELECT id FROM bot_candidates WHERE scope=? AND status='pending'",
    )
    .all(scope)) {
    if (!eligible.has(id))
      db.prepare(
        "UPDATE bot_candidates SET status=CASE WHEN expires_at<=? THEN 'expired' ELSE 'invalidated' END WHERE scope=? AND id=?",
      ).run(k.now, scope, id);
  }

  return { receipt: receipt(live, key, digest)!, created: true };
}

function view(k: Knowledge, v: Version): Revision {
  const prior = v.version > 1 ? k.version(v.id, v.version - 1) : undefined;

  return {
    ...head(v),
    status: v.status,
    fact: k.project(v.fact),
    at: v.at,
    actor: v.actor,
    reason: v.reason,
    action: v.action,
    mode: v.mode,
    changeId: v.changeId,
    previous: prior && k.visible(prior, false) ? k.project(prior.fact) : null,
    uses: k.access.uses
      ? [...k.access.uses(head(v))].sort((a, b) => b.at - a.at)
      : null,
    reversible: !v.reversed,
  };
}

function filteredVersions(
  k: Knowledge,
  history: boolean,
  q: Query,
  id?: string,
) {
  const query = querySchema.parse(q);
  const tokens = normalize(query.search ?? "").match(/[\p{L}\p{N}_]+/gu) ?? [];
  let hits: Set<string> | undefined;

  if (!history && tokens.length) {
    const rows = k.db
      .prepare<[string, string], { id: string }>(
        `SELECT id FROM bot_facts_fts WHERE scope=? AND bot_facts_fts MATCH ?`,
      )
      .all(
        k.scope,
        tokens
          .slice(0, 20)
          .map((t) => '"' + t + '"*')
          .join(" AND "),
      );

    hits = new Set(rows.map((r) => r.id));
  }

  const filtered = k.rows(history, id, hits).filter((v) => {
    if (!history && v.status !== "active") return false;

    if (
      (query.status && v.status !== query.status) ||
      (query.mode && v.mode !== query.mode) ||
      (query.since && v.at < query.since)
    )
      return false;

    if (!k.visible(v, !history)) return false;
    const f = v.fact;

    if (
      query.source &&
      !f.evidence.some((e) =>
        normalize(e.issuer + " " + e.object).includes(normalize(query.source!)),
      )
    )
      return false;

    return (
      !history ||
      tokens.every((t) =>
        normalize(
          [
            f.subject,
            f.property,
            f.qualifier,
            f.summary,
            ...f.tags,
            ...f.anchors,
          ].join(" "),
        ).includes(t),
      )
    );
  });

  const start = query.offset ?? 0;

  return {
    rows: filtered.slice(start, start + (query.limit ?? 20)),
    total: filtered.length,
  };
}

function page(
  k: Knowledge,
  history: boolean,
  query: Query,
  id?: string,
): MemoryPage {
  const { rows, total } = filteredVersions(k, history, query, id);
  const draft = id ? undefined : reviewDraft(k);

  return {
    ...(draft && {
      reviewDraft: {
        id: draft.id,
        mode: draft.mode,
        learning: draft.learning,
        expiresAt: draft.expiresAt,
      },
    }),
    items: rows.map((v) => view(k, v)),
    total,
    pending: pending(k),
    rejected: history ? rejected(k) : [],
    budget: k.budget(),
  };
}

export class BotMemoryStore {
  private suspended = false;
  constructor(readonly db: Database.Database) {
    const drift = db
      .prepare(`SELECT 1 FROM bot_assignments a WHERE
      a.used <> (SELECT COALESCE(SUM(c.bytes),0) FROM bot_changes c JOIN bot_scopes s USING(scope) WHERE s.assignment=a.assignment)
        + (SELECT COALESCE(SUM(p.bytes),0) FROM bot_candidates p JOIN bot_scopes s USING(scope) WHERE s.assignment=a.assignment)
      OR a.reserved <> (SELECT COALESCE(SUM(c.reserve),0) FROM bot_open_reserves c JOIN bot_scopes s USING(scope)
        WHERE s.assignment=a.assignment) LIMIT 1`)
      .get();

    requireMemory(
      !drift,
      "Knowledge accounting changed. Reconcile storage before use.",
    );
  }

  private run<T>(
    access: MemoryAccess,
    write: boolean,
    fn: (k: Knowledge) => T,
  ): T {
    requireMemory(
      !this.suspended,
      "Knowledge suspended. Reconcile storage before use.",
    );

    const tx = this.db.transaction(() => {
      const k = new Knowledge(this.db, access);

      if (write) k.init();
      const result = fn(k);
      requireMemory(access.current());

      return result;
    });

    try {
      return write ? tx.immediate() : tx();
    } catch (error) {
      if (
        error instanceof Error &&
        "code" in error &&
        /^SQLITE_(FULL|IOERR|CORRUPT|READONLY|NOTADB)/.test(String(error.code))
      )
        this.suspended = true;
      throw error;
    }
  }

  changeTeamFact(
    access: MemoryAccess,
    key: string,
    requested: Learning | { kind: "forget"; head: Head },
  ) {
    requireMemory(
      access.authority === "member" &&
        access.current() &&
        !access.automaticLearning &&
        (access.scope.audienceKind === "member" ||
          access.scope.audienceKind === "room") &&
        key.length > 0 &&
        key.length <= 256,
    );
    const intent = intentSchema.parse(requested);
    requireMemory(
      intent.kind === "forget" ||
        (intent.kind === "learn" &&
          intent.operation === "save" &&
          !intent.inputs.length &&
          intent.outputs.length === 1 &&
          !intent.outputs[0]?.expected &&
          !intent.outputs[0]?.fact.links.length),
    );

    const result = this.run(access, true, (k) => {
      const result = apply(k, key, intent, "", [], true);
      requireMemory(
        !this.db
          .prepare(
            "SELECT 1 FROM bot_facts WHERE scope=? AND status='active' LIMIT 1 OFFSET 10",
          )
          .get(k.scope),
        "Forget a private fact before saving another.",
      );

      return result;
    });

    if (result.created) access.invalidate(access.scope, result.receipt.heads);
  }

  list(access: MemoryAccess, query: Query = {}) {
    owner(access);

    return this.run(access, false, (k) => page(k, false, query));
  }
  history(access: MemoryAccess, query: Query = {}, id?: string) {
    owner(access);

    return this.run(access, false, (k) => page(k, true, query, id));
  }
  get(access: MemoryAccess, id: string) {
    owner(access);

    return this.run(
      access,
      false,
      (k) => page(k, false, {}, id).items[0] ?? null,
    );
  }

  lookup(access: MemoryAccess, query: Query = {}, id?: string) {
    requireMemory(access.authority === "reader");

    return this.run(access, false, (k) =>
      filteredVersions(k, false, { ...query, limit: 10 }, id).rows.map((v) => ({
        ...head(v),
        subject: v.fact.subject,
        summary: v.fact.summary,
        ...(id ? { fact: k.project(v.fact, true) } : {}),
      })),
    );
  }
  eligible(access: MemoryAccess, heads: Head[]) {
    return this.run(
      access,
      false,
      (k) =>
        heads.length > 0 &&
        heads.every((h) => {
          if (!k.current(h)) return false;
          const row = k.version(h.id, h.version);

          return row.status === "active" && k.visible(row, true);
        }),
    );
  }
  preview(access: MemoryAccess, intent: Intent) {
    if (access.authority !== "automatic") owner(access);

    return this.run(
      access,
      false,
      (k) => plan(k, intentSchema.parse(intent)).preview,
    );
  }
  confirm(
    access: MemoryAccess,
    key: string,
    intent: Intent,
    digest: string,
    resolve: string[] = [],
  ) {
    if (access.authority !== "automatic") owner(access);
    requireMemory(key.length > 0 && key.length <= 256);

    const result = this.run(access, true, (k) =>
      apply(k, key, intentSchema.parse(intent), digest, resolve),
    );

    if (result.created) access.invalidate(access.scope, result.receipt.heads);

    return result.receipt;
  }
  remember(access: MemoryAccess, key: string, learning: Learning) {
    owner(access);
    requireMemory(
      key.length > 0 &&
        key.length <= 256 &&
        learning.operation === "save" &&
        !learning.outputs[0]?.expected,
    );
    const input = learningSchema.parse(learning);

    const result = this.run(access, true, (k) =>
      apply(k, key, input, "", [], true),
    );

    if (result.created) access.invalidate(access.scope, result.receipt.heads);

    return result.receipt;
  }
  receipt(access: MemoryAccess, operationKey: string) {
    owner(access);

    return this.run(access, false, (k) => receipt(k, operationKey));
  }
  retainDraft(access: MemoryAccess, input: Learning, replace: string | null) {
    owner(access);
    this.run(access, true, (k) => {
      const learning = learningSchema.parse(input);
      plan(k, learning);
      const old = reviewDraft(k);
      requireMemory((old?.id ?? null) === replace, stale);
      const evidence = learning.outputs[0]?.fact.evidence[0];
      requireMemory(
        learning.operation === "save" &&
          evidence?.issuer === "owner" &&
          evidence.authorization === k.actor &&
          evidence.digest,
      );
      dropDraft(k);
      const proposal = JSON.stringify(learning);
      const bytes = Buffer.byteLength(proposal) + auditBytes;
      admit(
        k,
        bytes,
        0,
        0,
        learning.outputs[0]?.expected ? "correction" : "ordinary",
      );
      k.db
        .prepare(
          `INSERT INTO bot_candidates VALUES (?,?,?,?,'explicit',?,?,?,?,'draft',NULL)`,
        )
        .run(
          k.scope,
          evidence.digest,
          hash(["draft", learning]),
          proposal,
          k.actor,
          k.now,
          k.now + 14 * 86400000,
          bytes,
        );
    });
  }

  discardDraft(access: MemoryAccess, id: string) {
    owner(access);
    this.run(access, true, (k) => requireMemory(dropDraft(k, id), stale));
  }

  propose(
    access: MemoryAccess,
    input: Learning,
    mode: "automatic" | "reflection",
    applyId?: string,
  ) {
    requireMemory(access.authority === "proposer");

    return this.run(access, true, (k) => {
      const learning = learningSchema.parse(input);

      const fingerprint = hash([
        learning.inputs,
        learning.outputs.map((o) => ({
          ...o,
          fact: { ...o.fact, observedAt: 0 },
        })),
      ]);

      const old = this.db
        .prepare<[string, string], { id: string; status: string }>(
          "SELECT id,status FROM bot_candidates WHERE scope=? AND fingerprint=?",
        )
        .get(k.scope, fingerprint);

      if (old) {
        requireMemory(
          old.status !== "rejected",
          "This observation was rejected.",
        );
        requireMemory(pending(k, old.id).length, stale);

        return old.id;
      }

      plan(k, learning);
      const proposal = JSON.stringify(learning);
      const bytes = Buffer.byteLength(proposal) + auditBytes;
      admit(k, bytes, 0, 0, "ordinary");
      const id = applyId ?? randomUUID();
      this.db
        .prepare(
          "INSERT INTO bot_candidates VALUES (?,?,?,?,?,?,?,?,?,'pending',NULL)",
        )
        .run(
          k.scope,
          id,
          fingerprint,
          proposal,
          mode,
          k.actor,
          k.now,
          k.now + 14 * 86400000,
          bytes,
        );

      return id;
    });
  }
  setAllowance(
    access: MemoryAccess,
    bytes: number,
    installationLimit: number,
    expected?: number,
  ) {
    owner(access);
    requireMemory(
      access.authority === "admin" &&
        Number.isSafeInteger(bytes) &&
        bytes > 0 &&
        bytes <= installationLimit,
    );

    return this.run(access, true, (k) => {
      const b = k.budget();
      requireMemory(expected === undefined || expected === b.limit, stale);
      requireMemory(bytes >= b.used + b.reserved, capacity);
      this.db
        .prepare("UPDATE bot_assignments SET allowance=? WHERE assignment=?")
        .run(bytes, k.assignment);

      return k.budget();
    });
  }
  rebuild(access: MemoryAccess) {
    owner(access);
    this.run(access, true, (k) => {
      this.db.prepare("DELETE FROM bot_facts_fts WHERE scope=?").run(k.scope);

      for (const row of k.rows()) k.index(row);
    });
  }
}
