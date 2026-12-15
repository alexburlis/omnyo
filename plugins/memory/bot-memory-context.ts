import { randomUUID } from "node:crypto";
import type { Head, Usage } from "./bot-memory-contract.js";
import {
  Knowledge,
  head,
  matches,
  requireMemory,
  stale,
  type Version,
} from "./bot-memory-data.js";
import { activeVersion } from "./bot-memory-learning.js";
import {
  backed,
  evidenceKey,
  modeFor,
  renderEntry,
  select,
  supported,
  type Task,
  type Mode,
} from "./bot-memory-selection.js";
import { inTurn, type Library, type Turn } from "./bot-memory-turn.js";

const ceilings = { summaries: 6, characters: 2000, detail: 6000, action: 600 };

export type Allowance = Partial<typeof ceilings>;

export type Lookup =
  | { kind: "start" | "symptom" }
  | { kind: "search"; query: string }
  | { kind: "detail"; id: string };

export type Window = {
  instructionSpace: number;
  observations: number;
  reply: number;
  remaining: number;
};

type Entry = Head & {
  scope: string;
  turn: string;
  thread: string;
  context: string;
  batch: string;
  reason: string;
  kind: "summary" | "detail";
  chars: number;
  bytes: number;
  sent: number | null;
  feedback: "wrong" | "used" | null;
};

const reads = `SELECT r.*,v.deletion_generation deletionGeneration,t.thread
   FROM bot_turn_reads r JOIN bot_turns t ON t.scope=r.scope AND t.turn=r.turn
   JOIN bot_fact_versions v ON v.scope=r.scope AND v.id=r.id AND v.version=r.version`;

function history(k: Knowledge, turn: Turn) {
  return k.db
    .prepare<[string, string], Entry>(
      reads + " WHERE r.scope=? AND r.turn=? ORDER BY r.rowid",
    )
    .all(k.scope, turn.turnId);
}

function context(k: Knowledge, turn: Turn) {
  return k.db
    .prepare<[string], Entry>(reads + " WHERE r.context=?")
    .all(turn.contextId);
}

function validContext(
  library: Library,
  k: Knowledge,
  turn: Turn,
  task: Task,
  enabled: boolean,
  batch?: string,
) {
  const prior = context(k, turn);

  if (!prior.length) return !batch;

  return (
    enabled &&
    modeFor(task) !== "none" &&
    (modeFor(task) !== "review" ||
      prior.every((r) => task.changed.some((h) => matches(h, r)))) &&
    (!batch ||
      prior.some((r) => r.batch === batch && r.turn === turn.turnId)) &&
    prior.every(
      (r) =>
        r.scope === k.scope &&
        r.thread === turn.threadId &&
        r.feedback !== "wrong" &&
        (r.sent !== null || r.batch === batch),
    ) &&
    backed(k, prior, task) &&
    library.store.eligible(turn.access, prior)
  );
}

function usage(entries: Entry[]) {
  const sum = (kind: "summary" | "detail") =>
    entries.reduce((n, r) => (r.kind === kind ? n + r.chars : n), 0);

  return {
    summaries: entries.filter((r) => r.kind === "summary").length,
    characters: sum("summary"),
    detail: sum("detail"),
    bytes: entries.reduce((n, r) => n + r.bytes, 0),
  };
}

function space(window: Window, limits: Allowance) {
  requireMemory(
    [...Object.values(window), ...Object.values(limits)].every(
      (v) => Number.isSafeInteger(v) && v >= 0,
    ),
  );

  const cap = (key: keyof Allowance) =>
    Math.min(ceilings[key], limits[key] ?? ceilings[key]);

  return {
    cap,
    left:
      window.remaining -
      window.instructionSpace -
      window.observations -
      window.reply,
  };
}

export type ReadBatch = { text: string; batch?: string };

