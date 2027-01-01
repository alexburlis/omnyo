import { DatabaseSync } from "node:sqlite";
import { toolName } from "../fleet-eval/history.mjs";

import { commitments, nonempty, scopeKey } from "./commitments.mjs";

export function roots(db) {
  return db.prepare(`SELECT id FROM threads
      WHERE owner_user_id='local-owner' AND visibility='visible'
        AND parent_thread_id IS NULL AND origin_kind IS NULL AND source_thread_id IS NULL
        AND launched_by_thread_id IS NULL AND lifecycle_owner_thread_id IS NULL
        AND origin_plugin_id IS NULL AND plugin_home=0
        AND deleted_at IS NULL AND created_at < ? AND updated_at >= ?`);
}

export function eventKey(thread, { id, seq, at }) {
  return JSON.stringify([thread, id, seq, at]);
}

export const rootEvent = `parent_tool_call_id IS NULL AND json_extract(data,'$.parentToolCallId') IS NULL
  AND (type!='turn/completed' OR NOT (
    SELECT count(*)=1 AND max(
      length(trim(start.parent_tool_call_id))>0 OR
      (json_type(start.data,'$.parentToolCallId')='text' AND length(trim(json_extract(start.data,'$.parentToolCallId')))>0)
    ) IS TRUE
    FROM events AS start INDEXED BY events_thread_turn_type_item_sequence_idx
    WHERE start.thread_id=events.thread_id AND start.turn_id=events.turn_id
      AND start.type='turn/started' AND start.sequence<events.sequence AND start.created_at<=events.created_at
  ))`;

function queries(db) {
  return {
    holds:
      db.prepare(`SELECT created_at lo,closed_at hi FROM thread_waits WHERE thread_id=?
      UNION ALL SELECT created_at,ended_at FROM thread_producers WHERE thread_id=?
      UNION ALL SELECT created_at,resolved_at FROM pending_interactions WHERE thread_id=?
      UNION ALL SELECT created_at,CASE WHEN state IN ('pending','open') THEN NULL ELSE updated_at END
        FROM thread_questions WHERE thread_id=?`),
    timeline: db.prepare(`SELECT sequence seq,turn_id id,created_at at,type,
      CASE WHEN type IN ('client/turn/requested','client/turn/rejected') THEN json_extract(data,'$.requestId')
        WHEN type='turn/input/accepted' THEN json_extract(data,'$.clientRequestId') END rid,
      CASE WHEN type='client/turn/requested' THEN
        json_extract(data,'$.initiator')='user' AND json_extract(data,'$.senderThreadId') IS NULL
        AND json_extract(data,'$.retryOfRequestId') IS NULL AND coalesce(json_extract(data,'$.systemMessageKind'),'unlabeled')='unlabeled'
        AND json_extract(data,'$.maintenance') IS NULL AND json_extract(data,'$.retryAttempt') IS NULL
        AND json_extract(data,'$.originPluginId') IS NULL
        AND json_extract(data,'$.systemMessageSubject') IS NULL AND json_extract(data,'$.inputGroups') IS NULL END owner,
      CASE WHEN type='client/turn/requested' THEN
        json_array_length(data,'$.input')=1 AND json_extract(data,'$.input[0].type')='text'
        AND lower(trim(json_extract(data,'$.input[0].text'),' .?!')) IN
        ('continue','continue please','please continue','keep going','please keep going','go on','ok continue') END nudge,
      json_extract(data,'$.status') status, json_extract(data,'$.yieldOrigin') IS NOT NULL yielded,
      CASE WHEN type='system/thread/interrupted' THEN json_extract(data,'$.reason')='manual-stop' END manual,
      CASE WHEN type='turn/completed' THEN EXISTS(
        SELECT 1 FROM thread_turn_marks m WHERE m.thread_id=events.thread_id AND m.turn_id=events.turn_id
          AND m.wait_id IS NOT NULL AND m.created_at<=events.created_at
      ) END waitTurn,
      CASE WHEN type='thread/extensionState/updated' THEN json_extract(data,'$.payload.status') END goal
      FROM events INDEXED BY events_thread_type_sequence_idx WHERE thread_id=? AND created_at<? AND
       type IN ('client/turn/requested','client/turn/rejected','turn/input/accepted','turn/started',
         'turn/completed','thread/extensionState/updated','system/thread/interrupted')
       AND (type!='thread/extensionState/updated' OR json_extract(data,'$.kind')='provider-codex/goal')
       AND ${rootEvent} ORDER BY sequence`),
    items:
      db.prepare(`SELECT sequence seq,item_kind kind,json_extract(data,'$.item.tool') tool,
      json_extract(data,'$.item.server') server,json_extract(data,'$.item.status') status,
      json_extract(data,'$.item.phase') phase,
      CASE WHEN item_kind='agentMessage' THEN json_type(data,'$.item.text')='text' AND
        length(trim(json_extract(data,'$.item.text'),char(9,10,13,32)))>0 END hasText,
      CASE WHEN item_kind='planSteps' AND json_type(data,'$.item.steps')='array'
        THEN json_extract(data,'$.item.steps') END steps,
      CASE WHEN json_type(data,'$.item.arguments.report')='object' THEN json_extract(data,'$.item.arguments.report') END report
      FROM events INDEXED BY events_thread_turn_type_item_sequence_idx WHERE thread_id=? AND turn_id=? AND type='item/completed'
       AND item_kind IN ('agentMessage','toolCall','planSteps','contextCompaction') AND parent_tool_call_id IS NULL
       AND json_extract(data,'$.parentToolCallId') IS NULL AND item_kind=json_extract(data,'$.item.type')
       AND created_at<=? AND sequence>? AND sequence<? ORDER BY sequence`),
    ranCommand:
      db.prepare(`SELECT 1 FROM events INDEXED BY events_thread_turn_type_item_sequence_idx
      WHERE thread_id=? AND turn_id=? AND type='item/completed' AND item_kind='commandExecution'
      AND sequence>? AND sequence<? AND created_at<=? AND parent_tool_call_id IS NULL
      AND json_extract(data,'$.parentToolCallId') IS NULL
      AND json_extract(data,'$.item.type')='commandExecution'
      AND json_extract(data,'$.item.status')='completed'
      AND json_type(data,'$.item.exitCode') IN ('integer','real')
      AND json_extract(data,'$.item.exitCode')=0 LIMIT 1`),
    draft:
      db.prepare(`SELECT 1 FROM events input JOIN events report ON input.thread_id=report.thread_id
      WHERE input.thread_id=? AND input.sequence=? AND report.sequence=?
        AND json_array_length(input.data,'$.input')=1 AND json_extract(input.data,'$.input[0].type')='text'
        AND length(trim(json_extract(input.data,'$.input[0].text')))>0
        AND trim(json_extract(input.data,'$.input[0].text')) IN (
          trim(json_extract(report.data,'$.item.arguments.suggestedReply')),
          trim(json_extract(report.data,'$.item.arguments.alternateReply')))`),
    proof:
      db.prepare(`SELECT turn_id id,type,item_kind kind,created_at at,json_extract(data,'$.item.status') status,
      CASE WHEN json_type(data,'$.item.exitCode') IN ('integer','real') THEN json_extract(data,'$.item.exitCode') END code FROM events
      WHERE thread_id=? AND sequence=?
      AND parent_tool_call_id IS NULL AND json_extract(data,'$.parentToolCallId') IS NULL
      AND item_kind=json_extract(data,'$.item.type')`),
  };
}

