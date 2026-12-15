import { z } from "zod";
import {
  factSchema,
  type Fact,
  type Learning,
  type Head,
} from "./bot-memory-contract.js";
import {
  Knowledge,
  checkFact,
  checkText,
  factId,
  hash,
  head,
  normalize,
  requireMemory,
  stale,
  type MemoryAccess,
} from "./bot-memory-data.js";
import { inTurn, type Library, type Turn } from "./bot-memory-turn.js";

const reference = z.string().regex(/^[A-Za-z0-9._:-]{1,128}$/u);

export const proposals = z.strictObject({
  observations: z.array(reference).max(3),
});

type Basis =
  | {
      kind: "preference";
      choices: Array<{
        task: string;
        comparison: string;
        value: string;
        evidenceDigest: string;
      }>;
      inferred: boolean;
    }
  | { kind: "decision"; deliberate: boolean; rationale: string }
  | { kind: "fact"; authoritative: boolean; stableAttribute: string }
  | {
      kind: "procedure";
      resource: string;
      anchor: string;
      failure: string;
      operation: string;
      check: string;
      result: "verified" | "unverified";
      cause: "established" | "omitted" | "guessed";
    };

export type Observation = {
  requestId: string;
  actor: string;
  purpose: string;
  inputDigest: string;
  origin: Turn["origin"];
  resultId: string;
  fact: Fact;
  basis: Basis;
  provenance:
    | "durable"
    | "temporary"
    | "instruction"
    | "external"
    | "log"
    | "self-assessment"
    | "approval";
  ambiguous: boolean;
};

type Settlement =
  | { phase: "pending" | "failed" }
  | {
      phase: "completed" | "correction";
      requestId: string;
      resultId: string;
      inputDigest: string;
      checks: {
        operation: string;
        check: string;
        digest: string;
        outcome: "passed" | "failed";
      }[];
    };

export interface LearningOwner {
  settlement(turn: Turn): Settlement;
  observation(turn: Turn, reference: string): Observation | null;
  current(turn: Turn, observation: Observation): boolean;
  authorize(
    turn: Turn,
    observation: Observation,
    authority: "automatic" | "proposer",
  ): MemoryAccess | null;
}

export function proposeObservations(
  library: Library,
  turn: Turn,
  input: z.input<typeof proposals>,
) {
  const { observations } = proposals.parse(input);

  return inTurn(library, turn, (k, controls) => {
    requireMemory(
      controls.automatic &&
        turn.origin === "private" &&
        turn.access.scope.audienceKind === "owner",
    );

    const insert = k.db.prepare(
      `INSERT OR IGNORE INTO bot_turn_proposals(scope,turn,observation) VALUES (?,?,?)`,
    );

    for (const id of observations) {
      checkText(id);
      insert.run(k.scope, turn.turnId, id);
    }

    const count = k.db
      .prepare<[string, string], { n: number }>(
        "SELECT count(*) n FROM bot_turn_proposals WHERE scope=? AND turn=?",
      )
      .get(k.scope, turn.turnId)!.n;

    requireMemory(
      count <= 3,
      "Only three observations can be proposed per turn.",
    );

    return { proposed: count };
  });
}

function decision(
  o: Observation,
  result: Extract<Settlement, { resultId: string }>,
) {
  const { basis: b, fact: f } = o;

  if (
    b.kind !== f.kind ||
    o.provenance !== "durable" ||
    /\b(?:for now|just this once|only today|this time only|always approve|auto-approve)\b/iu.test(
      f.value,
    )
  )
    return "skip";

  switch (b.kind) {
    case "preference": {
      const first = b.choices[0];

      if (!first || b.inferred || !first.comparison.trim() || !f.conditions)
        return "review";

      const choices = b.choices.filter(
        (c) =>
          c.task.trim() &&
          c.comparison === first.comparison &&
          normalize(c.value) === normalize(f.value) &&
          f.evidence.some((e) => e.digest === c.evidenceDigest),
      );

      return choices.length === b.choices.length &&
        new Set(choices.map((c) => c.task)).size >= 2 &&
        new Set(choices.map((c) => c.evidenceDigest)).size >= 2
        ? "save"
        : "review";
    }

    case "decision":
      return b.deliberate && b.rationale.trim() && f.details === b.rationale
        ? "save"
        : "review";
    case "fact":
      return b.authoritative &&
        normalize(b.stableAttribute) === normalize(f.property)
        ? "save"
        : "skip";
    case "procedure": {
      if (
        result.phase !== "completed" ||
        !b.operation ||
        !b.check ||
        !result.checks.some(
          (c) =>
            c.operation === b.operation &&
            c.check === b.check &&
            c.outcome === "passed" &&
            f.evidence.some((e) => e.digest === c.digest),
        )
      )
        return "skip";

      if (b.cause === "guessed" || b.result !== "verified") return "skip";

      return b.resource === f.subject &&
        !!b.anchor &&
        f.anchors.includes(b.anchor) &&
        !!b.failure &&
        f.property === b.failure &&
        f.conditions &&
        f.exception
        ? "save"
        : "review";
    }
  }
}

export function activeVersion(k: Knowledge, id: string) {
  const row = k.db
    .prepare<[string, string], Head>(
      "SELECT id,version,deletion_generation deletionGeneration FROM bot_facts WHERE scope=? AND id=?",
    )
    .get(k.scope, id);

  if (!row) return null;

  return k.version(id, row.version);
}

