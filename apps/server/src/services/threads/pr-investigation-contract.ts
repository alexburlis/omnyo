import { createHash } from "node:crypto";
import { z } from "zod";

const id = z.string().min(1).max(256);

const sha = z.string().regex(/^[a-f0-9]{40}$/);

const digest = z.string().regex(/^[a-f0-9]{64}$/);

const count = z.int().positive();

const text = z.string().trim().min(1).max(4096);

const argv = z.array(z.string().min(1).max(1024)).min(1).max(64);

export const reference = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("private"),
    assignmentId: id,
    generation: count,
    requestId: id,
  }),
  z.strictObject({
    kind: z.literal("work"),
    taskId: id,
    generation: count,
    attemptId: id,
  }),
]);

const checkout = z.strictObject({
  path: text,
  identity: id,
  head: sha,
  placementId: id,
});

const file = text.refine(
  (value) =>
    !/[\\:\0-\x1f]/.test(value) &&
    value
      .split("/")
      .every(
        (part) => part && ![".", "..", ".git"].includes(part.toLowerCase()),
      ),
);

const confinement = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("read-only"),
    checkout: checkout.nullable(),
    tests: z.array(argv),
  }),
  z.strictObject({
    kind: z.literal("approved-edit"),
    checkout,
    files: z.array(file).min(1).max(64),
    tests: z.array(argv).min(1),
    retain: text,
  }),
]);

const target = z.strictObject({
  repositoryId: count,
  repo: z.string().regex(/^[\w.-]+\/[\w.-]+$/),
  prNumber: count,
  head: sha,
});

const check = z.strictObject({
  stream: id,
  provider: z.enum(["actions", "check", "status"]),
  id: z.int().nonnegative(),
  runId: z.int().nonnegative(),
  name: text,
  attempt: z.int().nonnegative(),
  revision: digest,
  conclusion: z.enum(["failure", "timed_out"]),
  pending: z.literal(false),
  url: z.url({ protocol: /^https$/, hostname: /^github\.com$/ }),
});

export const investigation = target
  .extend({
    ownerId: id,
    workspaceId: id,
    projectId: id,
    reference,
    connection: z.enum(["personal", "app"]),
    assignmentId: id,
    generation: count,
    audience: id,
    watchId: id,
    epoch: count,
    grantId: id,
    grantRevision: count,
    assignmentRevision: count,
    authorityRevision: id,
    decisionId: id,
    destination: z.strictObject({ kind: z.enum(["detail", "home"]), id }),
    checks: z.array(check).min(1).max(100),
    slices: z
      .array(
        z.strictObject({
          id,
          revision: digest,
          kind: z.enum(["log", "diff"]),
          checkRevision: digest,
        }),
      )
      .min(1),
    hostId: id,
    hostIdentity: id,
    provider: z.enum(["codex", "claude-code"]),
    model: id,
    limits: z.strictObject({
      starts: z.literal(1),
      wallMs: count.max(600000),
      reads: count,
    }),
    confinement,
  })
  .refine((i) => {
    const scope = i.confinement;

    return (
      new Set(scope.tests.map(hash)).size === scope.tests.length &&
      (scope.kind === "read-only" ||
        new Set(scope.files).size === scope.files.length) &&
      new Set(i.slices.map((s) => s.id)).size === i.slices.length &&
      (i.reference.kind !== "private" ||
        (i.reference.assignmentId === i.assignmentId &&
          i.reference.generation === i.generation)) &&
      (scope.checkout ? scope.checkout.head === i.head : !scope.tests.length) &&
      new Set(i.checks.map((c) => c.stream)).size === i.checks.length &&
      i.slices.length <= i.limits.reads &&
      i.slices.every((s) =>
        i.checks.some((c) => c.revision === s.checkRevision),
      ) &&
      i.checks.every((c) =>
        i.slices.some((s) => c.revision === s.checkRevision),
      )
    );
  });

export type Investigation = z.infer<typeof investigation>;

export type Reference = Investigation["reference"];

export type Source = "automations" | "tasks";

export type LiveEvidence = z.infer<typeof target> & {
  ownerId: string;
  workspaceId: string;
  checks: (Omit<Investigation["checks"][number], "conclusion" | "pending"> & {
    conclusion: string;
    pending: boolean;
  })[];
  active: boolean;
  generation: number;
  assignmentRevision: number;
  authorityRevision: string;
  grantRevision: number;
  workGeneration: number | null;
  placement: Investigation["confinement"]["checkout"];
  hostIdentity: string;
  canRead: boolean;
  destination: boolean;
  confined: boolean;
  withinLimits: boolean;
};

const test = z.strictObject({
  argv,
  tree: sha,
  outcome: z.enum(["passed", "failed", "skipped", "unavailable", "cancelled"]),
});