const bump = (map, key) => {
  map[key] = (map[key] ?? 0) + 1;
};

function planSteps(rows) {
  const row = rows.findLast((r) => r.kind === "planSteps");

  if (row?.status !== "completed" || !row.steps) return null;

  const open = new Set(),
    done = new Set();

  for (const entry of JSON.parse(row.steps)) {
    if (!nonempty(entry?.step) || open.has(entry.step) || done.has(entry.step))
      return null;

    if (entry.status === "completed") done.add(entry.step);
    else if (["pending", "active", "failed"].includes(entry.status))
      open.add(entry.step);
    else return null;
  }

  return { open, done, seq: row.seq };
}

function assessment(q, thread, request, end, scope, held, lookup) {
  const { accepted, opened, since } = scope;
  const rows = q.items.all(thread, end.id, end.at, request.accepted, end.seq);
  const inWindow = end.at >= since && !request.steered;

  if (
    !rows.some(
      (row) =>
        row.kind === "agentMessage" &&
        row.hasText &&
        [null, "final_answer"].includes(row.phase),
    )
  ) {
    if (end.at < since) return { skip: "beforeWindow" };

    return {
      skip: rows.some((row) => row.kind === "contextCompaction")
        ? "compaction"
        : "noAnswer",
    };
  }

  const latest = rows.findLast(
    (row) => row.kind === "toolCall" && toolName(row) === "report_chat_outcome",
  );

  const report =
    latest?.status === "completed" && latest.report
      ? JSON.parse(latest.report)
      : null;

  const objective = report?.objective;
  const tasks = commitments(objective?.commitments, latest?.seq, request.seq);

  const open = new Set(),
    proven = new Map(),
    covered = new Set();

  let inconsistent = !!objective?.commitments && !tasks;
  let withdrawn = false;

  for (const [key, item] of tasks ?? []) {
    const { request: seq, ref, status } = item;

    if (!accepted.has(seq)) {
      inconsistent = true;
      continue;
    }

    covered.add(seq);

    if (status === "open") {
      open.add(key);
      opened.add(key);
    } else if (status === "cancelled") {
      withdrawn = true;
    } else if (ref !== null && inWindow) {
      const receipt = lookup(ref);

      if (
        receipt.kind !== "passed" ||
        receipt.at > end.at ||
        ref <= accepted.get(seq)
      )
        inconsistent = true;
      else if (receipt.id === end.id && ref > request.accepted)
        proven.set(key, ref);
    }
  }

  if (request.steered) return { skip: "steered" };

  if (end.at < since) return { skip: "beforeWindow" };

  const partial =
    covered.size !== accepted.size ||
    [...opened].some((key) => !tasks?.has(key));

  const plan = held ? null : planSteps(rows);
  let reason = "unknown";

  if (held) reason = "owned";
  else if (!report) reason = plan?.open.size ? "reviewPlan" : "missing";
  else if (report.status === "open" && report.owner !== "agent")
    reason = "otherOwner";
  else if (
    inconsistent ||
    (report.status === "complete" &&
      (open.size || objective?.status === "ongoing"))
  )
    reason = "disagreement";
  else if (withdrawn) reason = "withdrawn";
  else if (report.status === "complete") {
    if (partial) reason = "partial";
    else if (
      objective?.status === "fulfilled" &&
      nonempty(objective.goal) &&
      nonempty(report.evidence) &&
      nonempty(report.outcome) &&
      ["action", "informational"].includes(report.kind) &&
      !report.keepOpenReason
    )
      reason = "reportedDone";
    else reason = "insufficient";
  } else if (
    report.status === "open" &&
    report.owner === "agent" &&
    nonempty(report.next) &&
    nonempty(report.blocker) &&
    nonempty(objective?.goal) &&
    objective.status === "ongoing" &&
    open.size
  ) {
    reason = partial ? "partial" : "propose";
  }

  return {
    reason,
    plan,
    open,
    proven: reason === "reportedDone" ? proven : new Map(),
    goal: objective?.goal,
    seq: end.seq,
    reportSeq: report ? latest.seq : null,
  };
}

