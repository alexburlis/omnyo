const MAX_TURN_START_SUBMISSIONS = 200;

let turnStartSubmissions: Set<string> = new Set();

const listeners = new Set<() => void>();

function publish(next: Set<string>): void {
  turnStartSubmissions = next;

  for (const listener of listeners) listener();
}

export function markTurnStartSubmission(submissionId: string): void {
  if (turnStartSubmissions.has(submissionId)) return;
  const next = new Set(turnStartSubmissions);
  next.add(submissionId);

  while (next.size > MAX_TURN_START_SUBMISSIONS) {
    const oldest = next.values().next().value;

    if (oldest === undefined) break;
    next.delete(oldest);
  }

  publish(next);
}

export function clearTurnStartSubmission(submissionId: string): void {
  if (!turnStartSubmissions.has(submissionId)) return;
  const next = new Set(turnStartSubmissions);
  next.delete(submissionId);
  publish(next);
}

export function readTurnStartSubmissions(): ReadonlySet<string> {
  return turnStartSubmissions;
}

export function subscribeTurnStartSubmissions(
  listener: () => void,
): () => void {
  listeners.add(listener);

  return () => {
    listeners.delete(listener);
  };
}