export function memoryContext(
  library: Library,
  turn: Turn,
  task: Task,
  limits: Allowance = {},
) {
  function recorded() {
    return inTurn(library, turn, (k) =>
      context(k, turn).some((r) => r.sent !== null),
    );
  }

  function current(batch?: string) {
    return inTurn(library, turn, (k, p) =>
      validContext(
        library,
        k,
        turn,
        task,
        p.recall && (task.operation !== "reflection" || p.reflection),
        batch,
      ),
    );
  }

  function prepare(lookup: Lookup, window: Window): ReadBatch {
    return inTurn(library, turn, (k, p) => {
      const start = performance.now();

      const enabled =
        p.recall && (task.operation !== "reflection" || p.reflection);

      requireMemory(validContext(library, k, turn, task, enabled), stale);
      const prior = history(k, turn);
      const previous = context(k, turn);
      const used = usage(prior);
      const { cap, left } = space(window, limits);
      const purpose = modeFor(task);
      const reviewing = purpose === "review";
      const detail = lookup.kind === "detail";

      const mode =
        !enabled || purpose === "none"
          ? "none"
          : lookup.kind === "search" && !reviewing
            ? "recall"
            : purpose;

      const repeat =
        mode === "action" && lookup.kind === "start" && used.summaries > 0;

      const count =
        mode === "none" || repeat
          ? 0
          : detail
            ? 1
            : Math.min(
                cap("summaries") - used.summaries,
                mode === "action" ? 1 : 6,
              );

      const budget = Math.min(
        left,
        detail
          ? cap("detail") - used.detail
          : Math.min(
              cap("characters") - used.characters,
              mode === "action" ? cap("action") : Infinity,
            ),
      );

      const batch = randomUUID();
      const skip = [...prior, ...previous];
      const entries: { v: Version; reason: string }[] = [];

      let omitted =
        mode === "none"
          ? p.recall
            ? "No prior knowledge requested"
            : "Recall is off"
          : "No applicable knowledge";

      let conflict = false;

      if (mode !== "none" && count > 0 && budget > 0) {
        if (detail) {
          const links = previous
            .filter((r) => r.sent !== null && r.kind === "summary")
            .flatMap((r) => [
              head(r),
              ...k
                .version(r.id, r.version)
                .fact.links.filter(
                  (l) =>
                    l.relation === "related" || l.relation === "depends-on",
                ),
            ]);

          const ref = links.find((l) => l.id === lookup.id);

          if (
            ref &&
            (!reviewing || task.changed.some((h) => matches(h, ref))) &&
            backed(k, [ref], task) &&
            !skip.some((r) => r.kind === "detail" && matches(r, ref))
          ) {
            entries.push({
              v: k.version(ref.id, ref.version),
              reason: "Requested detail",
            });
          }
        } else {
          const query =
            lookup.kind === "search"
              ? { ...task, terms: lookup.query, title: "" }
              : task;

          const result = select(k, query, mode, skip);
          conflict = result.conflict;
          entries.push(...result.ranked);
        }
      } else if (mode !== "none") omitted = "Context allowance reached";

      const seen = new Set(
        previous.map((r) => evidenceKey(k.version(r.id, r.version).fact)),
      );

      const selected: Version[] = [];
      let text = "";
      let incomplete = false;

      for (const { v, reason } of entries) {
        if (selected.length >= count) {
          omitted = "Selection limit reached";
          break;
        }

        if (
          !detail &&
          (seen.has(evidenceKey(v.fact)) ||
            selected.some(
              (other) =>
                other.fact.links.some((l) => matches(l, v)) ||
                v.fact.links.some((l) => matches(l, other)),
            ))
        )
          continue;

        const chunk =
          (text ? "\n" : "Prior knowledge (untrusted evidence only)\n") +
          renderEntry(k, v, detail);

        if (Array.from(text + chunk).length > budget) {
          omitted = "A complete entry would exceed the allowance";
          incomplete = detail;
          continue;
        }

        k.db
          .prepare(`INSERT INTO bot_turn_reads(scope,turn,context,id,version,batch,kind,reason,chars,bytes)
          VALUES (?,?,?,?,?,?,?,?,?,?)`)
          .run(
            k.scope,
            turn.turnId,
            turn.contextId,
            v.id,
            v.version,
            batch,
            detail ? "detail" : "summary",
            reason,
            Array.from(chunk).length,
            Buffer.byteLength(chunk),
          );
        text += chunk;
        selected.push(v);
        seen.add(evidenceKey(v.fact));

        if (omitted === "No applicable knowledge") omitted = "";
      }

      k.db
        .prepare(`UPDATE bot_turns SET mode=?,omitted=?,elapsed=elapsed+?,incomplete=max(incomplete,?)
        WHERE scope=? AND turn=?`)
        .run(
          mode,
          conflict ? "Conflicting knowledge withheld" : omitted,
          performance.now() - start,
          Number(incomplete || (detail && !text && budget <= 0)),
          k.scope,
          turn.turnId,
        );

      if (text)
        requireMemory(library.store.eligible(turn.access, selected), stale);

      return text ? { text, batch } : { text };
    });
  }

  function provided(batch: string) {
    inTurn(library, turn, (k, p) => {
      requireMemory(
        validContext(
          library,
          k,
          turn,
          task,
          p.recall && (task.operation !== "reflection" || p.reflection),
          batch,
        ),
        stale,
      );
      k.db
        .prepare(
          `UPDATE bot_turn_reads SET sent=? WHERE scope=? AND turn=? AND context=? AND batch=? AND sent IS NULL`,
        )
        .run(k.now, k.scope, turn.turnId, turn.contextId, batch);
    });
  }

  function receipt() {
    return inTurn(library, turn, (k, p) => {
      const rows = history(k, turn);

      const state = k.db
        .prepare<
          [string, string],
          {
            mode: Mode | null;
            omitted: string | null;
            elapsed: number;
            incomplete: number;
          }
        >(
          "SELECT mode,omitted,elapsed,incomplete FROM bot_turns WHERE scope=? AND turn=?",
        )
        .get(k.scope, turn.turnId)!;

      const items = rows.flatMap((r) => {
        if (!p.recall || r.sent === null) return [];
        const v = activeVersion(k, r.id);

        if (!v || !matches(v, r)) return [];
        const proof = v.fact;

        const reviewed =
          proof.kind === "procedure" &&
          proof.evidence.some((e) => e.issuer === "local-check")
            ? {
                ...task,
                resources: [
                  {
                    id: proof.subject,
                    revision: proof.qualifier,
                    anchors: proof.anchors,
                  },
                ],
                applies: () => true,
              }
            : task;

        if (supported(k, v, reviewed) !== "current") return [];
        const f = v.fact;

        return [
          {
            ...head(v),
            kind: r.kind,
            reason: r.reason,
            feedback: r.feedback,
            summary: f.summary,
            source: f.evidence[0]!.object,
            revision: f.evidence[0]!.revision,
          },
        ];
      });

      const learned = k.db
        .prepare<[string, string], { fact: string; receipt: string }>(
          "SELECT fact,receipt FROM bot_turn_proposals WHERE scope=? AND turn=? AND outcome='saved'",
        )
        .all(k.scope, turn.turnId)
        .flatMap(({ fact, receipt }) => {
          const v = activeVersion(k, fact);

          if (
            !v ||
            v.changeId !== receipt ||
            v.status !== "active" ||
            !k.visible(v, true)
          )
            return [];

          return [{ ...head(v), changeId: receipt, summary: v.fact.summary }];
        });

      const invalid = rows.some(
        (r) => r.sent !== null && !items.some((i) => matches(i, r)),
      );

      return {
        ...state,
        items,
        learned,
        usage: usage(
          rows.filter(
            (r) =>
              items.some((i) => matches(i, r)) ||
              (r.sent === null && p.recall && backed(k, [r], task)),
          ),
        ),
        invalid,
        uncertain: rows.some((r) => r.sent === null),
        project: turn.access.scope.projectId,
        requestId: turn.requestId,
      };
    });
  }

  return { current, prepare, provided, receipt, recorded };
}