function reviewThread(q, thread, { since, before }, summary, onFeedback) {
  const holds = q.holds.all(thread, thread, thread, thread);
  const proofs = new Map();

  function lookup(seq) {
    if (proofs.has(seq)) return proofs.get(seq);
    const p = q.proof.get(thread, seq);
    let kind = "other";

    if (p?.type === "item/completed") {
      if (p.kind === "agentMessage") kind = "selfReport";
      else if (
        p.kind === "commandExecution" &&
        p.status === "completed" &&
        Number.isInteger(p.code)
      )
        kind = p.code === 0 ? "passed" : "failed";
    }

    const result = { kind, id: p?.id, at: p?.at };
    proofs.set(seq, result);
    bump(summary.citations, kind);

    return result;
  }

  const requests = new Map(),
    pending = new Set(),
    scope = { accepted: new Map(), opened: new Set(), since },
    turns = new Map();

  let previous = null,
    context = "initial",
    stoppedAt = 0,
    goal = null,
    recorded = 0,
    proposed = false;

  function score(label) {
    if (!previous) return;
    bump((summary.feedback[previous.reason] ??= {}), label);
    onFeedback?.(
      thread,
      previous.key,
      label,
      previous.reason,
      previous.reason === "propose"
        ? scopeKey(previous.goal, previous.open)
        : null,
    );
    previous = null;
  }

  for (const e of q.timeline.iterate(thread, before)) {
    switch (e.type) {
      case "system/thread/interrupted":
        score("intervening");
        stoppedAt = e.seq;
        context =
          e.manual || context === "manualStop" ? "manualStop" : "interrupted";
        break;
      case "client/turn/requested":
        if (
          e.owner &&
          e.nudge &&
          e.at >= since &&
          nonempty(e.rid) &&
          !requests.has(e.rid)
        )
          bump(summary.nudges, pending.size || turns.size ? "busy" : context);

        if (!nonempty(e.rid) || requests.has(e.rid) || pending.size)
          score("intervening");
        requests.set(e.rid, nonempty(e.rid) && !requests.has(e.rid) ? e : null);
        pending.add(e.rid);
        break;
      case "client/turn/rejected":
        score("intervening");
        pending.delete(e.rid);
        break;
      case "thread/extensionState/updated":
        goal = e.goal;
        break;
      case "turn/started":
        if (turns.size) score("intervening");
        turns.set(e.id, {
          start: e.seq,
          request: turns.has(e.id) ? null : undefined,
        });
        break;
      case "turn/input/accepted": {
        const turn = turns.get(e.id),
          owner = requests.get(e.rid);

        const direct =
          turn &&
          nonempty(e.id) &&
          owner?.owner &&
          pending.has(e.rid) &&
          owner.at <= e.at;

        if (direct) scope.accepted.set(owner.seq, e.seq);

        if (!direct || turn.request !== undefined) score("intervening");

        if (turn)
          turn.request =
            direct && turn.request !== null
              ? {
                  ...owner,
                  accepted: e.seq,
                  steered: turn.request !== undefined,
                }
              : null;

        pending.delete(e.rid);
        break;
      }

      case "turn/completed": {
        const turn = turns.get(e.id);
        const request = turn?.request;
        turns.delete(e.id);

        if (e.waitTurn && e.at >= since) summary.waitTurns++;

        if (
          turn?.start <= stoppedAt ||
          request?.seq <= stoppedAt ||
          (!turn && e.status === "interrupted" && context === "manualStop")
        ) {
          score("intervening");
          break;
        }

        if (e.waitTurn || e.yielded) context = "wait";
        else if (e.status === "failed") context = "failed";
        else if (e.status === "interrupted") context = "interrupted";
        else context = "indirect";

        if (
          e.waitTurn ||
          e.status !== "completed" ||
          !request ||
          request.at > e.at
        ) {
          score("intervening");
          break;
        }

        const held =
          e.yielded ||
          turns.size ||
          pending.size ||
          (goal !== null && goal !== "complete") ||
          holds.some((h) => h.lo <= e.at && (h.hi === null || h.hi > e.at));

        const decision = assessment(q, thread, request, e, scope, held, lookup);

        if (decision.skip) {
          context = decision.skip;
          score("intervening");
          break;
        }

        context = held ? "owned" : "answered";

        if (previous) {
          const matched =
            previous.open.size > 0 &&
            nonempty(previous.goal) &&
            previous.goal === decision.goal &&
            [...previous.open].every(
              (key) => decision.proven.get(key) > previous.seq,
            );

          const draft =
            previous.reportSeq &&
            q.draft.get(thread, request.seq, previous.reportSeq);

          if (
            request.nudge &&
            previous.reason === "reviewPlan" &&
            decision.plan &&
            [...previous.plan.open].some((step) =>
              decision.plan.done.has(step),
            ) &&
            q.ranCommand.get(
              thread,
              e.id,
              request.accepted,
              decision.plan.seq,
              e.at,
            )
          )
            score("nudgeWithStep");
          else if (request.nudge) score(matched ? "nudgeWithReceipt" : "nudge");
          else if (draft) score(matched ? "draftWithReceipt" : "draft");
          else score("otherInput");
        }

        if (decision.reason === "propose") proposed = true;
        previous = { ...decision, key: eventKey(thread, e) };
        bump(summary.decisions, decision.reason);
        recorded++;
        break;
      }
    }
  }

  score(turns.size || pending.size ? "unresolved" : "noNext");

  if (proposed) summary.proposedChats++;

  if (recorded) summary.chats++;
  summary.handoffs += recorded;
}