export function contested(k: Knowledge, id: string) {
  return !!k.db
    .prepare(`SELECT 1 FROM bot_turn_proposals p
    JOIN bot_candidates c ON c.scope=p.scope AND c.id=p.receipt
    WHERE p.scope=? AND p.fact=? AND p.outcome='conflict'
    AND c.status='pending' AND c.expires_at>? LIMIT 1`)
    .get(k.scope, id, k.now);
}

type Disposition =
  | { outcome: "saved" | "pending" | "conflict"; fact: string; receipt: string }
  | { outcome: "ignored" };

function consider(
  library: Library,
  turn: Turn,
  k: Knowledge,
  owner: LearningOwner,
  id: string,
  result: Extract<Settlement, { resultId: string }>,
  changed: Head[],
): Disposition {
  const o = owner.observation(turn, id);
  const ignored = { outcome: "ignored" } as const;

  if (
    !o ||
    o.actor !== k.actor ||
    o.origin !== turn.origin ||
    o.purpose !== turn.purpose ||
    o.requestId !== turn.requestId ||
    o.inputDigest !== turn.inputDigest ||
    o.resultId !== result.resultId ||
    !owner.current(turn, o)
  )
    return ignored;
  const parsed = factSchema.safeParse(o.fact);

  if (!parsed.success) return ignored;
  const fact = parsed.data;

  try {
    checkFact(fact);
  } catch {
    return ignored;
  }

  if (
    fact.pinned ||
    fact.observedAt > k.now ||
    k.suppressed(fact) ||
    !k.valid(fact) ||
    !fact.evidence.every((e) => k.access.authorized(e)) ||
    !fact.links.every(
      (l) =>
        k.current(l) &&
        k.visible(k.version(l.id, l.version), true) &&
        !contested(k, l.id),
    )
  )
    return ignored;
  const action = decision({ ...o, fact }, result);

  if (action === "skip") return ignored;
  const key = factId(fact);
  const old = activeVersion(k, key);

  if (
    old &&
    (old.status !== "active" ||
      !k.visible(old, true) ||
      (normalize(old.fact.value) === normalize(fact.value) &&
        old.fact.conditions === fact.conditions &&
        old.fact.exception === fact.exception))
  )
    return ignored;

  const conflict =
    !!old ||
    contested(k, key) ||
    fact.links.some((l) => l.relation === "contradicts");

  const learning: Learning = {
    kind: "learn",
    operation: "save",
    inputs: [],
    outputs: [{ expected: old ? head(old) : null, fact }],
    reason: conflict
      ? "Resolve conflicting evidence"
      : "Verified " + fact.kind + " from this task",
  };

  const automatic = action === "save" && !conflict && !o.ambiguous;
  const authority = automatic ? "automatic" : "proposer";
  const grant = owner.authorize(turn, o, authority);

  if (
    !grant ||
    grant.authority !== authority ||
    grant.actor !== k.actor ||
    !grant.current() ||
    new Knowledge(k.db, grant).scope !== k.scope ||
    !fact.evidence.every((e) => grant.authorized(e))
  )
    return ignored;

  const access: MemoryAccess = {
    ...grant,
    current: () =>
      grant.current() && turn.access.current() && owner.current(turn, o),
    invalidate: (_, heads) => changed.push(...heads),
  };

  if (!automatic) {
    const receipt = library.store.propose(access, learning, "automatic");

    if (conflict && old) changed.push(head(old));

    return { outcome: conflict ? "conflict" : "pending", fact: key, receipt };
  }

  const preview = library.store.preview(access, learning);

  const receipt = library.store.confirm(
    access,
    hash([turn.requestId, result.resultId, key]),
    learning,
    preview.digest,
  );

  return { outcome: "saved", fact: key, receipt: receipt.changeId };
}

export function settleObservations(
  library: Library,
  turn: Turn,
  owner: LearningOwner,
) {
  const changed: Head[] = [];

  const outcomes = inTurn(library, turn, (k, controls) => {
    const results: Disposition[] = [];
    const result = owner.settlement(turn);

    if (result.phase === "pending") return results;

    const eligible =
      controls.automatic &&
      turn.origin === "private" &&
      turn.access.scope.audienceKind === "owner" &&
      "resultId" in result &&
      !!result.resultId &&
      result.requestId === turn.requestId &&
      result.inputDigest === turn.inputDigest &&
      result.checks.every((c) => c.outcome === "passed");

    const rows = k.db
      .prepare<[string, string], { observation: string }>(
        "SELECT observation FROM bot_turn_proposals WHERE scope=? AND turn=? AND outcome IS NULL ORDER BY observation",
      )
      .all(k.scope, turn.turnId);

    for (const row of rows) {
      const item: Disposition =
        eligible && "resultId" in result
          ? consider(
              library,
              turn,
              new Knowledge(k.db, k.access),
              owner,
              row.observation,
              result,
              changed,
            )
          : { outcome: "ignored" };

      k.db
        .prepare(`UPDATE bot_turn_proposals SET outcome=?,result=?,fact=?,receipt=?
        WHERE scope=? AND turn=? AND observation=? AND outcome IS NULL`)
        .run(
          item.outcome,
          eligible && "resultId" in result ? result.resultId : null,
          "fact" in item ? item.fact : null,
          "receipt" in item ? item.receipt : null,
          k.scope,
          turn.turnId,
          row.observation,
        );
      results.push(item);
    }

    requireMemory(
      !rows.length || hash(result) === hash(owner.settlement(turn)),
      stale,
    );

    return results;
  });

  if (changed.length) turn.access.invalidate(turn.access.scope, changed);

  return outcomes;
}
