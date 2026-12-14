import type { Fact, Head } from "./bot-memory-contract.js";
import {
  dependency,
  hash,
  head,
  Knowledge,
  matches,
  normalize,
  requireMemory,
  type Version,
} from "./bot-memory-data.js";
import { activeVersion, contested } from "./bot-memory-learning.js";

export type Task = {
  operation:
    | "browse"
    | "check"
    | "permission"
    | "live"
    | "act"
    | "edit"
    | "investigate"
    | "next"
    | "recall"
    | "explain"
    | "review"
    | "reflection"
    | "unknown";
  title: string;
  terms: string;
  entities: string[];
  keys: string[];
  resources: {
    id: string;
    revision: string;
    anchors: string[];
    failure?: string;
  }[];
  changed: Head[];
  overrides: string[];
  applies(fact: Fact): boolean;
};

export type Mode = "none" | "action" | "recall" | "review";

export function modeFor(task: Task): Mode {
  switch (task.operation) {
    case "act":
    case "edit":
    case "investigate":
    case "next":
      return "action";
    case "recall":
    case "explain":
      return "recall";
    case "review":
    case "reflection":
      return "review";
    default:
      return "none";
  }
}

export function evidenceKey(f: Fact) {
  return hash(f.evidence.map((e) => e.digest).sort());
}

function contradicts(k: Knowledge, v: Version) {
  if (contested(k, v.id)) return true;

  if (
    v.fact.links.some(
      (l) =>
        l.relation === "contradicts" &&
        k.current(l) &&
        k.visible(k.version(l.id, l.version), true),
    )
  )
    return true;

  const incoming = k.db
    .prepare<[string, string, number], Head>(`
    SELECT e.id,e.version,f.deletion_generation deletionGeneration
    FROM bot_edges e JOIN bot_facts f ON e.scope=f.scope AND e.id=f.id AND e.version=f.version
    WHERE e.scope=? AND e.target=? AND e.target_version=? AND e.relation='contradicts' AND f.status='active'`)
    .all(k.scope, v.id, v.version);

  return incoming.some((h) => k.visible(k.version(h.id, h.version), true));
}

export function supported(
  k: Knowledge,
  v: Version,
  task: Task,
): "current" | "conflict" | "unavailable" {
  if (v.status !== "active" || !k.visible(v, true) || !task.applies(v.fact))
    return "unavailable";

  if (
    v.fact.kind === "procedure" &&
    (!applicability(task, v.fact) || !(v.fact.conditions || v.fact.qualifier))
  )
    return "unavailable";
  const seen = new Set<string>();
  const pending = [v];

  while (pending.length) {
    const row = pending.pop()!;

    if (seen.has(row.id)) continue;

    if (
      task.overrides.includes(row.id) ||
      !k.current(row) ||
      !row.fact.evidence.length
    )
      return "unavailable";

    if (contradicts(k, row)) return "conflict";
    seen.add(row.id);

    for (const link of row.fact.links.filter(dependency))
      pending.push(k.version(link.id, link.version));
  }

  return "current";
}

export function backed(k: Knowledge, refs: Head[], task: Task) {
  return (
    refs.length > 0 &&
    refs.every((ref) => {
      const live = activeVersion(k, ref.id);

      return (
        live && matches(live, ref) && supported(k, live, task) === "current"
      );
    })
  );
}

function words(text: string) {
  return [...new Set(normalize(text).match(/[\p{L}\p{N}_]+/gu))]
    .filter((t) => t.length <= 128)
    .slice(0, 20);
}

export const lexicalQuery =
  "SELECT id FROM bot_facts_fts WHERE scope=? AND bot_facts_fts MATCH ?";