export function replay(db, { since, before }, onFeedback) {
  if (
    !Number.isSafeInteger(since) ||
    since < 0 ||
    !Number.isSafeInteger(before) ||
    before <= since
  )
    throw new Error("Invalid observation interval");

  const summary = {
    mode: "replay",
    chats: 0,
    proposedChats: 0,
    waitTurns: 0,
    handoffs: 0,
    decisions: {},
    nudges: {},
    citations: { passed: 0, failed: 0, selfReport: 0, other: 0 },
    feedback: {},
  };

  const q = queries(db);

  for (const { id } of roots(db).all(before, since))
    reviewThread(q, id, { since, before }, summary, onFeedback);

  return summary;
}

export function openHistory(path) {
  const db = new DatabaseSync(path, { readOnly: true, timeout: 2000 });

  try {
    db.exec(
      "PRAGMA query_only=ON;PRAGMA temp_store=MEMORY;PRAGMA trusted_schema=OFF",
    );

    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

export function snapshot(db, window, onFeedback) {
  db.exec("BEGIN");

  try {
    return replay(db, window, onFeedback);
  } finally {
    db.exec("COMMIT");
  }
}

export function readHistory(path, window) {
  const db = openHistory(path);

  try {
    return snapshot(db, window);
  } finally {
    db.close();
  }
}