export const report = z.strictObject({
  kind: z.literal("report"),
  observed: text,
  likelyCause: text,
  uncertainty: text,
  next: text,
  classification: z.enum([
    "product-defect",
    "ci-configuration",
    "transient",
    "already-resolved",
    "insufficient-evidence",
  ]),
  reproduction: z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("skipped"), reason: text }),
    z.strictObject({
      kind: z.enum(["reproduced", "not-reproduced"]),
      command: test,
    }),
  ]),
});

const patch = z.strictObject({
  kind: z.literal("patch"),
  files: z.array(file).min(1),
  tree: sha,
  diffDigest: digest,
  retained: text,
  tests: z.array(test),
});

export const terminal = z.strictObject({
  outcome: z.enum(["completed", "failed", "stopped"]),
  result: z.discriminatedUnion("kind", [report, patch]).nullable(),
});

export type Terminal = z.infer<typeof terminal>;

export function validateResult(i: Investigation, value: Terminal) {
  const { outcome, result } = terminal.parse(value);
  const scope = i.confinement;

  if (!result) {
    if (outcome === "completed")
      throw new Error("Missing investigation result.");

    return { outcome, result };
  }

  if (result.kind === "report") {
    const proof = result.reproduction;

    if (
      scope.kind !== "read-only" ||
      (proof.kind !== "skipped" &&
        (!scope.checkout ||
          !scope.tests.some((t) => hash(t) === hash(proof.command.argv)) ||
          proof.command.tree !== i.head ||
          proof.command.outcome !==
            (proof.kind === "reproduced" ? "failed" : "passed")))
    )
      throw new Error("Missing reproduction evidence.");
  } else if (
    scope.kind !== "approved-edit" ||
    result.retained !== scope.retain ||
    new Set(result.files).size !== result.files.length ||
    result.files.some((f) => !scope.files.includes(f)) ||
    result.tests.some(
      (t) =>
        t.tree !== result.tree ||
        (outcome === "completed" && t.outcome !== "passed"),
    ) ||
    hash(result.tests.map((t) => t.argv)) !== hash(scope.tests)
  ) {
    throw new Error("The patch or test evidence changed.");
  }

  return { outcome, result };
}

export const launchResult = z.union([
  z.strictObject({ kind: z.literal("reserved"), token: id }),
  z.strictObject({
    kind: z.enum(["held", "busy", "issued", "consumed", "recorded"]),
  }),
  z.strictObject({
    kind: z.literal("follow"),
    source: z.enum(["auto", "automations", "tasks"]),
    purpose: z.enum(["diagnose", "fix"]),
    head: sha,
    threadId: id,
    state: z.enum(["active", "stopping"]),
  }),
]);

export type LaunchCommand =
  | { action: "reserve"; reference: Reference }
  | {
      action: "issue" | "attach" | "settle";
      reference: Reference;
      token: string;
    };

export type Submission = {
  intent: Investigation;
  intentDigest: string;
  token: string;
  operationId: string;
};

export function hash(value: unknown): string {
  return createHash("sha256")
    .update(
      JSON.stringify(value, (_, v: unknown) =>
        v !== null && typeof v === "object" && !Array.isArray(v)
          ? Object.fromEntries(
              Object.entries(v).sort(([a], [b]) =>
                a < b ? -1 : a > b ? 1 : 0,
              ),
            )
          : v,
      ),
    )
    .digest("hex");
}

export function current(i: Investigation, live: LiveEvidence) {
  return (
    i.head === live.head &&
    i.repositoryId === live.repositoryId &&
    i.repo === live.repo &&
    i.prNumber === live.prNumber &&
    i.checks.every((selected) => {
      const matches = live.checks.filter((c) => c.stream === selected.stream);

      return matches.length === 1 && hash(selected) === hash(matches[0]);
    })
  );
}

export function readable(i: Investigation, live: LiveEvidence) {
  return (
    live.ownerId === i.ownerId &&
    live.workspaceId === i.workspaceId &&
    live.canRead &&
    live.destination &&
    live.generation === i.generation &&
    (i.reference.kind === "private" ||
      live.workGeneration === i.reference.generation)
  );
}

export function eligible(i: Investigation, live: LiveEvidence) {
  return (
    readable(i, live) &&
    current(i, live) &&
    live.active &&
    live.assignmentRevision === i.assignmentRevision &&
    live.authorityRevision === i.authorityRevision &&
    live.grantRevision === i.grantRevision &&
    live.hostIdentity === i.hostIdentity &&
    live.withinLimits &&
    live.confined &&
    (!i.confinement.checkout ||
      hash(i.confinement.checkout) === hash(live.placement))
  );
}