function candidates(k: Knowledge, task: Task, mode: Mode, terms: string[]) {
  if (mode === "review")
    return new Set(task.changed.filter((h) => k.current(h)).map((h) => h.id));
  const ids = new Set(task.keys);

  const tokens = words(
    [...task.resources.map((r) => r.id), ...task.entities].join(" "),
  );

  const needles = [...new Set([...terms, ...tokens])];

  if (needles.length) {
    const query = needles.map((token) => '"' + token + '"').join(" OR ");

    for (const row of k.db
      .prepare<[string, string], { id: string }>(lexicalQuery)
      .iterate(k.scope, query))
      ids.add(row.id);
  }

  return ids;
}

function applicability(task: Task, f: Fact) {
  return task.resources.find(
    (r) =>
      r.id === f.subject &&
      !!r.revision &&
      r.anchors.some((a) => f.anchors.includes(a)) &&
      (!f.qualifier || f.qualifier === r.revision) &&
      (!r.failure || normalize(r.failure) === normalize(f.property)),
  );
}

function rank(
  k: Knowledge,
  v: Version,
  task: Task,
  mode: Mode,
  terms: string[],
) {
  const f = v.fact;
  const anchor = applicability(task, f);
  const exact = task.keys.includes(v.id);

  const entity =
    task.entities.includes(f.subject) ||
    task.resources.some((r) => r.id === f.subject);

  const lexical = new Set(
    [f.subject, f.property, f.summary, ...f.anchors].flatMap(words),
  );

  const relevance = terms.filter((t) => lexical.has(t)).length;

  if (
    mode === "action" &&
    !(anchor || exact || (entity && relevance > 0 && !f.anchors.length))
  )
    return null;

  if (mode === "recall" && !exact && !entity && !relevance) return null;
  const useful = k.access.uses?.(head(v)).some((u) => u.outcome === "used");

  const score = [
    Number(exact),
    Number(!!anchor),
    Number(entity),
    Number(v.mode === "explicit"),
    Math.min(f.evidence.length, 2),
    relevance,
    Number(!!useful),
    Number(f.pinned),
    f.observedAt,
  ];

  const reason =
    mode === "review"
      ? "Changed in this review"
      : anchor
        ? "Matches the resource, anchor and conditions"
        : exact
          ? "Matches the requested key"
          : entity
            ? "Matches the selected resource"
            : "Matches the question";

  return { v, reason, score };
}

export function select(k: Knowledge, task: Task, mode: Mode, skip: Head[]) {
  if (mode === "none") return { ranked: [], conflict: false };
  const terms = words(task.terms + " " + task.title);
  const ranked: NonNullable<ReturnType<typeof rank>>[] = [];
  let conflict = false;

  for (const id of candidates(k, task, mode, terms)) {
    const v = activeVersion(k, id);

    if (!v || skip.some((h) => matches(v, h))) continue;
    const state = supported(k, v, task);

    if (state === "unavailable") continue;
    const item = rank(k, v, task, mode, terms);

    if (!item) continue;

    if (state === "conflict") conflict = true;
    else ranked.push(item);
  }

  ranked.sort((a, b) => {
    for (let i = 0; i < a.score.length; i++) {
      const diff = b.score[i]! - a.score[i]!;

      if (diff) return diff;
    }

    return a.v.id.localeCompare(b.v.id);
  });

  return { ranked, conflict };
}

export function renderEntry(k: Knowledge, row: Version, detail: boolean) {
  const f = row.fact;
  const source = f.evidence[0];
  requireMemory(source);

  return JSON.stringify({
    version: row.id + "@" + row.version,
    project: k.access.scope.projectId,
    subject: f.subject,
    property: f.property,
    ...(f.qualifier ? { revision: f.qualifier } : {}),
    ...(f.anchors.length ? { anchors: f.anchors } : {}),
    ...(f.conditions ? { when: f.conditions } : {}),
    value: f.value,
    ...(f.exception ? { except: f.exception } : {}),
    ...(detail && f.details ? { details: f.details } : {}),
    source: [source.issuer, source.object, source.revision],
  });
}
