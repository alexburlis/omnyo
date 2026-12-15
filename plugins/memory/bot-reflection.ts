import type { BotSourceDirectory } from "@omnyo/plugin-sdk";
import {
  head,
  hash,
  Knowledge,
  requireMemory,
  dependency,
  type Version,
} from "./bot-memory-data.js";
import type { MemoryOwnerPorts } from "./bot-memory-owner.js";
import type { MemoryAccess } from "./bot-memory-data.js";
import type { LearningPolicy } from "./bot-memory-turn.js";
import type { BotMemoryStore } from "./bot-memory.js";
import { settings } from "./bot-memory-turn.js";
import type { Learning } from "./bot-memory-contract.js";

type Reflection = NonNullable<BotSourceDirectory["maintenanceMemory"]>;

type Scope = Parameters<Reflection["read"]>[0];

type Item = Parameters<Reflection["stage"]>[2][number];

type Group = NonNullable<ReturnType<Reflection["read"]>>["groups"][number];

function learning(k: Knowledge, c: Item): Learning {
  const members = c.members.map((m) => {
    const v = k.version(m.id, m.version);
    requireMemory(
      k.current(m) &&
        k.visible(v, true) &&
        !v.fact.pinned &&
        v.fact.value === m.before &&
        v.status === "active",
    );

    return v;
  });

  const first = members[0]!;
  const fact = first.fact;
  const evidence = members.flatMap((v) => v.fact.evidence);

  const cite = (e: Item["citations"][number]) =>
    JSON.stringify([e.issuer, e.object, e.revision]);

  const expected = new Set(evidence.map(cite));
  requireMemory(
    c.citations.length === expected.size &&
      c.citations.every((e) => expected.delete(cite(e))),
  );
  const reason = c.reason;

  if (c.operation === "split" || c.operation === "consolidate") {
    const merge = c.operation === "consolidate";
    requireMemory(
      merge
        ? members.length >= 2 &&
            c.after.length === 1 &&
            members.every(
              (v) =>
                v.fact.value === c.after[0] &&
                v.fact.subject === fact.subject &&
                v.fact.property === fact.property &&
                v.fact.conditions === fact.conditions &&
                v.fact.exception === fact.exception,
            )
        : members.length === 1 &&
            c.after.length > 1 &&
            c.after.join("\n") === fact.value,
    );
    const stable = hash(members.map(head));

    return {
      kind: "learn",
      operation: merge ? "merge" : "split",
      inputs: members.map(head),
      reason,
      outputs: c.after.map((value, i) => ({
        expected: null,
        fact: {
          ...fact,
          value,
          summary: value,
          qualifier: [
            fact.qualifier,
            merge ? "merge" : "split",
            stable.slice(0, 12),
            i + 1,
          ]
            .join(" ")
            .trim(),
          evidence: [...new Map(evidence.map((e) => [cite(e), e])).values()],
        },
      })),
    };
  }

  if (c.operation === "correct") {
    const value = c.after[0]!;
    requireMemory(
      members.length === 1 &&
        c.after.length === 1 &&
        value !== fact.value &&
        value.length <= 400 &&
        evidence.some((e) => k.access.verifiedValue?.(e) === value),
    );

    return {
      kind: "learn",
      operation: "save",
      inputs: [],
      reason,
      outputs: [
        { expected: head(first), fact: { ...fact, value, summary: value } },
      ],
    };
  }

  const link = c.operation === "link" || c.operation === "contradiction";
  const value = c.after[0]!;
  requireMemory(
    value === fact.value &&
      members.length === (link ? 2 : 1) &&
      c.after.length === members.length &&
      members.every((m, i) => m.fact.value === c.after[i]),
  );

  const links = link
    ? [
        ...fact.links,
        {
          ...head(members[1]!),
          relation:
            c.operation === "link"
              ? ("related" as const)
              : ("contradicts" as const),
        },
      ]
    : fact.links;

  const tags = link ? fact.tags : [...new Set([...fact.tags, "needs-review"])];

  return {
    kind: "learn",
    operation: "save",
    inputs: [],
    reason,
    outputs: [{ expected: head(first), fact: { ...fact, links, tags } }],
  };
}

