import type { EvidenceScope, WorkSlice } from "./bot-suggestion-contract.js";
import {
  type Card,
  type Problem,
  sourceLink,
} from "./bot-suggestion-contract.js";
import { hash } from "./bot-suggestion-store.js";

export type Source = "GitHub" | "Questions" | "Bots";

type Metadata = {
  objectId: string;
  reference: string;
  revision: string;
  observedAt: number;
  changedAt: number;
  title: string;
  link: string;
} & Pick<Card, "hold" | "resetAt" | "usage" | "cost" | "quota">;

export type Question = Metadata & {
  kind: "question";
  threadId: string;
  questionId: string;
  open: boolean;
  decision: boolean;
};

type Pull = { repo: string; prNumber: number; head: string };

export type Check = Metadata &
  Pull & {
    kind: "check";
    repositoryId: number;
    watchId: string;
    epoch: number;
    stream: string;
    name: string;
    attempt: number;
    latest: boolean;
    currentHead: string;
    pending: boolean;
    dismissed: boolean;
    conclusion: string;
    offer: "investigate" | "open";
    publicRepository?: boolean;
  };

export type Review = Metadata &
  Pull & {
    kind: "review";
    currentHead: string;
    open: boolean;
    complete: boolean;
    submittedHeads: readonly string[];
  };

export type Signal = Question | Check | Review;

export type Candidate = {
  issuer: Source | "Work";
  objectId: string;
  obligation: string;
  material: string;
  reference: string;
  revision: string;
  changedAt: number;
  decision: boolean;
  card: Omit<Card, "pin">;
  check?: Check;
};

function pullKey({ repo, prNumber }: Pull) {
  return repo.toLowerCase() + "#" + String(prNumber);
}

function reviewKey(pr: Pull) {
  return "review:" + pullKey(pr);
}

export function sourceCandidate(
  issuer: Source,
  signal: Signal,
  workAvailable: boolean,
  problems: Set<Problem>,
): Candidate | null {
  const {
    objectId,
    reference,
    revision,
    observedAt,
    changedAt,
    title,
    link,
    hold,
    resetAt,
    usage,
    quota,
    cost,
  } = signal;

  if (
    !reference ||
    !revision ||
    !objectId ||
    !sourceLink.safeParse(link).success ||
    !Number.isSafeInteger(changedAt) ||
    !Number.isSafeInteger(observedAt)
  ) {
    problems.add(issuer);

    return null;
  }

  const common = {
    issuer,
    objectId,
    reference,
    revision,
    changedAt,
    decision: false,
  };

  const display = {
    title,
    link,
    observedAt,
    ...(hold !== undefined && { hold }),
    ...(resetAt !== undefined && { resetAt }),
    ...(usage !== undefined && { usage }),
    ...(quota !== undefined && { quota }),
    ...(cost !== undefined && { cost }),
  };

  switch (signal.kind) {
    case "question":
      if (issuer === "GitHub" || !signal.open) return null;

      return {
        ...common,
        decision: signal.decision,
        obligation: JSON.stringify([
          "request",
          signal.threadId,
          signal.questionId,
        ]),
        material: hash(signal.threadId, signal.questionId, title),
        card: {
          ...display,
          reason: "request",
          change: "Your answer is requested.",
          action: "open",
        },
      };
    case "check": {
      if (
        issuer === "Questions" ||
        !/^[a-f0-9]{40}$/u.test(signal.head) ||
        !signal.latest ||
        signal.pending ||
        signal.dismissed ||
        signal.head !== signal.currentHead ||
        !["failure", "timed_out"].includes(signal.conclusion)
      )
        return null;

      const obligation = JSON.stringify([
        "check",
        String(signal.repositoryId),
        signal.prNumber,
        signal.head,
        signal.stream,
        signal.attempt,
      ]);

      const outcome = signal.conclusion === "failure" ? "failed" : "timed out";

      return {
        ...common,
        obligation,
        check: signal,
        material: hash(obligation, signal.name, signal.conclusion, revision),
        card: {
          ...display,
          reason: "failure",
          ...(workAvailable &&
            signal.publicRepository &&
            signal.offer === "investigate" && { shareable: true }),
          change:
            signal.name +
            " " +
            outcome +
            " on " +
            signal.head.slice(0, 12) +
            " · attempt " +
            String(signal.attempt),
          action: signal.offer,
        },
      };
    }

    case "review":
      if (issuer !== "GitHub" || !signal.open) return null;

      if (
        !signal.complete ||
        !/^[a-f0-9]{40}$/u.test(signal.head) ||
        signal.head !== signal.currentHead
      ) {
        problems.add(issuer);

        return null;
      }

      if (signal.submittedHeads.includes(signal.head)) return null;

      return {
        ...common,
        obligation: reviewKey(signal),
        material: hash(signal.head),
        card: {
          ...display,
          reason: "unreviewed",
          change: "No submitted review on " + signal.head.slice(0, 12),
          action: "open",
        },
      };
  }
}

export function workCandidates(
  work: WorkSlice,
  scope: EvidenceScope,
  problems: Set<Problem>,
): Candidate[] {
  for (const problem of work.problems)
    problems.add(
      problem === "links"
        ? "Projects"
        : problem === "reviews"
          ? "Reviews"
          : "Deployments",
    );

  return work.facts.map((f) => {
    const { observedAt, title, changedAt } = f;

    const common = {
      issuer: "Work" as const,
      changedAt,
      reference: work.reference,
      decision: false,
    };

    if (f.kind === "stale") {
      const material = hash(f.taskId, f.taskKey, title, f.status);

      return {
        ...common,
        obligation: JSON.stringify([
          "task",
          scope.assignmentId,
          scope.generation,
          f.taskId,
        ]),
        objectId: f.taskId,
        material,
        revision: material,
        card: {
          title,
          observedAt,
          reason: "stale",
          change: f.taskKey + " has been unchanged for at least seven days.",
          action: "open",
          link: "/plugins/tasks/tasks/task/" + encodeURIComponent(f.taskKey),
        },
      };
    }

    const pull = { repo: f.repo, prNumber: f.number, head: f.head };
    const link = "https://github.com/" + f.repo + "/pull/" + String(f.number);
    const objectId = pullKey(pull);
    const card = { title, observedAt, action: "open" as const, link };

    if (f.kind === "deployment") {
      const material = hash(f.head, f.environment);
      const obligation = hash(objectId, f.environment);

      return {
        ...common,
        obligation,
        objectId: obligation,
        material,
        revision: material,
        card: {
          ...card,
          reason: "deployment",
          change:
            "Deployment to " +
            f.environment +
            " is unconfirmed for " +
            f.head.slice(0, 12),
        },
      };
    }

    const request = f.kind === "request";
    const material = request ? hash(f.head, f.reviewer, title) : hash(f.head);

    return {
      ...common,
      obligation: reviewKey(pull),
      decision: request,
      objectId: f.kind + ":" + objectId,
      material,
      revision: material,
      card: {
        ...card,
        reason: f.kind,
        change: request
          ? "Review requested on " + objectId
          : "No submitted review on " + f.head.slice(0, 12),
      },
    };
  });
}
