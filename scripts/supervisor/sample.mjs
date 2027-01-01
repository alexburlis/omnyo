import { setTimeout as delay } from "node:timers/promises";
import {
  eventKey,
  openHistory,
  rootEvent,
  roots,
  snapshot,
} from "./history.mjs";
import { predict } from "./live.mjs";

const clock = { now: Date.now, wait: delay };

function latestSource(db, since) {
  const latest =
    db.prepare(`SELECT turn_id id, sequence seq, created_at at, type,
     CASE WHEN type='turn/completed' THEN json_extract(data,'$.status')='completed' END succeeded
    FROM events WHERE thread_id=?
      AND type IN ('turn/started','turn/completed','turn/input/accepted','client/turn/requested',
        'client/turn/rejected','system/thread/interrupted')
      AND ${rootEvent}
    ORDER BY sequence DESC LIMIT 1`);

  return (thread, now) => {
    const row = latest.get(thread);

    if (!row?.id || !row.succeeded || row.at < since || row.at > now)
      return null;

    return { seq: row.seq, key: eventKey(thread, row) };
  };
}

function compare(db, window, predictions) {
  const counts = {},
    proposalChecks = {},
    feedback = {},
    chats = new Set(),
    proposed = new Set();

  for (const { reason } of predictions.values())
    counts[reason] = (counts[reason] ?? 0) + 1;

  let paired = 0,
    unpairedProposals = counts.propose ?? 0;

  const history = snapshot(
    db,
    window,
    (thread, key, label, replayReason, scope) => {
      const prediction = predictions.get(key);

      if (!prediction) return;
      const { reason } = prediction;
      chats.add(thread);
      paired++;

      if (reason === "propose") {
        proposed.add(thread);
        unpairedProposals--;

        const check =
          replayReason !== "propose"
            ? replayReason
            : prediction.scope === scope
              ? "matched"
              : "differentScope";

        proposalChecks[check] = (proposalChecks[check] ?? 0) + 1;

        if (check !== "matched") {
          if (label === "nudgeWithReceipt" || label === "nudgeWithStep")
            label = "nudge";
          else if (label === "draftWithReceipt") label = "draft";
        }
      }

      const outcomes = (feedback[reason] ??= {});
      outcomes[label] = (outcomes[label] ?? 0) + 1;
    },
  );

  return {
    predictions: counts,
    paired,
    chats: chats.size,
    proposedChats: proposed.size,
    proposalChecks,
    unpairedProposals,
    feedback,
    unpaired: predictions.size - paired,
    missed: history.handoffs - paired,
  };
}

export async function measure(db, read, seconds, { now, wait } = clock) {
  if (!Number.isSafeInteger(seconds) || seconds < 1 || seconds > 604800)
    throw new Error("Invalid duration");

  const since = now(),
    before = since + seconds * 1000;

  const interval = Math.min(25000, Math.floor((seconds * 1000) / 3));

  const threads = roots(db),
    current = latestSource(db, since);

  const seen = new Set(),
    predictions = new Map();

  let samples = 0,
    largestGapMs = 0,
    last = since;

  while (now() < before) {
    const tick = now();

    if (tick < last) throw new Error("Clock moved backwards");
    largestGapMs = Math.max(largestGapMs, tick - last);
    last = tick;
    samples++;

    for (const { id } of threads.all(tick + 1, since)) {
      const source = current(id, tick);

      if (!source) continue;
      const position = JSON.stringify([id, source.seq]);

      if (seen.has(position)) continue;

      if (now() >= before) break;
      seen.add(position);
      const prediction = await read(id, source.seq);
      const at = now();

      if (at < tick) throw new Error("Clock moved backwards");

      if (prediction && at < before && current(id, at)?.key === source.key)
        predictions.set(source.key, {
          reason: prediction.reason,
          scope: prediction.scope,
        });
    }

    const remaining = before - now();

    if (remaining > 0) await wait(Math.min(interval, remaining));
  }

  return {
    mode: "sample",
    since,
    before,
    samples,
    largestGapMs: Math.max(largestGapMs, now() - last),
    observed: predictions.size,
    skipped: seen.size - predictions.size,
    ...compare(db, { since, before }, predictions),
  };
}

export async function sample(path, reader, seconds) {
  const db = openHistory(path);

  try {
    return await measure(db, (id, seq) => predict(reader, id, seq), seconds);
  } finally {
    db.close();
  }
}
