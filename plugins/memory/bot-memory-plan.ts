import type {
  Fact,
  Head,
  Intent,
  Learning,
  Lifecycle,
  Link,
  Mode,
  Preview,
} from "./bot-memory-contract.js";
import { learningSchema } from "./bot-memory-contract.js";
import {
  checkFact,
  checkText,
  dependency,
  factId,
  hash,
  head,
  Knowledge,
  matches,
  requireMemory,
  stale,
  type Version,
} from "./bot-memory-data.js";

export type Effect = {
  id: string;
  current?: Version;
  original?: Version;
  content?: number;
  status: Lifecycle;
  fact: Fact;
  conflict: boolean;
};

type Proposal = {
  id: string;
  proposal: string;
  mode: Mode;
  expires_at: number;
  decision: string | null;
};

function retainedPredecessor(
  k: Knowledge,
  row: Version | undefined,
  link: Link,
) {
  return (
    link.relation === "supersedes" &&
    row?.fact.links.some(
      (l) => l.relation === link.relation && matches(l, link),
    ) &&
    k.visible(k.version(link.id, link.version), false)
  );
}

function candidates(
  k: Knowledge,
  status: "pending" | "rejected" | "draft",
  id?: string,
) {
  return k.db
    .prepare<
      unknown[],
      Proposal
    >(`SELECT id,proposal,mode,expires_at,decision FROM bot_candidates
      WHERE scope=? AND status=? AND expires_at>? ${status === "draft" ? "AND actor=?" : ""} ${id ? "AND id=?" : ""} ORDER BY created_at DESC`)
    .all(
      k.scope,
      status,
      k.now,
      ...(status === "draft" ? [k.actor] : []),
      ...(id ? [id] : []),
    )
    .map((row) => ({
      id: row.id,
      decision: row.decision,
      mode: row.mode,
      expiresAt: row.expires_at,
      learning: learningSchema.parse(JSON.parse(row.proposal)),
    }))
    .filter(
      ({ learning, decision }) =>
        learning.outputs.every(
          ({ fact, expected }) =>
            k.valid(fact) &&
            !k.suppressed(fact, status === "rejected" ? decision : null) &&
            fact.evidence.every((e) => k.access.authorized(e)) &&
            (expected
              ? k.current(expected) &&
                k.visible(k.version(expected.id, expected.version), true)
              : !k.db
                  .prepare("SELECT 1 FROM bot_facts WHERE scope=? AND id=?")
                  .get(k.scope, factId(fact))) &&
            fact.links.every(
              (l) =>
                (k.current(l) && k.visible(k.version(l.id, l.version), true)) ||
                (expected &&
                  retainedPredecessor(
                    k,
                    k.version(expected.id, expected.version),
                    l,
                  )),
            ),
        ) &&
        learning.inputs.every(
          (h) => k.current(h) && k.visible(k.version(h.id, h.version), true),
        ),
    );
}

export function reviewDraft(k: Knowledge) {
  return candidates(k, "draft").find(
    ({ learning }) =>
      learning.outputs[0]?.fact.evidence[0]?.authorization === k.actor,
  );
}

export function pending(k: Knowledge, id?: string) {
  return candidates(k, "pending", id).map(
    ({ id, mode, expiresAt, learning }) => ({ id, mode, expiresAt, learning }),
  );
}

export function rejected(k: Knowledge) {
  return candidates(k, "rejected").flatMap((row) =>
    row.decision ? [{ ...row, decision: row.decision }] : [],
  );
}

function learn(
  k: Knowledge,
  learning: Learning,
  current: Map<string, Version>,
  effects: Map<string, Effect>,
) {
  const { inputs, outputs, operation, reason } = learning;
  checkText(reason);
  requireMemory(
    operation === "save"
      ? inputs.length === 0 && outputs.length === 1
      : outputs.every((o) => !o.expected) &&
          (operation === "merge"
            ? inputs.length >= 2 && outputs.length === 1
            : inputs.length === 1 && outputs.length >= 2),
    "Invalid change members.",
  );

  for (const input of inputs) {
    const row = current.get(input.id);
    requireMemory(
      row &&
        matches(row, input) &&
        row.status === "active" &&
        !effects.has(input.id),
      stale,
    );
    requireMemory(k.visible(row, true));
    effects.set(input.id, {
      id: input.id,
      current: row,
      original: row,
      content: row.content,
      status: "consumed",
      fact: row.fact,
      conflict: false,
    });
  }

  for (const { expected, fact } of outputs) {
    checkFact(fact);
    const id = factId(fact);
    const row = current.get(id);
    requireMemory(
      !effects.has(id) && (expected ? matches(row, expected) : !row),
      stale,
    );

    if (row) requireMemory(row.status === "active" && k.visible(row, true));
    requireMemory(
      k.valid(fact) && fact.evidence.every((e) => k.access.authorized(e)),
    );
    requireMemory(
      !k.suppressed(fact),
      "This observation was rejected or forgotten. Restore it from History first.",
    );

    for (const link of fact.links) {
      if (retainedPredecessor(k, row, link)) continue;
      const target = current.get(link.id);
      requireMemory(
        target &&
          (target.status === "active" ||
            (target.status === "consumed" &&
              row?.fact.links.some(
                (l) => dependency(l) && matches(l, link),
              ))) &&
          matches(target, link) &&
          k.visible(target, true) &&
          link.id !== id,
        stale,
      );

      if (link.relation === "supersedes") {
        requireMemory(
          target.status === "active" && !effects.has(target.id),
          stale,
        );
        effects.set(target.id, {
          id: target.id,
          current: target,
          original: target,
          content: target.content,
          status: "withdrawn",
          fact: target.fact,
          conflict: false,
        });
      }
    }

    const links = [
      ...fact.links,
      ...inputs.map((h) => ({ ...h, relation: "derived-from" as const })),
    ];

    requireMemory(links.length <= 40, "Too many connections.");
    requireMemory(
      !row ||
        hash({ ...row.fact, observedAt: 0 }) !==
          hash({ ...fact, observedAt: 0 }),
      "Already learned.",
    );
    effects.set(id, {
      id,
      current: row,
      original: row,
      status: "active",
      fact: { ...fact, links },
      conflict: false,
    });
  }
}

