import type { Check } from "./bot-suggestion-sources.js";
import { hash } from "./bot-suggestion-store.js";

type Attempt = {
  provider: string;
  url?: string;
  id: number;
  name: string;
  attempt: number;
  revision: string;
  pending: boolean;
  conclusion: string;
};

type Watch = {
  grantId: string;
  grantRevision: number;
  connectionRevision: string;
  watchId: string;
  epoch: number;
  ready: boolean;
  complete: boolean;
  publicRepository?: boolean;
  observedAt?: number;
  head: string;
  target: { repo: string; number: number; repositoryId: number };
  checks: readonly Attempt[];
  occurrences: readonly {
    revision: string;
    key: string;
    completedAt: number;
  }[];
};

export function reviewedChecks(watch: Watch): Check[] | null {
  if (!watch.complete || !watch.ready) return null;

  const {
    grantId,
    grantRevision,
    connectionRevision,
    watchId,
    head,
    epoch,
    target,
  } = watch;

  const { repo, number, repositoryId } = target;
  const revisions = new Set<string>();
  const result: Check[] = [];

  for (const check of watch.checks) {
    if (check.pending || !["failure", "timed_out"].includes(check.conclusion))
      continue;
    const { revision, name, attempt, conclusion } = check;
    const matches = watch.occurrences.filter((c) => c.revision === revision);
    const entry = matches[0];

    if (
      !entry ||
      matches.length !== 1 ||
      !entry.key ||
      !Number.isSafeInteger(entry.completedAt) ||
      entry.completedAt <= 0 ||
      entry.completedAt > Date.now() ||
      revisions.has(revision)
    )
      return null;
    revisions.add(revision);
    const stream = hash(check.provider, entry.key);
    result.push({
      kind: "check",
      repo,
      prNumber: number,
      repositoryId,
      head,
      currentHead: head,
      watchId,
      epoch,
      stream,
      name,
      attempt,
      latest: true,
      pending: false,
      dismissed: false,
      conclusion,
      offer: "investigate",
      objectId: hash(repositoryId, number, stream),
      reference: hash(
        grantId,
        grantRevision,
        connectionRevision,
        watchId,
        epoch,
        head,
        revision,
      ),
      revision,
      publicRepository: watch.publicRepository === true,
      observedAt: watch.observedAt ?? entry.completedAt,
      changedAt: entry.completedAt,
      title: repo + " #" + String(number),
      link:
        check.url ?? "https://github.com/" + repo + "/pull/" + String(number),
    });
  }

  return result;
}
