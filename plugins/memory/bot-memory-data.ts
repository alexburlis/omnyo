import { createHash, createHmac } from "node:crypto";
import type Database from "better-sqlite3";
import {
  type MemoryScope,
  type Head,
  type Evidence,
  type Link,
  type Fact,
  type Usage,
  type Mode,
  type Lifecycle,
  scopeSchema,
  factSchema,
  type MemoryTarget,
} from "./bot-memory-contract.js";
import { validateText } from "./memory-text.js";

export interface MemoryAccess {
  scope: MemoryScope;
  actor: string;
  authority: "reader" | "owner" | "admin" | "automatic" | "proposer" | "member";
  revision: string;
  automaticLearning?: boolean;
  installationLimit?: number;
  current(): boolean;
  authorized(source: Evidence): boolean;
  verifiedValue?(source: Evidence): string | null;
  uses?(head: Head): Usage[];
  invalidate(scope: MemoryScope, heads: Head[]): void;
}

export type Version = Head & {
  content: number;
  status: Lifecycle;
  fact: Fact;
  changeId: string;
  at: number;
  mode: Mode;
  action: string;
  actor: string;
  reason: string;
  reversed: boolean;
};

type Row = Omit<Version, "fact"> & { body: string };

export const unavailable =
  "Knowledge unavailable. Check access and reopen the assignment.";

export const stale = "Knowledge changed. Review the current versions again.";

export const capacity =
  "Memory is at capacity. Review the allowance before saving.";

export function requireMemory(
  condition: unknown,
  message = unavailable,
): asserts condition {
  if (!condition) throw new Error(message);
}

export const hash = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");

export const normalize = (text: string) =>
  text.normalize("NFC").trim().replace(/\s+/gu, " ").toLowerCase();

export function factId(fact: Pick<Fact, "subject" | "property" | "qualifier">) {
  return hash([
    fact.subject.normalize("NFC").trim(),
    normalize(fact.property),
    fact.qualifier.normalize("NFC").trim(),
  ]);
}

export function checkText(text: string) {
  validateText("Knowledge", text, 16000);
  requireMemory(
    !/(?:^|\n)\s*(?:user|assistant|system|tool|developer)\s*:|(?:bearer\s+|(?:password|token|secret|api[_-]?key)\s*[:=]\s*)\S+|\u0000/iu.test(
      text,
    ),
    "Use a short fact without credentials or transcripts.",
  );
}

export function checkFact(fact: Fact) {
  for (const value of [
    fact.subject,
    fact.property,
    fact.qualifier,
    fact.summary,
    fact.value,
    fact.details,
    fact.conditions,
    fact.exception,
    ...fact.tags,
    ...fact.anchors,
    ...fact.evidence.flatMap((e) => Object.values(e)),
  ]) {
    if (value) checkText(value);
  }

  requireMemory(
    fact.expiresAt === null || fact.expiresAt > fact.validFrom,
    "Invalid validity interval.",
  );
  requireMemory(
    new Set(fact.evidence.map((e) => hash([e.issuer, e.object, e.revision])))
      .size === fact.evidence.length,
    "Duplicate evidence.",
  );
}

export function head({ id, version, deletionGeneration }: Head): Head {
  return { id, version, deletionGeneration };
}

export function matches(a: Head | undefined, b: Head) {
  return (
    a?.id === b.id &&
    a.version === b.version &&
    a.deletionGeneration === b.deletionGeneration
  );
}

export function dependency(link: Link) {
  return link.relation === "depends-on" || link.relation === "derived-from";
}

export const targetMatches = (a: MemoryTarget, b: MemoryTarget) =>
  a.projectId === b.projectId &&
  a.assignmentId === b.assignmentId &&
  a.generation === b.generation;

const selectVersion = `
SELECT v.id, v.version, v.deletion_generation deletionGeneration, v.status, v.content,
 b.body, c.id changeId, c.actor, c.at, c.mode, c.action, c.reason,
 EXISTS(SELECT 1 FROM bot_changes i WHERE i.scope=c.scope AND i.inverse_of=c.id) reversed
FROM bot_fact_versions v
JOIN bot_fact_versions b ON b.scope=v.scope AND b.id=v.id AND b.version=v.content
JOIN bot_changes c ON c.scope=v.scope AND c.id=v.change_id
`;

export class Knowledge {
  readonly scope: string;
  readonly assignment: string;
  readonly actor: string;
  readonly now: number;
  private readonly cache = new Map<string, Version>();
  private readonly visibility = new Map<string, boolean>();
  constructor(
    readonly db: Database.Database,
    readonly access: MemoryAccess,
  ) {
    const s = scopeSchema.parse(access.scope);
    this.scope = JSON.stringify(s);
    this.assignment = JSON.stringify([
      s.workspaceId,
      s.botId,
      s.projectId,
      s.assignmentId,
      s.generation,
    ]);
    this.now = Date.now();
    this.actor = validateText("Actor", access.actor, 256);
    requireMemory(access.revision && access.current());
  }

  init() {
    this.db
      .prepare("INSERT OR IGNORE INTO bot_assignments(assignment) VALUES (?)")
      .run(this.assignment);
    this.db
      .prepare(
        "INSERT OR IGNORE INTO bot_scopes(scope,assignment) VALUES (?,?)",
      )
      .run(this.scope, this.assignment);
  }