function revert(
  k: Knowledge,
  id: string,
  current: Map<string, Version>,
  effects: Map<string, Effect>,
) {
  const members = k.members(id);
  requireMemory(members.length);

  for (const member of members) {
    const row = current.get(member.id);
    requireMemory(row && !member.reversed, stale);

    const prior =
      member.version > 1 ? k.version(member.id, member.version - 1) : undefined;

    requireMemory(
      k.visible(member, false) &&
        k.visible(row, false) &&
        (!prior || k.visible(prior, false)),
    );
    const from = prior ?? member;

    const effect: Effect = {
      id: row.id,
      current: row,
      original: prior,
      status: prior?.status ?? "withdrawn",
      content: from.content,
      fact: from.fact,
      conflict: false,
    };

    if (
      !matches(row, member) &&
      !(row.status === "consumed" && row.content === member.content)
    ) {
      effect.conflict = true;
      requireMemory(
        row.deletionGeneration === member.deletionGeneration,
        stale,
      );

      if (
        prior?.status === "active" &&
        member.status === "active" &&
        row.status === "active"
      ) {
        const merged = { ...prior.fact };
        effect.conflict = false;

        for (const field of Object.keys(merged) as (keyof Fact)[]) {
          if (hash(row.fact[field]) === hash(member.fact[field])) continue;

          if (
            hash(prior.fact[field]) !== hash(member.fact[field]) &&
            hash(prior.fact[field]) !== hash(row.fact[field])
          ) {
            effect.conflict = true;
          } else Object.assign(merged, { [field]: row.fact[field] });
        }

        effect.fact = merged;

        if (hash(merged) !== hash(prior.fact)) effect.content = undefined;
      }
    }

    effects.set(row.id, effect);
  }

  return members;
}

function expand(
  k: Knowledge,
  current: Map<string, Version>,
  effects: Map<string, Effect>,
) {
  const dependents = new Map<string, Version[]>();

  for (const v of current.values()) {
    if (v.status !== "active" && v.status !== "consumed") continue;

    for (const link of v.fact.links.filter(dependency)) {
      const rows = dependents.get(link.id) ?? [];
      rows.push(v);
      dependents.set(link.id, rows);
    }
  }

  const queue = [...effects.keys()];
  const visited = new Set<string>();

  for (const id of queue) {
    if (visited.has(id)) continue;
    visited.add(id);

    for (const v of dependents.get(id) ?? []) {
      if (effects.has(v.id)) continue;
      requireMemory(k.visible(v, false));
      effects.set(v.id, {
        id: v.id,
        current: v,
        original: v,
        content: v.content,
        status: "withdrawn",
        fact: v.fact,
        conflict: false,
      });
      queue.push(v.id);
    }
  }

  for (const v of effects.values()) {
    if (v.status !== "withdrawn" || !v.current) continue;

    for (const link of v.current.fact.links.filter(dependency)) {
      const input = current.get(link.id);

      if (
        input?.status !== "consumed" ||
        effects.has(link.id) ||
        !matches(input, link)
      )
        continue;

      if (dependents.get(link.id)?.some((d) => !effects.has(d.id))) continue;
      requireMemory(k.visible(input, true));
      effects.set(input.id, {
        id: input.id,
        current: input,
        original: input,
        content: input.content,
        status: "active",
        fact: input.fact,
        conflict: false,
      });
    }
  }
}

export function next(e: Effect): Head {
  return {
    id: e.id,
    version: (e.current?.version ?? 0) + 1,
    deletionGeneration:
      (e.current?.deletionGeneration ?? 0) + (e.status === "forgotten" ? 1 : 0),
  };
}