function groups(k: Knowledge, cursor: string | null): Group[] {
  const rows = k.db
    .prepare<
      [string, number],
      { id: string; version: number; sequence: number }
    >(
      `SELECT f.id,f.version,c.rowid sequence FROM bot_facts f
      JOIN bot_fact_versions v USING(scope,id,version)
      JOIN bot_changes c ON c.scope=v.scope AND c.id=v.change_id
      WHERE f.scope=? AND f.status='active' AND c.rowid>? ORDER BY c.rowid,f.id LIMIT 21`,
    )
    .all(k.scope, Number(cursor ?? -1));

  const out: Group[] = [];
  const seen = new Set<string>();

  for (const row of rows) {
    const changed = k.version(row.id, row.version);
    requireMemory(k.visible(changed, true));

    const group =
      out.at(-1)?.sequence === row.sequence
        ? out.at(-1)!
        : ({ sequence: row.sequence, changed: [], facts: [] } as Group);

    if (out.at(-1) !== group) out.push(group);
    group.changed.push(row.id);
    const queue: Version[] = [changed];

    for (const v of queue) {
      if (seen.has(v.id)) continue;
      seen.add(v.id);
      requireMemory(k.visible(v, true) && seen.size <= 40);
      const f = v.fact;
      const links = f.links.filter(dependency);

      for (const l of links) queue.push(k.version(l.id, l.version));
      group.facts.push({
        ...head(v),
        key: hash([f.subject, f.property, f.qualifier]),
        value: f.value,
        conditions: f.conditions,
        fix: f.exception,
        sources: f.evidence.map((e) => {
          const { issuer, object, revision } = e;
          const value = k.access.verifiedValue?.(e);

          return {
            issuer,
            object,
            revision,
            ...(value && value.length <= 400 && value !== f.value
              ? { value }
              : {}),
          };
        }),
        dependencies: links.map((l) => l.id),
        pinned: f.pinned,
        superseded: v.status !== "active",
        expiresAt: f.expiresAt,
      });
    }
  }

  return out;
}

export type ReflectionAccess = Pick<
  MemoryOwnerPorts<{
    access: MemoryAccess;
    assignmentRevision: number;
    membershipGeneration: number;
    allowed: LearningPolicy;
  }>,
  "owner"
>;

export function reflectionOwner(
  store: BotMemoryStore,
  ports: ReflectionAccess,
): Reflection {
  function open(scope: Scope) {
    const owner = ports.owner(
      { ownerKey: scope.workspaceId, ownerUserId: scope.ownerId },
      scope,
    );

    requireMemory(
      owner &&
        owner.access.scope.botId === scope.profileId &&
        owner.assignmentRevision === scope.assignmentRevision &&
        owner.access.scope.audience === scope.audienceId &&
        owner.access.actor === scope.ownerId &&
        owner.access.scope.audienceKind === "owner" &&
        owner.access.scope.epoch === scope.generation &&
        owner.membershipGeneration === scope.audienceEpoch &&
        owner.access.current(),
    );
    const k = new Knowledge(store.db, owner.access);
    const p = settings(k, owner.allowed);
    requireMemory(p.effective.recall && p.effective.reflection);

    return { k, policy: p.revision };
  }

  return {
    read(scope, cursor) {
      const { k, policy } = open(scope);
      const page = groups(k, cursor);
      requireMemory(k.access.current());

      return { policy, groups: page };
    },
    stage(scope, policy, items, current) {
      return store.db
        .transaction(() => {
          const state = open(scope);
          requireMemory(state.policy === policy && current());
          let staged = false;

          for (const c of items) {
            requireMemory(
              c.applyId.trim() === c.applyId &&
                c.applyId.length > 0 &&
                c.applyId.length <= 256,
            );
            const edit = learning(state.k, c);

            const old = store.db
              .prepare(
                "SELECT 1 FROM bot_candidates WHERE scope=? AND status='rejected' AND fingerprint=?",
              )
              .get(
                state.k.scope,
                hash([
                  edit.inputs,
                  edit.outputs.map((o) => ({
                    ...o,
                    fact: { ...o.fact, observedAt: 0 },
                  })),
                ]),
              );

            if (old) continue;
            store.propose(
              { ...state.k.access, authority: "proposer" },
              edit,
              "reflection",
              c.applyId,
            );
            staged = true;
          }

          requireMemory(current() && state.k.access.current());

          return staged ? ("staged" as const) : ("suppressed" as const);
        })
        .immediate();
    },
  };
}
