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

    if (!requests.length) return [];

    return requests.map(({ seq, text }, index) => ({
      seq,
      text: text.slice(0, index === 0 ? 1200 : 160),
      truncated: text.length > (index === 0 ? 1200 : 160),
    }));
  } catch {
    return [];
  }
}

function validCommand(db: DbConnection, threadId: string, seq: number) {
  return !!db.get(sql`SELECT 1 FROM ${events} WHERE thread_id=${threadId} AND sequence=${seq}
 AND type='item/completed' AND json_extract(data,'$.item.type')='commandExecution'
 AND json_extract(data,'$.item.status')='completed' AND json_extract(data,'$.item.exitCode')=0`);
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

  try {
    requests = ownerRequests(db, threadId);
  } catch {
    return { tasks: previous, covered: false };
  }

  const messages = new Map(requests.map(({ seq, text }) => [seq, text]));
  const latest = requests.at(-1)?.seq ?? 0;

  let covered =
    latest > 0 && requests.length <= 64 && assessment.sourceSeq !== null;

  for (const entry of assessment.objective?.commitments ?? []) {
    const requestSeq = entry.requestSeq || latest;
    const referenceSeq = entry.referenceSeq === 0 ? latest : entry.referenceSeq;
    const key = JSON.stringify([requestSeq, entry.task]);

    if (!messages.has(requestSeq) || seen.has(key)) {
      covered = false;
      continue;
    }

    seen.add(key);
    prior.delete(key);
    const proof = entry.evidence;

    const valid =
      !!proof &&
      requestSeq < (assessment.sourceSeq ?? 0) &&
      (entry.status === "verified"
        ? referenceSeq === null ||
          (referenceSeq > requestSeq &&
            referenceSeq < (assessment.sourceSeq ?? 0) &&
            validCommand(db, threadId, referenceSeq))
        : entry.status === "cancelled" &&
          referenceSeq !== null &&
          referenceSeq > requestSeq &&
          referenceSeq < (assessment.sourceSeq ?? 0) &&
          messages.get(referenceSeq)?.includes(proof));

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
    requests.some(({ seq }) => !tasks.some((item) => item.requestSeq === seq))
  )
    covered = false;

  if (tasks.length + prior.size > 64)
    return { tasks: previous, covered: false };

  return { tasks: [...tasks, ...prior.values()], covered };
}