export function plan(k: Knowledge, intent: Intent) {
  const current = new Map(k.rows().map((v) => [v.id, v]));
  const effects = new Map<string, Effect>();
  const blocks: unknown[] = [];
  let inverse: string | null = null;
  let mode: Mode = "explicit";
  let action: string = intent.kind;
  let reason: string;

  switch (intent.kind) {
    case "learn":
      learn(k, intent, current, effects);
      mode = k.access.authority === "automatic" ? "automatic" : "explicit";
      reason = intent.reason;
      action = intent.operation;
      break;
    case "decide": {
      const candidate = pending(k, intent.candidateId)[0];
      requireMemory(candidate, stale);

      const { edited } = intent;
      let learning = candidate.learning;

      if (edited) {
        requireMemory(
          intent.accept &&
            candidate.mode === "reflection" &&
            edited.length === learning.outputs.length,
          stale,
        );

        learning = learningSchema.parse({
          ...learning,
          outputs: learning.outputs.map(({ fact, expected }, i) => {
            const value = edited[i]!;
            requireMemory(value.trim() && value.length <= 400);

            return {
              expected,
              fact:
                value === fact.value
                  ? fact
                  : { ...fact, value, summary: value },
            };
          }),
        });
      }

      if (intent.accept) learn(k, learning, current, effects);
      else if (candidate.mode !== "reflection")
        for (const o of candidate.learning.outputs)
          blocks.push(...k.markers(o.fact, false));
      action = intent.accept ? "accept" : "decline";
      reason = intent.accept
        ? edited
          ? "Owner edited proposal"
          : candidate.learning.reason
        : "Rejected proposal";
      mode = "review";
      break;
    }

    case "forget": {
      const row = current.get(intent.head.id);
      requireMemory(
        row &&
          matches(row, intent.head) &&
          (row.status === "active" || row.status === "consumed"),
        stale,
      );
      requireMemory(k.visible(row, false));
      effects.set(row.id, {
        id: row.id,
        current: row,
        original: row,
        content: row.content,
        status: "forgotten",
        fact: row.fact,
        conflict: false,
      });
      blocks.push(...k.markers(row.fact, true));
      reason = "Forgot this fact and withdrew dependent knowledge";
      break;
    }

    case "reject":
    case "revert":
    case "restore": {
      inverse = intent.changeId;

      if (intent.kind === "restore") {
        const proposal = rejected(k).find(
          (p) => p.decision === intent.changeId,
        );

        if (proposal) {
          reason =
            "Return " +
            proposal.learning.outputs[0]!.fact.subject +
            " to pending review without saving it.";
          action = "reopen";
          mode = "review";
          break;
        }
      }

      const members = revert(k, inverse, current, effects);
      const first = members[0]!;

      if (intent.kind === "reject") {
        requireMemory(first.mode === "automatic", stale);

        for (const m of members)
          if (m.status === "active") blocks.push(...k.markers(m.fact, false));
      }

      const restoring = ["revert", "reject", "forget"].includes(first.action);
      requireMemory((intent.kind === "restore") === restoring, stale);
      reason =
        (intent.kind === "reject"
          ? "Rejected"
          : restoring
            ? "Restored"
            : "Reverted") +
        " change " +
        inverse;
      break;
    }
  }

  expand(k, current, effects);
  const items = Array.from(effects.values());
  const visited = new Set<string>();
  const active = new Set<string>();

  function visit(id: string) {
    if (visited.has(id)) return;
    requireMemory(
      !active.has(id),
      "Circular dependency. Review the linked facts.",
    );
    active.add(id);
    const e = effects.get(id);
    const v = current.get(id);

    if (!e) requireMemory(v && k.visible(v, true), stale);
    const fact = e?.fact ?? v!.fact;

    if (e)
      requireMemory(
        k.valid(fact) &&
          fact.evidence.every((source) => k.access.authorized(source)),
      );

    for (const link of fact.links.filter(dependency)) {
      const changed = effects.get(link.id);

      if (changed) {
        requireMemory(
          changed.status === "active" || changed.status === "consumed",
          stale,
        );
        const old = k.version(link.id, link.version);
        requireMemory(changed.content === old.content, stale);
      } else requireMemory(matches(current.get(link.id), link), stale);
      visit(link.id);
    }

    visited.add(id);
    active.delete(id);
  }

  for (const e of items) {
    if (e.status === "active" || e.status === "consumed") visit(e.id);
  }

  const digest = hash([
    k.scope,
    k.actor,
    k.access.revision,
    intent,
    items.map((e) => [
      e.id,
      e.current && head(e.current),
      e.status,
      e.fact,
      e.conflict,
    ]),
    blocks,
  ]);

  const preview: Preview = {
    digest,
    reason,
    effects: items.map((e) => ({
      id: e.id,
      before: e.original ? k.project(e.original.fact) : null,
      now: e.current ? k.project(e.current.fact) : null,
      after: e.status === "active" ? k.project(e.fact) : null,
      status: e.status,
      version: next(e).version,
      conflict: e.conflict,
    })),
    unaffected: [...current.values()]
      .filter(
        (v) =>
          !effects.has(v.id) && v.status === "active" && k.visible(v, true),
      )
      .map((v) => v.fact.subject),
  };

  return { preview, effects, blocks, inverse, reason, mode, action };
}
