import {
  actionProof,
  correction,
  coversRequest,
  dropped,
  type ArchiveEvent,
} from "./archive-proof.js";
import { sql } from "drizzle-orm";
import { events, type DbConnection } from "@omnyo/db";
import type { ThreadWorkAssessment, ThreadWorkSummary } from "@omnyo/domain";
import { redactThreadHistory } from "./thread-history-redaction.js";

type Tasks = NonNullable<ThreadWorkSummary["archive"]["commitments"]>;

function ownerRequests(db: DbConnection, threadId: string) {
  const rows = db.all<{ seq: number; text: string }>(sql`
 SELECT r.sequence AS seq, COALESCE((
   SELECT group_concat(json_extract(part.value,'$.text'),char(10))
   FROM json_each(r.data,'$.input') part WHERE part.type='object'
    AND json_extract(part.value,'$.type')='text'
 ),'') AS text
 FROM ${events} r WHERE r.thread_id=${threadId}
 AND r.type='client/turn/requested'
 AND json_extract(r.data,'$.initiator')='user'
 AND json_extract(r.data,'$.senderThreadId') IS NULL
 AND json_extract(r.data,'$.retryOfRequestId') IS NULL
 AND coalesce(json_extract(r.data,'$.systemMessageKind'),'unlabeled')='unlabeled'
 AND NOT EXISTS (SELECT 1 FROM ${events} rejected WHERE rejected.thread_id=r.thread_id
   AND rejected.type='client/turn/rejected'
   AND json_extract(rejected.data,'$.clientRequestId')=json_extract(r.data,'$.requestId'))
 ORDER BY r.sequence LIMIT 65`);

  return redactThreadHistory(db, threadId, rows, {
    invalidJsonText: "withhold",
  });
}

export function archiveRequestContext(db: DbConnection, threadId: string) {
  try {
    const requests = ownerRequests(db, threadId);

    if (requests.length < 2 || requests.length > 64) return [];
    let left = Math.min(2048, 1200 + 160 * (requests.length - 1));

    return requests.slice(0, -1).map(({ seq, text }) => {
      const size = JSON.stringify(text).length;

      if (size > left) return [seq];
      left -= size;

      return [seq, text];
    });
  } catch {
    return [];
  }
}

function evidenceEvents(db: DbConnection, threadId: string, before: number) {
  return db.all<ArchiveEvent>(sql`
    SELECT sequence AS seq, json_extract(data,'$.item.type') AS type,
      CASE WHEN length(json_extract(data,'$.item.command'))<=512 THEN json_extract(data,'$.item.command') END AS command,
      CASE WHEN length(json_extract(data,'$.item.aggregatedOutput'))<=512
        THEN json_extract(data,'$.item.aggregatedOutput') END AS output,
      CASE WHEN json_extract(data,'$.item.type')='fileChange'
        THEN (SELECT group_concat(json_extract(change.value,'$.path'),char(10))
          FROM json_each(e.data,'$.item.changes') change) END AS paths,
      (json_extract(data,'$.item.status')='completed' AND
        CASE json_extract(data,'$.item.type')
          WHEN 'fileChange' THEN json_array_length(data,'$.item.changes')>0 AND json_extract(data,'$.item.error') IS NULL
          ELSE json_extract(data,'$.item.exitCode')=0 END) AS ok
    FROM ${events} e WHERE thread_id=${threadId} AND sequence<${before}
    AND type='item/completed' AND json_extract(data,'$.item.type') IN ('commandExecution','fileChange')
    AND json_extract(data,'$.item.parentToolCallId') IS NULL
    ORDER BY sequence DESC LIMIT 256`);
}

export function checkArchiveScope(
  db: DbConnection,
  threadId: string,
  assessment: ThreadWorkAssessment,
  previous: Tasks = [],
): { tasks: Tasks; covered: boolean } {
  const tasks: Tasks = [];

  const prior = new Map(
    previous.map((item) => [
      JSON.stringify([item.requestSeq, item.task]),
      item,
    ]),
  );

  const seen = new Set<string>();
  let requests: ReturnType<typeof ownerRequests>;

  let events: ArchiveEvent[];

  try {
    requests = ownerRequests(db, threadId);

    if (!requests.length || requests.length > 64)
      return { tasks: previous, covered: false };
    events = assessment.objective?.commitments?.some(
      (t) => t.status === "verified",
    )
      ? evidenceEvents(db, threadId, assessment.sourceSeq ?? 0)
      : [];
  } catch {
    return { tasks: previous, covered: false };
  }

  const messages = new Map(requests.map(({ seq, text }) => [seq, text]));
  const latest = requests.at(-1)?.seq ?? 0;

  const corrected = requests.reduce(
    (seq, r) => (correction.test(r.text) ? r.seq : seq),
    0,
  );

  let covered = assessment.sourceSeq !== null;

  for (const entry of assessment.objective?.commitments ?? []) {
    const requestSeq = entry.requestSeq || latest;
    let referenceSeq = entry.referenceSeq === 0 ? latest : entry.referenceSeq;
    const key = JSON.stringify([requestSeq, entry.task]);

    if (!messages.has(requestSeq) || seen.has(key)) {
      covered = false;
      continue;
    }

    seen.add(key);
    prior.delete(key);
    const proof = entry.evidence.trim();
    let valid = false;

    if (proof && requestSeq < (assessment.sourceSeq ?? 0)) {
      if (entry.status === "verified") {
        const linked = actionProof(
          events,
          messages.get(requestSeq) ?? "",
          { ...entry, requestSeq, referenceSeq },
          Math.max(requestSeq, corrected),
        );

        if (linked !== false) {
          referenceSeq = linked;
          valid = true;
        }
      } else if (
        entry.status === "cancelled" &&
        referenceSeq !== null &&
        referenceSeq > requestSeq &&
        referenceSeq >= corrected &&
        referenceSeq < (assessment.sourceSeq ?? 0)
      ) {
        valid = dropped(messages.get(referenceSeq) ?? "", proof, entry.task);
      }
    }

    if (!valid) covered = false;
    tasks.push({
      ...entry,
      requestSeq,
      referenceSeq,
      status: valid ? entry.status : "open",
    });
  }

  if (
    prior.size ||
    requests.some(
      ({ seq, text }) =>
        !coversRequest(
          text,
          tasks.filter((item) => item.requestSeq === seq),
          tasks,
          seq,
        ),
    )
  )
    covered = false;

  if (tasks.length + prior.size > 64)
    return { tasks: previous, covered: false };

  return { tasks: [...tasks, ...prior.values()], covered };
}