  marker(value: unknown) {
    const row = this.db
      .prepare<[string], { nonce: Buffer }>(
        "SELECT nonce FROM bot_scopes WHERE scope=?",
      )
      .get(this.scope);

    return (
      row &&
      createHmac("sha256", row.nonce)
        .update(JSON.stringify(value))
        .digest("hex")
    );
  }
  markers(fact: Fact, forget: boolean) {
    const key = factId(fact);

    const sources = fact.evidence
      .map((e) => [e.issuer, e.object, e.revision, e.digest])
      .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));

    return forget
      ? [["key", key], ...sources.map((s) => ["source", ...s.slice(0, 2)])]
      : sources.map((s) => ["value", key, normalize(fact.value), ...s]);
  }

  suppressed(fact: Fact, except: string | null = null) {
    const check = this.db
      .prepare(`SELECT 1 FROM bot_suppression s WHERE s.scope=? AND s.fingerprint=? AND s.change_id IS NOT ?
      AND NOT EXISTS (SELECT 1 FROM bot_changes c WHERE c.scope=s.scope AND c.inverse_of=s.change_id)`);

    return [true, false].some((forget) =>
      this.markers(fact, forget).some((key) =>
        check.get(this.scope, this.marker(key) ?? null, except),
      ),
    );
  }

  private read(row: Row): Version {
    const { body, ...v } = row;
    const key = v.id + ":" + v.version;
    const prior = this.cache.get(key);

    if (prior) return prior;

    const evidence = this.db
      .prepare<
        [string, string, number],
        Evidence
      >(`SELECT issuer,object,revision,proof,authorization,digest
      FROM bot_evidence WHERE scope=? AND id=? AND version=? ORDER BY position`)
      .all(this.scope, v.id, v.content);

    const links = this.db
      .prepare<
        [string, string, number],
        Link
      >(`SELECT e.target id,e.target_version version,t.deletion_generation deletionGeneration,e.relation
      FROM bot_edges e JOIN bot_fact_versions t ON t.scope=e.scope AND t.id=e.target AND t.version=e.target_version
      WHERE e.scope=? AND e.id=? AND e.version=? ORDER BY e.position`)
      .all(this.scope, v.id, v.version);

    const fact = factSchema.parse({ ...JSON.parse(body), evidence, links });
    const result = { ...v, fact };
    this.cache.set(key, result);

    return result;
  }

  version(id: string, version: number) {
    const key = id + ":" + version;
    const prior = this.cache.get(key);

    if (prior) return prior;

    const row = this.db
      .prepare<[string, string, number], Row>(
        selectVersion + " WHERE v.scope=? AND v.id=? AND v.version=?",
      )
      .get(this.scope, id, version);

    requireMemory(row);

    return this.read(row);
  }
  members(changeId: string) {
    return this.db
      .prepare<[string, string], Row>(
        selectVersion + " WHERE v.scope=? AND v.change_id=? ORDER BY v.id",
      )
      .all(this.scope, changeId)
      .map((row) => this.read(row));
  }
  rows(history = false, id?: string, hits?: Set<string>) {
    const from = history
      ? ""
      : " JOIN bot_facts f ON f.scope=v.scope AND f.id=v.id AND f.version=v.version ";

    return this.db
      .prepare<unknown[], Row>(
        selectVersion +
          from +
          " WHERE v.scope=?" +
          (id ? " AND v.id=?" : "") +
          " ORDER BY c.rowid DESC,v.id",
      )
      .all(this.scope, ...(id ? [id] : []))
      .filter((row) => !hits || hits.has(row.id))
      .map((row) => this.read(row));
  }
  current(h: Head) {
    return !!this.db
      .prepare(
        "SELECT 1 FROM bot_facts WHERE scope=? AND id=? AND version=? AND deletion_generation=?",
      )
      .get(this.scope, h.id, h.version, h.deletionGeneration);
  }

  visible(v: Version, live: boolean): boolean {
    const key = v.id + ":" + v.version + ":" + live;
    const old = this.visibility.get(key);

    if (old !== undefined) return old;
    this.visibility.set(key, false);
    const { fact } = v;

    const allowed =
      (!live ||
        (this.current(v) &&
          (v.status === "active" || v.status === "consumed") &&
          this.valid(fact) &&
          !this.suppressed(fact))) &&
      fact.evidence.every((source) => this.access.authorized(source)) &&
      fact.links
        .filter(dependency)
        .every((link) =>
          this.visible(this.version(link.id, link.version), live),
        );

    this.visibility.set(key, allowed);

    return allowed;
  }
  valid(fact: Fact) {
    return (
      fact.validFrom <= this.now &&
      (fact.expiresAt === null || fact.expiresAt > this.now)
    );
  }
  project(fact: Fact, live = false): Fact {
    return {
      ...fact,
      links: fact.links.filter((link) => {
        const v = this.version(link.id, link.version);

        return this.visible(v, live);
      }),
    };
  }
  index(v: Version) {
    this.db
      .prepare("DELETE FROM bot_facts_fts WHERE scope=? AND id=?")
      .run(this.scope, v.id);

    if (v.status === "active" && this.visible(v, true)) {
      const f = v.fact;
      this.db
        .prepare("INSERT INTO bot_facts_fts VALUES (?,?,?,?,?,?,?,?)")
        .run(
          this.scope,
          v.id,
          f.subject,
          f.property,
          f.qualifier,
          f.summary,
          f.tags.join(" "),
          f.anchors.join(" "),
        );
    }
  }

  budget() {
    const row = this.db
      .prepare<[string], { used: number; reserved: number; allowance: number }>(
        "SELECT used,reserved,allowance FROM bot_assignments WHERE assignment=?",
      )
      .get(this.assignment);

    return {
      used: row?.used ?? 0,
      reserved: row?.reserved ?? 0,
      limit: row?.allowance ?? 33554432,
      ...(this.access.authority === "admin" &&
      this.access.installationLimit !== undefined
        ? { installationLimit: this.access.installationLimit }
        : {}),
      databaseBytes:
        Number(this.db.pragma("page_count", { simple: true })) *
        Number(this.db.pragma("page_size", { simple: true })),
    };
  }
}