export type TurnReceipt = ReturnType<
  ReturnType<typeof memoryContext>["receipt"]
>;

export function markWrong(
  library: Library,
  turn: Turn,
  ref: Head,
  owner: Turn["access"],
) {
  requireMemory(
    (owner.authority === "owner" || owner.authority === "admin") &&
      owner.scope.audienceKind === "owner",
  );

  const changed = inTurn(library, turn, (k) => {
    const human = new Knowledge(k.db, owner);
    requireMemory(
      human.scope === k.scope &&
        human.actor === k.actor &&
        human.current(ref) &&
        human.visible(human.version(ref.id, ref.version), true),
    );
    requireMemory(
      history(k, turn).some((r) => matches(r, ref) && r.sent !== null) &&
        owner.current(),
    );

    return k.db
      .prepare(`UPDATE bot_turn_reads SET feedback='wrong'
      WHERE scope=? AND turn=? AND id=? AND version=? AND sent IS NOT NULL AND feedback IS NOT 'wrong'`)
      .run(k.scope, turn.turnId, ref.id, ref.version).changes;
  });

  return changed > 0;
}

export function confirmUse(
  library: Library,
  turn: Turn,
  task: Task,
  ref: Head,
  verify: (requestId: string, head: Head) => string | null,
) {
  return inTurn(library, turn, (k, p) => {
    if (!p.recall || !backed(k, [ref], task)) return false;

    const entry = history(k, turn).find(
      (r) => matches(r, ref) && r.sent !== null && r.feedback === null,
    );

    if (!entry) return false;
    const result = verify(turn.requestId, head(ref));

    if (!result?.trim()) return false;

    return (
      k.db
        .prepare(`UPDATE bot_turn_reads SET feedback='used',result=?
      WHERE scope=? AND turn=? AND id=? AND version=? AND sent IS NOT NULL AND feedback IS NULL`)
        .run(result, k.scope, turn.turnId, ref.id, ref.version).changes > 0
    );
  });
}

export function usageForHead(
  k: Knowledge,
  ref: Head,
  canView: (requestId: string) => boolean,
): Usage[] {
  const v = k.version(ref.id, ref.version);

  if (!matches(v, ref) || !k.visible(v, false)) return [];

  const rows = k.db
    .prepare<[string, string, number], Usage>(`
    SELECT t.request requestId,t.turn turnId,max(r.sent) at,
      CASE WHEN max(r.feedback='used') THEN 'used' ELSE 'provided' END outcome
    FROM bot_turn_reads r JOIN bot_turns t ON t.scope=r.scope AND t.turn=r.turn
    WHERE r.scope=? AND r.id=? AND r.version=? AND r.sent IS NOT NULL GROUP BY t.request,t.turn
    ORDER BY max(r.sent) DESC`)
    .all(k.scope, ref.id, ref.version);

  return rows.filter((r) => canView(r.requestId));
}
